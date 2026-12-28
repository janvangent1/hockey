import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { GFX } from './gfx'
import { drawShirt, drawShorts, gantoiseKit, KNIT_TILE, knitTexture, PRINT_ALPHA, type KitDesign } from './kit'
import { EYE_COLORS, FACE_AXES, type BrowShape, type EyeColor, type Face, type HairStyle } from '../sim/looks'
import { aoNode, ensureAo, INSIDE, litColor, litEmissive } from './playerlight'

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
  /** The umpire: the same body in the polo shirt and long trousers, with a whistle on a lanyard
   * and an earpiece (`public/models/mh/umpire_<kind>.glb`; women's matches get the women's). Geometry only: it
   * wears the field player's materials (see `borrowMaterials`). */
  umpire?: { scene: THREE.Object3D; bodyName: string }
}

/** The look a realistic body is dressed in (a subset of body.ts's BodyLook). */
export interface RealLook {
  shirt: number
  stripe?: number
  trim?: number
  shorts: number
  socks: number
  numberTex: THREE.Texture
  /** The back of the shirt: the surname above the number (rig.ts backTexture, BACK_PRINT). */
  backTex?: THREE.Texture
  hair: HairStyle
  hairColor: number
  beard?: 'stubble' | 'mustache' | 'beard'
  /** How thick the beard or moustache is (1: the style's usual). */
  beardAmount?: number
  /** The face shape: weights of the model's face morphs (see looks.ts FACE_AXES). */
  face?: Face
  /** Eyebrow colour (default: the hair colour). */
  brows?: number
  /** The brows' shape (the women's model has two, see BROW_MESH; default thin). */
  browShape?: BrowShape
  /** The colour of the irises (default: the model's own red-brown map). */
  eyes?: EyeColor
  /** The colour of the left-hand glove, if the player wears one. */
  glove?: number
  keeper: boolean
  /** Keeper only: the colour of the pads (leg guards, kickers, gloves, blocker). */
  gear?: number
  /** Keeper only: the helmet's shell. */
  helmet?: number
  glow?: boolean
  /** Gantoise's own kit with the sponsors (not in fluo). */
  club?: 'gantoise'
}

/** How dark the lashes are drawn (their map is black, its alpha the lashes). */
const LASH_OPACITY = 0.5

/** The grey hair textures average 0.75 (sRGB) where there is hair: in linear light this. */
const HAIR_GREY = 0.522

/** How much the skin lights itself, as a fraction of its colour (warm: red scatters furthest). */
const SKIN_GLOW: [number, number, number] = [0.07, 0.035, 0.025]

/** Which hair mesh shows each style, per body; knots are added on top for buns. */
const HAIR_MESH: Record<'male' | 'female', Record<HairStyle, string>> = {
  male: { buzzed: 'hair_buzzed', parted: 'hair_parted', long: 'hair_parted', curly: 'hair_curly', ponytail: 'hair_long', bun: 'hair_parted', buns: 'hair_parted' },
  female: { ponytail: 'hair_ponytail', long: 'hair_long', bun: 'hair_bun', buns: 'hair_bun', buzzed: 'hair_bun', parted: 'hair_ponytail', curly: 'hair_ponytail' },
}
const KNOTS: Partial<Record<HairStyle, string>> = { bun: 'hair_bun_knot', buns: 'hair_buns_knots' }
/**
 * Which brow mesh shows each brow shape (tools/blender/make_player.py KINDS "eyebrows"). The women's
 * model has both; a model with one brow (the men's, an older build) shows it for every player.
 */
const BROW_MESH: Record<BrowShape, string> = { thin: 'eyebrow010', full: 'eyebrow008' }

/** Sizes on the kit maps (see kit.ts): where the number goes, as [u, v, width, height]. */
const BACK_NUMBER: [number, number, number, number] = [0.75, 0.49, 0.24, 0.24 * (0.7 / 0.55)]
const SHORTS_NUMBER: [number, number, number, number] = [0.82, 0.42, 0.1 * (512 / 0.6 / 1024), 0.1 * (1 / 0.38)]
/**
 * The back print with the name (rig.ts backTexture): its picture is the number's square, 1.5 times
 * as wide and with a band a quarter as high above it for the name. The number keeps its place and
 * size: the rect grows by the band on the side of the picture's top (its bottom edge stays put).
 */
const BACK_PRINT: [number, number, number, number] = (() => {
  const [cu, cv, w, h] = BACK_NUMBER
  const h2 = h * 1.25
  return [cu, cv + (h2 - h) / 2, w * 1.5, h2]
})()

/** The file name of a realistic model: `<kind>` for the adults, `<kind>_child` for the children. */
function modelFile(kind: 'male' | 'female', age: 'adult' | 'child'): string {
  return age === 'adult' ? kind : `${kind}_${age}`
}

/**
 * Load a realistic body (`public/models/mh/<kind>.glb`, a child's `<kind>_child.glb`) and Gantoise's
 * kit images. The children have no umpire of their own: the adults umpire their matches.
 */
export async function loadReal(
  kind: 'male' | 'female',
  onProgress?: (fraction: number) => void,
  age: 'adult' | 'child' = 'adult',
): Promise<{ scene: THREE.Object3D; bodyName: string; skin: THREE.Texture; skinBase: number; real: RealTemplate }> {
  const base = import.meta.env.BASE_URL
  const manager = new THREE.LoadingManager()
  manager.onProgress = (_url, loaded, total) => onProgress?.(total > 0 ? loaded / total : 0)
  const loader = new GLTFLoader(manager)
  const file = modelFile(kind, age)
  const [gltf, keeper, gantoise, umpire] = await Promise.all([
    loader.loadAsync(`${base}models/mh/${file}.glb`),
    loader.loadAsync(`${base}models/mh/keeper_${file}.glb`),
    gantoiseKit(base),
    // (An older build has no women's umpire: then the men's stands in.)
    age === 'adult' ? loader.loadAsync(`${base}models/mh/umpire_${kind}.glb`).catch(() => null) : null,
  ])
  const keeperBody = prepare(keeper.scene)
  const r = prepare(gltf.scene)
  if (!r.bodyName || !r.skin || !keeperBody.bodyName) throw new Error(`realistic ${kind} model has no body`)
  const real: RealTemplate = { gantoise, keeper: { scene: keeper.scene, bodyName: keeperBody.bodyName } }
  if (umpire) {
    const u = prepare(umpire.scene)
    borrowMaterials(umpire.scene, gltf.scene, true)
    real.umpire = { scene: umpire.scene, bodyName: u.bodyName || r.bodyName }
  }
  return { scene: gltf.scene, bodyName: r.bodyName, skin: r.skin, skinBase: r.skinBase, real }
}

/**
 * The low-poly version of a realistic body (`public/models/mh/<kind>_lod.glb` and its keeper),
 * made from the same build in Blender (tools/blender/make_lod.py): the same skeleton, mesh names
 * and UVs at about a quarter of the triangles. Its file holds geometry only: every mesh takes the
 * material of its namesake in the full model (`full`, `fullKeeper`), so the two look the same in
 * colour, kit and size and share their textures.
 */
