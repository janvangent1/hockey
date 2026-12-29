import * as THREE from 'three'
import { GFX } from './gfx'
import { HAIR_GRAIN_GLSL, hairGrainNode, OWN_MATERIALS, type KitPart, type SkinPart } from './realbody'
import { simplify } from './simplify'
import { aoNode, INSIDE, litColor, litEmissive, scatterNode } from './playerlight'

/*
 * The low-poly players (render/quality.ts `bodyDetail`) are drawn with one mesh and one material
 * per player instead of one per piece (body, shirt, shorts, socks, shoes, hair; a keeper's pads and
 * helmet): far from the camera and on slow devices the cost of a player is mostly the number of
 * draw calls, not the triangles. The pieces keep their own look: each vertex carries which piece it
 * belongs to, and the material picks that piece's map, colour, number, roughness and glow. The
 * values are the ones realbody.ts dressed the pieces with, so the merged body looks the same as the
 * separate pieces (no change in colour when a player switches between the full and low-poly model).
 *
 * Only what it understands is merged: plain standard materials (a colour, maybe a map, a cut-out for
 * hair strands), the numbered kit (realbody.ts `numberedMaterial`) and the skin (`skinMaterial`:
 * its glow and the hair colour on the scalp and beard, from the `_hair` attribute). Anything else stays a mesh
 * of its own, so a piece added later with a material of its own still shows, just not merged.
 */

/** How a piece is drawn. */
interface Slot {
  map: THREE.Texture | null
  color: THREE.Color
  roughness: number
  metalness: number
  emissive: THREE.Color
  /** Glow from the piece's own colour (fluo kit), times this. */
  glow: number
  /** Hair strands: cut out where the map is transparent. */
  cutout: boolean
  number: { tex: THREE.Texture; rect: [number, number, number, number] } | null
  /** The skin (realbody.ts skinMaterial): its glow from the map and the hair colour where hair
   * grows (the `_hair` attribute, merged as `lodHair`). */
  skin: SkinPart | null
  /** How bright its inside (back faces) is drawn: 1, or less on a skirt (playerlight.ts INSIDE). */
  inside: number
}

/** The fluo kit's glow (see realbody.ts numberedMaterial). */
const KIT_GLOW = 0.85
/** The numbered kit's roughness (see realbody.ts numberedMaterial). */
const KIT_ROUGHNESS = 0.78

/** The merged geometry per set of pieces (shared by every player with the same pieces). */
const geometries = new Map<string, THREE.BufferGeometry>()

/**
 * Merge the skinned pieces of a low-poly body (`root`, dressed for one player) into one mesh,
 * leaving out `keep` (the face details, shown only up close) and what can't be merged. Returns what
 * sets how tall the figure is drawn (pixels, see TINY), or null when nothing was merged.
 */
export function mergeLodBody(root: THREE.Object3D, keep: Set<THREE.Object3D>): ((pixels: number) => void) | null {
  const pieces: { mesh: THREE.SkinnedMesh; slot: Slot }[] = []
  let first: THREE.SkinnedMesh | null = null
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh || keep.has(mesh) || !mesh.visible) return
    const slot = slotOf(mesh.material)
    if (!slot || !mergeable(mesh.geometry)) return
    if (!first) first = mesh
    else if (!sameFrame(first, mesh)) return
    pieces.push({ mesh, slot })
  })
  const base = first as THREE.SkinnedMesh | null
  if (!base || pieces.length < 2) return null
  // One slot per different look (a keeper's pads all share one).
  const slots: Slot[] = []
  const slotIndex = pieces.map(({ slot }) => {
    let i = slots.findIndex((s) => sameSlot(s, slot))
    if (i < 0) i = slots.push(slot) - 1
    return i
  })
  const key = pieces.map((p, i) => `${p.mesh.geometry.uuid}:${slotIndex[i]}`).join(',')
  let geometry = geometries.get(key)
  if (!geometry) {
    geometry = mergeGeometry(pieces.map((p) => p.mesh.geometry), slotIndex)
    addTiny(geometry)
    geometries.set(key, geometry)
  }
  // Its own view of the shared buffers: how much of the index is drawn differs per player.
  const own = new THREE.BufferGeometry()
  own.setIndex(geometry.index)
  for (const name of Object.keys(geometry.attributes)) own.setAttribute(name, geometry.attributes[name])
  own.boundingBox = geometry.boundingBox
  own.boundingSphere = geometry.boundingSphere
  const ranges = geometry.userData.ranges as Range[]
  own.setDrawRange(...ranges[0])
  const merged = new THREE.SkinnedMesh(own, GFX.webgpu && GFX.gpu && GFX.tsl ? nodeMaterial(slots) : glslMaterial(slots))
  OWN_MATERIALS.add(merged.material as THREE.Material)
  merged.name = 'lod_body'
  merged.position.copy(base.position)
  merged.quaternion.copy(base.quaternion)
  merged.scale.copy(base.scale)
  merged.bindMode = base.bindMode
  merged.bind(base.skeleton, base.bindMatrix)
  merged.frustumCulled = false
  merged.castShadow = pieces.some((p) => p.mesh.castShadow)
  base.parent?.add(merged)
  for (const { mesh } of pieces) mesh.removeFromParent()
  return (pixels) => {
    let k = 0
    while (k < TINY.length && pixels < TINY[k].pixels) k++
    own.setDrawRange(...ranges[k])
  }
}

