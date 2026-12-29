import * as THREE from 'three'
import { GFX } from './gfx'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js'
import { mergeParts } from './merge'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import type { Beard, BrowShape, EyeColor, Face, HairStyle } from '../sim/looks'
import { glowing } from './glow'
import { dressReal, loadReal, loadRealLod, type RealPart, type RealTemplate } from './realbody'
import { mergeLodBody } from './lodmerge'
import { mergePlainPieces } from './piecemerge'
import { lightPlayer } from './playerlight'
import { cullAsFigure } from './cull'

const noop = (): void => {}

/** How strongly a fluo kit gives its own light (glow-in-the-dark). */
const GLOW_KIT = 0.85

/*
 * Rigged player body: Quaternius "Universal Base Characters" (CC0), the male and the female base
 * mesh (same skeleton). Girls and women wear a skirt over the shorts (see `skirt`).
 *
 * The base mesh has no clothes, so the kit is painted on in the shader by body region
 * (measured on the rest/T-pose model) and the fabric is "inflated" a little along the
 * normals so it reads as cloth. Bones are driven every frame from the same procedural
 * hockey poses the simple rig used: hips, spine bend/twist, head look, and two-bone IK for
 * arms (hands on the stick) and legs (feet on the turf).
 */

export type BodyKind = 'male' | 'female'
/**
 * The age a realistic model was built for: the children's models (`<kind>_child.glb`, about 1.42 m,
 * tools/blender/make_player.py --age child) play the U10 and U12; the rest are adults.
 */
export type BodyAge = 'adult' | 'child'

export interface BodyTemplate {
  kind: BodyKind
  /** Adult unless given (see BodyAge). */
  age?: BodyAge
  scene: THREE.Object3D
  /** Name of the body mesh in the model. */
  bodyName: string
  /** Hair meshes per style (ponytail and bun add their tail or knot to the short cap). */
  hair: Partial<Record<HairStyle, THREE.Object3D>>
  /** Full beard, and the moustache cut from it (men only). */
  beard: THREE.Mesh | null
  moustache: THREE.Mesh | null
  /** Skin colour map without the stubble; tinted per player (see `skinTint`). */
  skin: THREE.Texture
  normal: THREE.Texture | null
  /** The colour the skin texture averages out to: the tints are relative to it. */
  skinBase: number
  /** A realistic body (realbody.ts): own kit meshes, hair and beards in the model. */
  real?: RealTemplate
  /** The low-poly version of a realistic body (see `loadBodyLod`). */
  lod?: boolean
}

/**
 * The realistic bodies (MakeHuman, built in Blender) unless the address has ?ubc, which keeps the
 * earlier Quaternius figures (for comparing, or a slow device).
 */
export const REALISTIC = typeof location === 'undefined' || !new URLSearchParams(location.search).has('ubc')

/**
 * The face texture has stubble painted round the mouth, chin and jaw: a darker patch that reads
 * as a grey chin strap on young players. Once at load it gets the cheeks' colour and is lifted
 * towards their brightness (texture space, measured on the 1024 px map). Lips are left alone, and
 * so are grey parts.
 */
function shaveFace(map: THREE.Texture): THREE.Texture {
  const img = map.image as CanvasImageSource & { width: number; height: number }
  const w = img.width
  const h = img.height
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const g = canvas.getContext('2d', { willReadFrequently: true })
  if (!g || !w || !h) return map
  g.drawImage(img, 0, 0)
  const s = w / 1024
  const lum = (r: number, gr: number, b: number) => 0.3 * r + 0.59 * gr + 0.11 * b
  // Reference: the cheeks just below the eyes.
  const cheek = g.getImageData(Math.round(60 * s), Math.round(180 * s), Math.round(50 * s), Math.round(25 * s)).data
  const c = [0, 0, 0]
  for (let i = 0; i < cheek.length; i += 4) for (let k = 0; k < 3; k++) c[k] += cheek[i + k]
  for (let k = 0; k < 3; k++) c[k] /= cheek.length / 4
  const ref = lum(c[0], c[1], c[2])
  // The stubble: an ellipse from below the nose to the bottom of the face square.
  const cx = 185 * s
  const cy = 300 * s
  const rx = 190 * s
  const ry = 100 * s
  const x0 = Math.max(0, Math.floor(cx - rx))
  const y0 = Math.max(0, Math.floor(cy - ry))
  const x1 = Math.min(w, Math.ceil(cx + rx))
  const y1 = Math.min(h, Math.ceil(cy + ry))
  const box = g.getImageData(x0, y0, x1 - x0, y1 - y0)
  const d = box.data
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const e = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2
      if (e >= 1) continue
      const i = ((y - y0) * (x1 - x0) + (x - x0)) * 4
      const r = d[i]
      if (r === 0) continue
      const red = (r - d[i + 1]) / r
      // Soft edge; no lips (very red) and nothing grey (not skin).
      let m = Math.min(1, (1 - e) / 0.4)
      m *= Math.min(1, Math.max(0, (0.48 - red) / 0.08)) * Math.min(1, Math.max(0, (red - 0.12) / 0.06))
      if (m <= 0) continue
      // The cheeks' colour at this pixel's brightness (darker pixels lifted, at most 30 %), so
      // the shading stays but the grey-blue tint of the stubble goes.
      const l = lum(r, d[i + 1], d[i + 2])
      const k = Math.max(l, Math.min(ref, l * 1.3)) / ref
      for (let j = 0; j < 3; j++) d[i + j] = Math.min(255, d[i + j] + (c[j] * k - d[i + j]) * m)
    }
  }
  g.putImageData(box, x0, y0)
  const tex = new THREE.CanvasTexture(canvas)
  tex.flipY = false
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = map.wrapS
  tex.wrapT = map.wrapT
  tex.magFilter = map.magFilter
  tex.minFilter = map.minFilter
  tex.anisotropy = map.anisotropy
  return tex
}

const BODY_FILE: Record<BodyKind, string> = { male: 'Superhero_Male_FullBody', female: 'Superhero_Female_FullBody' }
const BODY_MESH: Record<BodyKind, string> = { male: 'SuperHero_Male', female: 'Superhero_Female' }
/** Measured on each body texture (the skin, without the underwear). */
const SKIN_BASE: Record<BodyKind, number> = { male: 0xae7c56, female: 0xaf7f58 }
const HAIR_FILE: Record<BodyKind, Partial<Record<HairStyle, string>>> = {
  male: { buzzed: 'Hair_Buzzed', parted: 'Hair_SimpleParted', long: 'Hair_Long' },
  female: { buzzed: 'Hair_BuzzedFemale', long: 'Hair_Long', buns: 'Hair_Buns' },
}

/**
 * Load a player model; `onProgress` gets 0..1 as the files arrive. The male model is loaded at the
 * start; the female one when a girls' or women's category is played.
 */
export async function loadBodyTemplate(onProgress?: (fraction: number) => void, kind: BodyKind = 'male', age: BodyAge = 'adult'): Promise<BodyTemplate> {
  // Without REALISTIC (?ubc): the older Quaternius models.
  if (REALISTIC) {
    const r = await loadReal(kind, onProgress, age)
    return { kind, age, scene: r.scene, bodyName: r.bodyName, hair: {}, beard: null, moustache: null, skin: r.skin, normal: null, skinBase: r.skinBase, real: r.real }
  }
  // (The Quaternius figures have no children: the caller keeps the adults.)
  if (age !== 'adult') throw new Error('no children\'s model without the realistic players')
  const base = `${import.meta.env.BASE_URL}models/ubc/`
  const manager = new THREE.LoadingManager()
  manager.onProgress = (_url, loaded, total) => onProgress?.(total > 0 ? loaded / total : 0)
  const loader = new GLTFLoader(manager)
  const styles = Object.entries(HAIR_FILE[kind]) as [HairStyle, string][]
  const files = [BODY_FILE[kind], ...styles.map(([, f]) => f), ...(kind === 'male' ? ['Hair_Beard'] : [])]
  const [body, ...rest] = await Promise.all(files.map((f) => loader.loadAsync(`${base}${f}.gltf`)))
  const bodyName = BODY_MESH[kind]
  body.scene.updateMatrixWorld(true)
  const at = (name: string) => {
    const b = body.scene.getObjectByName(name)
    if (!b) throw new Error(`model is missing bone ${name}`)
    return b.getWorldPosition(new THREE.Vector3())
  }
  const toKit = kitSpace(kind, at)
  // (Typed with `as`: TypeScript would otherwise not see the assignment inside the callback.)
  let skin = null as THREE.Texture | null
  let normal: THREE.Texture | null = null
  body.scene.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined
    if (o.name === bodyName && m) {
      // The male face has stubble painted on; the female one has none.
      if (m.map) skin = kind === 'male' ? shaveFace(m.map) : m.map
      normal = m.normalMap
      const geo = (o as THREE.Mesh).geometry
      if (kind === 'female') {
        slimFigure(geo)
        geo.userData.shortsLow = SHORTS_LOW.skirt
      }
      addClothShape(geo, toKit)
    }
  })
  const hair: Partial<Record<HairStyle, THREE.Object3D>> = {}
  styles.forEach(([style], i) => (hair[style] = rest[i].scene))
  // The long hair was made for a smaller, flatter head (its top is at 1.777 m, the male head's
  // crown at 1.81 m), so the scalp poked through and players looked bald with strands at the
  // sides. Raised 4.5 cm it covers the crown and back, with the hairline above the forehead.
  if (kind === 'male') {
    hair.long?.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (mesh.isMesh) mesh.geometry.translate(0, 0.045, 0)
    })
  }
  let beard: THREE.Mesh | null = null
  rest[styles.length]?.scene.updateMatrixWorld(true)
  rest[styles.length]?.scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !beard) beard = o as THREE.Mesh
  })
  if (!skin) throw new Error('player model has no skin texture')
  return { kind, scene: body.scene, bodyName, hair, beard, moustache: beard ? moustacheOf(beard) : null, skin, normal, skinBase: SKIN_BASE[kind] }
}

/**
 * The low-poly version of a realistic template (about a quarter of the triangles, same skeleton,
 * kit and textures): for players far from the camera and for slower devices (render/quality.ts).
 */
export async function loadBodyLod(full: BodyTemplate): Promise<BodyTemplate> {
  if (!full.real) throw new Error('only a realistic body has a low-poly version')
  const u = full.real.umpire
  const r = await loadRealLod(full.kind, full.scene, full.real.keeper.scene, u?.scene, full.age)
  const umpire = u && r.umpire ? { scene: r.umpire, bodyName: u.bodyName } : undefined
  return { ...full, scene: r.scene, real: { ...full.real, keeper: { scene: r.keeper, bodyName: full.real.keeper.bodyName }, umpire }, lod: true }
}

/**
 * The female base mesh is a superhero pin-up: big bust and bottom. Flattened once at load towards
 * an athletic build: what sticks out in front of the chest and behind the hips beyond a plane is
 * pulled back by `keep` (smoothly faded out at the edges, so no seams). Rest pose, metres, the
 * body faces +Z.
 */
function slimFigure(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  // 0 outside [a, d], 1 inside [b, c], smooth in between.
  const band = (v: number, a: number, b: number, c: number, d: number) =>
    v <= a || v >= d ? 0 : v < b ? THREE.MathUtils.smoothstep(v, a, b) : v > c ? 1 - THREE.MathUtils.smoothstep(v, c, d) : 1
  const keep = 0.15
  for (let i = 0; i < pos.count; i++) {
    const x = Math.abs(pos.getX(i))
    const y = pos.getY(i)
    let z = pos.getZ(i)
    // Bust: in front of z 0.09, between the waist and the armpits.
    const chest = band(y, 1.16, 1.23, 1.33, 1.42) * band(x, -1, 0, 0.11, 0.17)
    if (chest > 0 && z > 0.09) z -= (z - 0.09) * (1 - keep) * chest
    // Bottom: behind z -0.115, from the top of the thighs to above the hips.
    const seat = band(y, 0.78, 0.86, 0.99, 1.08) * band(x, -1, 0, 0.13, 0.21)
    if (seat > 0 && z < -0.115) z += (-0.115 - z) * (1 - keep) * seat
    pos.setZ(i, z)
  }
  pos.needsUpdate = true
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
}

