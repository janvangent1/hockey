import * as THREE from 'three'
import { GFX } from './gfx'
import { OWN_MATERIALS } from './realbody'

/*
 * Three cheap touches that make the realistic players look less like figures pasted onto the
 * pitch, the same for every piece of a player (skin, kit, hair, shoes, pads; full and low-poly):
 *
 *  - Occlusion: the sky's light (the environment and the hemisphere light) reaches less into the
 *    armpits, the folds at the waist, under the chin, the eye sockets and between the hair's
 *    strands. Worked out once in Blender per vertex (tools/blender/player_ao.py, the `_ao`
 *    attribute) and applied to the indirect light, and a third of it to the direct light too: the
 *    sun's shadow map is far too coarse for a fold or an armpit.
 *  - Rim light: a thin bright edge along the outline, mostly where the key light (the sun, or the
 *    floodlights at night) comes from behind the player, as on a TV picture of a match. It sets
 *    the players off from the turf behind them.
 *  - Light through the skin: on the skin the line between lit and shaded is softer and a little
 *    red ("wrap" lighting, the cheap stand-in for light scattering under the skin), instead of the
 *    hard grey edge of a lit plastic.
 *
 * A few multiplications per pixel and one number per vertex, nothing more. In WebGPU the terms are
 * built once and shared by every player's material (a graph per player would build its programs
 * again, see realbody.ts kitNodes); WebGL gets the same in GLSL.
 */

/**
 * How much of these touches shows (1 all, 0 none): ?vlakkespelers starts without them, and on the
 * test site `playerLight(false)` switches them off on the frozen picture, to compare.
 */
const STRENGTH = { value: typeof location !== 'undefined' && new URLSearchParams(location.search).has('vlakkespelers') ? 0 : 1 }
export function setPlayerLight(on: boolean): void {
  STRENGTH.value = on ? 1 : 0
}
/** The key light: direction towards it (world) and its colour times its strength. */
const KEY_DIR = new THREE.Vector3(0.3, 0.8, -0.5).normalize()
const KEY_COLOR = new THREE.Color(3, 3, 3)
/** How bright the rim gets, as a share of the key light: from the front, and with the light behind. */
const RIM_FRONT = 0.035
const RIM_BEHIND = 0.11
/** How sharply the rim keeps to the outline (higher: thinner). */
const RIM_POWER = 3.5
/** How far the light wraps past the skin's shadow line (cos), and the colour of what it adds. */
const WRAP = 0.45
const SCATTER = new THREE.Color(1, 0.38, 0.22)
const SCATTER_STRENGTH = 0.4
/**
 * The darkest the occlusion gets. Inside a collar or a sleeve the rays all hit the body a
 * centimetre away and the bake says no light at all, but cloth and skin pass so much light on to
 * each other there that it is never black (the collar showed as a black ring).
 */
const AO_FLOOR = 0.4
/** Share of the occlusion that also darkens the direct light (see the top). */
const AO_DIRECT = 0.35

/** Take the key light from the stadium just built: the light that casts the shadows. */
export function setKeyLight(scene: THREE.Object3D): void {
  let key: THREE.DirectionalLight | null = null
  scene.traverse((o) => {
    const l = o as THREE.DirectionalLight
    if (l.isDirectionalLight && l.castShadow && !key) key = l
  })
  const light = key as THREE.DirectionalLight | null
  if (!light) return
  KEY_DIR.copy(light.position).sub(light.target.position).normalize()
  KEY_COLOR.copy(light.color).multiplyScalar(light.intensity)
  KEY_SHADOW.value = light.shadow.intensity
}

const KEY_SHADOW = { value: 1 }
/** The key light's direction (towards it) and how dark its shadows are (0 to 1); read only. */
export function keyLight(): { dir: THREE.Vector3; shadow: number } {
  return { dir: KEY_DIR, shadow: KEY_SHADOW.value }
}

