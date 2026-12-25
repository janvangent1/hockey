import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { GFX } from './gfx'
import { drawShirt, drawShorts, gantoiseKit, type KitDesign } from './kit'
import type { HairStyle } from '../sim/looks'

/*
 * The realistic players: MakeHuman bodies built in Blender (tools/blender/make_player.py) with a
 * real kit (shirt, shorts and socks as their own meshes, drawn by kit.ts), several hairstyles and
 * beards in the model, of which each player shows their own. The skeleton is the one body.ts
 * already drives (same bone names), so ModelBody poses these bodies with its usual code.
 */

/** What a realistic template adds to the body template. */
export interface RealTemplate {
  /** Gantoise's kit, with its sponsors (the images are loaded with the model). */
  gantoise: KitDesign
  /** The goalkeeper: the same body in a smock and padded shorts, with leg guards, kickers,
   * gloves, the blocker and a helmet with a cage (`public/models/mh/keeper_<kind>.glb`). */
  keeper: { scene: THREE.Object3D; bodyName: string }
}

/** The look a realistic body is dressed in (a subset of body.ts's BodyLook). */
export interface RealLook {
  shirt: number
  stripe?: number
  trim?: number
  shorts: number
  socks: number
  numberTex: THREE.Texture
  hair: HairStyle
  hairColor: number
  beard?: 'stubble' | 'mustache' | 'beard'
  keeper: boolean
  /** Keeper only: the colour of the pads (leg guards, kickers, gloves, blocker). */
  gear?: number
  /** Keeper only: the helmet's shell. */
  helmet?: number
  glow?: boolean
  /** Gantoise's own kit with the sponsors (not in fluo). */
  club?: 'gantoise'
}

/** The grey hair textures average 0.75 (sRGB) where there is hair: in linear light this. */
const HAIR_GREY = 0.522

/** Which hair mesh shows each style, per body; knots are added on top for buns. */
const HAIR_MESH: Record<'male' | 'female', Record<HairStyle, string>> = {
  male: { buzzed: 'hair_buzzed', parted: 'hair_parted', long: 'hair_long', ponytail: 'hair_long', bun: 'hair_parted', buns: 'hair_parted' },
  female: { ponytail: 'hair_ponytail', long: 'hair_long', bun: 'hair_bun', buns: 'hair_bun', buzzed: 'hair_bun', parted: 'hair_ponytail' },
}
const KNOTS: Partial<Record<HairStyle, string>> = { bun: 'hair_bun_knot', buns: 'hair_buns_knots' }

/** Sizes on the kit maps (see kit.ts): where the number goes, as [u, v, width, height]. */
const BACK_NUMBER: [number, number, number, number] = [0.75, 0.49, 0.24, 0.24 * (0.7 / 0.55)]
const SHORTS_NUMBER: [number, number, number, number] = [0.82, 0.42, 0.1 * (512 / 0.6 / 1024), 0.1 * (1 / 0.38)]

/** Load a realistic body (`public/models/mh/<kind>.glb`) and Gantoise's kit images. */
export async function loadReal(kind: 'male' | 'female', onProgress?: (fraction: number) => void): Promise<{ scene: THREE.Object3D; bodyName: string; skin: THREE.Texture; skinBase: number; real: RealTemplate }> {
  const base = import.meta.env.BASE_URL
  const manager = new THREE.LoadingManager()
  manager.onProgress = (_url, loaded, total) => onProgress?.(total > 0 ? loaded / total : 0)
  const loader = new GLTFLoader(manager)
  const [gltf, keeper, gantoise] = await Promise.all([loader.loadAsync(`${base}models/mh/${kind}.glb`), loader.loadAsync(`${base}models/mh/keeper_${kind}.glb`), gantoiseKit(base)])
  const keeperBody = prepare(keeper.scene)
  const r = prepare(gltf.scene)
  if (!r.bodyName || !r.skin || !keeperBody.bodyName) throw new Error(`realistic ${kind} model has no body`)
  return { scene: gltf.scene, bodyName: r.bodyName, skin: r.skin, skinBase: r.skinBase, real: { gantoise, keeper: { scene: keeper.scene, bodyName: keeperBody.bodyName } } }
}

/**
 * The low-poly version of a realistic body (`public/models/mh/<kind>_lod.glb` and its keeper),
 * made from the same build in Blender (tools/blender/make_lod.py): the same skeleton, mesh names
 * and UVs at about a quarter of the triangles. Its file holds geometry only: every mesh takes the
 * material of its namesake in the full model (`full`, `fullKeeper`), so the two look the same in
 * colour, kit and size and share their textures.
 */