/** Where a version of the figure starts in the index, and how long it is. */
type Range = [start: number, count: number]
/**
 * Players this tall in the drawn picture (pixels) lose the triangles smaller than a pixel: the
 * vertices within `cell` metres (about a pixel then) become one. Most of the 7000 to 8000 triangles
 * of a low-poly player are smaller than that in the zoomed-out view; about 2100, 1200 or 560 stay.
 */
const TINY = [
  { pixels: 36, cell: 0.05 },
  { pixels: 24, cell: 0.075 },
  { pixels: 16, cell: 0.11 },
]

/**
 * Put the simpler versions of a merged figure behind its own triangles. They come in a moment later
 * (simplify.ts, on another processor core); until then the whole figure is drawn at every size.
 */
function addTiny(geo: THREE.BufferGeometry): void {
  const whole = (geo.index as THREE.BufferAttribute).array
  const { position, lodPart } = geo.attributes
  // Not across the pieces, nor from one leg to the other (they walk).
  const part = new Float32Array(position.count)
  for (let i = 0; i < position.count; i++) part[i] = (lodPart.getX(i) * 2 + (position.getX(i) < 0 ? 1 : 0)) / 8
  // Room for all versions from the start: the buffer on the graphics card stays the same one.
  const room = whole.length * (1 + TINY.length)
  const all = position.count > 65535 ? new Uint32Array(room) : new Uint16Array(room)
  all.set(whole)
  const index = new THREE.BufferAttribute(all, 1)
  geo.setIndex(index)
  const ranges: Range[] = [[0, whole.length], ...TINY.map((): Range => [0, whole.length])]
  geo.userData.ranges = ranges
  simplify({ position: position.array, part, index: whole }, TINY.map((t) => t.cell), (versions) => {
    let at = whole.length
    versions.forEach((v, k) => {
      all.set(v, at)
      ranges[k + 1] = [at, v.length]
      at += v.length
    })
    index.needsUpdate = true
  })
}

/** How a piece's material draws, or null if it can't be merged. */
function slotOf(material: THREE.Material | THREE.Material[]): Slot | null {
  if (Array.isArray(material)) return null
  const kit = material.userData.kit as KitPart | undefined
  if (kit) {
    return {
      map: kit.map,
      color: new THREE.Color(1, 1, 1),
      roughness: KIT_ROUGHNESS,
      metalness: 0,
      emissive: new THREE.Color(0, 0, 0),
      glow: kit.glow ? KIT_GLOW : 0,
      cutout: false,
      number: { tex: kit.numberTex, rect: kit.rect },
      skin: null,
      inside: 1,
    }
  }
  const skin = material.userData.skin as SkinPart | undefined
  if (skin) {
    return { map: skin.map, color: skin.tone, roughness: skin.roughness, metalness: 0, emissive: new THREE.Color(0, 0, 0), glow: 0, cutout: false, number: null, skin, inside: 1 }
  }
  const m = material as THREE.MeshStandardMaterial & { isNodeMaterial?: boolean }
  if (!m.isMeshStandardMaterial || m.isNodeMaterial || m.type !== 'MeshStandardMaterial') return null
  // Shader changes of its own, transparency or maps other than the colour map: not understood.
  if (m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) return null
  if (m.transparent || m.opacity < 1 || m.vertexColors || m.normalMap || m.bumpMap || m.roughnessMap || m.metalnessMap || m.emissiveMap || m.alphaMap || m.aoMap || m.lightMap || m.envMap || m.displacementMap) return null
  return {
    map: m.map,
    color: m.color.clone(),
    roughness: m.roughness,
    metalness: m.metalness,
    emissive: m.emissive.clone().multiplyScalar(m.emissiveIntensity),
    glow: 0,
    cutout: m.alphaTest > 0 && m.map !== null,
    number: null,
    skin: null,
    inside: typeof m.userData[INSIDE] === 'number' ? m.userData[INSIDE] : 1,
  }
}