/** The moustache: the part of the beard on the upper lip. */
function moustacheOf(beard: THREE.Mesh): THREE.Mesh {
  beard.updateMatrixWorld(true)
  const geo = beard.geometry.clone().applyMatrix4(beard.matrixWorld)
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const index = geo.index
  const keep: number[] = []
  const lip = (i: number) => pos.getY(i) > MOUSTACHE.minY && pos.getY(i) < MOUSTACHE.maxY && pos.getZ(i) > MOUSTACHE.minZ
  if (index) {
    for (let t = 0; t < index.count; t += 3) {
      const a = index.getX(t)
      const b = index.getX(t + 1)
      const c = index.getX(t + 2)
      if (lip(a) && lip(b) && lip(c)) keep.push(a, b, c)
    }
    geo.setIndex(keep)
  }
  return new THREE.Mesh(geo, beard.material)
}

/** Where the moustache is on the beard mesh (model space, metres). */
const MOUSTACHE = { minY: 1.628, maxY: 1.665, minZ: 0.06 }

/**
 * The kit is laid out on the male body (see REGION_GLSL). The female body is a little shorter and
 * narrower in the shoulders: its rest pose is mapped onto the male one, joint by joint, before the
 * regions are looked up, so the shirt ends at the waist and the sleeves on the upper arm there too.
 */
function kitSpace(kind: BodyKind, at: (bone: string) => THREE.Vector3): ((p: THREE.Vector3) => THREE.Vector3) | null {
  if (kind === 'male') return null
  // Heights of the joints on the female body, and the same joints on the male one.
  const MALE: Record<string, number> = { foot_l: 0.086, calf_l: 0.542, thigh_l: 0.971, spine_03: 1.311, upperarm_l: 1.455, neck_01: 1.52, Head: 1.6 }
  const ys: [number, number][] = [[0, 0]]
  for (const [bone, male] of Object.entries(MALE)) ys.push([at(bone).y, male])
  ys.push([at('Head').y + 0.217, 1.81])
  const arm = at('upperarm_l').x
  // Across: the side of the chest, the shoulder joint and the end of the sleeve (male: 0.185,
  // 0.212, 0.36), then straight on along the arm.
  const xs: [number, number][] = [[0, 0], [arm - 0.012, 0.185], [arm, 0.212], [arm + 0.142, 0.36], [arm + 1, 1.218]]
  const pw = (knots: [number, number][], v: number): number => {
    for (let i = 1; i < knots.length; i++) {
      const [a0, b0] = knots[i - 1]
      const [a1, b1] = knots[i]
      if (v <= a1 || i === knots.length - 1) return b0 + ((v - a0) / (a1 - a0)) * (b1 - b0)
    }
    return v
  }
  const waist = at('spine_01').y
  return (p) => {
    const y = pw(ys, p.y)
    const x = p.y > waist ? Math.sign(p.x) * pw(xs, Math.abs(p.x)) : p.x
    return p.set(x, y, p.z)
  }
}

export interface BodyLook {
  shirt: number
  stripe?: number
  /** Collar and cuffs (realistic kit; default: the stripe or the shirt colour). */
  trim?: number
  /** Gantoise's own kit with its sponsors (realistic kit). */
  club?: 'gantoise'
  shorts: number
  socks: number
  shoes: number
  numberTex: THREE.Texture
  /** The realistic shirt's back print: surname above the number (rig.ts backTexture). */
  backTex?: THREE.Texture
  numberColor: string
  /** Skin colour as it should look (hex). */
  skin: number
  hair: HairStyle
  hairColor: number
  beard?: Beard
  /** Realistic model: how thick the beard is (see looks.ts). */
  beardAmount?: number
  /** Realistic model: the face shape and the eyebrow colour (see looks.ts). */
  face?: Face
  brows?: number
  browShape?: BrowShape
  eyes?: EyeColor
  glove?: number
  keeper: boolean
  /** A child's height against the children's model (1.42 m, see rig.ts childStature); 1 when not given. */
  stature?: number
  /** An umpire: the realistic umpire model (trousers, whistle, earpiece) when there is one. */
  umpire?: boolean
  /** Keeper only: leg guards, kickers and hand protectors (see `keeperGear`). */
  gear?: number
  /** Keeper only: the helmet's shell. */
  helmet?: number
  /** Glow-in-the-dark (glow.ts): the kit is fluo and gives its own light, the skin doesn't. */
  glow?: boolean
}

/**
 * The base mesh is a bodybuilder: every muscle is modelled into the surface, so a shirt drawn on
 * it looks painted on (six-pack and pecs showing through). Once, at load, a smoothed copy of the
 * clothed parts is made (Taubin smoothing, which doesn't shrink the shape) and stored as extra
 * attributes; the shader uses it for shirt, sleeves and shorts, so the kit hangs like fabric.
 * Nothing extra is computed while playing.
 *
 * Also stored: `kitPos` and `kitCloth`, the rest and the smoothed positions in the space the kit is
 * laid out in (the male body; see `kitSpace`). On the male body they are the positions themselves.
 */
function addClothShape(geo: THREE.BufferGeometry, toKit: ((p: THREE.Vector3) => THREE.Vector3) | null): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute
  const index = geo.index
  if (!index || !nor) return
  const n = pos.count
  // The mesh is split at texture seams: weld vertices at the same spot so smoothing sees one surface.
  const keyToId = new Map<string, number>()
  const weld = new Int32Array(n)
  const wx: number[] = []
  const wy: number[] = []
  const wz: number[] = []
  for (let i = 0; i < n; i++) {
    const key = `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`
    let id = keyToId.get(key)
    if (id === undefined) {
      id = wx.length
      keyToId.set(key, id)
      wx.push(pos.getX(i))
      wy.push(pos.getY(i))
      wz.push(pos.getZ(i))
    }
    weld[i] = id
  }
  const m = wx.length
  const nbrs: Set<number>[] = Array.from({ length: m }, () => new Set<number>())
  for (let t = 0; t < index.count; t += 3) {
    const a = weld[index.getX(t)]
    const b = weld[index.getX(t + 1)]
    const c = weld[index.getX(t + 2)]
    nbrs[a].add(b).add(c)
    nbrs[b].add(a).add(c)
    nbrs[c].add(a).add(b)
  }
  const lists = nbrs.map((s) => [...s])
  // How much each part is smoothed: the shirt fully, sleeves and shorts a bit less, skin not.
  const weight = new Float32Array(m)
  const kv = new THREE.Vector3()
  for (let k = 0; k < m; k++) {
    if (toKit) toKit(kv.set(wx[k], wy[k], wz[k]))
    const r = toKit ? kitRegionAt(kv.x, kv.y) : kitRegionAt(wx[k], wy[k])
    weight[k] = r === 1 ? 1 : r === 2 ? 0.8 : r === 3 ? 0.65 : r === 6 ? 0.6 : 0
  }
  let px = Float32Array.from(wx)
  let py = Float32Array.from(wy)
  let pz = Float32Array.from(wz)
  const step = (f: number) => {
    const nx = new Float32Array(m)
    const ny = new Float32Array(m)
    const nz = new Float32Array(m)
    for (let k = 0; k < m; k++) {
      const l = lists[k]
      const w = weight[k] * f
      if (w === 0 || l.length === 0) {
        nx[k] = px[k]
        ny[k] = py[k]
        nz[k] = pz[k]
        continue
      }
      let ax = 0
      let ay = 0
      let az = 0
      for (const j of l) {
        ax += px[j]
        ay += py[j]
        az += pz[j]
      }
      nx[k] = px[k] + w * (ax / l.length - px[k])
      ny[k] = py[k] + w * (ay / l.length - py[k])
      nz[k] = pz[k] + w * (az / l.length - pz[k])
    }
    px = nx
    py = ny
    pz = nz
  }
  // A low pass band: everything muscle-sized is smoothed away, the overall shape stays.
  for (let it = 0; it < 80; it++) {
    step(0.62)
    step(-0.63)
  }
  // Normals of the smoothed surface.
  const sn = new Float32Array(m * 3)
  const va = new THREE.Vector3()
  const vb = new THREE.Vector3()
  const vc = new THREE.Vector3()
  for (let t = 0; t < index.count; t += 3) {
    const a = weld[index.getX(t)]
    const b = weld[index.getX(t + 1)]
    const c = weld[index.getX(t + 2)]
    va.set(px[b] - px[a], py[b] - py[a], pz[b] - pz[a])
    vb.set(px[c] - px[a], py[c] - py[a], pz[c] - pz[a])
    vc.crossVectors(va, vb)
    for (const k of [a, b, c]) {
      sn[k * 3] += vc.x
      sn[k * 3 + 1] += vc.y
      sn[k * 3 + 2] += vc.z
    }
  }
  const outP = new Float32Array(n * 3)
  const outN = new Float32Array(n * 3)
  const orig = new THREE.Vector3()
  const smooth = new THREE.Vector3()
  for (let i = 0; i < n; i++) {
    const k = weld[i]
    outP[i * 3] = px[k]
    outP[i * 3 + 1] = py[k]
    outP[i * 3 + 2] = pz[k]
    // Blend towards the smooth normal where there is cloth; skin keeps its own normal.
    orig.fromBufferAttribute(nor, i)
    smooth.set(sn[k * 3], sn[k * 3 + 1], sn[k * 3 + 2]).normalize()
    if (orig.dot(smooth) < 0) smooth.negate()
    orig.lerp(smooth, weight[k]).normalize()
    outN[i * 3] = orig.x
    outN[i * 3 + 1] = orig.y
    outN[i * 3 + 2] = orig.z
  }
  geo.setAttribute('clothPos', new THREE.BufferAttribute(outP, 3))
  geo.setAttribute('clothNormal', new THREE.BufferAttribute(outN, 3))
  if (!toKit) {
    geo.setAttribute('kitPos', pos)
    geo.setAttribute('kitCloth', geo.getAttribute('clothPos'))
    return
  }
  const kitPos = new Float32Array(n * 3)
  const kitCloth = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    toKit(kv.fromBufferAttribute(pos, i)).toArray(kitPos, i * 3)
    toKit(kv.set(outP[i * 3], outP[i * 3 + 1], outP[i * 3 + 2])).toArray(kitCloth, i * 3)
  }
  geo.setAttribute('kitPos', new THREE.BufferAttribute(kitPos, 3))
  geo.setAttribute('kitCloth', new THREE.BufferAttribute(kitCloth, 3))
}

/*
 * Where the shorts end on the leg, in kit space. Shorts reach to just above the knee; under a skirt
 * they end above its hem, so the thighs below it are bare (keepers wear padded pants to the knee).
 */
const SHORTS_LOW = { male: 0.6, skirt: 0.84 }

/* Kit regions measured on the rest pose (metres, model space, character faces +Z, T-pose). */
const REGION_GLSL = /* glsl */ `
uniform float uShortsLow;
float kitRegion(vec3 p) {
  float ax = abs(p.x);
  if (p.y < 0.125) return 5.0;              // shoes
  if (p.y < 0.47) return 4.0;               // socks (shin guards underneath)
  if (p.y < uShortsLow) return 0.0;         // knees (and the thighs below a skirt)
  if (p.y < 1.03) return ax < 0.32 ? 3.0 : 0.0;   // shorts
  if (ax < 0.36) {
    if (ax >= 0.19 && p.y > 1.33 && p.y < 1.6) return 2.0;  // short sleeves
    if (p.y < 1.545 || (ax >= 0.115 && p.y < 1.6)) return 1.0;  // shirt body, up to the neck
    if (p.y < 1.578) return 6.0;            // polo collar standing round the neck
  }
  return 0.0;                               // skin
}
`

/**
 * A skin tone as the colour the skin should average out to. Each model has one skin colour (its
 * "Light" and "Dark" maps only differ in the colour of the underwear), about `skinBase`, so a tone
 * is that texture times a tint.
 */
function skinTint(t: BodyTemplate, hex: number): [number, number, number] {
  // THREE.Color holds linear values, the space the shader multiplies in.
  const want = new THREE.Color(hex)
  const base = new THREE.Color(t.skinBase)
  return [want.r / base.r, want.g / base.g, want.b / base.b]
}

/** The kit region of a point on the rest pose: the same rules as REGION_GLSL. */
function kitRegionAt(x: number, y: number, shortsLow = SHORTS_LOW.male): number {
  const ax = Math.abs(x)
  if (y < 0.125) return 5
  if (y < 0.47) return 4
  if (y < shortsLow) return 0
  if (y < 1.03) return ax < 0.32 ? 3 : 0
  if (ax < 0.36) {
    if (ax >= 0.19 && y > 1.33 && y < 1.6) return 2
    if (y < 1.545 || (ax >= 0.115 && y < 1.6)) return 1
    if (y < 1.578) return 6
  }
  return 0
}