export async function loadRealLod(
  kind: 'male' | 'female',
  full: THREE.Object3D,
  fullKeeper: THREE.Object3D,
  fullUmpire?: THREE.Object3D,
  age: 'adult' | 'child' = 'adult',
): Promise<{ scene: THREE.Object3D; keeper: THREE.Object3D; umpire?: THREE.Object3D }> {
  const base = import.meta.env.BASE_URL
  const loader = new GLTFLoader()
  const file = modelFile(kind, age)
  const [gltf, keeper, umpire] = await Promise.all([
    loader.loadAsync(`${base}models/mh/${file}_lod.glb`),
    loader.loadAsync(`${base}models/mh/keeper_${file}_lod.glb`),
    fullUmpire ? loader.loadAsync(`${base}models/mh/umpire_${kind}_lod.glb`) : null,
  ])
  for (const s of [gltf.scene, keeper.scene, umpire?.scene]) {
    if (!s) continue
    ensureAo(s)
    fitKit(s)
  }
  checkLod(gltf.scene, full, `${file}_lod.glb`)
  checkLod(keeper.scene, fullKeeper, `keeper_${file}_lod.glb`)
  borrowMaterials(gltf.scene, full)
  borrowMaterials(keeper.scene, fullKeeper)
  if (!umpire || !fullUmpire) return { scene: gltf.scene, keeper: keeper.scene }
  checkLod(umpire.scene, fullUmpire, `umpire_${kind}_lod.glb`)
  borrowMaterials(umpire.scene, fullUmpire)
  return { scene: gltf.scene, keeper: keeper.scene, umpire: umpire.scene }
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
/**
 * Give each mesh of `lod` (a low-poly model, or the geometry-only umpire) the material of its
 * namesake in `full`. With `keepOwn`, a mesh `full` lacks keeps its own material (the umpire's
 * whistle and earpiece); otherwise that is an error.
 */
function borrowMaterials(lod: THREE.Object3D, full: THREE.Object3D, keepOwn = false): void {
  const byName = new Map<string, THREE.Material | THREE.Material[]>()
  full.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (mesh.isMesh) byName.set(mesh.name, mesh.material)
  })
  lod.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    const m = byName.get(mesh.name)
    if (!m && keepOwn) return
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
  let grain = false
  scene.traverse((o) => {
    const hex = (o.userData as { skin_base?: string }).skin_base
    if (hex) skinBase = parseInt(hex.slice(1), 16)
    if ((o.userData as { hair_grain?: unknown }).hair_grain) grain = true
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    const m = mesh.material as THREE.MeshStandardMaterial
    if (/muscle/.test(mesh.name)) {
      bodyName = mesh.name
      skin = m.map
    }
    // MakeHuman exports every material as blended. Only hair, brows and lashes need their alpha.
    // The hair as a cut-off: blending sorts badly (the hair vanished behind the head). Brows and
    // lashes lie on the face, in front of everything they could sort against: blended, with
    // soft edges (cut off, the lashes stood out as hard black spikes, the brows as painted).
    const strands = /^hair_(?!.*knot)|eyebrow|eyelash/.test(mesh.name)
    const fine = /eyebrow|eyelash/.test(mesh.name)
    m.transparent = fine
    m.depthWrite = !fine
    m.alphaTest = fine ? 0.04 : strands ? 0.5 : 0
    // The hair's cut-off edge softened by the multisampling the picture already has (each of its
    // samples kept or not by the alpha): no hard, stepped outline where the cap stands off the
    // head, and no extra cost or sorting.
    // (Not the brows and lashes: with the coverage three turns every alpha over the cut-off into
    // a full one, so their soft, sparse strands became solid, hard-edged bands.)
    if (strands && !fine) m.alphaToCoverage = true
    if (/^hair_curly/.test(mesh.name) && m.map && !m.map.userData.softened) softenCurls(m.map)
    if (fine) {
      // The lashes' map is solid black: at 0.75 every eye had a heavy black fringe, as if made
      // up. Half: the dark rim of the lids that the portraits show.
      m.opacity = /eyelash/.test(mesh.name) ? LASH_OPACITY : 1
      mesh.renderOrder = 1
    }
    if (strands) m.side = THREE.DoubleSide
    m.roughness = Math.max(m.roughness, strands ? 0.7 : 0.6)
    m.metalness = 0
  })
  // Every mesh has the occlusion the materials read (playerlight.ts), 1 where the model has none.
  ensureAo(scene)
  fitKit(scene)
  // Single hairs in the skin map's alpha (tools/blender/faces.py hair_grain): the hair amounts are
  // set for it (`skinMaterial`).
  // (`skin` is set in the callback above, which TypeScript can't follow.)
  const map = skin as THREE.Texture | null
  if (map && grain) map.userData.hairGrain = true
  return { bodyName, skin, skinBase }
}

/** How bright the skirt's inside is, against its outside. */
const SKIRT_INSIDE = 0.4

/** How far below the top of the shorts the shirt follows them fully (m); above, it blends back. */
const HEM_FOLLOW = 0.06

/**
 * Over how far of the cloth under it each point of the shirt takes the weights (m): wide round the
 * waist (x), narrow up and down (y), and front to back (z) narrow enough to keep the front and
 * the back apart.
 */
const HEM_REACH = { x: 0.35, y: 0.05, z: 0.06 }

/** From how far below the shirt's hem the shorts take the same weights as the hem over them (m). */
const SHORTS_FOLLOW = 0.05

/** How far outside the cloth under it the shirt's lower part lies (m; it stood off 2.4-3.2 cm). */
const HEM_CLOSE = 0.012

/** How much further in the skirt's top lies where the shirt covers it (m; see shirtFollowsShorts). */
const SKIRT_UNDER_IN = 0.018

/** The shirt's shade on the shorts under its hem: how much darker, over how far down (m). */
const HEM_SHADE = 0.75
const HEM_SHADE_DEPTH = 0.04

/** The hem's own edge, this much darker over its lowest 2.5 cm. */
const HEM_EDGE_SHADE = 0.25

/** How far round each point of the skirt its share of the thighs is averaged (m). */
const SKIRT_BLUR = 0.05

/** Over this depth round the skirt's middle (m), front to back, it changes from its own weights to the seat's. */
const SKIRT_BACK = 0.06

/**
 * How much of the front and the sides of the skirt the thighs carry at its hem (rising from nothing at the
 * waist, see skirtFollowsSeat); its own weights give them 0.6 there.
 */
const SKIRT_FRONT_LEG = 0.97
/** From this share of the skirt's height down the thighs carry all of that (SKIRT_FRONT_LEG). */
const SKIRT_FULL_LEG = 0.55
/**
 * The shorts under a skirt move with it from this share of their height up (round the hips), over
 * SHORTS_SKIRT_BLEND (m); below it they stay on the thighs, covering them (see shortsFollowSkirt).
 */
const SHORTS_SKIRT_FROM = 0.35
/** The same at the outer side of the hips. */
const SHORTS_SKIRT_FROM_SIDE = 0.05
const SHORTS_SKIRT_BLEND = 0.05
/** And this much further in towards the body's axis there (m). */
const SHORTS_SKIRT_IN = 0.025

/**
 * The kit's layers moving together when the hips bend deep (a player's crouch): the skirt's back
 * with the seat of the shorts under it, then the shirt's lower part with what it hangs over. Once
 * per loaded model (full or low-poly; the geometry is shared by every player dressed from it).
 */
function fitKit(root: THREE.Object3D): void {
  const meshes: THREE.SkinnedMesh[] = []
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh
    if (mesh.isSkinnedMesh && /^kit_(shirt|skirt)/.test(mesh.name)) meshes.push(mesh)
  })
  for (const m of meshes) if (m.name.startsWith('kit_skirt')) skirtFollowsSeat(m)
  for (const m of meshes) if (m.name.startsWith('kit_shirt')) shirtFollowsShorts(m)
}

/** The vertices of the meshes in `under`, in the space of `mesh`, with their skin. */
function clothUnder(mesh: THREE.SkinnedMesh, under: RegExp): { at: number[]; bones: number[]; weights: number[]; top: number } | null {
  const meshes = (mesh.parent?.children ?? []).filter((c): c is THREE.SkinnedMesh => (c as THREE.SkinnedMesh).isSkinnedMesh && under.test(c.name))
  if (!meshes.length) return null
  const into = new THREE.Matrix4()
  const v = new THREE.Vector3()
  const at: number[] = []
  const bones: number[] = []
  const weights: number[] = []
  let top = -Infinity
  mesh.updateMatrix()
  for (const u of meshes) {
    u.updateMatrix()
    into.copy(mesh.matrix).invert().multiply(u.matrix)
    const a = u.geometry.attributes
    for (let i = 0; i < a.position.count; i++) {
      v.fromBufferAttribute(a.position, i).applyMatrix4(into)
      at.push(v.x, v.y, v.z)
      for (let k = 0; k < 4; k++) {
        bones.push(a.skinIndex.getComponent(i, k))
        weights.push(a.skinWeight.getComponent(i, k))
      }
      top = Math.max(top, v.y)
    }
  }
  return { at, bones, weights, top }
}

/** Around how many directions the hem's height is measured. */
const HEM_BINS = 36