export async function loadRealLod(kind: 'male' | 'female', full: THREE.Object3D, fullKeeper: THREE.Object3D): Promise<{ scene: THREE.Object3D; keeper: THREE.Object3D }> {
  const base = import.meta.env.BASE_URL
  const loader = new GLTFLoader()
  const [gltf, keeper] = await Promise.all([loader.loadAsync(`${base}models/mh/${kind}_lod.glb`), loader.loadAsync(`${base}models/mh/keeper_${kind}_lod.glb`)])
  checkLod(gltf.scene, full, `${kind}_lod.glb`)
  checkLod(keeper.scene, fullKeeper, `keeper_${kind}_lod.glb`)
  borrowMaterials(gltf.scene, full)
  borrowMaterials(keeper.scene, fullKeeper)
  return { scene: gltf.scene, keeper: keeper.scene }
}

/**
 * The low-poly model must come from the same build as the full one: the same meshes and the same
 * skeleton (names and bind pose). One left over from an older build would show a player without a
 * new piece, or bent wrongly: refused, so the full model is drawn instead.
 */
function checkLod(lod: THREE.Object3D, full: THREE.Object3D, file: string): void {
  const meshes = (root: THREE.Object3D) => {
    const names: string[] = []
    let skeleton: THREE.Skeleton | null = null
    root.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh
      if (!mesh.isMesh) return
      names.push(mesh.name)
      if (mesh.isSkinnedMesh) skeleton ??= mesh.skeleton
    })
    return { names: names.sort().join(','), skeleton: skeleton as THREE.Skeleton | null }
  }
  const a = meshes(lod)
  const b = meshes(full)
  const sa = a.skeleton
  const sb = b.skeleton
  const sameBones =
    !!sa &&
    !!sb &&
    sa.bones.length === sb.bones.length &&
    sa.bones.every((bone, i) => bone.name === sb.bones[i].name && sa.boneInverses[i].elements.every((v, k) => Math.abs(v - sb.boneInverses[i].elements[k]) < 1e-4))
  if (a.names !== b.names || !sameBones) {
    throw new Error(`${file} does not match the full model (other meshes or skeleton): build both again with tools/blender/make_player.py --lod`)
  }
}

/** Give each mesh of `lod` the material of the mesh with the same name in `full`. */
function borrowMaterials(lod: THREE.Object3D, full: THREE.Object3D): void {
  const byName = new Map<string, THREE.Material | THREE.Material[]>()
  full.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (mesh.isMesh) byName.set(mesh.name, mesh.material)
  })
  lod.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    const m = byName.get(mesh.name)
    if (!m) throw new Error(`low-poly model has a mesh the full one lacks: ${mesh.name}`)
    const own = mesh.material as THREE.MeshStandardMaterial
    own.map?.dispose()
    own.dispose()
    mesh.material = m
  })
}

/** Fix up a loaded model's materials; find its body, skin map and skin colour. */
function prepare(scene: THREE.Object3D): { bodyName: string; skin: THREE.Texture | null; skinBase: number } {
  let bodyName = ''
  let skin: THREE.Texture | null = null
  let skinBase = 0xe5ac89
  scene.traverse((o) => {
    const hex = (o.userData as { skin_base?: string }).skin_base
    if (hex) skinBase = parseInt(hex.slice(1), 16)
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    const m = mesh.material as THREE.MeshStandardMaterial
    if (/muscle/.test(mesh.name)) {
      bodyName = mesh.name
      skin = m.map
    }
    // MakeHuman exports every material as blended. Only hair, brows and lashes need their alpha,
    // and those as a cut-off: blending sorts badly (the hair vanished behind the head).
    const strands = /^hair_(?!.*knot)|eyebrow|eyelash/.test(mesh.name)
    m.transparent = false
    m.depthWrite = true
    m.alphaTest = strands ? 0.5 : 0
    if (strands) m.side = THREE.DoubleSide
    m.roughness = Math.max(m.roughness, strands ? 0.7 : 0.55)
    m.metalness = 0
  })
  return { bodyName, skin, skinBase }
}