/**
 * userData key on a player's (or umpire's) root: how much of the sun reaches them, 0 to 1 (set
 * by actors.ts from the stadium's shadows on the pitch, world.ts `sunAt`). The stadium casts no
 * real-time shadows, so in a stand's long shadow at dusk the players stood in full sunlight on
 * dark turf. Their sun shadow, rim light and light through the skin follow it (WebGPU).
 */
export const SUNLIT = 'sunlit'
/** The root each piece takes it from (found once per piece). */
const sunRoot = new WeakMap<THREE.Object3D, THREE.Object3D>()
function sunOf(o: THREE.Object3D): number {
  let root = sunRoot.get(o)
  if (!root) {
    let x: THREE.Object3D | null = o
    while (x && x.userData[SUNLIT] === undefined) x = x.parent
    if (!x) return 1
    root = x
    sunRoot.set(o, x)
  }
  return root.userData[SUNLIT] as number
}

// ------------------------------------------------------------------ WebGPU (TSL)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any
let shared: { ao: Node; direct: Node; rim: Node; scatter: Node; emissive: Node; color: Node; sunlit: Node } | null = null
function nodes(): NonNullable<typeof shared> {
  if (shared) return shared
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const T = GFX.tsl as any
  const dir = T.uniform(KEY_DIR)
  const on = T.uniform(1).onRenderUpdate(() => STRENGTH.value)
  // Per figure, as each is drawn (see SUNLIT).
  const sunlit = T.uniform(1).onObjectUpdate(({ object }: { object: THREE.Object3D }) => sunOf(object))
  const color = T.uniform(KEY_COLOR).mul(on).mul(sunlit)
  const ao = T.mix(T.float(1), T.attribute('_ao', 'float').mul(1 - AO_FLOOR).add(AO_FLOOR), on)
  const n = T.normalWorld
  const v = T.cameraPosition.sub(T.positionWorld).normalize()
  const ndl = T.dot(n, dir)
  const edge = T.dot(n, v).clamp(0, 1).oneMinus().pow(RIM_POWER)
  const behind = T.dot(dir, v).negate().clamp(0, 1)
  // Brighter on the side facing the light; not in the folds; tinted partly by the surface's colour.
  const amount = edge.mul(behind.mul(RIM_BEHIND - RIM_FRONT).add(RIM_FRONT)).mul(ndl.mul(0.5).add(0.5)).mul(ao)
  const albedo = T.mix(T.vec3(1, 1, 1), T.diffuseColor.rgb, 0.6)
  const rim = color.mul(albedo).mul(amount)
  // What the wrapped light adds over the plain lighting, near the shadow line only.
  const extra = ndl.add(WRAP).div(1 + WRAP).clamp(0, 1).sub(ndl.clamp(0, 1))
  const scatter = color.mul(T.diffuseColor.rgb).mul(T.vec3(SCATTER.r, SCATTER.g, SCATTER.b)).mul(extra.mul(SCATTER_STRENGTH))
  const direct = T.mix(T.float(1), ao, AO_DIRECT)
  shared = { ao, direct, rim, scatter, emissive: T.materialEmissive.add(rim), color: T.materialColor.mul(direct), sunlit }
  return shared
}

/**
 * A player material's `receivedShadowNode`: the stadium's shadow (see SUNLIT) instead of the
 * shadow map's. The players took no shadows before (receiveShadow off: on a figure the map's
 * coarse shadow mostly showed as blotches of its own), and still take none from it: only the
 * sun's share is what decides here.
 */
let shadowFn: Node = null
function receivedShadow(): Node {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  shadowFn ??= (GFX.tsl as any).Fn(() => nodes().sunlit)
  return shadowFn
}

/** The occlusion to set as a player material's `aoNode`. */
export function aoNode(): Node {
  return nodes().ao
}

/** A player material's colour darkened where it is occluded (see AO_DIRECT): call in a shared graph. */
export function litColor(color: Node): Node {
  return color.mul(nodes().direct)
}