/**
 * The height of the shirt's hem (its lowest point) in each direction round the axis (cx, cz),
 * looked up between them for a point (x, z). Bind pose; `hem` is the lowest of all.
 */
function hemProfile(pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, cx: number, cz: number, hem: number): (x: number, z: number) => number {
  const bin = (x: number, z: number) => ((Math.atan2(x - cx, z - cz) / (Math.PI * 2) + 1) % 1) * HEM_BINS
  let low = new Array<number>(HEM_BINS).fill(Infinity)
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i)
    // (Only round the lower body: not the sleeves' ends.)
    if (y > hem + 0.15) continue
    const b = Math.floor(bin(pos.getX(i), pos.getZ(i))) % HEM_BINS
    low[b] = Math.min(low[b], y)
  }
  // Fill directions without a vertex from their neighbours, then smooth once.
  for (let round = 0; round < HEM_BINS && low.some((v) => v === Infinity); round++) {
    low = low.map((v, b) => (v !== Infinity ? v : Math.min(low[(b + HEM_BINS - 1) % HEM_BINS], low[(b + 1) % HEM_BINS])))
  }
  low = low.map((v, b) => (low[(b + HEM_BINS - 1) % HEM_BINS] + 2 * v + low[(b + 1) % HEM_BINS]) / 4)
  return (x, z) => {
    const f = bin(x, z) - 0.5
    const b0 = Math.floor(f)
    const k = f - b0
    return low[(b0 + HEM_BINS) % HEM_BINS] * (1 - k) + low[(b0 + 1) % HEM_BINS] * k
  }
}

/** The triangles of the meshes in `under` as they stand in bind pose, in the space of `mesh`, to cast rays at. */
function clothSurface(mesh: THREE.SkinnedMesh, under: RegExp): THREE.Mesh {
  const into = new THREE.Matrix4()
  const parts: THREE.BufferGeometry[] = []
  mesh.updateMatrix()
  for (const c of mesh.parent?.children ?? []) {
    const u = c as THREE.SkinnedMesh
    if (!u.isSkinnedMesh || !under.test(u.name)) continue
    u.updateMatrix()
    into.copy(mesh.matrix).invert().multiply(u.matrix)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', u.geometry.attributes.position.clone().applyMatrix4(into))
    if (u.geometry.index) g.setIndex(u.geometry.index.clone())
    parts.push(g.index ? g.toNonIndexed() : g)
  }
  const count = parts.reduce((sum, p) => sum + p.attributes.position.count, 0)
  const at = new Float32Array(count * 3)
  let o = 0
  for (const p of parts) {
    at.set(p.attributes.position.array as Float32Array, o)
    o += p.attributes.position.count * 3
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(at, 3))
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  m.updateMatrixWorld(true)
  return m
}

/**
 * The four points of `at` (x, y, z after each other) nearest to (x, y, z): their indices into
 * `near`, and into `share` how much each counts (by inverse distance, summing to 1).
 */
function nearest4(at: number[], x: number, y: number, z: number, near: number[], share: number[]): void {
  share.fill(Infinity)
  for (let j = 0; j < at.length / 3; j++) {
    const d = (at[j * 3] - x) ** 2 + (at[j * 3 + 1] - y) ** 2 + (at[j * 3 + 2] - z) ** 2
    if (d >= share[3]) continue
    let k = 3
    while (k > 0 && share[k - 1] > d) {
      share[k] = share[k - 1]
      near[k] = near[k - 1]
      k--
    }
    share[k] = d
    near[k] = j
  }
  let sum = 0
  for (let k = 0; k < 4; k++) {
    share[k] = 1 / (Math.sqrt(share[k]) + 1e-4)
    sum += share[k]
  }
  for (let k = 0; k < 4; k++) share[k] /= sum
}

/**
 * The points of `at` within `radius` of (x, y, z), each counting less further off (summing to 1):
 * pushed onto `near` and `share` (cleared first). With none that close, the nearest four. `rx` and
 * `ry` stretch the reach along x and y (an ellipsoid; `radius` is then the reach along z).
 */
function around(at: number[], x: number, y: number, z: number, radius: number, near: number[], share: number[], rx = radius, ry = radius): void {
  near.length = 0
  share.length = 0
  let sum = 0
  for (let j = 0; j < at.length / 3; j++) {
    const d = Math.sqrt(((at[j * 3] - x) * radius / rx) ** 2 + ((at[j * 3 + 1] - y) * radius / ry) ** 2 + (at[j * 3 + 2] - z) ** 2)
    if (d >= radius) continue
    const w = (1 - d / radius) ** 2
    near.push(j)
    share.push(w)
    sum += w
  }
  if (!near.length) {
    near.push(0, 0, 0, 0)
    share.push(0, 0, 0, 0)
    nearest4(at, x, y, z, near, share)
    return
  }
  for (let k = 0; k < share.length; k++) share[k] /= sum
}

/**
 * The women's skirt hangs from the pelvis, the thighs taking over a little towards its hem
 * (tools/blender/make_player.py, add_skirt). The pelvis tips far forward in a crouch, and the back
 * of the skirt with it: it kinked out stiffly behind the hips instead of lying over the seat. The
 * seat of the shorts under it moves mostly with the thighs (the skin's weights). So the back of
 * the skirt takes as much thigh as the seat has under it (when that is more than its own), over
 * SKIRT_BACK round its middle. The front lies over the thighs, which carry more of it towards
 * the hem (SKIRT_FRONT_LEG; taking the shorts' weights there tore it between the legs). The thighs
 * share it smoothly from side to side, as before.
 */
function skirtFollowsSeat(skirt: THREE.SkinnedMesh): void {
  const g = skirt.geometry
  if (g.userData.followsSeat) return
  const under = clothUnder(skirt, /^kit_shorts/)
  const names = skirt.skeleton?.bones.map((b) => b.name) ?? []
  const pelvis = names.indexOf('pelvis')
  const left = names.indexOf('thigh_l')
  const right = names.indexOf('thigh_r')
  if (!under || pelvis < 0 || left < 0 || right < 0) return
  const thigh = (bone: number) => bone === left || bone === right
  const pos = g.attributes.position
  const skinIndex = g.attributes.skinIndex
  const skinWeight = g.attributes.skinWeight
  let cx = 0
  let cz = 0
  let top = -Infinity
  let bottom = Infinity
  for (let i = 0; i < pos.count; i++) {
    cx += pos.getX(i) / pos.count
    cz += pos.getZ(i) / pos.count
    top = Math.max(top, pos.getY(i))
    bottom = Math.min(bottom, pos.getY(i))
  }
  const near = [0, 0, 0, 0]
  const share = [0, 0, 0, 0]
  const legs: number[] = []
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i)
    let own = 0
    for (let k = 0; k < 4; k++) if (thigh(skinIndex.getComponent(i, k))) own += skinWeight.getComponent(i, k)
    // (The model faces +z: the back is towards -z.)
    const back = THREE.MathUtils.clamp((cz - z) / SKIRT_BACK + 0.5, 0, 1)
    let seat = 0
    if (back > 0) {
      nearest4(under.at, pos.getX(i), pos.getY(i), z, near, share)
      for (let k = 0; k < 4; k++) for (let c = 0; c < 4; c++) if (thigh(under.bones[near[k] * 4 + c])) seat += under.weights[near[k] * 4 + c] * share[k]
    }
    // The front and the sides lie over the thighs: in a crouch they come up and forward, and with
    // the pelvis carrying most of it the thighs and the shorts on them came through it in ragged
    // white bits. By the angle round the body: all of it from the sides forward, none at the back.
    const cos = (z - cz) / Math.max(1e-6, Math.hypot(pos.getX(i) - cx, z - cz))
    const front = THREE.MathUtils.clamp((cos + 0.5) / 0.5, 0, 1)
    const down = THREE.MathUtils.clamp((top - pos.getY(i)) / (top - bottom), 0, 1)
    // (Fully from about halfway down, where the shorts' legs are, which the thighs carry whole.)
    const over = front * SKIRT_FRONT_LEG * THREE.MathUtils.smoothstep(down, 0, SKIRT_FULL_LEG)
    legs.push(Math.min(1, Math.max(over, own + Math.max(0, seat - own) * back)))
  }
  // Averaged over SKIRT_BLUR round each point: the seat's weights change sharply at the cleft,
  // and the skirt over it followed it in a dent.
  const blurred = legs.map((_, i) => {
    let sum = 0
    let n = 0
    for (let j = 0; j < pos.count; j++) {
      const d = (pos.getX(j) - pos.getX(i)) ** 2 + (pos.getY(j) - pos.getY(i)) ** 2 + (pos.getZ(j) - pos.getZ(i)) ** 2
      if (d > SKIRT_BLUR * SKIRT_BLUR) continue
      sum += legs[j]
      n++
    }
    return sum / n
  })
  for (let i = 0; i < pos.count; i++) {
    const leg = blurred[i]
    const side = THREE.MathUtils.clamp((pos.getX(i) - cx) / 0.15, -1, 1)
    skinIndex.setXYZW(i, pelvis, left, right, 0)
    skinWeight.setXYZW(i, 1 - leg, leg * (0.5 + 0.5 * side), leg * (0.5 - 0.5 * side), 0)
  }
  skinIndex.needsUpdate = true
  skinWeight.needsUpdate = true
  g.userData.followsSeat = true
  shortsFollowSkirt(skirt, under.at)
}