const gpuGeometry = new WeakMap<THREE.BufferGeometry, [THREE.BufferGeometry | null, THREE.BufferGeometry | null]>()

/**
 * WebGPU: the body geometry with the cloth shape worked in. In WebGL the vertex shader moves each
 * vertex to the smoothed, slightly inflated cloth shape before the skeleton bends it; with nodes a
 * position can only be changed after the skeleton, so here the same shape is worked out once on
 * the processor (one copy for field players, one for the keeper with pads). The original position
 * stays available as `bindPos`, for deciding which part of the kit a point belongs to.
 */
export function gpuKitGeometry(geo: THREE.BufferGeometry, keeper: boolean): THREE.BufferGeometry {
  let pair = gpuGeometry.get(geo)
  if (!pair) gpuGeometry.set(geo, (pair = [null, null]))
  const slot = keeper ? 1 : 0
  if (pair[slot]) return pair[slot]
  const out = geo.clone()
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const kit = geo.getAttribute('kitPos') as THREE.BufferAttribute
  const cloth = geo.getAttribute('clothPos') as THREE.BufferAttribute
  const normal = geo.getAttribute('clothNormal') as THREE.BufferAttribute
  const moved = new Float32Array(pos.count * 3)
  const pads = keeper ? 1 : 0
  const low = keeper ? SHORTS_LOW.male : ((geo.userData.shortsLow as number | undefined) ?? SHORTS_LOW.male)
  for (let i = 0; i < pos.count; i++) {
    const r = kitRegionAt(kit.getX(i), kit.getY(i), low)
    const inflate = r > 5.5 ? 0.016 : r > 4.5 ? 0.022 : r > 3.5 ? 0.007 : r > 2.5 ? 0.034 + pads * 0.03 : r > 1.5 ? 0.016 : r > 0.5 ? 0.02 + pads * 0.045 : 0
    moved[i * 3] = cloth.getX(i) + normal.getX(i) * inflate
    moved[i * 3 + 1] = cloth.getY(i) + normal.getY(i) * inflate
    moved[i * 3 + 2] = cloth.getZ(i) + normal.getZ(i) * inflate
  }
  out.setAttribute('bindPos', kit.clone())
  out.setAttribute('position', new THREE.BufferAttribute(moved, 3))
  out.setAttribute('normal', normal.clone())
  pair[slot] = out
  return out
}

/** WebGPU: the kit as nodes. Same picture as the GLSL version below; needs `gpuKitGeometry`. */
function kitNodeMaterial(t: BodyTemplate, look: BodyLook): THREE.Material {
  const gpu = GFX.gpu!
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const T = GFX.tsl as any
  const tone = skinTint(t, look.skin)
  const m = new gpu.MeshStandardNodeMaterial({ roughness: 0.68, metalness: 0 })
  const bind = T.varying(T.attribute('bindPos', 'vec3'))
  const cloth = T.varying(T.attribute('kitCloth', 'vec3'))
  const col = (hex: THREE.ColorRepresentation) => T.uniform(new THREE.Color(hex))
  const shirt = col(look.shirt)
  const stripe = col(look.stripe ?? look.shirt)
  const striped = look.stripe !== undefined
  const shortsLow = T.float(shortsLowOf(t, look))
  const region = T.Fn(([p]: [any]) => {
    const r = T.float(0).toVar()
    const ax = T.abs(p.x)
    T.If(p.y.lessThan(0.125), () => {
        r.assign(5)
      })
      .ElseIf(p.y.lessThan(0.47), () => {
        r.assign(4)
      })
      .ElseIf(p.y.lessThan(shortsLow), () => {
        r.assign(0)
      })
      .ElseIf(p.y.lessThan(1.03), () => {
        r.assign(T.select(ax.lessThan(0.32), 3, 0))
      })
      .ElseIf(ax.lessThan(0.36), () => {
        T.If(ax.greaterThanEqual(0.19).and(p.y.greaterThan(1.33)).and(p.y.lessThan(1.6)), () => {
        r.assign(2)
      })
          .ElseIf(p.y.lessThan(1.545).or(ax.greaterThanEqual(0.115).and(p.y.lessThan(1.6))), () => {
        r.assign(1)
      })
          .ElseIf(p.y.lessThan(1.578), () => {
        r.assign(6)
      })
      })
    return r
  })
  const kitColor = T.Fn(() => {
    // Textures are read first, outside the branches (WebGPU wants that).
    const skin = T.texture(t.skin, T.uv()).rgb.mul(T.vec3(...tone)).toVar()
    const nuv = T.vec2(T.float(0.5).sub(cloth.x.div(0.27)), cloth.y.sub(1.1).div(0.27)).toVar()
    const digit = T.texture(look.numberTex, nuv).a.toVar()
    const kitR = region(bind).toVar()
    const out = T.vec3(skin).toVar()
    T.If(kitR.greaterThan(5.5), () => {
      // Polo collar in the shirt's light colour, with a narrow edge in the other colour along the top.
      out.assign(T.select(bind.y.greaterThan(1.571), striped ? shirt : stripe, striped ? stripe : shirt))
    }).ElseIf(kitR.greaterThan(0.5), () => {
      const kc = T.vec3(col(look.shoes)).toVar()
      T.If(kitR.lessThan(1.5), () => {
        kc.assign(striped ? T.mix(shirt, stripe, T.step(0.5, T.fract(cloth.x.mul(9).add(0.25)))) : shirt)
        // Polo placket down the front from the collar, with a thin edge line.
        T.If(bind.z.greaterThan(0).and(bind.y.greaterThan(1.46)).and(T.abs(bind.x).lessThan(0.022)), () => {
          kc.assign(T.select(T.abs(bind.x).lessThan(0.004), shirt, stripe))
        })
        // Shirt number on the back.
        T.If(cloth.z.lessThan(-0.02).and(nuv.x.greaterThan(0)).and(nuv.x.lessThan(1)).and(nuv.y.greaterThan(0)).and(nuv.y.lessThan(1)), () => {
          kc.assign(T.mix(kc, col(look.numberColor), digit))
        })
      })
        .ElseIf(kitR.lessThan(2.5), () => {
        kc.assign(shirt)
      })
        .ElseIf(kitR.lessThan(3.5), () => {
        kc.assign(col(look.shorts))
      })
        .ElseIf(kitR.lessThan(4.5), () => {
        kc.assign(col(look.socks))
      })
        .Else(() => {
        kc.assign(T.select(bind.y.lessThan(0.035), T.vec3(0.93), col(look.shoes)))
      })
      out.assign(kc)
    })
    return out
  })()
  m.colorNode = kitColor
  // No muscle relief under the kit (the shirt hangs loose); skin keeps the model's detail.
  if (t.normal) m.normalNode = T.normalMap(T.texture(t.normal, T.uv()), T.vec2(T.select(region(bind).greaterThan(0.5), 0, 1)))
  // Rim light: a thin bright edge along the silhouette (not on the face and neck, see kitMaterial).
  const facing = T.float(1).sub(T.saturate(T.dot(T.normalView, T.positionViewDirection)))
  const rim = T.select(region(bind).lessThan(0.5).and(bind.y.greaterThan(1.55)), 0, 0.4)
  const rimLight = T.vec3(0.62, 0.72, 0.85).mul(T.pow(facing, 3)).mul(rim)
  // Fluo under the blacklight: the kit glows in its own colour (glow.ts).
  m.emissiveNode = look.glow ? rimLight.mul(0.5).add(T.select(region(bind).greaterThan(0.5), kitColor.mul(GLOW_KIT), T.vec3(0))) : rimLight
  return m
}

/** Where this player's shorts end: above the skirt's hem for girls and women, except the keeper. */
function shortsLowOf(t: BodyTemplate, look: BodyLook): number {
  return t.kind === 'female' && !look.keeper ? SHORTS_LOW.skirt : SHORTS_LOW.male
}