function sameSlot(a: Slot, b: Slot): boolean {
  return (
    a.map === b.map &&
    a.color.equals(b.color) &&
    a.roughness === b.roughness &&
    a.metalness === b.metalness &&
    a.emissive.equals(b.emissive) &&
    a.glow === b.glow &&
    a.cutout === b.cutout &&
    a.number?.tex === b.number?.tex &&
    a.number?.rect === b.number?.rect &&
    a.skin === b.skin &&
    a.inside === b.inside
  )
}

/** Pieces in the same place, bound the same way to the same skeleton, can share a mesh. */
function sameFrame(a: THREE.SkinnedMesh, b: THREE.SkinnedMesh): boolean {
  return a.parent === b.parent && a.skeleton === b.skeleton && a.bindMode === b.bindMode && a.matrix.equals(b.matrix) && a.bindMatrix.equals(b.bindMatrix)
}

function mergeable(g: THREE.BufferGeometry): boolean {
  return !!g.index && !!g.attributes.position && !!g.attributes.normal && !!g.attributes.skinIndex && !!g.attributes.skinWeight && Object.keys(g.morphAttributes).length === 0
}

/** One geometry of the pieces, with each vertex's slot in `lodPart`. */
function mergeGeometry(parts: THREE.BufferGeometry[], slots: number[]): THREE.BufferGeometry {
  let vertices = 0
  let indices = 0
  for (const g of parts) {
    vertices += g.attributes.position.count
    indices += (g.index as THREE.BufferAttribute).count
  }
  const position = new Float32Array(vertices * 3)
  const normal = new Float32Array(vertices * 3)
  const uv = new Float32Array(vertices * 2)
  const skinIndex = new Uint16Array(vertices * 4)
  const skinWeight = new Float32Array(vertices * 4)
  const part = new Float32Array(vertices)
  const hair = new Float32Array(vertices * 3)
  const ao = new Float32Array(vertices).fill(1)
  const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices)
  let v0 = 0
  let i0 = 0
  parts.forEach((g, k) => {
    const a = g.attributes
    const n = a.position.count
    for (let i = 0; i < n; i++) {
      const v = v0 + i
      position.set([a.position.getX(i), a.position.getY(i), a.position.getZ(i)], v * 3)
      normal.set([a.normal.getX(i), a.normal.getY(i), a.normal.getZ(i)], v * 3)
      if (a.uv) uv.set([a.uv.getX(i), a.uv.getY(i)], v * 2)
      skinIndex.set([a.skinIndex.getX(i), a.skinIndex.getY(i), a.skinIndex.getZ(i), a.skinIndex.getW(i)], v * 4)
      skinWeight.set([a.skinWeight.getX(i), a.skinWeight.getY(i), a.skinWeight.getZ(i), a.skinWeight.getW(i)], v * 4)
      part[v] = slots[k]
      if (a._hair) hair.set([a._hair.getX(i), a._hair.getY(i), a._hair.getZ(i)], v * 3)
      if (a._ao) ao[v] = a._ao.getX(i)
    }
    const idx = g.index as THREE.BufferAttribute
    for (let i = 0; i < idx.count; i++) index[i0 + i] = idx.getX(i) + v0
    v0 += n
    i0 += idx.count
  })
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4))
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4))
  geo.setAttribute('lodPart', new THREE.BufferAttribute(part, 1))
  geo.setAttribute('lodHair', new THREE.BufferAttribute(hair, 3))
  geo.setAttribute('_ao', new THREE.BufferAttribute(ao, 1))
  geo.setIndex(new THREE.BufferAttribute(index, 1))
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

/**
 * WebGPU: the pieces' looks as nodes, picked per vertex by `lodPart`. One graph per arrangement of
 * pieces (which have a map, a number, a cut-out, skin, glow), shared by every player with it: WebGPU
 * three.js keys a program on its nodes' identities, so a graph per player built the programs again
 * for each one (a freeze whenever players switched model, e.g. in a close-up). Each player's own
 * values (colours, maps, numbers, hair) are read from the drawn mesh's material (`lodSlots`).
 */