/**
 * Under the skirt the shorts move with it: their top took the shirt's hem's weights
 * (shirtFollowsShorts) and their seat and legs the thighs', the skirt over them mostly the pelvis's,
 * and in a crouch the shorts came out through the skirt at the hip in grey bits. Each point of the
 * shorts round the hips takes the weights of the skirt nearest to it; their legs stay on the thighs
 * (SHORTS_SKIRT_FROM), or the thighs came through the skirt bare. `at`: the shorts' points in the
 * skirt's space (clothUnder).
 */
function shortsFollowSkirt(skirt: THREE.SkinnedMesh, at: number[]): void {
  const shorts = (skirt.parent?.children ?? []).find((c): c is THREE.SkinnedMesh => (c as THREE.SkinnedMesh).isSkinnedMesh && c.name.startsWith('kit_shorts'))
  if (!shorts || shorts.geometry.userData.followsSkirt) return
  // (Bone numbers are passed over as they are: both must be skinned to the same bones.)
  const bones = (m: THREE.SkinnedMesh) => m.skeleton?.bones.map((b) => b.name).join() ?? ''
  if (bones(shorts) !== bones(skirt)) return
  const sg = skirt.geometry.attributes
  const sat: number[] = []
  for (let i = 0; i < sg.position.count; i++) sat.push(sg.position.getX(i), sg.position.getY(i), sg.position.getZ(i))
  const a = shorts.geometry.attributes
  let bottom = Infinity
  let top = -Infinity
  for (let i = 0; i < a.position.count; i++) {
    bottom = Math.min(bottom, at[i * 3 + 1])
    top = Math.max(top, at[i * 3 + 1])
  }
  const from = bottom + (top - bottom) * SHORTS_SKIRT_FROM
  // The body's axis (the skirt's middle) and the scale from the skirt's space to the shorts' own.
  let cx = 0
  let cz = 0
  for (let i = 0; i < sg.position.count; i++) {
    cx += sg.position.getX(i) / sg.position.count
    cz += sg.position.getZ(i) / sg.position.count
  }
  shorts.updateMatrix()
  skirt.updateMatrix()
  const back = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().copy(shorts.matrix).invert().multiply(skirt.matrix))
  const d = new THREE.Vector3()
  const near = [0, 0, 0, 0]
  const share = [0, 0, 0, 0]
  const mix = new Map<number, number>()
  for (let i = 0; i < a.position.count; i++) {
    const x = at[i * 3]
    const y = at[i * 3 + 1]
    const z = at[i * 3 + 2]
    // At the outer side of the hips nearly the whole of the shorts goes with the skirt (SHORTS_SKIRT_FROM_SIDE):
    // there the skirt carries the thigh anyway (skirtFollowsSeat), and a child's deep crouch still
    // brought the shorts' leg out through it in grey bits.
    const side = THREE.MathUtils.smoothstep(Math.abs(x - cx) / Math.max(1e-6, Math.hypot(x - cx, z - cz)), 0.6, 0.9)
    const fromHere = from - (top - bottom) * (SHORTS_SKIRT_FROM - SHORTS_SKIRT_FROM_SIDE) * side
    const own = 1 - THREE.MathUtils.smoothstep(y, fromHere, fromHere + SHORTS_SKIRT_BLEND)
    nearest4(sat, x, y, z, near, share)
    mix.clear()
    for (let c = 0; c < 4; c++) {
      const w = a.skinWeight.getComponent(i, c) * own
      if (w > 0) mix.set(a.skinIndex.getComponent(i, c), (mix.get(a.skinIndex.getComponent(i, c)) ?? 0) + w)
    }
    for (let k = 0; k < 4; k++) {
      for (let c = 0; c < 4; c++) {
        const w = sg.skinWeight.getComponent(near[k], c) * share[k] * (1 - own)
        if (w > 0) mix.set(sg.skinIndex.getComponent(near[k], c), (mix.get(sg.skinIndex.getComponent(near[k], c)) ?? 0) + w)
      }
    }
    const best = [...mix.entries()].sort((p, q) => q[1] - p[1]).slice(0, 4)
    const total = best.reduce((t, e) => t + e[1], 0) || 1
    for (let c = 0; c < 4; c++) {
      a.skinIndex.setComponent(i, c, best[c]?.[0] ?? 0)
      a.skinWeight.setComponent(i, c, (best[c]?.[1] ?? 0) / total)
    }
    // And a little further in, level towards the body's axis: halfway between the pelvis and a
    // thigh bent far the skin pulls in (the two bones' movements averaged), the skirt over the
    // shorts more than the shorts, and they came through it at the hip.
    const r = Math.hypot(x - cx, z - cz)
    if (r > 0.05) {
      const k = 1 - (SHORTS_SKIRT_IN * (1 - own)) / r
      // (Back into the shorts' own space: `at` is in the skirt's.)
      d.set((x - cx) * (k - 1), 0, (z - cz) * (k - 1)).applyMatrix3(back)
      a.position.setXYZ(i, a.position.getX(i) + d.x, a.position.getY(i) + d.y, a.position.getZ(i) + d.z)
    }
  }
  a.position.needsUpdate = true
  shorts.geometry.computeBoundingSphere()
  a.skinIndex.needsUpdate = true
  a.skinWeight.needsUpdate = true
  shorts.geometry.userData.followsSkirt = true
}

/**
 * The shirt's lower part hangs over the shorts (or the skirt), a few centimetres outside them
 * (tools/blender/make_player.py, clear_hem). But it took its skin weights from the skin under it,
 * blurred (hem_weights), and the shorts theirs unblurred: when the hips bent deep the shorts moved
 * further back and down than the shirt over them and poked through its lower edge in ragged bits
 * over the backside. So there each shirt vertex takes the weights of the cloth under it, fully
 * from HEM_FOLLOW below the shorts' top down and blending back to its own above. They are averaged
 * over HEM_REACH, widely round the waist: with the seat's own weights (the cleft with the pelvis,
 * the cheeks with the thighs) the hem's middle stuck out behind in a point and its sides were
 * pulled down, a ragged edge against the white shorts. The top of the shorts under the hem takes
 * the same averaged weights (blending back to its own over SHORTS_FOLLOW below the hem), so the
 * two layers move together there and the gap between them stays. That lets the shirt's lower part
 * lie closer over them (HEM_CLOSE; standing off it made a bump over the backside when bent). And
 * the cloth under the hem is in its shade (HEM_SHADE, in the occlusion the materials read): the
 * shirt's white stripes against white shorts had no edge, and its blue ones looked like loose tabs.
 */
