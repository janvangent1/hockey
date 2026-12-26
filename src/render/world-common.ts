import * as THREE from 'three'
import { worldUV } from './surfaces'
import type { Match } from '../sim/match'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

/*
 * What the parts of the ground share: the two venues and their colours, the club colours, a
 * seeded random generator, materials and canvas helpers, a few buildings and trees, and the
 * merging of static meshes into a few draw calls.
 */

export type VenueId = 'gantoise' | 'hall'

export interface Venue {
  id: VenueId
  label: string
  blurb: string
  turfA: string
  turfB: string
  runoff: number
  surround: number
  skyTop: number
  skyHorizon: number
  fog: number
  sun: number
  sunIntensity: number
  sunPos: [number, number, number]
  /** Sky light of the cheap stadium materials (from LAMBERT_LEVEL), which take no environment. */
  hemi: number
  hemiIntensity: number
  /** Strength of the environment's light (envlight.ts: its sky has a mean radiance of about 1). */
  env: number
  /** A soft second light from the other side (the sky opposite the sun). */
  fill: number
  boardBg: string
  boardAccent: string
  /** Text colour on the boards. */
  boardFg: string
  /** Colour of the lines (default white). */
  lines?: string
}

/** Venue colours and light. Tweak these to restyle a ground. */
export const VENUES: Record<VenueId, Venue> = {
  gantoise: {
    id: 'gantoise',
    label: 'Gantoise',
    blurb: 'Het Gantoise-stadion: blauw veld, clubhuis en tribune',
    turfA: '#1764c5',
    turfB: '#1661c0',
    runoff: 0x1661c0,
    surround: 0x5b8a4a,
    skyTop: 0x2f78d6,
    skyHorizon: 0xd8e9f6,
    fog: 0xcfe0ee,
    sun: 0xffeedb,
    sunIntensity: 3.4,
    sunPos: [-30, 62, -34],
    hemi: 0xdbeaff,
    hemiIntensity: 1.1,
    env: 0.3,
    fill: 0,
    boardBg: '#ffffff',
    boardAccent: '#1e60d4',
    boardFg: '#14325a',
  },

  hall: {
    id: 'hall',
    label: 'Blaashal',
    blurb: 'Zaalhockey in de opblaashal',
    turfA: '#356ea8',
    turfB: '#356ea8',
    runoff: 0xd9d2c3,
    surround: 0xcfc8b8,
    skyTop: 0x2f78d6,
    skyHorizon: 0xeef3f7,
    fog: 0xeef3f7,
    sun: 0xffffff,
    sunIntensity: 1.6,
    sunPos: [4, 60, 8],
    hemi: 0xffffff,
    hemiIntensity: 1.5,
    env: 0.9,
    fill: 0.3,
    boardBg: '#ffffff',
    boardAccent: '#1e60d4',
    boardFg: '#14325a',
  },
}

export const NORTH = 0x6cc0f0 // Gantoise light blue
/** The opponent's colour and name (on the boards, the corner flags and in the crowd), set by buildWorld. */
export const OPP = {
  shirt: 0xd62839, text: 'TEGENSTANDER', fg: '#ffffff',
  /** The kit's shorts and socks (the substitutes on the bench, sideline.ts). */
  shorts: 0x1a1a1a, socks: 0xd62839,
}

export function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function std(color: number, roughness = 0.8, metalness = 0): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness })
}

export function canvas2d(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')
  if (!g) throw new Error('canvas')
  return [c, g]
}

export function noisePattern(ctx: CanvasRenderingContext2D, seed: number): CanvasPattern {
  const size = 256
  const [c, g] = canvas2d(size, size)
  const img = g.createImageData(size, size)
  const rand = mulberry32(seed)
  for (let i = 0; i < img.data.length; i += 4) {
    const v = rand() * 255
    img.data[i] = v
    img.data[i + 1] = v
    img.data[i + 2] = v
    img.data[i + 3] = 255
  }
  g.putImageData(img, 0, 0)
  const pattern = ctx.createPattern(c, 'repeat')
  if (!pattern) throw new Error('pattern')
  return pattern
}
/**
 * Where a tennis or padel court lies in the world: its centre and how it is turned. In the
 * court's own frame (see racket/sim.ts) z runs along the court and the near side is z < 0;
 * `rotY` turns that frame into the world.
 */
export interface CourtSpot {
  x: number
  z: number
  rotY: number
}

/** The courts of the ground just built (empty in the indoor hall). */
export const COURT_SPOTS: { tennis: CourtSpot[]; padel: CourtSpot[] } = { tennis: [], padel: [] }
export interface Updatable {
  update(dt: number, match: Match, camera: THREE.Camera): void
  /** Follows the automatic quality level (see `World.setDetail`). */
  setDetail?(level: number): void
}
export interface Fan {
  x: number
  y: number
  z: number
  rot: number
  phase: number
  team: number
  standing: boolean
  /** +1 / -1 for fans in the stand behind a goal. */
  end?: number
  /** A child (the realistic crowd has child figures). */
  kid?: boolean
  /** In the supporters' club block (G-Force): nearly all in the striped club shirt. */
  ultra?: boolean
}
/**
 * Merge every static mesh into one mesh per material: hundreds of trees, windows, poles and
 * seats become a handful of draw calls. Meshes marked `userData.dynamic` are left alone.
 */