function nodeMaterial(slots: Slot[]): THREE.Material {
  const gpu = GFX.gpu as NonNullable<typeof GFX.gpu>
  const m = new gpu.MeshStandardNodeMaterial({ side: THREE.DoubleSide })
  Object.assign(m, { lodSlots: slots.map((s) => ({ ...s, pbr: new THREE.Vector2(s.roughness, s.metalness) })) })
  const key = slots.map((s) => `${!!s.map}${s.cutout}${s.number ? s.number.rect.join(':') : '-'}${s.glow}${!!(s.skin && s.map)}${s.inside}`).join('|')
  let nodes = lodGraphs.get(key)
  if (!nodes) {
    nodes = lodNodes(slots)
    lodGraphs.set(key, nodes)
  }
  m.colorNode = nodes.color
  m.roughnessNode = nodes.roughness
  m.metalnessNode = nodes.metalness
  m.emissiveNode = nodes.emissive
  m.aoNode = aoNode()
  if (nodes.alpha) {
    m.opacityNode = nodes.alpha
    m.alphaTest = 0.5
    // Soft hair edges from the multisampling, as on the full model (realbody.ts prepare).
    m.alphaToCoverage = true
  }
  return m
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LodNodes = { color: any; alpha: any; roughness: any; metalness: any; emissive: any }
const lodGraphs = new Map<string, LodNodes>()

function lodNodes(slots: Slot[]): LodNodes {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const T = GFX.tsl as any
  // A value of slot i of the drawn mesh's material (through the mesh: in the shadow pass the
  // material drawn is three's shadow material).
  const ref = (i: number, path: string, type: string) => T.reference(`material.lodSlots.${i}.${path}`, type, null)
  const part = T.attribute('lodPart', 'float')
  const uv = T.uv()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let color: any, alpha: any, roughness: any, metalness: any, emissive: any
  slots.forEach((s, i) => {
    let c = ref(i, 'color', 'color')
    let a = T.float(1)
    const tx = s.map ? ref(i, 'map', 'texture') : null
    if (tx) {
      c = c.mul(tx.rgb)
      if (s.cutout) a = tx.a
    }
    if (s.number) {
      const [cu, cv, w, h] = s.number.rect
      const nuv = T.vec2(uv.x.sub(cu).div(w).add(0.5), T.float(1).sub(uv.y).sub(cv).div(h).add(0.5))
      const digit = ref(i, 'number.tex', 'texture').context({ getUV: () => nuv })
      const inside = T.step(0, nuv.x).mul(T.step(nuv.x, 1)).mul(T.step(0, nuv.y)).mul(T.step(nuv.y, 1))
      c = T.mix(c, digit.rgb, digit.a.mul(inside))
    }
    if (s.inside < 1) c = c.mul(T.select(T.frontFacing, 1, s.inside))
    let e = ref(i, 'emissive', 'color')
    if (s.glow > 0) e = e.add(c.mul(s.glow))
    if (s.skin && tx) {
      const h = T.clamp(T.dot(T.attribute('lodHair', 'vec3'), ref(i, 'skin.amount', 'vec3')).mul(hairGrainNode(tx.a)), 0, 1)
      c = T.mix(c, ref(i, 'skin.hair', 'color'), h)
      e = e.add(tx.rgb.mul(ref(i, 'skin.glow', 'color')).mul(h.oneMinus())).add(scatterNode())
    }
    const pbr = ref(i, 'pbr', 'vec2')
    const r = pbr.x
    const mt = pbr.y
    if (i === 0) {
      ;[color, alpha, roughness, metalness, emissive] = [c, a, r, mt, e]
      return
    }
    const here = part.greaterThan(i - 0.5)
    color = T.select(here, c, color)
    alpha = T.select(here, a, alpha)
    roughness = T.select(here, r, roughness)
    metalness = T.select(here, mt, metalness)
    emissive = T.select(here, e, emissive)
  })
  // (Times the material's colour, white, which the rain darkens: wetness.ts.)
  // The rim light on every piece (playerlight.ts; the skin's own light is added per piece above).
  return { color: litColor(color.mul(T.materialColor)), alpha: slots.some((s) => s.cutout) ? alpha : null, roughness, metalness, emissive: litEmissive(emissive) }
}

/** WebGL: the same as `nodeMaterial`, as GLSL on a standard material. */
function glslMaterial(slots: Slot[]): THREE.Material {
  const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide })
  if (slots.some((s) => s.cutout)) {
    m.alphaTest = 0.5
    m.alphaToCoverage = true
  }
  const uniforms: Record<string, THREE.IUniform> = {}
  const decl: string[] = ['varying float vLodPart;', 'varying vec2 vLodUv;', 'varying vec3 vLodHair;']
  const body: string[] = ['float lodPart = floor(vLodPart + 0.5);']
  slots.forEach((s, i) => {
    uniforms[`uLodColor${i}`] = { value: s.color }
    uniforms[`uLodEmissive${i}`] = { value: s.emissive }
    uniforms[`uLodPbr${i}`] = { value: new THREE.Vector2(s.roughness, s.metalness) }
    decl.push(`uniform vec3 uLodColor${i};`, `uniform vec3 uLodEmissive${i};`, `uniform vec2 uLodPbr${i};`)
    body.push(`vec4 lodC${i} = vec4(uLodColor${i}, 1.0);`)
    if (s.map) {
      uniforms[`uLodMap${i}`] = { value: s.map }
      decl.push(`uniform sampler2D uLodMap${i};`)
      body.push(`{ vec4 t = texture2D(uLodMap${i}, vLodUv); lodC${i}.rgb *= t.rgb; ${s.cutout ? `lodC${i}.a = t.a;` : ''} }`)
    }
    if (s.number) {
      uniforms[`uLodNumber${i}`] = { value: s.number.tex }
      uniforms[`uLodRect${i}`] = { value: new THREE.Vector4(...s.number.rect) }
      decl.push(`uniform sampler2D uLodNumber${i};`, `uniform vec4 uLodRect${i};`)
      body.push(
        `{ vec2 nuv = (vec2(vLodUv.x, 1.0 - vLodUv.y) - uLodRect${i}.xy) / uLodRect${i}.zw + 0.5;`,
        `  vec4 d = texture2D(uLodNumber${i}, clamp(nuv, 0.0, 1.0));`,
        `  float inside = step(0.0, nuv.x) * step(nuv.x, 1.0) * step(0.0, nuv.y) * step(nuv.y, 1.0);`,
        `  lodC${i}.rgb = mix(lodC${i}.rgb, d.rgb, d.a * inside); }`,
      )
    }
    if (s.inside < 1) body.push(`if (!gl_FrontFacing) lodC${i}.rgb *= ${s.inside.toFixed(3)};`)
    body.push(`vec3 lodE${i} = uLodEmissive${i}${s.glow > 0 ? ` + lodC${i}.rgb * ${s.glow.toFixed(3)}` : ''};`)
    if (s.skin && s.map) {
      uniforms[`uLodHair${i}`] = { value: s.skin.hair }
      uniforms[`uLodHairAmount${i}`] = { value: s.skin.amount }
      uniforms[`uLodSkinGlow${i}`] = { value: s.skin.glow }
      decl.push(`uniform vec3 uLodHair${i};`, `uniform vec3 uLodHairAmount${i};`, `uniform vec3 uLodSkinGlow${i};`)
      body.push(
        `{ float h = clamp(dot(vLodHair, uLodHairAmount${i}) * ${HAIR_GRAIN_GLSL(`texture2D(uLodMap${i}, vLodUv).a`)}, 0.0, 1.0);`,
        `  lodE${i} += texture2D(uLodMap${i}, vLodUv).rgb * uLodSkinGlow${i} * (1.0 - h);`,
        `  lodC${i}.rgb = mix(lodC${i}.rgb, uLodHair${i}, h); }`,
      )
    }
  })
  body.push('vec4 lodC = lodC0; vec3 lodE = lodE0; vec2 lodPbr = uLodPbr0;')
  for (let i = 1; i < slots.length; i++) body.push(`if (lodPart > ${i - 0.5}) { lodC = lodC${i}; lodE = lodE${i}; lodPbr = uLodPbr${i}; }`)
  const fragment = body.join('\n')
  const key = `lod-body:${fragment}`
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float lodPart;\nattribute vec3 lodHair;\nvarying float vLodPart;\nvarying vec2 vLodUv;\nvarying vec3 vLodHair;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvLodPart = lodPart;\nvLodUv = uv;\nvLodHair = lodHair;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${decl.join('\n')}`)
      .replace('#include <map_fragment>', `${fragment}\ndiffuseColor = vec4(lodC.rgb * diffuse, lodC.a);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = lodPbr.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = lodPbr.y;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = lodE;')
  }
  m.customProgramCacheKey = () => key
  return m
}