function shirtFollowsShorts(shirt: THREE.SkinnedMesh): void {
  const g = shirt.geometry
  if (g.userData.followsShorts) return
  const under = clothUnder(shirt, /^kit_(shorts|skirt)/)
  if (!under) return
  const near: number[] = []
  const share: number[] = []
  const mix = new Map<number, number>()
  /** Vertex i of `geo` takes the cloth's averaged weights by t (keeping its own by 1 - t). */
  const follow = (geo: THREE.BufferGeometry, i: number, t: number) => {
    const pos = geo.attributes.position
    const skinIndex = geo.attributes.skinIndex
    const skinWeight = geo.attributes.skinWeight
    around(under.at, pos.getX(i), pos.getY(i), pos.getZ(i), HEM_REACH.z, near, share, HEM_REACH.x, HEM_REACH.y)
    mix.clear()
    const add = (bone: number, w: number) => {
      if (w > 0) mix.set(bone, (mix.get(bone) ?? 0) + w)
    }
    for (let c = 0; c < 4; c++) add(skinIndex.getComponent(i, c), skinWeight.getComponent(i, c) * (1 - t))
    for (let k = 0; k < near.length; k++) for (let c = 0; c < 4; c++) add(under.bones[near[k] * 4 + c], under.weights[near[k] * 4 + c] * share[k] * t)
    // The four strongest bones, normalised.
    const best = [...mix].sort((p, q) => q[1] - p[1]).slice(0, 4)
    const total = best.reduce((sum, e) => sum + e[1], 0)
    for (let c = 0; c < 4; c++) {
      skinIndex.setComponent(i, c, best[c]?.[0] ?? 0)
      skinWeight.setComponent(i, c, best[c] ? best[c][1] / total : 0)
    }
    skinIndex.needsUpdate = true
    skinWeight.needsUpdate = true
  }
  const pos = g.attributes.position
  const ao = g.attributes._ao
  let hem = Infinity
  for (let i = 0; i < pos.count; i++) hem = Math.min(hem, pos.getY(i))
  // The body's axis at the waist, to measure the cloth from.
  let cx = 0
  let cz = 0
  let n = 0
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) > hem + 0.1) continue
    cx += pos.getX(i)
    cz += pos.getZ(i)
    n++
  }
  cx /= n
  cz /= n
  // The hem's height all round, as it need not be level: with the shade under it measured from its
  // lowest point, a hem that rides up somewhere has a grey patch below it there.
  const hemAt = hemProfile(pos, cx, cz, hem)
  const cloth = clothSurface(shirt, /^kit_(shorts|skirt)/)
  const ray = new THREE.Raycaster()
  const from = new THREE.Vector3()
  const dir = new THREE.Vector3()
  const hits: THREE.Intersection[] = []
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const t = THREE.MathUtils.clamp((under.top - y) / HEM_FOLLOW, 0, 1)
    if (t <= 0) continue
    follow(g, i, t)
    // In to HEM_CLOSE outside the cloth under it, so it lies over the seat instead of standing off
    // it. Measured level, out from the body's axis through the point: pulled towards the nearest
    // point of the cloth instead, the hem was pushed out and down onto the women's skirt where it
    // flares (a box round the hips), and pulled into the coarse rows' corners (flat panels).
    const r = Math.hypot(x - cx, z - cz)
    if (r < 1e-3) continue
    from.set(cx, y, cz)
    dir.set((x - cx) / r, 0, (z - cz) / r)
    ray.set(from, dir)
    ray.far = r + 0.02
    hits.length = 0
    ray.intersectObject(cloth, false, hits)
    if (!hits.length) continue
    // The outermost layer there (the skirt over the shorts).
    const out = hits[hits.length - 1].distance + HEM_CLOSE
    if (r > out) {
      const k = 1 - ((r - out) / r) * t
      pos.setXYZ(i, cx + (x - cx) * k, y, cz + (z - cz) * k)
    }
    // The hem's turned edge, a little darker.
    if (ao) ao.setX(i, ao.getX(i) * (1 - HEM_EDGE_SHADE * (1 - THREE.MathUtils.smoothstep(y, hemAt(x, z), hemAt(x, z) + 0.025))))
  }
  cloth.geometry.dispose()
  ;(cloth.material as THREE.Material).dispose()
  pos.needsUpdate = true
  if (ao) ao.needsUpdate = true
  g.computeBoundingSphere()
  g.userData.followsShorts = true
  for (const c of shirt.parent?.children ?? []) {
    // The shorts, and the skirt over them (which keeps its own weights, see skirtFollowsSeat).
    const shorts = c as THREE.SkinnedMesh
    if (!shorts.isSkinnedMesh || !/^kit_(shorts|skirt)/.test(shorts.name) || shorts.geometry.userData.followsShirt) continue
    const skirt = shorts.name.startsWith('kit_skirt')
    const sp = shorts.geometry.attributes.position
    const sao = shorts.geometry.attributes._ao
    // The skirt's own axis, for SKIRT_UNDER_IN.
    let ax = 0
    let az = 0
    for (let i = 0; i < sp.count; i++) {
      ax += sp.getX(i) / sp.count
      az += sp.getZ(i) / sp.count
    }
    for (let i = 0; i < sp.count; i++) {
      const y = sp.getY(i)
      const h = hemAt(sp.getX(i), sp.getZ(i))
      const t = THREE.MathUtils.clamp((y - (h - SHORTS_FOLLOW)) / SHORTS_FOLLOW, 0, 1)
      if (t > 0 && !skirt && !shorts.geometry.userData.followsSkirt) follow(shorts.geometry, i, t)
      if (skirt) {
        // The skirt's top under the shirt keeps its own weights (it follows the seat), so in a
        // crouch it moved a little apart from the shirt over it and its dark inside showed through
        // the shirt above the hem in notches. Under the shirt (never seen) it lies further in.
        const x = sp.getX(i)
        const z = sp.getZ(i)
        const r = Math.hypot(x - ax, z - az)
        const k = SKIRT_UNDER_IN * THREE.MathUtils.smoothstep(y, h - 0.01, h + 0.02)
        if (r > 0.05 && k > 0) sp.setXYZ(i, ax + (x - ax) * (1 - k / r), y, az + (z - az) * (1 - k / r))
      }
      // In the shirt's shade just under its hem (and above it, seen when the hem rides up).
      if (sao) sao.setX(i, sao.getX(i) * (1 - HEM_SHADE * THREE.MathUtils.smoothstep(y, h - HEM_SHADE_DEPTH, h)))
    }
    if (sao) sao.needsUpdate = true
    if (skirt) {
      sp.needsUpdate = true
      shorts.geometry.computeBoundingSphere()
    }
    shorts.geometry.userData.followsShirt = true
  }
}

/**
 * The curly hair's picture (MakeHuman's afro01) has dark blotches a few centimetres wide over its
 * cap and white curls on near-black between them: coloured light, it read as a woven cap. Once,
 * at load: the blotches are divided out (each pixel against the average round it) and the curls'
 * contrast is about halved, keeping the average the game colours by (HAIR_GREY) and the alpha.
 */