export function mergeStatic(root: THREE.Group): void {
  root.updateMatrixWorld(true)
  const toLocal = root.matrixWorld.clone().invert()
  const rel = new THREE.Matrix4()
  const groups = new Map<string, { material: THREE.Material; cast: boolean; geos: THREE.BufferGeometry[] }>()
  const done: THREE.Mesh[] = []
  const visit = (o: THREE.Object3D) => {
    // End groups are merged on their own so they can still be hidden.
    // End groups and separate groups are merged on their own so they can still be hidden.
    if (o !== root && (o.userData.occluder || o.userData.separate)) return
    for (const c of o.children) visit(c)
    const m = o as THREE.Mesh
    if (!m.isMesh || (m as THREE.InstancedMesh).isInstancedMesh || m.userData.dynamic) return
    if (Array.isArray(m.material) || m.material instanceof THREE.ShaderMaterial) return
    let g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name)
    if (!g.attributes.normal) g.computeVertexNormals()
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2))
    g = g.applyMatrix4(rel.multiplyMatrices(toLocal, m.matrixWorld))
    // Photo surfaces (surfaces.ts) are laid in world space, the same size on every part.
    const tile = (m.material as THREE.Material).userData.tile
    if (typeof tile === 'number') worldUV(g, tile)
    const key = `${m.material.uuid}|${m.castShadow}`
    let group = groups.get(key)
    if (!group) {
      group = { material: m.material, cast: m.castShadow, geos: [] }
      groups.set(key, group)
    }
    group.geos.push(g)
    done.push(m)
  }
  visit(root)
  for (const m of done) m.parent?.remove(m)
  // Not where baked shading finds its meshes by their place among the group's children (baked.ts).
  if (!root.userData.bake) pruneEmpty(root)
  for (const g of groups.values()) {
    const merged = mergeGeometries(g.geos, false)
    if (!merged) continue
    const mesh = new THREE.Mesh(merged, g.material)
    mesh.castShadow = g.cast
    mesh.receiveShadow = true
    root.add(mesh)
  }
}

/**
 * Take out the groups that merging left empty (a building's parts, a tree's trunk and crown...):
 * three walks every object in the scene twice a frame (matrices, then what to draw), and at the
 * cheaper quality levels about 900 of the scenery's 1200 objects were such empty groups. Groups
 * with data of their own (end stands, separately merged groups, ...) stay.
 */
function pruneEmpty(o: THREE.Object3D): void {
  for (const c of [...o.children]) {
    if (c.userData.occluder || c.userData.separate) continue
    pruneEmpty(c)
    if ((c.type === 'Group' || c.type === 'Object3D') && c.children.length === 0 && Object.keys(c.userData).length === 0) o.remove(c)
  }
}

/** A gable-roofed house. Local +z faces the pitch. */
export function house(w: number, d: number, h: number, wall: number, roof: number): THREE.Group {
  const g = new THREE.Group()
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), std(wall, 0.9))
  body.position.y = h / 2
  body.castShadow = true
  g.add(body)
  const shape = new THREE.Shape()
  shape.moveTo(-w / 2 - 0.4, 0)
  shape.lineTo(w / 2 + 0.4, 0)
  shape.lineTo(0, h * 0.55)
  shape.closePath()
  const roofGeo = new THREE.ExtrudeGeometry(shape, { depth: d + 0.6, bevelEnabled: false })
  roofGeo.translate(0, 0, -(d + 0.6) / 2)
  const r = new THREE.Mesh(roofGeo, std(roof, 0.8))
  r.position.y = h
  r.castShadow = true
  g.add(r)
  // Windows and a door on the front.
  const glass = std(0x9fc3e0, 0.2, 0.1)
  const frame = std(0xffffff, 0.6)
  for (const wx of [-w / 4, w / 4]) {
    for (const wy of h > 5 ? [h * 0.3, h * 0.72] : [h * 0.55]) {
      const f = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.2, 0.08), frame)
      f.position.set(wx, wy, d / 2 + 0.02)
      g.add(f)
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1, 0.1), glass)
      p.position.set(wx, wy, d / 2 + 0.03)
      g.add(p)
    }
  }
  return g
}

export function chainLinkTexture(): THREE.CanvasTexture {
  const [c, g] = canvas2d(64, 64)
  g.strokeStyle = 'rgba(30,35,40,0.95)'
  g.lineWidth = 3
  g.beginPath()
  g.moveTo(0, 0)
  g.lineTo(64, 64)
  g.moveTo(64, 0)
  g.lineTo(0, 64)
  g.stroke()
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  return tex
}

/**
 * Things behind each goal (end stand, its crowd, the ball-stop fence) go in a group per end,
 * so they can be hidden when the camera is behind them and they would block the view.
 */
export function endGroup(root: THREE.Group, side: number): THREE.Group {
  const name = side > 0 ? 'end+' : 'end-'
  let g = root.getObjectByName(name) as THREE.Group | undefined
  if (!g) {
    g = new THREE.Group()
    g.name = name
    g.userData.occluder = side
    root.add(g)
  }
  return g
}