/** A kit design from a team's colours: stripes or plain, the trim on the collar and cuffs. */
function designOf(t: RealTemplate, look: RealLook): KitDesign {
  if (look.club === 'gantoise' && !look.keeper && !look.glow) return t.gantoise
  const css = (n: number) => `#${n.toString(16).padStart(6, '0')}`
  const trim = css(look.trim ?? look.stripe ?? look.shirt)
  return {
    stripes: [css(look.shirt), css(look.stripe ?? look.shirt)],
    pairs: 9,
    sleeve: css(look.shirt),
    cuff: trim,
    collar: look.stripe !== undefined ? css(look.stripe) : trim,
    band: null,
    numberColor: '#000000',
    shorts: css(look.shorts),
    shortsNumberColor: '#000000',
    front: [],
    back: [],
    shortsLogos: [],
  }
}

/** One shirt and one shorts texture per kit (the numbers go on top in the shader). */
const kitTextures = new Map<string, [THREE.Texture, THREE.Texture]>()
function kitMaps(t: RealTemplate, look: RealLook): [THREE.Texture, THREE.Texture] {
  const d = designOf(t, look)
  const key = d === t.gantoise ? 'gantoise' : JSON.stringify([d.stripes, d.cuff, d.collar, d.shorts])
  let maps = kitTextures.get(key)
  if (!maps) {
    maps = [new THREE.CanvasTexture(drawShirt(d, null)), new THREE.CanvasTexture(drawShorts(d, null))]
    for (const m of maps) {
      m.colorSpace = THREE.SRGBColorSpace
      // The kit UVs come from glTF (top-left origin) while the canvas is drawn bottom-up.
      m.flipY = false
      m.anisotropy = 8
    }
    kitTextures.set(key, maps)
  }
  return maps
}

/** A kit material: its map with the player's number on top in `rect` (kit UV space, v up). */
function numberedMaterial(map: THREE.Texture, numberTex: THREE.Texture, rect: [number, number, number, number], glow: boolean): THREE.Material {
  const m = numberedMaterialOf(map, numberTex, rect, glow)
  // What it draws, for the low-poly bodies that draw all their parts with one material (lodmerge.ts).
  m.userData.kit = { map, numberTex, rect, glow } satisfies KitPart
  return m
}

/** A kit material's map, number and glow (see `numberedMaterial`). */
export interface KitPart {
  map: THREE.Texture
  numberTex: THREE.Texture
  rect: [number, number, number, number]
  glow: boolean
}