function softenCurls(tex: THREE.Texture): void {
  const img = tex.image as CanvasImageSource & { width: number; height: number }
  const w = img.width
  const h = img.height
  if (!w || !h) return
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d', { willReadFrequently: true })
  if (!g) return
  g.drawImage(img, 0, 0)
  const data = g.getImageData(0, 0, w, h)
  const px = data.data
  const n = w * h
  // Grey in linear light (the average the light sees stays) and weight (only the hair, alpha over
  // a half, counts for the averages).
  const lum = new Float32Array(n)
  const wt = new Float32Array(n)
  let sum = 0
  let count = 0
  for (let i = 0; i < n; i++) {
    lum[i] = Math.pow((px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / (3 * 255), 2.2)
    wt[i] = px[i * 4 + 3] > 127 ? 1 : 0
    sum += lum[i] * wt[i]
    count += wt[i]
  }
  if (!count) return
  const mean = sum / count
  // The local average: a box blur of the hair only (weighted), radius about 3 % of the picture.
  const r = Math.max(2, Math.round(w * 0.03))
  const blur = (src: Float32Array, horizontal: boolean): Float32Array => {
    const out = new Float32Array(n)
    const len = horizontal ? w : h
    const lines = horizontal ? h : w
    for (let line = 0; line < lines; line++) {
      let acc = 0
      const at = (k: number) => (horizontal ? line * w + k : k * w + line)
      for (let k = -r; k <= r; k++) if (k >= 0 && k < len) acc += src[at(k)]
      for (let k = 0; k < len; k++) {
        out[at(k)] = acc
        const add = k + r + 1
        const drop = k - r
        if (add < len) acc += src[at(add)]
        if (drop >= 0) acc -= src[at(drop)]
      }
    }
    return out
  }
  const weighted = new Float32Array(n)
  for (let i = 0; i < n; i++) weighted[i] = lum[i] * wt[i]
  const localSum = blur(blur(weighted, true), false)
  const localCount = blur(blur(wt, true), false)
  for (let i = 0; i < n; i++) {
    const local = localCount[i] > 0.5 ? localSum[i] / localCount[i] : mean
    const flat = Math.min(1.6, (lum[i] / Math.max(0.01, local)) * mean)
    const v = Math.min(1, Math.max(0, mean + (flat - mean) * 0.55))
    // Back to sRGB, as a factor on the pixel (its slight tint stays).
    const k = lum[i] > 1e-4 ? Math.pow(v / lum[i], 1 / 2.2) : 0
    for (let ch = 0; ch < 3; ch++) px[i * 4 + ch] = k ? Math.min(255, Math.round(px[i * 4 + ch] * k)) : Math.round(Math.pow(v, 1 / 2.2) * 255)
  }
  g.putImageData(data, 0, 0)
  tex.image = c
  tex.userData.softened = true
  tex.needsUpdate = true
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

/**
 * The fabric's knit (kit.ts knitTexture), brightening and darkening the kit's colour by up to
 * `strength`: per metre of the shirt map (1 m round the chest, 0.79 m up) and of the shorts map
 * (1.2 m round both legs, 0.38 m up). Seen up close only; farther off the texture's smaller
 * versions average it out.
 */
const KNIT = {
  shirt: { repeat: [1 / KNIT_TILE, 0.786 / KNIT_TILE], strength: 0.24 },
  shorts: { repeat: [1.2 / KNIT_TILE, 0.38 / KNIT_TILE], strength: 0.12 },
} as const
/** The prints on the kit: a little more matte than the fabric. */
const PRINT_ROUGHNESS = 0.9
const KIT_ROUGHNESS = 0.78

let knitTex: THREE.Texture | null = null
function knitMap(): THREE.Texture {
  if (!knitTex) {
    knitTex = new THREE.CanvasTexture(knitTexture())
    knitTex.wrapS = knitTex.wrapT = THREE.RepeatWrapping
    knitTex.anisotropy = 4
  }
  return knitTex
}

/** A kit material: its map with the player's number on top in `rect` (kit UV space, v up). */
function numberedMaterial(map: THREE.Texture, numberTex: THREE.Texture, rect: [number, number, number, number], glow: boolean, knit: keyof typeof KNIT): THREE.Material {
  const m = numberedMaterialOf(map, numberTex, rect, glow, KNIT[knit])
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

function numberedMaterialOf(
  map: THREE.Texture,
  numberTex: THREE.Texture,
  rect: [number, number, number, number],
  glow: boolean,
  knit: (typeof KNIT)[keyof typeof KNIT],
): THREE.Material {
  const [cu, cv, w, h] = rect
  const [ku, kv] = knit.repeat
  // Where the map is printed on (its alpha, kit.ts PRINT_ALPHA) or the number is: 0..1.
  const printScale = 1 / (1 - PRINT_ALPHA)
  if (GFX.webgpu && GFX.gpu && GFX.tsl) {
    const m = new GFX.gpu.MeshStandardNodeMaterial({ roughness: KIT_ROUGHNESS, metalness: 0, side: THREE.DoubleSide })
    // The player's own pictures are read from the material (see `kitNodes`).
    Object.assign(m, { kitMap: map, numberMap: numberTex })
    const nodes = kitNodes(rect, glow, knit)
    m.colorNode = nodes.color
    m.roughnessNode = nodes.roughness
    m.emissiveNode = nodes.emissive
    m.aoNode = aoNode()
    return m
  }
  const m = new THREE.MeshStandardMaterial({ map, roughness: KIT_ROUGHNESS, metalness: 0, side: THREE.DoubleSide })
  if (glow) {
    m.emissiveMap = map
    m.emissive.setRGB(0.85, 0.85, 0.85)
  }
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uNumber = { value: numberTex }
    shader.uniforms.uRect = { value: new THREE.Vector4(cu, cv, w, h) }
    shader.uniforms.uKnit = { value: knitMap() }
    shader.uniforms.uKnitK = { value: new THREE.Vector3(ku, kv, knit.strength) }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uNumber;\nuniform vec4 uRect;\nuniform sampler2D uKnit;\nuniform vec3 uKnitK;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float kitPrint = clamp((1.0 - diffuseColor.a) * ${printScale.toFixed(3)}, 0.0, 1.0);
        diffuseColor.a = 1.0;
        {
          vec2 nuv = (vec2(vMapUv.x, 1.0 - vMapUv.y) - uRect.xy) / uRect.zw + 0.5;
          if (nuv.x > 0.0 && nuv.x < 1.0 && nuv.y > 0.0 && nuv.y < 1.0) {
            vec4 d = texture2D(uNumber, nuv);
            // A crisp edge, as a printed number's (see the WebGPU version).
            float e = fwidth(d.a) + 0.04;
            d.a = smoothstep(0.5 - e, 0.5 + e, d.a);
            diffuseColor.rgb = mix(diffuseColor.rgb, d.rgb, d.a);
            kitPrint = max(kitPrint, d.a);
          }
          float weave = texture2D(uKnit, vMapUv * uKnitK.xy).r;
          diffuseColor.rgb *= 1.0 + (weave - 0.5) * 2.0 * uKnitK.z * (1.0 - kitPrint);
        }`,
      )
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n  roughnessFactor *= mix(1.0, ${(PRINT_ROUGHNESS / KIT_ROUGHNESS).toFixed(3)}, kitPrint);`)
  }
  m.customProgramCacheKey = () => 'real-kit-v2'
  return m
}

/*
 * WebGPU three.js keys a material's program on its node graph, and every node counts by its own
 * identity: a graph built per player made every new player build their programs again (about 260
 * builds for a new line-up, a freeze of 1 to 3 seconds as the teams walked out). So the kit and
 * the skin are one shared graph per variant, and what differs per player (the kit picture, the
 * number, the skin tone, the hair) is read from the material being drawn, as three's own
 * materials do with their map. Same picture, same cost per pixel.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Nodes = { color: any; roughness: any; emissive: any }
/**
 * A value of the drawn mesh's material. Through the mesh (`material.<name>` of the object drawn),
 * not materialReference: in the shadow pass the material drawn is three's shadow material, which
 * has none of these, while the mesh is still the player's.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const matRef = (name: string, type: string): any => (GFX.tsl as any).reference(`material.${name}`, type, null)
const kitGraphs = new Map<string, Nodes>()
function kitNodes(rect: [number, number, number, number], glow: boolean, knit: (typeof KNIT)[keyof typeof KNIT]): Nodes {
  const key = `${rect.join()}|${glow}|${knit.repeat.join()}|${knit.strength}`
  let nodes = kitGraphs.get(key)
  if (nodes) return nodes
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const T = GFX.tsl as any
  const [cu, cv, w, h] = rect
  const [ku, kv] = knit.repeat
  const printScale = 1 / (1 - PRINT_ALPHA)
  const uv = T.uv()
  const tex = matRef('kitMap', 'texture')
  const base = tex.rgb
  const nuv = T.vec2(uv.x.sub(cu).div(w).add(0.5), T.float(1).sub(uv.y).sub(cv).div(h).add(0.5))
  const digit = matRef('numberMap', 'texture').context({ getUV: () => nuv })
  const inside = T.step(0, nuv.x).mul(T.step(nuv.x, 1)).mul(T.step(0, nuv.y)).mul(T.step(nuv.y, 1))
  // The number is a small picture (128 px): its edge is made crisp again, as a printed number's,
  // where it covers a few pixels; farther off it stays soft (no shimmer).
  const edge = T.fwidth(digit.a).add(0.04)
  const onDigit = T.smoothstep(T.float(0.5).sub(edge), T.float(0.5).add(edge), digit.a).mul(inside)
  const printed = T.max(T.float(1).sub(tex.a).mul(printScale).clamp(0, 1), onDigit)
  const weave = T.texture(knitMap(), uv.mul(T.vec2(ku, kv))).r.sub(0.5).mul(2 * knit.strength).mul(T.float(1).sub(printed)).add(1)
  // Times the material's colour and roughness, which the rain changes (wetness.ts).
  const color = T.mix(base, digit.rgb, onDigit).mul(weave).mul(T.materialColor)
  nodes = {
    color: litColor(color),
    roughness: T.materialRoughness.mul(T.mix(T.float(1), T.float(PRINT_ROUGHNESS / KIT_ROUGHNESS), printed)),
    // The rim light (playerlight.ts) on top of the fluo glow.
    emissive: litEmissive(glow ? color.mul(0.85) : null),
  }
  kitGraphs.set(key, nodes)
  return nodes
}

/** A texel's share of hair from the skin map's alpha (1 without grain), TSL. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function hairGrainNode(alpha: any): any {
  return alpha.sub(0.55).div(0.45).clamp(0, 1)
}

/** The skin's shared graph (see above): the player's map, tone, glow and hair from the material. */
let skinGraph: Nodes | null = null
function skinNodes(): Nodes {
  if (skinGraph) return skinGraph
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const T = GFX.tsl as any
  const map = matRef('skinMap', 'texture')
  const tex = map.rgb
  // The hair's cover, times the texel's share of hair (the map's alpha; see BEARDS_GRAIN).
  const h = T.clamp(T.dot(T.attribute('_hair', 'vec3'), matRef('hairAmount', 'vec3')).mul(hairGrainNode(map.a)), 0, 1)
  // (Times the material's colour, white, which the rain darkens: wetness.ts.)
  const color = T.mix(tex.mul(matRef('skinTone', 'color')), matRef('hairTint', 'color'), h).mul(T.materialColor)
  // The warm glow, the rim light and the light through the skin (playerlight.ts).
  skinGraph = { color: litColor(color), roughness: null, emissive: litEmissive(tex.mul(matRef('skinGlow', 'color')).mul(h.oneMinus()), true) }
  return skinGraph
}

/**
 * Materials made for one player (their kit, skin, hair colour, pads, ...), as opposed to ones shared
 * by many (the eye colours, the shadow stand-in's): a player's model that is replaced frees these
 * (rig.ts dispose), shared ones stay.
 */
export const OWN_MATERIALS = new WeakSet<THREE.Material>()

/** What became of a mesh of the template: kept as part of the body or a face detail, or dropped. */
export type RealPart = 'body' | 'kit' | 'detail' | 'drop'

/**
 * Dress one mesh of a cloned realistic body for this player: the kit's maps and number, the skin
 * tint, the player's hair and beard (others are dropped), hair colour. `tone`: the skin tint
 * (linear multipliers, see body.ts skinTint).
 */
export function dressReal(t: RealTemplate, kind: 'male' | 'female', look: RealLook, mesh: THREE.Mesh, bodyName: string, tone: [number, number, number]): RealPart {
  const before = mesh.material
  const part = dressRealPart(t, kind, look, mesh, bodyName, tone)
  // A material made here for this player (not the template's own, not a shared eye colour).
  if (mesh.material !== before && !Array.isArray(mesh.material) && !eyeShared.has(mesh.material)) OWN_MATERIALS.add(mesh.material)
  return part
}

function dressRealPart(t: RealTemplate, kind: 'male' | 'female', look: RealLook, mesh: THREE.Mesh, bodyName: string, tone: [number, number, number]): RealPart {
  const n = mesh.name
  shapeFace(mesh, look.face)
  const hairColor = new THREE.Color(look.hairColor)
  const mat = mesh.material as THREE.MeshStandardMaterial
  if (n === bodyName) {
    mesh.material = skinMaterial(mat, tone, look, mesh.geometry.hasAttribute('_hair'))
    mesh.castShadow = true
    return 'body'
  }
  if (n.startsWith('kit_shirt') || n.startsWith('kit_shorts')) {
    const [shirt, shorts] = kitMaps(t, look)
    const isShirt = n.startsWith('kit_shirt')
    const back = isShirt && look.backTex
    mesh.material = numberedMaterial(isShirt ? shirt : shorts, back ? look.backTex! : look.numberTex, back ? BACK_PRINT : isShirt ? BACK_NUMBER : SHORTS_NUMBER, look.glow === true, isShirt ? 'shirt' : 'shorts')
    mesh.castShadow = true
    return 'kit'
  }
  if (n.startsWith('kit_skirt')) {
    // Keepers wear padded pants instead.
    if (look.keeper) return 'drop'
    mesh.material = new THREE.MeshStandardMaterial({ color: look.shorts, roughness: 0.8, side: THREE.DoubleSide, emissive: look.glow ? new THREE.Color(look.shorts).multiplyScalar(0.85) : 0x000000 })
    // Its inside darker (playerlight.ts): in the shade of the cloth where the hem lifts.
    mesh.material.userData[INSIDE] = SKIRT_INSIDE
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
  if (n.startsWith('glove_')) {
    // The field player's glove (tools/blender/glove.py): foam under a moulded shell, a little shine.
    if (look.keeper || look.glove === undefined) return 'drop'
    mesh.material = new THREE.MeshStandardMaterial({ color: look.glove, roughness: 0.72, emissive: look.glow ? new THREE.Color(look.glove).multiplyScalar(0.6) : 0x000000 })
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
  // (Older models had beard meshes; beards are drawn on the skin now, see `skinMaterial`.)
  if (n.startsWith('beard_')) return 'drop'
  if (/eyebrow/.test(n)) {
    // The player's own brows when the model has a choice (see BROW_MESH).
    // (Names as three makes them from the file's, e.g. "Humaneyebrow010".)
    const wanted = BROW_MESH[look.browShape ?? 'thin']
    const mine = Object.values(BROW_MESH).find((b) => n.endsWith(b))
    if (mine && mine !== wanted && mesh.parent?.children.some((o) => o.name.endsWith(wanted))) return 'drop'
    const m = mat.clone()
    m.color.set(look.brows ?? look.hairColor).multiplyScalar(1 / HAIR_GREY)
    mesh.material = m
  }
  if (/low-poly|high-poly/.test(n) && look.eyes) mesh.material = eyeMaterial(mat, EYE_COLORS[look.eyes])
  return 'detail'
}

/** The skin as the merged low-poly body draws it (lodmerge.ts): map times tone, the glow, the hair. */
export interface SkinPart {
  map: THREE.Texture | null
  tone: THREE.Color
  glow: THREE.Color
  hair: THREE.Color
  /** Hair cover on the scalp, beard and moustache masks (the `_hair` attribute). */
  amount: THREE.Vector3
  roughness: number
}

/**
 * How much the hair colour covers the skin where hair grows (the model's `_hair` attribute:
 * scalp, beard, moustache; tools/blender/faces.py hair_masks): the scalp under the hair's edge,
 * then each beard style.
 */
const SCALP = 0.92
const BEARDS: Record<NonNullable<RealLook['beard']> | 'none', [number, number]> = { none: [0, 0], stubble: [0.6, 0], beard: [0.88, 0], mustache: [0.12, 0.9] }
/**
 * The same with single hairs in the skin map (its alpha, tools/blender/faces.py hair_grain): the
 * cover is multiplied by each texel's share of hair, (alpha - 0.55) / 0.45, 0.35 to 1 in the
 * beard (0.6 on average). Over 1: where the masks are full most texels are covered, at their soft
 * edges the hairs thin out. Stubble stays a sprinkle of dark points with skin between them, a
 * beard nearly covers.
 */
const SCALP_GRAIN = 1.5
const BEARDS_GRAIN: Record<NonNullable<RealLook['beard']> | 'none', [number, number]> = { none: [0, 0], stubble: [1.0, 0], beard: [2, 0], mustache: [0.25, 2.2] }
/** A texel's share of hair from the skin map's alpha (1 without grain), GLSL. */
export const HAIR_GRAIN_GLSL = (alpha: string): string => `clamp((${alpha} - 0.55) / 0.45, 0.0, 1.0)`

/**
 * The skin: the map tinted to the player's tone, a little light from under the skin, and where hair
 * grows the hair colour: a soft hairline under the hair and the player's stubble or beard.
 */
function skinMaterial(src: THREE.MeshStandardMaterial, tone: [number, number, number], look: RealLook, masks: boolean): THREE.Material {
  const grain = src.map?.userData.hairGrain === true
  const [beard, must] = (grain ? BEARDS_GRAIN : BEARDS)[look.beard ?? 'none']
  const k = look.beardAmount ?? 1
  const amount = new THREE.Vector3(grain ? SCALP_GRAIN : SCALP, beard * k, must * k)
  const hair = new THREE.Color(look.hairColor)
  // Light scattered under the skin: shadowed parts (eye sockets, under the chin) stay warm
  // instead of taking the blue of the sky and the turf. Not in the dark hall.
  const glow = look.glow ? [0, 0, 0] : [tone[0] * SKIN_GLOW[0], tone[1] * SKIN_GLOW[1], tone[2] * SKIN_GLOW[2]]
  // For the merged low-poly body (lodmerge.ts), which draws the same skin.
  const part: SkinPart = { map: src.map, tone: new THREE.Color().setRGB(...tone), glow: new THREE.Color().setRGB(glow[0], glow[1], glow[2]), hair, amount, roughness: src.roughness }
  if (GFX.webgpu && GFX.gpu && GFX.tsl && masks) {
    const m = new GFX.gpu.MeshStandardNodeMaterial({ roughness: src.roughness, metalness: 0 })
    // Read by the shared graph (`skinNodes`).
    Object.assign(m, { skinMap: src.map, skinTone: part.tone, skinGlow: part.glow, hairTint: hair, hairAmount: amount })
    const nodes = skinNodes()
    m.colorNode = nodes.color
    m.emissiveNode = nodes.emissive
    m.aoNode = aoNode()
    m.userData.skin = part
    return m
  }
  const m = src.clone()
  m.color.setRGB(...tone)
  if (!look.glow) {
    m.emissiveMap = m.map
    m.emissive.setRGB(glow[0], glow[1], glow[2])
  }
  m.userData.skin = part
  if (!masks) return m
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uHairColor = { value: hair }
    shader.uniforms.uHairAmount = { value: amount }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 _hair;\nvarying vec3 vHair;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHair = _hair;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uHairColor;\nuniform vec3 uHairAmount;\nvarying vec3 vHair;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float hairMix = clamp(dot(vHair, uHairAmount) * ${HAIR_GRAIN_GLSL('sampledDiffuseColor.a')}, 0.0, 1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, uHairColor, hairMix);
        diffuseColor.a = opacity;`,
      )
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= 1.0 - hairMix;')
  }
  m.customProgramCacheKey = () => 'real-skin-v2'
  return m
}

/**
 * The eyes with irises of another colour. The model's eye map has a brown iris and a black pupil
 * on a white eyeball: what is dark (the iris, by its brightness) takes the colour, keeping its
 * pattern; the white and the pupil stay. One material per colour.
 */
const eyeMaterials = new Map<number, THREE.Material>()
const eyeShared = new WeakSet<THREE.Material>()
function eyeMaterial(src: THREE.MeshStandardMaterial, iris: number): THREE.Material {
  let m = eyeMaterials.get(iris)
  if (m) return m
  const c = new THREE.Color(iris)
  // How bright the brown iris of the map is on average (linear), to keep its pattern.
  const IRIS = 0.06
  // The map's eyeball is a grey white (about 0.65 in sRGB): set deep under the lids it came out
  // a dull grey next to the portraits' whites. A little brighter (linear factor).
  const WHITE = 1.25
  if (GFX.webgpu && GFX.gpu && GFX.tsl) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const T = GFX.tsl as any
    const n = new GFX.gpu.MeshStandardNodeMaterial({ roughness: 0.25, metalness: 0 })
    const tex = T.texture(src.map, T.uv()).rgb
    const lum = T.dot(tex, T.vec3(0.2126, 0.7152, 0.0722))
    const mask = T.smoothstep(0.35, 0.12, lum)
    n.colorNode = T.mix(tex.mul(WHITE).min(1), T.vec3(c.r, c.g, c.b).mul(lum.div(IRIS).min(1.6)), mask)
    m = n
  } else {
    const s = src.clone()
    s.roughness = 0.25
    s.onBeforeCompile = (shader) => {
      shader.uniforms.uIris = { value: c }
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uIris;')
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          {
            float lum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
            float mask = smoothstep(0.35, 0.12, lum);
            diffuseColor.rgb = mix(min(diffuseColor.rgb * ${WHITE.toFixed(3)}, 1.0), uIris * min(lum / ${IRIS.toFixed(3)}, 1.6), mask);
          }`,
        )
    }
    s.customProgramCacheKey = () => 'real-eye-v2'
    m = s
  }
  eyeMaterials.set(iris, m)
  eyeShared.add(m)
  return m
}