function kitMaterial(t: BodyTemplate, look: BodyLook): THREE.Material {
  if (GFX.webgpu && GFX.gpu && GFX.tsl) return kitNodeMaterial(t, look)
  const tone = skinTint(t, look.skin)
  const m = new THREE.MeshStandardMaterial({
    map: t.skin,
    normalMap: t.normal,
    roughness: 0.68,
    metalness: 0,
  })
  const uniforms = {
    uShirt: { value: new THREE.Color(look.shirt) },
    uStripe: { value: new THREE.Color(look.stripe ?? look.shirt) },
    uHasStripe: { value: look.stripe !== undefined ? 1 : 0 },
    uShorts: { value: new THREE.Color(look.shorts) },
    uSocks: { value: new THREE.Color(look.socks) },
    uShoes: { value: new THREE.Color(look.shoes) },
    uSkinTint: { value: new THREE.Vector3(...tone) },
    uNumber: { value: look.numberTex },
    uNumberColor: { value: new THREE.Color(look.numberColor) },
    uPads: { value: look.keeper ? 1 : 0 },
    uShortsLow: { value: shortsLowOf(t, look) },
    uGlow: { value: look.glow ? GLOW_KIT : 0 },
  }
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vBind;\nuniform float uPads;\nattribute vec3 clothPos;\nattribute vec3 clothNormal;\nattribute vec3 kitPos;\nattribute vec3 kitCloth;\nvarying vec3 vCloth;\n${REGION_GLSL}`)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = clothNormal;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        // Rest positions in the space the kit is laid out in (the male body, see kitSpace).
        vBind = kitPos;
        // The shirt pattern is laid out on the smoothed rest shape, so it doesn't wave over muscles.
        vCloth = kitCloth;
        {
          // Push cloth out along the rest-pose normal so the kit has a little volume.
          float r = kitRegion(kitPos);
          float inflate = r > 5.5 ? 0.016 : r > 4.5 ? 0.022 : r > 3.5 ? 0.007 : r > 2.5 ? 0.034 + uPads * 0.03 : r > 1.5 ? 0.016 : r > 0.5 ? 0.02 + uPads * 0.045 : 0.0;
          transformed = clothPos + clothNormal * inflate;
        }`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vBind;
        // Rest-pose position on the smoothed body: stripes and number are laid out on it.
        varying vec3 vCloth;
        uniform vec3 uShirt; uniform vec3 uStripe; uniform float uHasStripe; uniform vec3 uShorts;
        uniform vec3 uSocks; uniform vec3 uShoes; uniform vec3 uSkinTint;
        uniform sampler2D uNumber; uniform vec3 uNumberColor; uniform float uGlow;
        ${REGION_GLSL}`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float kitR = kitRegion(vBind);
        if (kitR > 5.5) {
          // Polo collar: in the shirt's light colour with a narrow edge in the other colour
          // along the top.
          vec3 cc = uHasStripe > 0.5 ? uStripe : uShirt;
          vec3 edge = uHasStripe > 0.5 ? uShirt : uStripe;
          diffuseColor.rgb = vBind.y > 1.571 ? edge : cc;
        } else if (kitR < 0.5) {
          diffuseColor.rgb *= uSkinTint;
        } else {
          vec3 kc;
          if (kitR < 1.5) {
            float st = step(0.5, fract(vCloth.x * 9.0 + 0.25));
            kc = mix(uShirt, uStripe, st * uHasStripe);
            // Polo placket: a short plain strip down the front from the collar, with a thin
            // edge line in the stripe colour.
            if (vBind.z > 0.0 && vBind.y > 1.46 && abs(vBind.x) < 0.022) {
              kc = abs(vBind.x) < 0.004 ? uShirt : uStripe;
            }
            // Shirt number on the back.
            if (vCloth.z < -0.02) {
              vec2 nuv = vec2(0.5 - vCloth.x / 0.27, (vCloth.y - 1.1) / 0.27);
              if (nuv.x > 0.0 && nuv.x < 1.0 && nuv.y > 0.0 && nuv.y < 1.0) {
                kc = mix(kc, uNumberColor, texture2D(uNumber, nuv).a);
              }
            }
          } else if (kitR < 2.5) kc = uShirt;
          else if (kitR < 3.5) kc = uShorts;
          else if (kitR < 4.5) kc = uSocks;
          else kc = vBind.y < 0.035 ? vec3(0.93) : uShoes;   // shoe with a white sole
          diffuseColor.rgb = kc;
        }`,
      )
      // No muscle relief under the kit (the shirt hangs loose); skin keeps the model's detail.
      // (The chunk is expanded here: its text isn't in the shader yet when this runs.)
      .replace(
        '#include <normal_fragment_maps>',
        THREE.ShaderChunk.normal_fragment_maps.replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * (kitR > 0.5 ? 0.0 : 1.0);'),
      )
      // Rim light: a thin bright edge along the silhouette, as with sunlight from behind on TV.
      // It makes players stand out from the turf for a handful of instructions per pixel. Not on
      // the face and neck: the underside of the jaw turns away from the camera and got a blue-white
      // glow there, like a chin strap (the hair outlines the head anyway).
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        {
          float facing = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
          float rim = (kitR < 0.5 && vBind.y > 1.55) ? 0.0 : 0.4;
          totalEmissiveRadiance += vec3(0.62, 0.72, 0.85) * (facing * facing * facing) * rim * (1.0 - 0.5 * step(0.001, uGlow));
          // Fluo under the blacklight: the kit glows in its own colour (glow.ts).
          if (kitR > 0.5) totalEmissiveRadiance += diffuseColor.rgb * uGlow;
        }`,
      )
  }
  m.customProgramCacheKey = () => 'kit-body-v17'
  return m
}

export interface BodyPose {
  /** Pelvis position in the player's local frame (+X forward, +Y up, +Z right). */
  hip: THREE.Vector3
  lean: number
  yaw: number
  tilt: number
  headYaw: number
  /** Hand targets [left, right], player-local. */
  hands: [THREE.Vector3, THREE.Vector3]
  /** Foot (shoe centre) targets [left, right], player-local. */
  feet: [THREE.Vector3, THREE.Vector3]
  /** Toe angle per foot in radians (positive = toes up). */
  footPitch?: [number, number]
  /**
   * Stick shaft direction (player-local, from the top end to the blade). With it, a hand whose
   * `grip` is above 0.5 closes round the shaft at its target point instead of reaching for it.
   */
  shaft?: THREE.Vector3
  /** Per hand [left, right]: 1 = fist round the stick, 0 = open and flat. Default 1. */
  grip?: [number, number]
  /** Per hand: which way an open palm faces (player-local). Default: towards the body. */
  palms?: [THREE.Vector3 | null, THREE.Vector3 | null]
}

const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _c = new THREE.Vector3()
const _d = new THREE.Vector3()
const _q = new THREE.Quaternion()
const _pw = new THREE.Quaternion()
const _pwi = new THREE.Quaternion()
const _rq = new THREE.Quaternion()
const _rqi = new THREE.Quaternion()
const _e = new THREE.Euler()

const _rootInv = new THREE.Matrix4()
const _m = new THREE.Matrix4()
const _v = new THREE.Vector3()
const _pole = new THREE.Vector3()
const _hip = new THREE.Quaternion()
const _tot = new THREE.Quaternion()
const _step = new THREE.Quaternion()
const _q2 = new THREE.Quaternion()
const _obj = new THREE.Quaternion()
const _hx = new THREE.Vector3()
const _hy = new THREE.Vector3()
const _hz = new THREE.Vector3()
const _hp = new THREE.Vector3()
const _fa = new THREE.Vector3()
const _hm = new THREE.Matrix4()
const _hq = new THREE.Quaternion()
const _hq2 = new THREE.Quaternion()
const _wrist = new THREE.Vector3()
const _shoulder = new THREE.Vector3()
const _Z = new THREE.Vector3(0, 0, 1)

/**
 * Turn `bone` about the world axis `axis` (unit, through the bone's own joint) by `angle`.
 * Used to roll the forearm: the wrist sits on that axis, so it stays where the IK put it.
 */
function roll(bone: THREE.Object3D, axis: THREE.Vector3, angle: number): void {
  rotWorld(bone, _hq2.setFromAxisAngle(axis, angle))
}

/** Signed angle (radians) about `axis` that turns `from` onto `to`, both projected off the axis. */
function angleAbout(from: THREE.Vector3, to: THREE.Vector3, axis: THREE.Vector3): number {
  const a = _t1.copy(from).addScaledVector(axis, -from.dot(axis))
  const b = _t2.copy(to).addScaledVector(axis, -to.dot(axis))
  if (a.lengthSq() < 1e-8 || b.lengthSq() < 1e-8) return 0
  return Math.atan2(_t3.crossVectors(a, b).dot(axis), a.dot(b))
}
const _t1 = new THREE.Vector3()
const _t2 = new THREE.Vector3()
const _t3 = new THREE.Vector3()

/** Most the shoulder (clavicle) swings towards a far hand target (radians). */
/** Share of the forward lean taken by the pelvis (the rest bends the spine). */
const HIP_HINGE = 0.55
const MAX_SHOULDER_REACH = 0.3
/** Most the forearm turns about its own axis (radians); beyond this the wrist would look broken. */
const MAX_FOREARM_ROLL = 1.7
/** Shaft centre seen from the wrist joint when the fist is closed: along the hand, and off the palm. */
const FIST_ALONG = 0.068
const FIST_OFF_PALM = 0.024

/** Finger joint bends (radians) for a fist round the stick, and for a relaxed open hand. */
const CURL_GRIP = [1.15, 1.35, 0.9]
const CURL_OPEN = [0.06, 0.1, 0.06]
/** Thumb joints [base, middle, tip]: how far each swings in to wrap the shaft (radians). */
const THUMB_WRAP = [0.75, 0.75, 0.6]
/*
 * The realistic hands close round a hockey shaft (about 3.5 x 2.5 cm) as a real grip does: the
 * knuckles bend about 60°, the middle joints about 80° and the tips about 40°, so the fingers lie
 * round the shaft instead of clenching into a fist beside it (angles on top of the rest pose).
 */
const REAL_CURL_GRIP = [0.75, 1.3, 0.65]
/**
 * Where the shaft runs through that closed hand, as fractions of the wrist-to-knuckle length:
 * along the fingers (just short of the knuckles) and off the palm towards the fingers.
 */
const REAL_FIST_ALONG = 0.9
/**
 * The shaft runs diagonally across a real grip, from the heel of the hand to the base of the
 * index finger (more so in the top hand): the fingers lean that far (radians) towards the blade.
 * The wrist then follows the forearm instead of bending sharply.
 */
const REAL_GRIP_DIAGONAL = [0.8, 0.45]
const REAL_FIST_OFF_PALM = 0.24
/**
 * The realistic thumb round the shaft, per hand [top, bottom] and joint: the direction each thumb
 * bone points, in the hand's frame (x out of the palm, y along the fingers, z towards the thumb;
 * the shaft runs along z tilted towards y by REAL_GRIP_DIAGONAL). The thumb comes up from the
 * heel of the hand, wraps round the far side of the shaft and lies along it towards the blade,
 * its tip against the index finger; in the bottom hand it wraps further round.
 */
const REAL_THUMB_DIRS: [number, number, number][][] = [
  [
    [0.45, 0.85, 0.27],
    [0.73, 0.61, -0.32],
    [0.15, 0.7, 0.7],
  ],
  [
    [0.45, 0.85, 0.27],
    [0.75, 0.55, -0.35],
    [0.3, 0.45, 0.84],
  ],
]

/** Recompute one object's world matrix from its (already fresh) parent. */
function upd(o: THREE.Object3D): void {
  o.updateWorldMatrix(false, false)
}
const _unscaled = new THREE.Matrix4()
/**
 * World rotation read straight from the cached world matrix. The only scale in this rig is a child's
 * height (BodyLook.stature), the same every way: taken out first, or the rotation comes out wrong.
 */
function wq(o: THREE.Object3D, out: THREE.Quaternion): THREE.Quaternion {
  const e = o.matrixWorld.elements
  const k = e[0] * e[0] + e[1] * e[1] + e[2] * e[2]
  if (Math.abs(k - 1) < 1e-3) return out.setFromRotationMatrix(o.matrixWorld)
  return out.setFromRotationMatrix(_unscaled.copy(o.matrixWorld).multiplyScalar(1 / Math.sqrt(k)))
}
function wpos(o: THREE.Object3D, out: THREE.Vector3): THREE.Vector3 {
  return out.setFromMatrixPosition(o.matrixWorld)
}
/** Rotate a bone by a world-space rotation; parent must be up to date. */
/**
 * glTF gives every skinned mesh of a body its own copy of the skeleton, and the renderer works out
 * and uploads each copy every frame (about 8 per realistic player). The meshes of one body share
 * one skeleton instead: the same bones and bind pose, so nothing changes on screen.
 */
function shareSkeleton(root: THREE.Object3D): void {
  let shared: THREE.Skeleton | null = null
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh) return
    const s = mesh.skeleton
    if (!shared) shared = s
    else if (s !== shared && sameSkeleton(s, shared)) mesh.skeleton = shared
  })
}

function sameSkeleton(a: THREE.Skeleton, b: THREE.Skeleton): boolean {
  if (a.bones.length !== b.bones.length) return false
  for (let i = 0; i < a.bones.length; i++) {
    if (a.bones[i] !== b.bones[i]) return false
    const x = a.boneInverses[i].elements
    const y = b.boneInverses[i].elements
    for (let k = 0; k < 16; k++) if (Math.abs(x[k] - y[k]) > 1e-5) return false
  }
  return true
}

/** Is a mesh under `o` drawn (it and everything above it up to `o` visible)? */
function drawsSomething(o: THREE.Object3D): boolean {
  if (!o.visible) return false
  if ((o as THREE.Mesh).isMesh) return true
  return o.children.some(drawsSomething)
}

function rotWorld(bone: THREE.Object3D, delta: THREE.Quaternion): void {
  wq(bone.parent as THREE.Object3D, _pw)
  _pwi.copy(_pw).invert()
  bone.quaternion.premultiply(_pw).premultiply(delta).premultiply(_pwi)
  upd(bone)
}
/** Turn a bone so its child joint points at a world position (bone must be up to date). */
function aimFresh(bone: THREE.Object3D, child: THREE.Object3D, target: THREE.Vector3): void {
  upd(child)
  wpos(bone, _a)
  wpos(child, _b)
  _c.subVectors(_b, _a).normalize()
  _d.subVectors(target, _a).normalize()
  _q.setFromUnitVectors(_c, _d)
  rotWorld(bone, _q)
  upd(child)
}

/** Two-bone IK in a plane given by a pole direction. Writes the middle joint and reachable end. */
function ik(a: THREE.Vector3, target: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3, mid: THREE.Vector3, end: THREE.Vector3): void {
  const dir = _c.subVectors(target, a)
  let dist = dir.length()
  if (dist < 1e-5) dir.set(0, -1, 0)
  else dir.divideScalar(dist)
  dist = Math.min(Math.max(dist, Math.abs(l1 - l2) + 0.02), l1 + l2 - 0.002)
  const cosA = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist)
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA))
  const perp = _d.copy(pole).addScaledVector(dir, -pole.dot(dir))
  if (perp.lengthSq() < 1e-6) perp.set(1, 0, 0)
  perp.normalize()
  mid.copy(a).addScaledVector(dir, l1 * cosA).addScaledVector(perp, l1 * sinA)
  end.copy(a).addScaledVector(dir, dist)
}

const DRIVEN = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head', 'clavicle_l', 'clavicle_r', 'upperarm_l', 'lowerarm_l', 'hand_l', 'upperarm_r', 'lowerarm_r', 'hand_r', 'thigh_l', 'calf_l', 'foot_l', 'thigh_r', 'calf_r', 'foot_r']
const FINGERS = ['index', 'middle', 'ring', 'pinky']

export class ModelBody {
  private mask: THREE.Object3D | null = null
  /** The skeleton's top bones, and the things hung on bones (see showBones). */
  private readonly boneRoots: THREE.Object3D[] = []
  private readonly onBones: THREE.Object3D[] = []
  readonly object: THREE.Object3D
  /**
   * The body's size against the figure the poses were made for (rig.ts: the stick, the stance and
   * the stride are in that figure's metres; its head joint at MALE_HEAD). 1 for the adults, who
   * have always been posed so (the realistic men and women are a little taller and shorter); a
   * child's model about 0.8. `pose` takes its targets in the poses' metres and scales them to the
   * body, and what it gives back (hipHeight, shoulders, armReach) is in those metres too, so the
   * rig works out a child's pose as an adult's and the child does it at its own size.
   */
  readonly size: number
  /** Height of the pelvis joint when standing, in the poses' metres (see `size`). */
  readonly hipHeight: number
  private readonly bones = new Map<string, THREE.Bone>()
  private readonly rest = new Map<string, THREE.Quaternion>()
  private readonly restPelvis = new THREE.Vector3()
  private readonly footRest: [THREE.Quaternion, THREE.Quaternion]
  private readonly upperArm: number
  private readonly foreArm: number
  private readonly thigh: number
  private readonly shin: number
  private readonly ankleH: number
  private readonly mid = new THREE.Vector3()
  private readonly end = new THREE.Vector3()
  private readonly tmp = new THREE.Vector3()
  private readonly shaftDir = new THREE.Vector3()
  private readonly handDir = new THREE.Vector3()
  private readonly wantQ = new THREE.Quaternion()
  private readonly gripAt = new THREE.Vector3()
  private readonly topGrip = new THREE.Vector3()
  /** Where the top (left) hand ended up on the shaft this pose, if it holds the stick. */
  private readonly topTarget = new THREE.Vector3()
  private topHeld = false
  /** Eyes and eyebrows: only worth drawing when the camera is close. */
  private readonly detail: THREE.Object3D[] = []
  private detailOn = true
  /** Model object down to the pelvis's parent: refreshed once per pose. */
  private readonly chain: THREE.Object3D[] = []
  /** Finger and thumb joints per hand [left, right] (with the local axis each bends about), and the curl they were last set to. */
  private readonly hands: {
    fingers: { bone: THREE.Bone; rest: THREE.Quaternion; joint: number; axis: THREE.Vector3 }[]
    thumbs: { bone: THREE.Bone; rest: THREE.Quaternion; axis: THREE.Vector3; grip: THREE.Quaternion | null }[]
    curl: number
  }[] = []
  /** Where the shaft runs through a closed hand: along the fingers from the wrist, and off the palm. */
  private fistAlong = FIST_ALONG
  private fistOffPalm = FIST_OFF_PALM
  /** Finger curl angles of the closed hand, per joint. */
  private curlGrip = CURL_GRIP
  private gripDiagonal = [0, 0]
  /**
   * Per hand: the turn from the frame the hand code works in (Y along the fingers, Z to the thumb
   * side) to the hand bone's own axes, and back. Identity on the Quaternius skeleton, which has
   * those axes; measured on the realistic one.
   */
  private readonly handFix: [THREE.Quaternion, THREE.Quaternion] = [new THREE.Quaternion(), new THREE.Quaternion()]
  private readonly handFixInv: [THREE.Quaternion, THREE.Quaternion] = [new THREE.Quaternion(), new THREE.Quaternion()]
  /** Shoulder joints [left, right] in the player's frame, from the last pose (the poses' metres). */
  readonly shoulders: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(0.1, 1.3, -0.2), new THREE.Vector3(0.1, 1.3, 0.2)]
  /** Shoulder-to-wrist length plus the half fist that wraps the stick (the poses' metres). */
  get armReach(): number {
    return (this.upperArm + this.foreArm) / this.size + 0.06
  }
  /** The pose's targets scaled to the body (see `size`). */
  private readonly hipAt = new THREE.Vector3()
  private readonly handsAt: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()]
  private readonly feetAt: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()]

  constructor(t: BodyTemplate, look: BodyLook) {
    const real = t.real
    // The realistic keeper is a model of its own (pads and helmet built in Blender), and so is the
    // umpire (trousers, whistle and earpiece).
    const realKeeper = real && look.keeper ? real.keeper : real && look.umpire ? (real.umpire ?? null) : null
    this.object = SkeletonUtils.clone(realKeeper ? realKeeper.scene : t.scene)
    const bodyName = realKeeper ? realKeeper.bodyName : t.bodyName
    let body: THREE.SkinnedMesh | null = null
    const dropped: THREE.Object3D[] = []
    const tone = skinTint(t, look.skin)
    this.object.traverse((o) => {
      if ((o as THREE.Bone).isBone) {
        this.bones.set(o.name, o as THREE.Bone)
        // Bones are posed through their quaternions only: skip three's copy of every change into
        // the Euler angles (`rotation`, never read here), a measurable share of posing 24 players.
        o.quaternion._onChange(noop)
      }
      const mesh = o as THREE.SkinnedMesh
      if (!mesh.isMesh) return
      if (real) {
        mesh.frustumCulled = false
        const part: RealPart = dressReal(real, t.kind, look, mesh, bodyName, tone)
        if (part === 'drop') dropped.push(mesh)
        else if (part === 'detail') this.detail.push(mesh)
        else if (part === 'body') body = mesh
        return
      }
      // Only the body casts a shadow; eyes and eyebrows are too small to matter.
      mesh.castShadow = o.name === t.bodyName
      mesh.frustumCulled = false
      if (o.name === t.bodyName) {
        if (GFX.webgpu) mesh.geometry = gpuKitGeometry(mesh.geometry, look.keeper === true)
        mesh.material = kitMaterial(t, look)
        body = mesh
      }
      else this.detail.push(mesh)
      if (o.name === 'Eyebrows') {
        const m = (mesh.material as THREE.MeshStandardMaterial).clone()
        m.map = null
        m.color.setHex(look.hairColor)
        mesh.material = m
      }
    })
    // Hairstyles and beards this player doesn't have (hidden objects would still be updated).
    for (const o of dropped) o.removeFromParent()
    shareSkeleton(this.object)
    // The low-poly body: its pieces as one mesh (one draw call; see lodmerge.ts).
    if (t.lod) this.tiny = mergeLodBody(this.object, new Set(this.detail))
    // The full body: its plain pieces (glove, socks, a keeper's pads) as one mesh (piecemerge.ts).
    else if (real) mergePlainPieces(this.object, new Set(this.detail))
    // Occlusion, rim light and light through the skin on what doesn't have them yet (playerlight.ts).
    if (real) lightPlayer(this.object, new Set(this.detail))
    // A smaller or taller child: everything measured below (limbs, hips, `size`) follows from it.
    if (t.age === 'child' && look.stature) this.object.scale.setScalar(look.stature)
    this.object.updateMatrixWorld(true)
    const bone = (n: string) => {
      const b = this.bones.get(n)
      if (!b) throw new Error(`model is missing bone ${n}`)
      return b
    }
    const wp = (n: string) => bone(n).getWorldPosition(new THREE.Vector3())
    this.upperArm = wp('upperarm_l').distanceTo(wp('lowerarm_l'))
    this.foreArm = wp('lowerarm_l').distanceTo(wp('hand_l'))
    this.thigh = wp('thigh_l').distanceTo(wp('calf_l'))
    this.shin = wp('calf_l').distanceTo(wp('foot_l'))
    this.ankleH = wp('foot_l').y
    this.size = t.age === 'child' ? wp('Head').y / MALE_HEAD.y : 1
    this.hipHeight = wp('pelvis').y / this.size
    this.restPelvis.copy(bone('pelvis').position)
    for (let o: THREE.Object3D | null = bone('pelvis').parent; o && o !== this.object; o = o.parent) this.chain.unshift(o)
    this.chain.unshift(this.object)
    this.footRest = [bone('foot_l').getWorldQuaternion(new THREE.Quaternion()), bone('foot_r').getWorldQuaternion(new THREE.Quaternion())]
    for (const n of DRIVEN) this.rest.set(n, bone(n).quaternion.clone())

    // Finger and thumb joints with their rest rotations, for curling the hands per pose.
    ;(['l', 'r'] as const).forEach((side, i) => {
      // The palm's direction at rest (and, on the realistic skeleton, the hand bone's axes).
      const palm = new THREE.Vector3()
      const along = (b: THREE.Bone) => {
        const child = b.children.find((c) => (c as THREE.Bone).isBone)
        return child ? child.getWorldPosition(new THREE.Vector3()).sub(b.getWorldPosition(new THREE.Vector3())).normalize() : new THREE.Vector3(0, 1, 0).applyQuaternion(b.getWorldQuaternion(new THREE.Quaternion()))
      }
      if (real) {
        const h = wp(`hand_${side}`)
        const y = wp(`middle_01_${side}`).sub(h).normalize()
        const z = wp(`thumb_01_${side}`).sub(h)
        z.addScaledVector(y, -z.dot(y)).normalize()
        const x = new THREE.Vector3().crossVectors(y, z)
        const virtual = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z))
        this.handFix[i].copy(virtual).invert().multiply(bone(`hand_${side}`).getWorldQuaternion(new THREE.Quaternion()))
        this.handFixInv[i].copy(this.handFix[i]).invert()
        palm.copy(x).multiplyScalar(side === 'l' ? 1 : -1)
      }
      /** The local axis a finger joint bends about to curl towards the palm. */
      const bend = (b: THREE.Bone, fallback: THREE.Vector3) => {
        if (!real) return fallback
        const a = new THREE.Vector3().crossVectors(along(b), palm).normalize()
        return a.applyQuaternion(b.getWorldQuaternion(new THREE.Quaternion()).invert())
      }
      // The model's fingers are spread at rest; in a grip they lie side by side round the shaft.
      // Turn each finger at its knuckle (about the palm's normal) to run parallel to the middle
      // finger, converging a little towards it.
      const handQ = real ? bone(`hand_${side}`).getWorldQuaternion(new THREE.Quaternion()).multiply(this.handFixInv[i]) : null
      const handQi = handQ ? handQ.clone().invert() : null
      const middleZ = real ? wp(`middle_01_${side}`).sub(wp(`hand_${side}`)).applyQuaternion(handQi as THREE.Quaternion).z : 0
      const closeSpread = (b: THREE.Bone) => {
        const q = handQ as THREE.Quaternion
        const d = along(b).applyQuaternion(handQi as THREE.Quaternion)
        const knuckleZ = b.getWorldPosition(new THREE.Vector3()).sub(wp(`hand_${side}`)).applyQuaternion(handQi as THREE.Quaternion).z
        const want = new THREE.Vector3(d.x, d.y, -(knuckleZ - middleZ) * 4).normalize()
        const turn = new THREE.Quaternion().setFromUnitVectors(d.normalize().applyQuaternion(q), want.applyQuaternion(q))
        rotWorld(b, turn)
        b.updateMatrixWorld(true)
      }
      // Realistic fingers all bend about the same axis, square to the middle finger: curled round
      // the shaft they keep converging, so they lie side by side instead of fanning out again.
      const fingerBend = (b: THREE.Bone) => {
        const y = new THREE.Vector3(0, 1, 0).applyQuaternion(handQ as THREE.Quaternion)
        return y.cross(palm).normalize().applyQuaternion(b.getWorldQuaternion(new THREE.Quaternion()).invert())
      }
      const fingers: { bone: THREE.Bone; rest: THREE.Quaternion; joint: number; axis: THREE.Vector3 }[] = []
      for (const f of FINGERS) {
        for (let j = 0; j < 3; j++) {
          const b = this.bones.get(`${f}_0${j + 1}_${side}`)
          if (b && real && j === 0) closeSpread(b)
          if (b) fingers.push({ bone: b, rest: b.quaternion.clone(), joint: j, axis: real ? fingerBend(b) : bend(b, new THREE.Vector3(1, 0, 0)) })
        }
      }
      const thumbs: { bone: THREE.Bone; rest: THREE.Quaternion; axis: THREE.Vector3; grip: THREE.Quaternion | null }[] = []
      for (let j = 1; j <= 3; j++) {
        const b = this.bones.get(`thumb_0${j}_${side}`)
        if (b) thumbs.push({ bone: b, rest: b.quaternion.clone(), axis: bend(b, new THREE.Vector3(0, 0, 1)), grip: null })
      }
      if (real && thumbs.length === 3) {
        // The thumb round the shaft: turn each joint (base first) so its bone points the way
        // REAL_THUMB_DIRS gives in the hand's frame; keep the result as its grip rotation.
        const mirror = side === 'l' ? 1 : -1
        thumbs.forEach((t, j) => {
          const [x, y, z] = REAL_THUMB_DIRS[i][j]
          const want = new THREE.Vector3(x * mirror, y, z).applyQuaternion(handQ as THREE.Quaternion).normalize()
          const turn = new THREE.Quaternion().setFromUnitVectors(along(t.bone), want)
          rotWorld(t.bone, turn)
          t.bone.updateMatrixWorld(true)
        })
        for (const t of thumbs) t.grip = t.bone.quaternion.clone()
        for (const t of thumbs) t.bone.quaternion.copy(t.rest)
        bone(`hand_${side}`).updateMatrixWorld(true)
        if (i === 0) {
          const palmLen = wp(`middle_01_${side}`).distanceTo(wp(`hand_${side}`))
          this.fistAlong = REAL_FIST_ALONG * palmLen
          this.fistOffPalm = REAL_FIST_OFF_PALM * palmLen
          this.curlGrip = REAL_CURL_GRIP
          this.gripDiagonal = REAL_GRIP_DIAGONAL
        }
      }
      this.hands.push({ fingers, thumbs, curl: -1 })
    })

    // Hair (authored in model space) follows the head bone.
    const head = bone('Head')
    const headRest = head.matrixWorld.clone().invert()
    const hairMat = new THREE.MeshStandardMaterial({ color: look.hairColor, roughness: 0.8, side: THREE.DoubleSide })
    const attach = new THREE.Group()
    attach.matrixAutoUpdate = false
    attach.matrix.copy(headRest)
    // (A realistic body has its hair and beard in the model, see realbody.ts.)
    if (!look.keeper && !real) attach.add(hairOf(t, look.hair, hairMat))
    // Beard, moustache or stubble (the stubble: the beard, faint).
    const beard = real ? null : look.beard === 'mustache' ? t.moustache : look.beard ? t.beard : null
    if (beard) {
      const b = new THREE.Mesh(beard.geometry, look.beard === 'stubble' ? new THREE.MeshStandardMaterial({ color: look.hairColor, roughness: 0.9, transparent: true, opacity: 0.3, depthWrite: false }) : hairMat)
      if (beard === t.beard) b.applyMatrix4(beard.matrixWorld)
      attach.add(b)
    }
    // The helmet and the face mask are made for the male head; the female head sits a little lower,
    // a child's is smaller (though not as much smaller as the child: CHILD_HEAD).
    const fit = new THREE.Group()
    const headSize = t.age === 'child' ? CHILD_HEAD * (look.stature ?? 1) : 1
    fit.position.copy(wp('Head')).addScaledVector(MALE_HEAD, -headSize)
    fit.scale.setScalar(headSize)
    attach.add(fit)
    if (look.keeper) {
      if (!realKeeper) fit.add(keeperHelmet(look.helmet ?? look.shirt))
    } else {
      this.mask = real ? realFaceMask(t.kind) : faceMask()
      this.mask.visible = false
      if (real) {
        // The slit in front of this model's own eyes: placed by the head bone, as on the simple
        // body, it sat on the forehead with the chin bare.
        const [y, z] = REAL_EYES[`${t.kind}_${t.age === 'child' ? 'child' : 'adult'}`]
        const tall = t.age === 'child' ? (look.stature ?? 1) : 1
        this.mask.position.set(0, y * tall, z * tall).sub(fit.position).divideScalar(headSize).sub(MASK_EYES)
      }
      fit.add(this.mask)
    }
    head.add(attach)

    // Girls and women: a skirt over the shorts (not the keeper, in padded pants). The realistic
    // body has its own, fitted in Blender.
    if (t.kind === 'female' && !look.keeper && body && !real) {
      const b = body as THREE.SkinnedMesh
      const s = skirt(look.shorts, b.skeleton, wp)
      s.bind(b.skeleton, b.bindMatrix)
      b.parent?.add(s)
    }

    // Real shoes on both feet (authored in model space, carried by the foot bones). A realistic
    // body wears its own sports shoes; its keeper gets the kickers.
    for (const s of real ? [] : (['l', 'r'] as const)) {
      const foot = bone(`foot_${s}`)
      const holder = new THREE.Group()
      holder.matrixAutoUpdate = false
      holder.matrix.copy(foot.matrixWorld).invert()
      holder.add(look.keeper ? kicker(s === 'l' ? 1 : -1, look.gear ?? look.shoes) : shoe(s === 'l' ? 1 : -1, look.shoes, false))
      foot.add(holder)
    }

    // The keeper's protection, each piece carried by its bone (authored in model space).
    if (look.keeper && !realKeeper) {
      for (const [name, part] of keeperGear(look.gear ?? look.shirt, look.shirt, wp)) {
        const b = bone(name)
        const holder = new THREE.Group()
        holder.matrixAutoUpdate = false
        holder.matrix.copy(b.matrixWorld).invert()
        holder.add(part)
        b.add(holder)
      }
    }

    // Face +X like the rest of the game (the model faces +Z).
    this.object.rotation.y = Math.PI / 2
    cullAsFigure(this.object)
    // What hangs on the bones (a keeper's helmet, a corner mask, ...) and the skeleton's top bones.
    this.object.traverse((o) => {
      if (!(o as THREE.Bone).isBone) return
      if (!(o.parent as THREE.Bone | null)?.isBone) this.boneRoots.push(o)
      for (const c of o.children) if (!(c as THREE.Bone).isBone) this.onBones.push(c)
    })
    this.showBones()
  }

  /**
   * The skeleton's ~55 bones are not drawn, but three walks them in every pass looking for things
   * to draw (about 2,600 needless visits a frame for 24 players). They are hidden for drawing
   * while nothing visible hangs on them; their matrices, and so the skinning, are kept up to date
   * all the same (three updates hidden objects' matrices too).
   */
  private showBones(): void {
    const show = this.onBones.some(drawsSomething)
    for (const b of this.boneRoots) b.visible = show
  }

  /** Show or hide the small face details (eyes, eyebrows) depending on camera distance. */
  /** Put the face mask on or off (field players defending a penalty corner). */
  setMask(on: boolean): void {
    if (this.mask && this.mask.visible !== on) {
      this.mask.visible = on
      this.showBones()
    }
  }

  /** Fewer triangles for a low-poly body far away (lodmerge.ts). */
  private tiny: ((pixels: number) => void) | null = null
  /** How tall the figure stands in the drawn picture (pixels). */
  setPixels(pixels: number): void {
    this.tiny?.(pixels)
  }

  setDetail(on: boolean): void {
    if (on === this.detailOn) return
    this.detailOn = on
    for (const o of this.detail) o.visible = on
    this.showBones()
  }

  pose(root: THREE.Object3D, p: BodyPose): void {
    if (this.size !== 1) p = this.scaled(p)
    const b = (n: string) => this.bones.get(n) as THREE.Bone
    for (const [n, q] of this.rest) b(n).quaternion.copy(q)
    b('pelvis').position.copy(this.restPelvis)
    // Refresh only the transforms this pose needs, each once, parents first.
    upd(root)
    for (const o of this.chain) upd(o)
    wq(root, _rq)
    _rqi.copy(_rq).invert()
    _rootInv.copy(root.matrixWorld).invert()
    const toLocal = (v: THREE.Vector3) => v.applyMatrix4(_rootInv)
    const toWorld = (v: THREE.Vector3) => v.applyMatrix4(root.matrixWorld)
    /** A rotation given in the player's frame, converted to world space. */
    const local = (x: number, y: number, z: number, out: THREE.Quaternion) => {
      _e.set(x, y, z, 'YZX')
      return out.setFromEuler(_e).premultiply(_rq).multiply(_rqi)
    }

    // Hips: place the pelvis, then bend and twist the spine over three vertebrae.
    const pelvis = b('pelvis')
    const parent = pelvis.parent as THREE.Object3D
    pelvis.position.copy(toWorld(this.tmp.copy(p.hip)).applyMatrix4(_m.copy(parent.matrixWorld).invert()))
    upd(pelvis)
    // Bending forward is mostly a hinge at the hips (the pelvis tips, the back stays fairly
    // straight), as in a hockey player's low stance; the spine takes the rest.
    local(0, p.yaw * 0.3, -p.lean * HIP_HINGE, _hip)
    rotWorld(pelvis, _hip)
    local(p.tilt, p.yaw, -p.lean, _tot)
    _tot.multiply(_hip.invert())
    _step.identity().slerp(_tot, 1 / 3)
    for (const n of ['spine_01', 'spine_02', 'spine_03']) rotWorld(b(n), _step)
    // Head stays more upright than the back and turns towards the ball.
    rotWorld(b('neck_01'), local(0, p.headYaw * 0.4, p.lean * 0.3, _q2))
    rotWorld(b('Head'), local(0, p.headYaw * 0.6, p.lean * 0.3, _q2))

    // Arms: shoulders from the posed spine, elbows bend outwards and down.
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? 'l' : 'r'
      const side = i === 0 ? -1 : 1
      const clavicle = b(`clavicle_${s}`)
      upd(clavicle)
      const upper = b(`upperarm_${s}`)
      upd(upper)
      const lower = b(`lowerarm_${s}`)
      const hand = b(`hand_${s}`)
      // A long reach brings the shoulder forward a little (the shoulder blade slides round).
      wpos(upper, _t1)
      wpos(clavicle, _t2)
      const goal = toWorld(_t3.copy(p.hands[i]))
      const short = _t1.distanceTo(goal) - this.armReach
      if (short > 0) {
        const from = _t1.sub(_t2)
        const to = goal.sub(_t2)
        const len = from.length()
        const axis = _hz.crossVectors(from, to)
        if (axis.lengthSq() > 1e-8 && len > 1e-3) {
          rotWorld(clavicle, _hq2.setFromAxisAngle(axis.normalize(), Math.min(MAX_SHOULDER_REACH, short / len)))
          upd(upper)
        }
      }
      const sh = toLocal(wpos(upper, _shoulder))
      // (For the rig in the poses' metres; `sh` is the body's own.)
      this.shoulders[i].copy(sh).divideScalar(this.size)
      const grip = p.grip?.[i] ?? 1
      const holds = p.shaft !== undefined && grip > 0.5
      if (i === 0) this.topHeld = holds
      this.setCurl(i, holds ? 1 : Math.min(grip, 0.5))
      const reach = (wrist: THREE.Vector3) => {
        ik(sh, wrist, this.upperArm, this.foreArm, _pole.set(-0.35, -0.5, side * 0.9), this.mid, this.end)
        // Copies: mid and end stay in the player's frame for the hand code.
        aimFresh(upper, lower, toWorld(_t3.copy(this.mid)))
        aimFresh(lower, hand, toWorld(_t3.copy(this.end)))
      }
      if (holds) {
        this.holdStick(i, p.hands[i], p.shaft as THREE.Vector3, sh, reach, lower, hand)
        continue
      }
      // Open hand: the wrist stops a hand's length short of the target point.
      const target = _wrist.copy(p.hands[i])
      const back = _v.copy(sh).sub(target)
      target.addScaledVector(back.normalize(), Math.min(0.07, sh.distanceTo(target)))
      reach(target)
      // Roll the forearm so the palm faces the asked way (default: towards the body).
      const palm = p.palms?.[i]
      _hp.copy(palm ?? _Z.set(0, 0, -side)).applyQuaternion(_rq)
      this.forearmAxis(lower, hand)
      wq(hand, _hq).multiply(this.handFixInv[i])
      const now = _hx.set(side < 0 ? 1 : -1, 0, 0).applyQuaternion(_hq)
      const turn = angleAbout(now, _hp, _fa)
      roll(lower, _fa, Math.max(-MAX_FOREARM_ROLL, Math.min(MAX_FOREARM_ROLL, turn)))
      upd(hand)
    }

    // Legs: knees bend forwards; the ankle sits above and a little behind the shoe centre.
    wq(this.object, _obj)
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? 'l' : 'r'
      const side = i === 0 ? -1 : 1
      const thigh = b(`thigh_${s}`)
      upd(thigh)
      const hip = toLocal(wpos(thigh, _v))
      const ankle = this.tmp.copy(p.feet[i])
      ankle.x -= 0.06 * this.size
      ankle.y += this.ankleH - FOOT_Y
      ik(hip, ankle, this.thigh, this.shin, _pole.set(1, 0, side * 0.15), this.mid, this.end)
      aimFresh(thigh, b(`calf_${s}`), toWorld(this.mid))
      const foot = b(`foot_${s}`)
      aimFresh(b(`calf_${s}`), foot, toWorld(this.end))
      // Feet point the way the player faces, rolling from heel to toe with the step.
      wq(foot.parent as THREE.Object3D, _pw)
      foot.quaternion.copy(_pw.invert()).multiply(local(0, 0, p.footPitch?.[i] ?? 0, _q)).multiply(_obj).multiply(this.footRest[i])
      upd(foot)
    }
  }

  /**
   * Close hand `i` round the stick at `g` (player-local). The shaft runs across the palm through
   * the curled fingers with the thumb pointing down the shaft towards the blade, as a hockey stick
   * is held. The forearm rolls (within what a forearm can do) and the wrist bends for the rest.
   */
  private holdStick(
    i: number,
    g: THREE.Vector3,
    shaft: THREE.Vector3,
    sh: THREE.Vector3,
    reach: (wrist: THREE.Vector3) => void,
    lower: THREE.Bone,
    hand: THREE.Bone,
  ): void {
    const left = i === 0
    const s = this.shaftDir.copy(shaft).normalize()
    // The model's arms are shorter than the stick poses assume: slide the hand along the shaft
    // towards the shoulder until the wrist is within reach. Never above the given point for the
    // top hand; the bottom hand stays a fist's width below the top hand. Each try places the
    // wrist as the fist will (beside the shaft, not on it).
    const tMin = left ? 0 : this.topHeld ? this.topGrip.copy(this.topTarget).sub(g).dot(s) + 0.095 : -Infinity
    const toNearest = -_t1.copy(g).sub(sh).dot(s)
    const step = toNearest < 0 ? -0.02 : 0.02
    const arm = this.upperArm + this.foreArm - 0.003
    let t = Math.max(0, tMin)
    for (let k = 0; k < 40; k++) {
      const at = this.gripAt.copy(g).addScaledVector(s, t)
      const dir = this.handDir.copy(at).sub(sh)
      dir.addScaledVector(s, -dir.dot(s))
      if (dir.lengthSq() < 1e-6) break
      dir.normalize()
      const palm = this.palmFor(left, s, _hp)
      const wrist = _t2.copy(at).addScaledVector(dir, -this.fistAlong).addScaledVector(palm, -this.fistOffPalm)
      if (wrist.distanceTo(sh) <= arm) break
      const next = t + step
      if (next < tMin || (step > 0 ? next > toNearest : next < toNearest)) break
      t = next
    }
    g = this.gripAt.copy(g).addScaledVector(s, t)
    if (left) this.topTarget.copy(g)
    // First guess at the hand's direction: from the shoulder to the grip, square to the shaft.
    const along = this.handDir.copy(g).sub(sh)
    along.addScaledVector(s, -along.dot(s))
    if (along.lengthSq() < 1e-6) along.set(1, 0, 0)
    along.normalize()
    reach(_wrist.copy(g).addScaledVector(along, -this.fistAlong))
    // Then follow the forearm as it ended up, place the wrist so the shaft sits in the fist, and
    // settle the arm there.
    this.squareTo(s)
    const palm = this.palmFor(left, s, _hp)
    const diag = this.gripDiagonal[i]
    const cd = Math.cos(diag)
    const sd = Math.sin(diag)
    // The fingers' direction with the diagonal grip: leaning towards the blade.
    const fingers = _t1.copy(this.handDir).multiplyScalar(cd).addScaledVector(s, sd)
    reach(_wrist.copy(g).addScaledVector(fingers, -this.fistAlong).addScaledVector(palm, -this.fistOffPalm))
    // The fingers point from where the wrist really ended up to the shaft, so the fist lands on it.
    const toShaft = _t2.copy(g).addScaledVector(palm, -this.fistOffPalm).sub(this.end)
    toShaft.addScaledVector(s, -toShaft.dot(s))
    if (toShaft.lengthSq() > 1e-6) this.handDir.copy(toShaft.normalize())
    this.palmFor(left, s, palm)
    this.forearmAxis(lower, hand)
    // The hand's wanted orientation: bone Y along the fingers, Z (thumb side) down the shaft,
    // both turned about the palm's normal by the diagonal of the grip.
    _hz.copy(s).multiplyScalar(cd).addScaledVector(this.handDir, -sd)
    _hy.copy(this.handDir).multiplyScalar(cd).addScaledVector(s, sd)
    _hx.crossVectors(_hy, _hz)
    _hm.makeBasis(_hx, _hy, _hz)
    const want = this.wantQ.setFromRotationMatrix(_hm).premultiply(_rq)
    // Roll the forearm towards it first (a wrist can't twist), then bend the wrist for the rest.
    wq(hand, _hq).multiply(this.handFixInv[i])
    const nowPalm = _hx.set(left ? 1 : -1, 0, 0).applyQuaternion(_hq)
    const wantPalm = _hp.copy(palm).applyQuaternion(_rq)
    const turn = angleAbout(nowPalm, wantPalm, _fa)
    roll(lower, _fa, Math.max(-MAX_FOREARM_ROLL, Math.min(MAX_FOREARM_ROLL, turn)))
    upd(hand)
    wq(hand, _hq)
    rotWorld(hand, _hq2.copy(want).multiply(this.handFix[i]).multiply(_hq.invert()))
  }

  /**
   * The pose with its targets scaled from the poses' metres to this body (see `size`), about the
   * player's feet. The feet's lift is scaled, not their height: a foot on the turf stays on it.
   */
  private scaled(p: BodyPose): BodyPose {
    const k = this.size
    const feet = this.feetAt
    for (let i = 0; i < 2; i++) {
      this.handsAt[i].copy(p.hands[i]).multiplyScalar(k)
      const f = p.feet[i]
      feet[i].set(f.x * k, FOOT_Y + (f.y - FOOT_Y) * k, f.z * k)
    }
    return { ...p, hip: this.hipAt.copy(p.hip).multiplyScalar(k), hands: this.handsAt, feet }
  }

  /** Hand direction from the arm as posed now: the forearm's direction, square to the shaft. */
  private squareTo(s: THREE.Vector3): void {
    const f = _hy.copy(this.end).sub(this.mid)
    f.addScaledVector(s, -f.dot(s))
    if (f.lengthSq() > 1e-6) this.handDir.copy(f.normalize())
  }

  /** Palm normal (player-local) for a hand on the shaft `s` with the thumb towards the blade. */
  private palmFor(left: boolean, s: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    // Hand bone axes: Y along the fingers, Z down the shaft; left palm = +X = Y x Z, right = -X.
    out.crossVectors(this.handDir, s)
    return left ? out.normalize() : out.negate().normalize()
  }

  /** World direction of the forearm (elbow to wrist) into `_fa`. */
  private forearmAxis(lower: THREE.Bone, hand: THREE.Bone): void {
    wpos(lower, _t2)
    wpos(hand, _fa)
    _fa.sub(_t2).normalize()
  }

  /** Curl hand `i`'s fingers: 1 = fist round the stick, 0 = open. Skipped when unchanged. */
  private setCurl(i: number, a: number): void {
    const h = this.hands[i]
    if (Math.abs(h.curl - a) < 0.02) return
    h.curl = a
    for (const f of h.fingers) {
      const angle = CURL_OPEN[f.joint] + (this.curlGrip[f.joint] - CURL_OPEN[f.joint]) * a
      // Local X bends a finger joint towards the palm.
      f.bone.quaternion.copy(f.rest).multiply(_q.setFromAxisAngle(f.axis, angle))
    }
    // Thumb: swings in under the palm and wraps the shaft from the other side.
    h.thumbs.forEach((t, j) => {
      t.bone.quaternion.copy(t.rest)
      if (a <= 0) return
      if (t.grip) {
        t.bone.quaternion.slerp(t.grip, a)
        return
      }
      // The thumb's local Z lines up with the fingers' bend axis: same sense as their curl.
      t.bone.quaternion.multiply(_q.setFromAxisAngle(t.axis, THUMB_WRAP[j] * a))
    })
  }
}

/** A trainer: coloured upper, white sole, laces. `side` is +1 for the left foot (+x). */
/** Where the male model's head joint is (the helmet and face mask are made for it). */
const MALE_HEAD = new THREE.Vector3(0, 1.6, -0.017)
/** A child's head against the man's (the face mask's size). */
const CHILD_HEAD = 0.9
/** The eyes of the realistic models (model space, m: height and forward; from their eyelashes). */
const REAL_EYES: Record<string, [number, number]> = { male_adult: [1.769, 0.15], female_adult: [1.542, 0.127], male_child: [1.309, 0.134], female_child: [1.315, 0.11] }
/** Where the eyes behind the face mask's slit are, in the mask's own space (see faceMask). */
const MASK_EYES = new THREE.Vector3(0, 1.7, 0.104)
/** A foot on the turf: its target's height (the shoe's centre) in the poses (rig.ts). */
const FOOT_Y = 0.045

/**
 * The hair for a style. Ponytail and bun are the short cap with a tail or a knot at the back of the
 * head (female head: crown at 1.767 m, back of the head at about z -0.11).
 */
function hairOf(t: BodyTemplate, style: HairStyle, mat: THREE.Material): THREE.Object3D {
  const tied = style === 'ponytail' || style === 'bun'
  const src = t.hair[tied ? 'buzzed' : style] ?? t.hair.buzzed ?? Object.values(t.hair)[0]
  const out = new THREE.Group()
  if (src) {
    const hair = SkeletonUtils.clone(src)
    hair.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      mesh.material = mat
      mesh.castShadow = false
    })
    out.add(hair)
  }
  const h = t.kind === 'female' ? TIED.female : TIED.male
  if (style === 'ponytail') {
    const tail = new THREE.Mesh(ponytailGeometry(h.tieY, h.tieZ), mat)
    out.add(tail)
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.007, 6, 12), new THREE.MeshStandardMaterial({ color: 0x1b1b1f, roughness: 0.6 }))
    band.position.set(0, h.tieY - 0.012, h.tieZ - 0.012)
    band.rotation.x = 0.5
    out.add(band)
  } else if (style === 'bun') {
    const bun = new THREE.Mesh(new THREE.SphereGeometry(0.042, 14, 10), mat)
    bun.scale.set(1, 0.85, 0.9)
    bun.position.set(0, h.tieY + 0.035, h.tieZ - 0.02)
    out.add(bun)
  }
  return out
}

/** Where a ponytail or bun is tied, at the back of the head (model space). */
const TIED = { female: { tieY: 1.69, tieZ: -0.1 }, male: { tieY: 1.74, tieZ: -0.105 } }

/** A ponytail: a tapering tail from the tie, hanging down and a little out behind the neck. */
function ponytailGeometry(tieY: number, tieZ: number): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, tieY, tieZ - 0.01),
    new THREE.Vector3(0, tieY - 0.06, tieZ - 0.055),
    new THREE.Vector3(0, tieY - 0.15, tieZ - 0.065),
    new THREE.Vector3(0, tieY - 0.23, tieZ - 0.045),
  ])
  const segs = 12
  const radial = 8
  const geo = new THREE.TubeGeometry(curve, segs, 0.03, radial, false)
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const c = new THREE.Vector3()
  const v = new THREE.Vector3()
  for (let i = 0; i < pos.count; i++) {
    const u = Math.floor(i / (radial + 1)) / segs
    curve.getPointAt(u, c)
    // Full just below the tie, thin at the tip.
    const r = u < 0.15 ? 0.7 + 2 * u : 1 - 0.75 * ((u - 0.15) / 0.85) ** 1.3
    v.fromBufferAttribute(pos, i).sub(c).multiplyScalar(r).add(c)
    pos.setXYZ(i, v.x, v.y, v.z)
  }
  geo.computeVertexNormals()
  return geo
}

/**
 * A hockey skirt (model space, rest pose, the body faces +Z): from the waist over the hips to the
 * top of the thighs, nearly straight with a slight flare, plain like the Gantoise one. The waist
 * moves with the pelvis; lower down each side follows its thigh more, so a stride doesn't push a
 * leg through it. Sized to the (slimmed) female body with the shorts under it.
 */
function skirt(color: number, skeleton: THREE.Skeleton, wp: (bone: string) => THREE.Vector3): THREE.SkinnedMesh {
  const waist = wp('spine_01').y - 0.03
  const hips = wp('pelvis').y
  const hem = wp('calf_l').y + (wp('thigh_l').y - wp('calf_l').y) * 0.6
  // Rings from the waist down: height, half-width (x), half-depth (z) and centre (z).
  const rings: [number, number, number, number][] = [
    [waist, 0.2, 0.14, -0.025],
    [hips, 0.245, 0.158, -0.028],
    [(hips + hem) / 2, 0.255, 0.162, -0.024],
    [hem, 0.265, 0.166, -0.02],
  ]
  const around = 40
  const pos: number[] = []
  const skinIndex: number[] = []
  const skinWeight: number[] = []
  const pelvis = skeleton.bones.findIndex((b) => b.name === 'pelvis')
  const left = skeleton.bones.findIndex((b) => b.name === 'thigh_l')
  const right = skeleton.bones.findIndex((b) => b.name === 'thigh_r')
  rings.forEach(([y, rx, rz, cz], k) => {
    const down = k / (rings.length - 1)
    for (let i = 0; i <= around; i++) {
      const a = (i / around) * Math.PI * 2
      const sx = Math.sin(a)
      pos.push(sx * rx, y, cz + Math.cos(a) * rz)
      const leg = down ** 1.5 * 0.6
      // The left thigh is on the +x side.
      const wl = leg * (0.5 + 0.5 * sx)
      const wr = leg * (0.5 - 0.5 * sx)
      skinIndex.push(pelvis, left, right, 0)
      skinWeight.push(1 - wl - wr, wl, wr, 0)
    }
  })
  const index: number[] = []
  for (let k = 0; k < rings.length - 1; k++) {
    for (let i = 0; i < around; i++) {
      const a = k * (around + 1) + i
      const b = a + around + 1
      index.push(a, b, a + 1, a + 1, b, b + 1)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4))
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4))
  geo.setIndex(index)
  geo.computeVertexNormals()
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.75, side: THREE.DoubleSide }))
  mesh.castShadow = true
  mesh.frustumCulled = false
  return mesh
}

function shoe(side: number, color: number, keeper: boolean): THREE.Object3D {
  const g = new THREE.Group()
  const k = keeper ? 1.25 : 1
  const x = side * 0.114
  const upperMat = new THREE.MeshStandardMaterial({ color, roughness: 0.5 })
  const upper = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), upperMat)
  upper.scale.set(0.058 * k, 0.05 * k, 0.15)
  upper.position.set(x, 0.058, 0.025)
  upper.castShadow = true
  g.add(upper)
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.05 * k, 0.056 * k, 0.07, 12), upperMat)
  collar.position.set(x, 0.09, -0.07)
  g.add(collar)
  const sole = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 8), new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.6 }))
  sole.scale.set(0.062 * k, 0.018, 0.158)
  sole.position.set(x, 0.016, 0.025)
  g.add(sole)
  const laces = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.008, 0.09), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 }))
  laces.position.set(x, 0.1, 0.035)
  laces.rotation.x = -0.45
  g.add(laces)
  // One draw call per shoe instead of four.
  mergeParts(g, 0.5)
  return g
}

/** The white face mask field players wear to defend a penalty corner (model space: face towards +z). */
function faceMask(): THREE.Object3D {
  const g = new THREE.Group()
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(0.128, 18, 12, Math.PI / 2 - Math.PI / 2.7, Math.PI / 1.35, Math.PI * 0.3, Math.PI * 0.42),
    new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.35, side: THREE.DoubleSide }),
  )
  shell.position.set(0, 1.675, 0.012)
  g.add(shell)
  // The eye opening, and the strap round the back of the head.
  const slit = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.022, 0.02), new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.5 }))
  slit.position.set(0, 1.7, 0.134)
  g.add(slit)
  const strap = new THREE.Mesh(new THREE.TorusGeometry(0.112, 0.008, 6, 24), new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.7 }))
  strap.rotation.x = Math.PI / 2
  strap.position.set(0, 1.7, 0.015)
  g.add(strap)
  return g
}

/**
 * The same mask for a realistic body: from the forehead to the chin, the eye opening curved along
 * the shell, and the strap close round the head (the women's is shorter from front to back).
 */
function realFaceMask(kind: BodyKind): THREE.Object3D {
  const g = new THREE.Group()
  const half = Math.PI / 2.7
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(0.128, 24, 12, Math.PI / 2 - half, half * 2, Math.PI * 0.36, Math.PI * 0.38),
    new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.35, side: THREE.DoubleSide }),
  )
  shell.scale.y = 1.25
  shell.position.set(0, 1.675, 0.012)
  const slit = new THREE.Mesh(
    new THREE.SphereGeometry(0.1292, 16, 2, Math.PI / 2 - 0.62, 1.24, Math.PI * 0.43, Math.PI * 0.044),
    new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.5, side: THREE.DoubleSide }),
  )
  slit.scale.y = 1.25
  slit.position.copy(shell.position)
  const front = 0.08
  const back = kind === 'male' ? -0.108 : -0.086
  const strap = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.005, 6, 28), new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.7 }))
  strap.rotation.x = Math.PI / 2
  strap.scale.set(1, (front - back) / 0.18, 2)
  strap.position.set(0, 1.7, (front + back) / 2)
  g.add(shell, slit, strap)
  return g
}

/** Keeper padding: one colour, a little shine. */
function padMat(color: number, roughness = 0.45): THREE.MeshStandardMaterial {
  // Glow-in-the-dark: the keeper's pads are fluo too.
  return glowing() ? new THREE.MeshStandardMaterial({ color, roughness, emissive: color, emissiveIntensity: 0.7 }) : new THREE.MeshStandardMaterial({ color, roughness })
}

const DARK_PAD = 0x1c1d21

/** A colour made darker (`f` < 1) or lighter. */
function shade(color: number, f: number): number {
  return new THREE.Color(color).multiplyScalar(f).getHex()
}

/** A piece lying along the segment from `a` to `b` (its local y), centred between them plus `shift`. */
function along(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, shift = new THREE.Vector3()): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(b, a).normalize()
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir)
  mesh.position.addVectors(a, b).multiplyScalar(0.5).add(shift)
  return mesh
}

/**
 * The keeper's protection, in model space (rest pose: facing +z, the left side at +x), as
 * [bone, piece] pairs: leg guards on the shins, padded sleeves and elbow pads on the arms, big
 * shoulders under the smock, thigh guards, a glove holding the stick on the right hand and the
 * flat hand protector on the left. `wp` gives a bone's rest position.
 */
function keeperGear(gear: number, shirt: number, wp: (bone: string) => THREE.Vector3): [string, THREE.Object3D][] {
  const out: [string, THREE.Object3D][] = []
  const group = (name: string, ...parts: THREE.Mesh[]) => {
    const g = new THREE.Group()
    for (const m of parts) {
      m.castShadow = true
      g.add(m)
    }
    mergeParts(g, 0.45)
    out.push([name, g])
  }
  for (const s of ['l', 'r'] as const) {
    const side = s === 'l' ? 1 : -1
    // Leg guard: a thick, wide slab down the front of the shin from above the knee to the
    // kicker, with a raised panel down the middle and a roll round the knee.
    const knee = wp(`calf_${s}`)
    const ankle = wp(`foot_${s}`)
    const up = new THREE.Vector3().subVectors(knee, ankle).normalize()
    const top = knee.clone().addScaledVector(up, 0.13)
    const bottom = ankle.clone().addScaledVector(up, 0.06)
    const len = top.distanceTo(bottom)
    // Well in front of the shin (the leg itself stays behind it), wrapping round its sides.
    const slab = along(new THREE.Mesh(new RoundedBoxGeometry(0.21, len, 0.13, 3, 0.05), padMat(gear)), bottom, top, new THREE.Vector3(0, 0, 0.085))
    const ridge = along(new THREE.Mesh(new RoundedBoxGeometry(0.085, len * 0.8, 0.03, 2, 0.012), padMat(shade(gear, 0.8))), bottom, top, new THREE.Vector3(0, -0.01, 0.152))
    const roll = new THREE.Mesh(new RoundedBoxGeometry(0.23, 0.1, 0.15, 3, 0.045), padMat(gear))
    roll.position.copy(top).addScaledVector(up, -0.06).add(new THREE.Vector3(0, 0, 0.09))
    roll.quaternion.copy(slab.quaternion)
    group(`calf_${s}`, slab, ridge, roll)

    // Padded overpants: thick dark thigh guards down to the knee.
    const hip = wp(`thigh_${s}`)
    const thighFrom = hip.clone().lerp(knee, 0.3)
    // Down over the knee, so no skin shows between the pants and the leg guard.
    const thighTo = knee.clone().addScaledVector(new THREE.Vector3().subVectors(knee, hip).normalize(), 0.06)
    const thigh = along(new THREE.Mesh(new THREE.CapsuleGeometry(0.095, thighFrom.distanceTo(thighTo) * 0.85, 4, 12), padMat(DARK_PAD, 0.7)), thighFrom, thighTo, new THREE.Vector3(0, 0, 0.01))
    group(`thigh_${s}`, thigh)

    // Arms: padded sleeves with an elbow pad, and a big shoulder under the smock.
    const shoulder = wp(`upperarm_${s}`)
    const elbow = wp(`lowerarm_${s}`)
    const wrist = wp(`hand_${s}`)
    const upperLen = shoulder.distanceTo(elbow)
    const foreLen = elbow.distanceTo(wrist)
    const upper = along(new THREE.Mesh(new THREE.CapsuleGeometry(0.062, upperLen * 0.55, 4, 10), padMat(DARK_PAD, 0.6)), shoulder, elbow)
    const shoulderPad = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), padMat(shirt, 0.62))
    shoulderPad.scale.set(0.11, 0.085, 0.12)
    shoulderPad.position.copy(shoulder).add(new THREE.Vector3(-side * 0.01, 0.035, 0))
    const elbowPad = new THREE.Mesh(new THREE.SphereGeometry(0.072, 12, 10), padMat(DARK_PAD, 0.5))
    elbowPad.position.copy(elbow)
    group(`upperarm_${s}`, upper, shoulderPad)
    const fore = along(new THREE.Mesh(new THREE.CapsuleGeometry(0.058, foreLen * 0.6, 4, 10), padMat(DARK_PAD, 0.6)), elbow, wrist)
    group(`lowerarm_${s}`, fore, elbowPad)

    // Hands: towards the middle finger from the wrist.
    const knuckle = wp(`middle_01_${s}`)
    const dir = new THREE.Vector3().subVectors(knuckle, wrist).normalize()
    const hand = wrist.clone().addScaledVector(dir, 0.07)
    const glove = new THREE.Mesh(new RoundedBoxGeometry(0.2, 0.13, 0.15, 3, 0.05), padMat(gear))
    glove.quaternion.setFromUnitVectors(new THREE.Vector3(side, 0, 0), dir)
    glove.position.copy(hand)
    if (s === 'r') {
      // Right: the rounded glove that holds the stick, with a dark cuff.
      const cuff = along(new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.072, 0.09, 12), padMat(DARK_PAD, 0.6)), wrist.clone().addScaledVector(dir, -0.07), wrist.clone().addScaledVector(dir, 0.01))
      group(`hand_${s}`, glove, cuff)
    } else {
      // Left: the flat hand protector, a broad padded board on the back of the hand reaching
      // past the wrist, with a ridge round its face.
      const board = new THREE.Mesh(new RoundedBoxGeometry(0.33, 0.07, 0.24, 3, 0.025), padMat(gear))
      board.quaternion.copy(glove.quaternion)
      board.position.copy(hand).addScaledVector(dir, -0.02).add(new THREE.Vector3(0, 0.085, 0))
      const face = new THREE.Mesh(new RoundedBoxGeometry(0.25, 0.02, 0.16, 2, 0.008), padMat(shade(gear, 0.8)))
      face.quaternion.copy(glove.quaternion)
      face.position.copy(board.position).add(new THREE.Vector3(0, 0.04, 0))
      group(`hand_${s}`, glove, board, face)
    }
  }
  return out
}

/** The keeper's kickers: big padded boots over the shoes, with a dark sole and strap. `side` +1 = left. */
function kicker(side: number, color: number): THREE.Object3D {
  const g = new THREE.Group()
  const x = side * 0.114
  // Long enough to cover the heel too.
  const body = new THREE.Mesh(new RoundedBoxGeometry(0.17, 0.15, 0.41, 3, 0.055), padMat(color))
  body.position.set(x, 0.08, 0.015)
  body.castShadow = true
  const toe = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), padMat(color))
  toe.scale.set(0.085, 0.07, 0.07)
  toe.position.set(x, 0.07, 0.2)
  const sole = new THREE.Mesh(new RoundedBoxGeometry(0.165, 0.03, 0.4, 2, 0.012), padMat(DARK_PAD, 0.7))
  sole.position.set(x, 0.013, 0.015)
  const strap = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.02, 0.05), padMat(DARK_PAD, 0.7))
  strap.position.set(x, 0.158, -0.01)
  g.add(body, toe, sole, strap)
  mergeParts(g, 0.45)
  return g
}

function keeperHelmet(color: number): THREE.Object3D {
  const g = new THREE.Group()
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(0.15, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.6),
    new THREE.MeshStandardMaterial({ color, roughness: 0.3 }),
  )
  shell.position.set(0, 1.72, -0.01)
  shell.castShadow = true
  g.add(shell)
  const cage = new THREE.Mesh(
    new THREE.SphereGeometry(0.155, 12, 10, Math.PI / 2 - Math.PI / 2.4, Math.PI / 1.2, Math.PI * 0.32, Math.PI * 0.45),
    new THREE.MeshStandardMaterial({ color: 0xdddddd, wireframe: true }),
  )
  cage.position.set(0, 1.7, 0.01)
  g.add(cage)
  // The throat guard hanging under the cage.
  const throat = new THREE.Mesh(new RoundedBoxGeometry(0.11, 0.075, 0.014, 2, 0.006), new THREE.MeshStandardMaterial({ color, roughness: 0.35 }))
  throat.position.set(0, 1.535, 0.115)
  throat.rotation.x = 0.25
  g.add(throat)
  return g
}