function numberedMaterialOf(map: THREE.Texture, numberTex: THREE.Texture, rect: [number, number, number, number], glow: boolean): THREE.Material {
  const [cu, cv, w, h] = rect
  if (GFX.webgpu && GFX.gpu && GFX.tsl) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const T = GFX.tsl as any
    const m = new GFX.gpu.MeshStandardNodeMaterial({ roughness: 0.78, metalness: 0, side: THREE.DoubleSide })
    const uv = T.uv()
    const base = T.texture(map, uv).rgb
    const nuv = T.vec2(uv.x.sub(cu).div(w).add(0.5), T.float(1).sub(uv.y).sub(cv).div(h).add(0.5))
    const digit = T.texture(numberTex, nuv)
    const inside = T.step(0, nuv.x).mul(T.step(nuv.x, 1)).mul(T.step(0, nuv.y)).mul(T.step(nuv.y, 1))
    const color = T.mix(base, digit.rgb, digit.a.mul(inside))
    m.colorNode = color
    if (glow) m.emissiveNode = color.mul(0.85)
    return m
  }
  const m = new THREE.MeshStandardMaterial({ map, roughness: 0.78, metalness: 0, side: THREE.DoubleSide })
  if (glow) {
    m.emissiveMap = map
    m.emissive.setRGB(0.85, 0.85, 0.85)
  }
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uNumber = { value: numberTex }
    shader.uniforms.uRect = { value: new THREE.Vector4(cu, cv, w, h) }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uNumber;\nuniform vec4 uRect;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        {
          vec2 nuv = (vec2(vMapUv.x, 1.0 - vMapUv.y) - uRect.xy) / uRect.zw + 0.5;
          if (nuv.x > 0.0 && nuv.x < 1.0 && nuv.y > 0.0 && nuv.y < 1.0) {
            vec4 d = texture2D(uNumber, nuv);
            diffuseColor.rgb = mix(diffuseColor.rgb, d.rgb, d.a);
          }
        }`,
      )
  }
  m.customProgramCacheKey = () => 'real-kit-v1'
  return m
}

/** What became of a mesh of the template: kept as part of the body or a face detail, or dropped. */
export type RealPart = 'body' | 'kit' | 'detail' | 'drop'

/**
 * Dress one mesh of a cloned realistic body for this player: the kit's maps and number, the skin
 * tint, the player's hair and beard (others are dropped), hair colour. `tone`: the skin tint
 * (linear multipliers, see body.ts skinTint).
 */
export function dressReal(t: RealTemplate, kind: 'male' | 'female', look: RealLook, mesh: THREE.Mesh, bodyName: string, tone: [number, number, number]): RealPart {
  const n = mesh.name
  const hairColor = new THREE.Color(look.hairColor)
  const mat = mesh.material as THREE.MeshStandardMaterial
  if (n === bodyName) {
    const m = mat.clone()
    m.color.setRGB(...tone)
    mesh.material = m
    mesh.castShadow = true
    return 'body'
  }
  if (n.startsWith('kit_shirt') || n.startsWith('kit_shorts')) {
    const [shirt, shorts] = kitMaps(t, look)
    const isShirt = n.startsWith('kit_shirt')
    mesh.material = numberedMaterial(isShirt ? shirt : shorts, look.numberTex, isShirt ? BACK_NUMBER : SHORTS_NUMBER, look.glow === true)
    mesh.castShadow = true
    return 'kit'
  }
  if (n.startsWith('kit_skirt')) {
    // Keepers wear padded pants instead.
    if (look.keeper) return 'drop'
    mesh.material = new THREE.MeshStandardMaterial({ color: look.shorts, roughness: 0.8, side: THREE.DoubleSide, emissive: look.glow ? new THREE.Color(look.shorts).multiplyScalar(0.85) : 0x000000 })
    mesh.castShadow = true
    return 'kit'
  }
  if (n.startsWith('kit_socks')) {
    mesh.material = new THREE.MeshStandardMaterial({ color: look.socks, roughness: 0.85, emissive: look.glow ? new THREE.Color(look.socks).multiplyScalar(0.85) : 0x000000 })
    mesh.castShadow = true
    return 'kit'
  }
  if (/shoes/.test(n)) return look.keeper ? 'drop' : 'kit'
  if (n.startsWith('gear_') || n.startsWith('kit_glove')) {
    // Foam pads with a little shine; in fluo they glow like the rest of the kit.
    const color = new THREE.Color(look.gear ?? look.shirt)
    mesh.material = new THREE.MeshStandardMaterial({ color, roughness: 0.5, emissive: look.glow ? color.clone().multiplyScalar(0.7) : 0x000000 })
    mesh.castShadow = true
    return 'kit'
  }
  if (n.startsWith('helmet_cage')) {
    // Steel bars, white-coated.
    mesh.material = new THREE.MeshStandardMaterial({ color: 0xe4e6ea, roughness: 0.3, metalness: 0.5 })
    mesh.castShadow = true
    return 'kit'
  }
  if (n.startsWith('helmet_')) {
    // A glossy moulded shell (and the throat guard hanging from it).
    const color = new THREE.Color(look.helmet ?? look.shirt)
    mesh.material = new THREE.MeshStandardMaterial({ color, roughness: 0.28, side: THREE.DoubleSide, emissive: look.glow ? color.clone().multiplyScalar(0.6) : 0x000000 })
    mesh.castShadow = true
    return 'kit'
  }
  if (n.startsWith('hair_')) {
    // Keepers wear a helmet.
    if (look.keeper) return 'drop'
    const wanted = n === HAIR_MESH[kind][look.hair] || n === KNOTS[look.hair]
    if (!wanted) return 'drop'
    // Grey strands (the knots too), coloured per player.
    const m = mat.clone()
    m.color.copy(hairColor).multiplyScalar(1 / HAIR_GREY)
    mesh.material = m
    mesh.castShadow = true
    return 'kit'
  }
  if (n.startsWith('beard_')) {
    const wanted = (n === 'beard_full' && (look.beard === 'beard' || look.beard === 'stubble')) || (n === 'beard_moustache' && look.beard === 'mustache')
    if (!wanted) return 'drop'
    mesh.material = new THREE.MeshStandardMaterial({
      color: hairColor,
      roughness: 0.9,
      vertexColors: true,
      transparent: true,
      opacity: look.beard === 'stubble' ? 0.38 : 0.92,
      depthWrite: false,
    })
    return 'detail'
  }
  if (/eyebrow/.test(n)) {
    const m = mat.clone()
    m.color.copy(hairColor).multiplyScalar(1 / HAIR_GREY)
    mesh.material = m
  }
  return 'detail'
}