/** Face shapes worked into a geometry, per template geometry and weights (players alike share one). */
const shapedFaces = new WeakMap<THREE.BufferGeometry, Map<string, THREE.BufferGeometry>>()

/**
 * Give a mesh of the face (skin, brows, lashes, hair, beard, collar) the player's face shape: its
 * face morphs (tools/blender/faces.py; morph `face_<axis>`) at the player's weights, worked into a
 * geometry of the player's own once, here. A face never changes during a match, and as morph
 * targets every vertex of every full-detail body added up each shape in use, in every picture and
 * shadow pass (with the men's face length and width some 8 per Gantoise player: about 1-4 ms more
 * a picture at ultra at 3440x1440). Now the drawing costs what a body without shapes costs; the
 * price is the positions per player (about 0.2 MB on the card for a full body: the other
 * attributes, the index included, stay shared with the template).
 * Kept for the visit and never disposed (disposing a geometry frees its attributes, also the
 * shared ones): there are few of them, as the Gantoise squads have their own faces and everyone
 * else's follows from shirt number, side and skin (looks.ts defaultFace), so later matches find
 * theirs again.
 */
function shapeFace(mesh: THREE.Mesh, face: Face | undefined): void {
  const names = mesh.morphTargetDictionary
  const g = mesh.geometry
  const morphs = g.morphAttributes.position
  if (!names || !morphs) return
  const use: [number, number][] = []
  for (const axis of FACE_AXES) {
    const i = names[`face_${axis}`]
    const w = Math.max(-1.5, Math.min(1.5, face?.[axis] ?? 0))
    if (i !== undefined && w !== 0) use.push([i, w])
  }
  let cache = shapedFaces.get(g)
  if (!cache) shapedFaces.set(g, (cache = new Map()))
  const key = use.map(([i, w]) => `${i}:${w}`).join(',')
  let shaped = cache.get(key)
  if (!shaped) {
    shaped = new THREE.BufferGeometry()
    for (const [name, a] of Object.entries(g.attributes)) shaped.setAttribute(name, a)
    shaped.setIndex(g.index)
    for (const gr of g.groups) shaped.addGroup(gr.start, gr.count, gr.materialIndex)
    shaped.userData = g.userData
    if (use.length) {
      const base = g.attributes.position
      const out = new Float32Array(base.count * 3)
      for (let v = 0; v < base.count; v++) {
        out[v * 3] = base.getX(v)
        out[v * 3 + 1] = base.getY(v)
        out[v * 3 + 2] = base.getZ(v)
      }
      for (const [i, w] of use) {
        const d = morphs[i]
        // glTF's targets are offsets (morphTargetsRelative); otherwise whole positions.
        for (let v = 0; v < base.count; v++) {
          out[v * 3] += w * (d.getX(v) - (g.morphTargetsRelative ? 0 : base.getX(v)))
          out[v * 3 + 1] += w * (d.getY(v) - (g.morphTargetsRelative ? 0 : base.getY(v)))
          out[v * 3 + 2] += w * (d.getZ(v) - (g.morphTargetsRelative ? 0 : base.getZ(v)))
        }
      }
      shaped.setAttribute('position', new THREE.BufferAttribute(out, 3))
      // (The targets carry no normals: the shapes are small, the base's normals stay, as before.)
    }
    cache.set(key, shaped)
  }
  mesh.geometry = shaped
  mesh.morphTargetInfluences = undefined
  mesh.morphTargetDictionary = undefined
}