/**
 * A player material's emissive with the rim (and on the skin the light through it) added: call
 * while building a shared graph. `base`: the emissive it had (null: none).
 */
export function litEmissive(base: Node | null, skin = false): Node {
  const s = nodes()
  let e = base ? base.add(s.rim) : s.rim
  if (skin) e = e.add(s.scatter)
  return e
}

/** The skin's extra term on its own (the low-poly body adds it per piece). */
export function scatterNode(): Node {
  return nodes().scatter
}

/** The rim on its own (the low-poly body adds it once for all its pieces). */
export function rimNode(): Node {
  return nodes().rim
}

// ------------------------------------------------------------------ every piece of a body

/** Node materials made from a plain one, per source (a shared template material stays shared). */
const converted = new WeakMap<THREE.Material, THREE.Material>()
/** Materials already given the touches (WebGL). */
const done = new WeakSet<THREE.Material>()

/**
 * After a body is dressed and merged (body.ts): every piece that doesn't have the touches in its
 * own graph yet gets them. WebGPU: a plain standard material (hair, shoes, a skirt, a helmet)
 * becomes the same standard material as nodes, with the occlusion and the rim. WebGL: the GLSL
 * version is added to each material. `keep`: face details (eyes, brows, lashes), left as they are.
 */
export function lightPlayer(root: THREE.Object3D, keep: Set<THREE.Object3D>): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || keep.has(mesh) || Array.isArray(mesh.material)) return
    if (!mesh.geometry.hasAttribute('_ao')) return
    const m = mesh.material as THREE.MeshStandardMaterial & { isNodeMaterial?: boolean }
    if (GFX.webgpu && GFX.gpu && GFX.tsl) {
      // (The shadow pass hands the stadium's shadow on through `receivedShadowNode`.)
      mesh.receiveShadow = true
      if (m.isNodeMaterial) {
        const n = m as unknown as { receivedShadowNode: unknown }
        n.receivedShadowNode ??= receivedShadow()
        return
      }
      if (m.type !== 'MeshStandardMaterial') return
      let n = converted.get(m)
      if (!n) {
        n = nodeCopy(m)
        converted.set(m, n)
        if (OWN_MATERIALS.has(m)) OWN_MATERIALS.add(n)
      }
      mesh.material = n
      return
    }
    if (!m.isMeshStandardMaterial || done.has(m)) return
    litGlsl(m)
  })
}

/** The same standard material as nodes, with the occlusion and the rim. */
function nodeCopy(src: THREE.MeshStandardMaterial): THREE.Material {
  const gpu = GFX.gpu as NonNullable<typeof GFX.gpu>
  const m = new gpu.MeshStandardNodeMaterial()
  // (Material's own settings: side, transparency, alpha test and coverage, depth, ...)
  THREE.Material.prototype.copy.call(m, src)
  m.setValues({
    color: src.color,
    map: src.map,
    roughness: src.roughness,
    roughnessMap: src.roughnessMap,
    metalness: src.metalness,
    metalnessMap: src.metalnessMap,
    normalMap: src.normalMap,
    normalScale: src.normalScale,
    emissive: src.emissive,
    emissiveMap: src.emissiveMap,
    emissiveIntensity: src.emissiveIntensity,
    envMapIntensity: src.envMapIntensity,
    flatShading: src.flatShading,
  })
  m.name = src.name
  ;(m as unknown as { receivedShadowNode: unknown }).receivedShadowNode = receivedShadow()
  m.aoNode = aoNode()
  m.colorNode = nodes().color
  const inside = insideOf(src)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (inside !== null) m.colorNode = nodes().color.mul((GFX.tsl as any).select((GFX.tsl as any).frontFacing, 1, inside))
  m.emissiveNode = nodes().emissive
  return m
}

/**
 * userData key on a two-sided material (a skirt): how bright its inside is drawn, against the
 * outside. Its back faces were lit like its front: where the hem lifts (running, bending) its
 * inside was as bright as the outside, in the shade of the cloth and the legs.
 */
export const INSIDE = 'inside'
function insideOf(m: THREE.Material): number | null {
  const v = m.userData[INSIDE]
  return typeof v === 'number' ? v : null
}

/** Exactly WebGPU's terms, as GLSL (see `nodes`). Uniforms shared by every material. */
const glslUniforms = { uKeyDir: { value: KEY_DIR }, uKeyColor: { value: KEY_COLOR }, uPlayerLit: STRENGTH }
const f = (x: number) => x.toFixed(4)
const GLSL_LIGHT = `
  diffuseColor.rgb *= mix(1.0, vPlayerAo, ${f(AO_DIRECT)});
  {
    vec3 keyDir = normalize((viewMatrix * vec4(uKeyDir, 0.0)).xyz);
    vec3 keyColor = uKeyColor * uPlayerLit;
    vec3 toEye = normalize(vViewPosition);
    float ndl = dot(normal, keyDir);
    float edge = pow(1.0 - clamp(dot(normal, toEye), 0.0, 1.0), ${f(RIM_POWER)});
    float behind = clamp(-dot(keyDir, toEye), 0.0, 1.0);
    float rimAmount = edge * (${f(RIM_FRONT)} + behind * ${f(RIM_BEHIND - RIM_FRONT)}) * (ndl * 0.5 + 0.5) * vPlayerAo;
    totalEmissiveRadiance += keyColor * mix(vec3(1.0), diffuseColor.rgb, 0.6) * rimAmount;
    #ifdef PLAYER_SKIN
      float extra = clamp((ndl + ${f(WRAP)}) / ${f(1 + WRAP)}, 0.0, 1.0) - clamp(ndl, 0.0, 1.0);
      totalEmissiveRadiance += keyColor * diffuseColor.rgb * vec3(${f(SCATTER.r)}, ${f(SCATTER.g)}, ${f(SCATTER.b)}) * extra * ${f(SCATTER_STRENGTH)};
    #endif
  }`

/** Add the touches to a WebGL standard material, after any shader changes of its own. */
function litGlsl(m: THREE.MeshStandardMaterial): void {
  done.add(m)
  const skin = m.userData.skin !== undefined
  const inside = insideOf(m)
  const before = m.onBeforeCompile
  const own = m.customProgramCacheKey.bind(m)
  m.onBeforeCompile = (shader, renderer) => {
    before.call(m, shader, renderer)
    Object.assign(shader.uniforms, glslUniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float _ao;\nuniform float uPlayerLit;\nvarying float vPlayerAo;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvPlayerAo = mix(1.0, _ao * ${f(1 - AO_FLOOR)} + ${f(AO_FLOOR)}, uPlayerLit);`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${skin ? '#define PLAYER_SKIN\n' : ''}uniform vec3 uKeyDir;\nuniform vec3 uKeyColor;\nuniform float uPlayerLit;\nvarying float vPlayerAo;`)
      // Just before the lighting: the material's own emissive (whatever its shader made of it) is set.
      .replace('#include <lights_physical_fragment>', `${inside !== null ? `diffuseColor.rgb *= gl_FrontFacing ? 1.0 : ${f(inside)};\n` : ''}${GLSL_LIGHT}\n#include <lights_physical_fragment>`)
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= vPlayerAo;\nreflectedLight.indirectSpecular *= vPlayerAo;')
  }
  m.customProgramCacheKey = () => `${own()}|player-lit${skin ? '-skin' : ''}${inside !== null ? `-in${f(inside)}` : ''}`
  m.needsUpdate = true
}

/** A mesh of a player model without occlusion (an older model, a piece added in code): all open. */
export function ensureAo(scene: THREE.Object3D): void {
  scene.traverse((o) => {
    const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined
    if (!(o as THREE.Mesh).isMesh || !g?.attributes.position || g.hasAttribute('_ao')) return
    g.setAttribute('_ao', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(1), 1))
  })
}
