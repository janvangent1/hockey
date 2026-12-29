import * as THREE from 'three'
import { PITCH } from '../sim/pitch'
import { endGroup, mulberry32, std, canvas2d, COURT_SPOTS, type Updatable, type Fan, house, chainLinkTexture } from './world-common'
import { surface } from './surfaces'
import { CarLot, CAR_PAINTS, carPaint } from './cars'
import { realProps } from './props'
import { litWindows, MAST_Z_FAR, MAST_Z_NEAR, MASTS_FAR, MASTS_NEAR } from './floodlit'
import { WEATHER } from '../sim/weather'
import { canalWater, dugout, DUGOUT_WIDTH, DUGOUT_XS, dugoutZ, FAR_FENCE, facadeBox, facadeMaterial, floodlightMast, realHouse, STOREY, streetLight, weldedMeshMaterial, WELDED_TILE, wireMeshMaterial, wirePanel, type FacadeKind } from './scenery'
import { instanceTrees, treeMarker, type TreeSpecies } from './trees'

/*
 * The Gantoise ground as on the aerial photos: the clubhouse and stand, the padel and tennis courts,
 * the sports halls, the second pitch, the roads, the water and the park around it.
 */

/** Vertical timber cladding like the Gantoise clubhouse: light grey-brown boards. */
function woodTexture(): THREE.CanvasTexture {
  const [c, g] = canvas2d(256, 256)
  const rand = mulberry32(5)
  for (let x = 0; x < 256; x += 8) {
    const t = 150 + rand() * 40
    g.fillStyle = `rgb(${t + 18}, ${t + 8}, ${t - 8})`
    g.fillRect(x, 0, 8, 256)
    g.fillStyle = 'rgba(40,30,20,0.35)'
    g.fillRect(x, 0, 1, 256)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  return tex
}

/** Rows of dark solar panels with light frames, for the sports halls' roofs. */
function solarTexture(): THREE.CanvasTexture {
  const [c, g] = canvas2d(64, 64)
  g.fillStyle = '#c9ccd0'
  g.fillRect(0, 0, 64, 64)
  g.fillStyle = '#1f2a3d'
  g.fillRect(2, 2, 60, 60)
  g.strokeStyle = 'rgba(120,140,170,0.35)'
  g.lineWidth = 1
  for (let k = 12; k < 62; k += 12) {
    g.beginPath()
    g.moveTo(k, 2)
    g.lineTo(k, 62)
    g.stroke()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  return tex
}

/** Width of the Watersportbaan (metres). */
const WATER_WIDTH = 65
/**
 * The ground of the surroundings at night, times this (linear): as the lawn round the stadium
 * (world.ts: its `surround` goes from #5a7c40 by day to #22301f at night, about 0.15 in linear light).
 */
const NIGHT_GROUND = 0.15

/**
 * The second, smaller blue hockey pitch: `len` along x, `wid` across. White border, centre line
 * and a shooting circle at each end (two quarter circles joined by a straight line).
 */
function secondPitchTexture(len: number, wid: number, circleR: number): THREE.CanvasTexture {
  const s = 8
  const [c, g] = canvas2d(len * s, wid * s)
  g.fillStyle = '#2458c4'
  g.fillRect(0, 0, c.width, c.height)
  g.strokeStyle = '#ffffff'
  g.lineWidth = 0.1 * s
  const m = 0.5
  g.strokeRect(m * s, m * s, (len - 2 * m) * s, (wid - 2 * m) * s)
  g.beginPath()
  g.moveTo((len / 2) * s, m * s)
  g.lineTo((len / 2) * s, (wid - m) * s)
  g.stroke()
  const cy = wid / 2
  for (const [x, dir] of [[m, 1], [len - m, -1]] as const) {
    // A quarter circle round each post (1.83 m either side of the middle), joined by a straight
    // line: drawn point by point, bulging into the pitch.
    g.beginPath()
    for (let k = 0; k <= 16; k++) {
      const a = (k / 16) * (Math.PI / 2)
      const px = x + dir * circleR * Math.sin(a)
      const py = cy - 1.83 - circleR * Math.cos(a)
      if (k === 0) g.moveTo(px * s, py * s)
      else g.lineTo(px * s, py * s)
    }
    for (let k = 0; k <= 16; k++) {
      const a = (k / 16) * (Math.PI / 2)
      g.lineTo((x + dir * circleR * Math.cos(a)) * s, (cy + 1.83 + circleR * Math.sin(a)) * s)
    }
    g.stroke()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  return tex
}

/** Where the land ends and the Watersportbaan begins, east of the pitch (x, metres). */
export function waterX(): number {
  return PITCH.halfL + 41
}

type BoxFn = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, parent?: THREE.Object3D) => THREE.Mesh

/** A simple car: body, cabin with dark windows, dark underside. */
function car(paint: THREE.Material, glass: THREE.Material, under: THREE.Material): THREE.Group {
  const g = new THREE.Group()
  const part = (w: number, h: number, d: number, y: number, m: THREE.Material, x = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
    mesh.position.set(x, y, 0)
    g.add(mesh)
  }
  part(4.3, 0.75, 1.8, 0.62, paint)
  part(2.3, 0.62, 1.62, 1.3, glass, -0.25)
  part(2.1, 0.08, 1.5, 1.64, paint, -0.25)
  part(4.0, 0.3, 1.7, 0.2, under)
  return g
}

/** What `addFarBank` borrows from `addSurroundings`. */
interface FarBankKit {
  flat: (x0: number, x1: number, z0: number, z1: number, mat: THREE.Material, y?: number) => THREE.Mesh
  ground: (color: number, roughness?: number) => THREE.Material
  asphalt: THREE.Material
  paint: THREE.Material
  glass: THREE.Material
  /** A parked car (the cheap version: all of the far bank is far away). */
  car: (x: number, z: number, rot: number, paint: number) => void
}

/*
 * The far bank as on the aerial photo, measured on it: a point on the photo (pixels) becomes metres
 * from the far quay (`d`, away from the club) and along the water (`s`, 0 opposite the middle of the
 * main pitch, negative on the clubhouse's side). The buildings there stand square to the photo,
 * which is turned against the water by FAR_TURN.
 */
const FAR_PHOTO = { pitch: [528, 812], quay: [0, 225], along: [0.958, 0.287], away: [0.287, -0.958], pxAlong: 3.6, pxAway: 3.2 }
const FAR_TURN = Math.atan2(FAR_PHOTO.along[1], FAR_PHOTO.along[0])
function farSpot(px: number, py: number): { d: number; s: number } {
  const f = FAR_PHOTO
  const d = ((px - f.quay[0]) * f.away[0] + (py - f.quay[1]) * f.away[1]) / f.pxAway
  const s = ((px - f.pitch[0]) * f.along[0] + (py - f.pitch[1]) * f.along[1]) / f.pxAlong
  return { d, s }
}

/**
 * Buildings across the water, as rectangles on the photo [left, top, right, bottom] (pixels), with
 * their height, walls and roof. Sport Vlaanderen: two big halls and a block, and the café in front;
 * the white school round a courtyard with a red roof; the long building with solar panels; the
 * white offices behind; Bleau, the climbing hall, and its low wing.
 */
const FAR_BUILDINGS: { rect: [number, number, number, number]; h: number; wall: number; roof: number; turn?: number; windows?: number; kind: FacadeKind }[] = [
  { rect: [115, 10, 330, 150], h: 15, wall: 0xd7dadd, roof: 0x8f969e, windows: 1, kind: 'hall' },
  { rect: [330, 25, 540, 172], h: 12, wall: 0xcfd3d8, roof: 0x4d535b, windows: 1, kind: 'hall' },
  { rect: [485, 0, 650, 85], h: 13, wall: 0xc9cdd2, roof: 0x474c54, windows: 2, kind: 'grid' },
  { rect: [335, 150, 392, 190], h: 5, wall: 0xf0efe9, roof: 0x5a5f66, windows: 1, kind: 'ribbon' },
  { rect: [555, 175, 700, 275], h: 7.5, wall: 0xf2f1ec, roof: 0x8c9198, windows: 2, kind: 'school' },
  { rect: [598, 192, 688, 240], h: 7.9, wall: 0xf2f1ec, roof: 0xa9523e, kind: 'school' },
  { rect: [852, 70, 898, 260], h: 10, wall: 0xdfe0de, roof: 0x2b3545, turn: -0.86, windows: 3, kind: 'ribbon' },
  { rect: [745, 0, 832, 60], h: 15, wall: 0xe6e6e2, roof: 0x5b6168, windows: 4, kind: 'offices' },
  { rect: [832, 25, 1005, 95], h: 11, wall: 0xe6e6e2, roof: 0x5b6168, windows: 3, kind: 'offices' },
  { rect: [1060, 100, 1150, 178], h: 16, wall: 0xeeeeec, roof: 0x2f3a4b, windows: 1, kind: 'hall' },
  { rect: [1045, 178, 1150, 262], h: 6.5, wall: 0xd8dadb, roof: 0x8c9198, windows: 1, kind: 'ribbon' },
]

/** The realistic trees (trees.ts) when they are to be built, else null: the older trees then. */
const realTrees = () => realProps()?.trees ?? null

/** Plants one tree of `scale` (about 1); `only`: this species, for a row of the same trees. */
type Planter = (scale: number, only?: TreeSpecies) => THREE.Object3D

/**
 * Which realistic trees grow where (shares), after Ghent's tree inventory round the club
 * (data.stad.gent, "locaties-bomen-gent") and photos from the clubhouse: mostly pedunculate and
 * sessile oaks and hornbeams, chestnuts, walnuts and cherries in the park, tall slender poplars in
 * the wood the club kept beside the tennis courts. The lime model also stands in for hornbeam and
 * beech (dense, ovate crowns), the plane for walnut and chestnut (broad, open, light green).
 * `size` scales the trees: on the photos the trees round the club stand well above the houses
 * and as high as the floodlights, taller than the older trees were planted.
 */
interface TreeMix {
  shares: Partial<Record<TreeSpecies, number>>
  size: number
}
const TREE_MIX: Record<'park' | 'wood' | 'far', TreeMix> = {
  park: { shares: { oak: 0.4, lime: 0.3, plane: 0.2, poplar: 0.1 }, size: 1.2 },
  wood: { shares: { oak: 0.35, lime: 0.3, poplar: 0.25, plane: 0.1 }, size: 1.3 },
  far: { shares: { oak: 0.45, lime: 0.35, plane: 0.12, poplar: 0.08 }, size: 1.1 },
}

/**
 * Broad-leaved trees in summer green, as on both banks of the Watersportbaan. The trees of one
 * planter share their materials, so they merge into a few meshes. `shadow`: near the pitch the
 * crowns cast a shadow; across the water they are too far for one. With the realistic scenery
 * (props.ts) the trees are the ones made in Blender instead (`realTreePlanter`), the far versions
 * across the water.
 */
function treePlanter(rand: () => number, shadow: boolean, mix: TreeMix = shadow ? TREE_MIX.park : TREE_MIX.far): Planter {
  if (realTrees()) return realTreePlanter(rand, !shadow, mix)
  const bark = std(0x5a4636, 1)
  const leaves = [0x4f7f36, 0x5d8f3c, 0x41702f, 0x6b9a44].map((c) => std(c, 0.95))
  return (scale) => {
    const t = leafyTree(rand, scale, leaves, bark)
    t.rotation.y = rand() * Math.PI * 2
    if (shadow) t.traverse((o) => (o.castShadow = (o as THREE.Mesh).isMesh))
    return t
  }
}

/**
 * Placeholders for the realistic trees (trees.ts; `instanceTrees` turns them into instanced
 * meshes). Each takes as many random numbers as `leafyTree` and its turn, so everything planted
 * after a tree stands where it stood with the older trees. The species by `mix`; each tree a
 * little lighter or darker, yellower or bluer.
 */
function realTreePlanter(rand: () => number, far: boolean, mix: TreeMix): Planter {
  const total = Object.values(mix.shares).reduce((a, b) => a + b, 0)
  return (scale, only) => {
    const kind = rand()
    const blobs = 3 + Math.floor(rand() * 2)
    const r: number[] = []
    for (let i = 0; i < blobs * 6; i++) r.push(rand())
    const turn = rand()
    let species: TreeSpecies = 'oak'
    let left = kind * total
    for (const [k, share] of Object.entries(mix.shares) as [TreeSpecies, number][]) {
      species = k
      if ((left -= share) < 0) break
    }
    if (only) species = only
    const light = 0.82 + r[0] * 0.3
    const tint = new THREE.Color(light * (0.94 + r[1] * 0.14), light, light * (0.9 + r[2] * 0.2))
    const t = treeMarker(species, far, tint, 0.9 + r[3] * 0.22)
    t.rotation.y = turn * Math.PI * 2
    t.scale.setScalar(scale * mix.size)
    return t
  }
}

/** The shapes every broad-leaved tree is made of, worked out once (hundreds of trees, each stadium). */
let treeShapes: { trunk: THREE.BufferGeometry; blob: THREE.BufferGeometry } | null = null

/** One broad-leaved tree: a trunk and a few low-poly blobs of leaves. */
function leafyTree(rand: () => number, scale: number, leaves: THREE.Material[], bark: THREE.Material): THREE.Group {
  const g = new THREE.Group()
  treeShapes ??= { trunk: new THREE.CylinderGeometry(0.25, 0.35, 3.2, 5), blob: new THREE.IcosahedronGeometry(1, 0) }
  const trunk = new THREE.Mesh(treeShapes.trunk, bark)
  trunk.position.y = 1.6
  g.add(trunk)
  const m = leaves[Math.floor(rand() * leaves.length)]
  const blobs = 3 + Math.floor(rand() * 2)
  for (let i = 0; i < blobs; i++) {
    const r = 2 + rand() * 1.2
    const b = new THREE.Mesh(treeShapes.blob, m)
    b.scale.setScalar(r)
    b.position.set((rand() - 0.5) * 2.6, 4.6 + rand() * 2.6, (rand() - 0.5) * 2.6)
    b.rotation.set(rand() * 3, rand() * 3, 0)
    g.add(b)
  }
  g.scale.setScalar(scale)
  return g
}

/**
 * Across the Watersportbaan: a grass bank, cars parked along the Zuiderlaan with a row of trees
 * behind them, the road, more parked cars; then Sport Vlaanderen and the campus (FAR_BUILDINGS),
 * with a car park in front, trees between the buildings, and on the far right the wood round
 * Bleau. `bank`: x of the far quay. Too far for shadows: nothing here casts one.
 */
function addFarBank(root: THREE.Group, rand: () => number, bank: number, k: FarBankKit): void {
  const z0 = -340
  const z1 = 340
  const at = (d: number) => bank + d
  // Parking strip, Zuiderlaan, parking strip.
  const gravel = k.ground(0x9d9d98, 0.9)
  k.flat(at(9), at(12), z0, z1, gravel)
  const road = at(15)
  k.flat(road, road + 7, z0, z1, k.asphalt)
  for (let z = z0; z < z1; z += 12) k.flat(road + 3.42, road + 3.58, z, z + 5, k.paint, 0.01)
  k.flat(road + 7, road + 10, z0, z1, gravel)
  // Cars with their own random numbers: the rest of the bank stays put when they change.
  const carRand = mulberry32(41)
  // Between the trees by the quay, as on the aerial photo: close together, nose to the water and
  // angled the same way (a few backed in), most places taken.
  for (let z = -300; z <= 300; z += 3) {
    if (carRand() < 0.3) continue
    const back = carRand() < 0.15
    k.car(at(10.6) + (carRand() - 0.5) * 0.3, z, (back ? 0 : Math.PI) + 0.47, carPaint(carRand()))
  }
  // Along the far side of the Zuiderlaan: parked along the kerb, fewer.
  for (let z = -300; z <= 300; z += 5.4) {
    if (carRand() < 0.55) continue
    k.car(road + 8.5, z, carRand() < 0.5 ? Math.PI / 2 : -Math.PI / 2, carPaint(carRand()))
  }
  const plant = treePlanter(rand, false)
  const tree = (x: number, z: number, scale: number, only?: TreeSpecies) => {
    const t = plant(scale, only)
    t.position.set(x, 0, z)
    root.add(t)
  }
  // The row of trees along the road, between the parked cars and the road: hornbeams (the lime
  // model; see TREE_MIX).
  for (let z = z0; z <= z1; z += 8 + rand() * 3) tree(at(13.2) + rand() * 0.6, z, 0.95 + rand() * 0.35, 'lime')

  // Buildings, square to the photo.
  const spots: { d: number; s: number; r: number }[] = []
  const real = realProps() !== null
  const facades = new Map<string, THREE.Material>()
  const parapet = std(0xd9dad6, 0.85)
  const rooftop = std(0x9ea3a8, 0.6, 0.4)
  // Its own random numbers: the trees and cars below stay where they were.
  const roofRand = mulberry32(9)
  for (const b of FAR_BUILDINGS) {
    const [x0, y0, x1, y1] = b.rect
    const c = farSpot((x0 + x1) / 2, (y0 + y1) / 2)
    const pxM = (FAR_PHOTO.pxAlong + FAR_PHOTO.pxAway) / 2
    const long = (x1 - x0) / pxM
    const deep = (y1 - y0) / pxM
    const g = new THREE.Group()
    g.position.set(at(c.d), 0, c.s)
    g.rotation.y = FAR_TURN + (b.turn ?? 0)
    if (real) {
      // Realistic (scenery.ts): walls with storeys of windows, a flat roof behind a parapet with
      // a few plant boxes on it. A hall's picture spans its whole height (high windows on top).
      const wallMat = facades.get(`${b.kind}|${b.wall}`) ?? facadeMaterial(b.kind, b.wall)
      facades.set(`${b.kind}|${b.wall}`, wallMat)
      g.add(facadeBox(deep, b.h, long, wallMat, b.kind === 'hall' ? b.h : STOREY))
      const roofMat = std(b.roof, 0.85)
      const roof = new THREE.Mesh(new THREE.BoxGeometry(deep - 0.4, 0.2, long - 0.4), roofMat)
      roof.position.y = b.h + 0.1
      g.add(roof)
      for (const [w, dd, x, z] of [[deep + 0.3, 0.3, 0, long / 2], [deep + 0.3, 0.3, 0, -long / 2], [0.3, long, deep / 2, 0], [0.3, long, -deep / 2, 0]]) {
        const p = new THREE.Mesh(new THREE.BoxGeometry(w, 0.9, dd), parapet)
        p.position.set(x, b.h + 0.45, z)
        g.add(p)
      }
      for (let u = 0; u < Math.min(4, Math.floor(long / 15)); u++) {
        const unit = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.4, 3.2), rooftop)
        unit.position.set((roofRand() - 0.5) * (deep - 6), b.h + 0.8, (roofRand() - 0.5) * (long - 8))
        g.add(unit)
      }
      root.add(g)
      spots.push({ d: c.d, s: c.s, r: Math.hypot(long, deep) / 2 + 3 })
      continue
    }
    const body = new THREE.Mesh(new THREE.BoxGeometry(deep, b.h, long), std(b.wall, 0.85))
    body.position.y = b.h / 2
    const roof = new THREE.Mesh(new THREE.BoxGeometry(deep + 0.4, 0.5, long + 0.4), std(b.roof, 0.8))
    roof.position.y = b.h + 0.2
    g.add(body, roof)
    // Bands of windows on the side facing the water (local -x) and on the ends.
    const floors = b.windows ?? 0
    for (let f = 0; f < floors; f++) {
      const y = b.h * ((f + 0.6) / (floors + 0.4))
      const band = new THREE.Mesh(new THREE.BoxGeometry(deep + 0.12, 1.3, long - 3), k.glass)
      band.position.y = y
      g.add(band)
    }
    root.add(g)
    spots.push({ d: c.d, s: c.s, r: Math.hypot(long, deep) / 2 + 3 })
  }
  // Car park in front of Sport Vlaanderen.
  const lot = k.asphalt
  const front = farSpot(330, 175)
  k.flat(at(25), at(front.d - 1), -185, -40, lot)
  for (let z = -180; z <= -45; z += 2.8) {
    for (const d of [27.5, 31.5]) {
      if (carRand() < 0.35) continue
      k.car(at(d), z, carRand() < 0.5 ? 0 : Math.PI, carPaint(carRand()))
    }
  }
  // Trees: the wood on the right (round Bleau), scattered trees on the campus, and some beyond
  // Sport Vlaanderen on the left. None on a building.
  const free = (d: number, s: number) => spots.every((p) => Math.hypot(p.d - d, p.s - s) > p.r)
  if (realTrees()) {
    // The Zuiderlaan is a double avenue: behind the far parked cars a second row, of pedunculate
    // oaks (Ghent's tree inventory). Only with the realistic trees, on random numbers of its own,
    // so everything else stands where it did.
    const own = mulberry32(77)
    const oaks = treePlanter(own, false)
    for (let z = z0; z <= z1; z += 8.5 + own() * 3) {
      const d = 26.5 + own() * 0.8
      const scale = 1 + own() * 0.3
      if ((z > -190 && z < -36) || !free(d, z)) continue
      const t = oaks(scale, 'oak')
      t.position.set(at(d), 0, z)
      root.add(t)
    }
  }
  for (let s = 72; s <= z1; s += 9.5) {
    for (let d = 26; d <= 175; d += 9.5) {
      const dd = d + (rand() - 0.5) * 6
      const ss = s + (rand() - 0.5) * 6
      if (free(dd, ss)) tree(at(dd), ss, 1.05 + rand() * 0.5)
    }
  }
  for (let n = 0; n < 60; n++) {
    const d = 26 + rand() * 120
    const s = -30 + rand() * 100
    if (free(d, s)) tree(at(d), s, 0.9 + rand() * 0.4)
  }
  for (let n = 0; n < 50; n++) {
    const d = 26 + rand() * 120
    const s = z0 + rand() * 150
    if (free(d, s)) tree(at(d), s, 0.9 + rand() * 0.4)
  }
  // The wood's floor: darker under the trees, so the gaps don't look like lawn.
  k.flat(at(22), at(180), 66, z1, k.ground(0x3f6a33, 1))
}

/**
 * Around the Gantoise ground as on the aerial photos:
 * - east, beyond the end of the pitch: a grass verge, the red cycle path, the Noorderlaan
 *   (one lane each way), along the water a cycle path and a Finnish running track (wood
 *   chips), a strip of grass, the quay, and the water of the Watersportbaan;
 * - opposite the stand: low terraces behind the fence, pavilions with green roofs, a small
 *   white box on the halfway line, and clay tennis courts;
 * - west: the street Halfweg with parked cars, and the park's trees;
 * - behind the sports halls: the car park.
 */
function addSurroundings(
  root: THREE.Group,
  rand: () => number,
  m: { box: BoxFn; concrete: THREE.Material; concreteDark: THREE.Material; black: THREE.Material; glass: THREE.Material; woodMat: (w: number, h: number) => THREE.Material },
  at: { far: number; hallBack: number; houseLeft: number },
): Updatable {
  const { box, concrete, concreteDark, black } = m
  // At night the light standing for the floodlights reaches everything alike, also the verges,
  // the road and the far bank 150 m off, which glowed as bright as by day: the ground round the
  // stadium is darkened (world.ts, the venue's `surround`), and these with it.
  const nightGround = WEATHER.night ? NIGHT_GROUND : 1
  // (A photo surface sets its colour again once the photo is in: dim the colour it is given.)
  const dim = (hex: number) => (nightGround === 1 ? hex : new THREE.Color(hex).multiplyScalar(nightGround).getHex())
  /** A flat strip on the ground, drawn just above it. */
  const flat = (x0: number, x1: number, z0: number, z1: number, mat: THREE.Material, y = 0.005) => {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), mat)
    p.rotation.x = -Math.PI / 2
    p.position.set((x0 + x1) / 2, y, (z0 + z1) / 2)
    p.receiveShadow = true
    root.add(p)
    return p
  }
  const ground = (color: number, roughness = 0.95) => {
    const mat = std(dim(color), roughness)
    // Laid on top of the big ground plane: keep it from flickering through.
    mat.polygonOffset = true
    mat.polygonOffsetFactor = -2
    mat.polygonOffsetUnits = -2
    return mat
  }
  /** A photo surface (surfaces.ts) laid on the ground plane like `ground`. */
  const paved = (mat: THREE.MeshStandardMaterial) => {
    mat.polygonOffset = true
    mat.polygonOffsetFactor = -2
    mat.polygonOffsetUnits = -2
    return mat
  }
  /** A strip along z sloping from height y0 at x0 to y1 at x1 (the canal's banks). */
  const slope = (x0: number, x1: number, y0: number, y1: number, mat: THREE.Material) => {
    const geo = new THREE.BufferGeometry()
    const [a, b] = x0 < x1 ? [[x0, y0], [x1, y1]] : [[x1, y1], [x0, y0]]
    geo.setAttribute('position', new THREE.Float32BufferAttribute([a[0], a[1], z1, b[0], b[1], z1, b[0], b[1], z0, a[0], a[1], z1, b[0], b[1], z0, a[0], a[1], z0], 3))
    geo.computeVertexNormals()
    const mesh = new THREE.Mesh(geo, mat)
    mesh.receiveShadow = true
    return mesh
  }
  const asphalt = paved(surface('asphalt', { color: dim(0x6a6d72), tile: 3, roughness: 0.92 }))
  // Photo surfaces, not plain colours: from the match camera the verges and paths read as painted.
  const cycle = paved(surface('asphalt', { color: dim(0x8d4a40), tile: 3, roughness: 0.92 }))
  const verge = paved(surface('lawn', { color: dim(0x5f8a48), tile: 5, roughness: 1, normalScale: 0.6 }))
  const clay = paved(surface('concrete', { color: dim(0xa65f3e), tile: 6, roughness: 0.95, normalScale: 0.5 }))
  const paint = ground(0xf2f2ee, 0.6)
  const under = std(0x1c1d20, 0.9)
  const carGlass = std(0x1d2733, 0.2, 0.3)
  const paints = CAR_PAINTS.map((c) => std(c, 0.35, 0.4))
  const pick = () => carPaint(rand())
  // The realistic cars (cars.ts) when they have loaded and the quality level allows, else boxes.
  const lot = new CarLot(realProps()?.cars ?? null, (p) => car(paints[p], carGlass, under))

  // --- East: verge, cycle path, Noorderlaan, cycle path and Finnish track along the water, quay, water.
  const e0 = PITCH.halfL + 7
  const wx = waterX()
  const z0 = -340
  const z1 = 340
  flat(e0, e0 + 5, z0, z1, verge)
  flat(e0 + 5, e0 + 8, z0, z1, cycle)
  const lanesA = e0 + 9.5
  flat(lanesA, lanesA + 7.5, z0, z1, asphalt)
  // Lane markings: edge lines and a dashed line down the middle.
  for (const ex of [lanesA + 0.3, lanesA + 7.2]) flat(ex - 0.08, ex + 0.08, z0, z1, paint, 0.01)
  for (let z = z0; z < z1; z += 12) flat(lanesA + 3.67, lanesA + 3.83, z, z + 5, paint, 0.01)
  // Along the water: a cycle path and, beside it, the Finnish running track of wood chips.
  // Strips side by side, never on top of each other (from afar overlapping flats flicker).
  const bike = lanesA + 10
  flat(lanesA + 7.5, bike, z0, z1, verge)
  flat(bike, bike + 3.5, z0, z1, paved(surface('asphalt', { color: dim(0x5d6066), tile: 3, roughness: 0.92 })))
  flat(bike + 3.5, bike + 5, z0, z1, verge)
  flat(bike + 5, bike + 7.5, z0, z1, paved(surface('lawn', { color: dim(0x7d6248), tile: 3, roughness: 1, normalScale: 0.6 })))
  flat(bike + 7.5, wx, z0, z1, verge)
  // Quay edges, and the Watersportbaan between them: a long, straight rowing canal.
  const bank = wx + WATER_WIDTH
  if (realProps() !== null) {
    // Realistic (scenery.ts), as on photos of the Watersportbaan: grass banks sloping down into
    // the water, a strip of grey stone along the waterline, the water mirroring the sky and the
    // far bank, with drifting ripples.
    const lawn = surface('lawn', { color: dim(0x5b8a4a), tile: 5, roughness: 1, normalScale: 0.6 })
    const stone = surface('concrete', { color: dim(0x8f8d86), tile: 2.5 })
    for (const [x, dir] of [[wx, 1], [bank, -1]] as const) {
      root.add(slope(x, x + dir * 4.4, -0.05, -1.0, lawn))
      root.add(slope(x + dir * 3.2, x + dir * 4.6, -0.6 + 0.02, -1.05 + 0.02, stone))
    }
    const water = canalWater(WATER_WIDTH, 700, waterSky)
    water.position.set(wx + WATER_WIDTH / 2, -0.8, 0)
    root.add(water)
  } else {
    box(0.8, 0.5, z1 - z0, wx, 0.05, 0, concrete)
    box(0.8, 0.5, z1 - z0, bank, 0.05, 0, concrete)
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(WATER_WIDTH, 700),
      new THREE.MeshStandardMaterial({ color: 0x2f5c63, roughness: 0.1, metalness: 0.15, envMapIntensity: 1.6 }),
    )
    water.rotation.x = -Math.PI / 2
    water.position.set(wx + WATER_WIDTH / 2, -0.25, 0)
    root.add(water)
  }
  // The far bank: the Zuiderlaan with its trees and parked cars, Sport Vlaanderen, a school, Bleau
  // and the wood (see addFarBank).
  const farLand = new THREE.Mesh(new THREE.PlaneGeometry(420 - bank, 700), paved(surface('lawn', { color: dim(0x5b8a4a), tile: 5, roughness: 1, normalScale: 0.6 })))
  farLand.rotation.x = -Math.PI / 2
  farLand.position.set((bank + 420) / 2, -0.05, 0)
  farLand.receiveShadow = true
  root.add(farLand)
  addFarBank(root, rand, bank, {
    flat, ground, asphalt, paint, glass: m.glass,
    car: (x, z, rot, p) => lot.add(root, x, z, rot, p, true),
  })
  // Street lights along the road. Realistic (scenery.ts): grey tapering poles with an LED head.
  const lampPole = std(0x8d9196, 0.5, 0.6)
  const lampFace = std(0xeef0f0, 0.3)
  for (let z = -150; z <= 150; z += 30) {
    if (realProps() !== null) {
      const l = streetLight(lampPole, lampFace)
      l.position.set(lanesA + 8.2, 0, z)
      root.add(l)
      continue
    }
    box(0.16, 8, 0.16, lanesA + 8.2, 4, z, black)
    box(1.6, 0.12, 0.3, lanesA + 7.5, 7.95, z, black)
  }
  // Cars on the road. Normally they stand still and are merged with the rest of the scenery
  // (almost free to draw). At the ultra quality level, when the computer has room to spare, a
  // second set drives up and down instead.
  const parked = new THREE.Group()
  parked.userData.separate = true
  root.add(parked)
  const traffic = new THREE.Group()
  traffic.visible = false
  root.add(traffic)
  const cars: { obj: THREE.Object3D; speed: number }[] = []
  for (const [x, dir] of [[lanesA + 1.9, 1], [lanesA + 5.6, -1]] as const) {
    for (let k = 0; k < 4; k++) {
      const z = -150 + k * 85 + rand() * 30
      const p = pick()
      // Nose (+x of the model) in the direction of travel.
      const rot = dir > 0 ? -Math.PI / 2 : Math.PI / 2
      lot.add(parked, x, z, rot, p)
      cars.push({ obj: lot.addMoving(traffic, x, z, rot, p).obj, speed: dir * (11 + rand() * 4) })
    }
  }

  // --- Opposite the stand: three low terraces behind the fence, pavilions with green roofs.
  const far = at.far
  for (let s = 0; s < 3; s++) {
    const h = 0.35 * (s + 1)
    box(84, h, 1, 0, h / 2, far + 0.6 + s, s % 2 ? concrete : concreteDark)
  }
  const realLook = realProps() !== null
  // Realistic: the green roofs and banks in the lawn's photo surface (surfaces.ts).
  const turfRoof = realLook ? surface('lawn', { color: 0x5f8f45, tile: 5, roughness: 1, normalScale: 0.6 }) : std(0x5c9d45, 0.95)
  const back = far + 3.6
  for (const px of [-32, -11, 11, 32]) {
    box(13, 3.2, 6, px, 1.6, back + 3, m.woodMat(13, 3.2))
    box(13.4, 0.3, 6.4, px, 3.35, back + 3, turfRoof)
    if (realLook) {
      // Fronts towards the pitch: a glazed door and windows in dark frames, a metal roof edge.
      const fz = back - 0.02
      box(13.5, 0.22, 0.08, px, 3.35, fz - 0.2, black)
      for (const [wx, ww, wy, wh] of [[-4, 2.6, 1.7, 1.3], [0, 1.8, 1.2, 2.4], [4, 2.6, 1.7, 1.3]]) {
        box(ww + 0.12, wh + 0.12, 0.05, px + wx, wy, fz, black)
        box(ww - 0.04, wh - 0.04, 0.06, px + wx, wy, fz - 0.01, m.glass)
      }
    }
  }
  // Grass banks between the pavilions, and a small white box on the halfway line. Realistic: banks
  // that slope down towards the pitch.
  const grassBank = (w: number, h: number, x: number) => {
    if (!realLook) return box(w, h, 6, x, h / 2, back + 3, turfRoof)
    const shape = new THREE.Shape()
    shape.moveTo(0, 0)
    shape.lineTo(6, 0)
    shape.lineTo(6, h)
    shape.lineTo(2.2, h)
    shape.closePath()
    const geo = new THREE.ExtrudeGeometry(shape, { depth: w, bevelEnabled: false })
    // Shape x is the depth (away from the pitch, +z), extruded along x.
    geo.rotateY(-Math.PI / 2)
    geo.translate(x + w / 2, 0, back)
    const mesh = new THREE.Mesh(geo, turfRoof)
    root.add(mesh)
    return mesh
  }
  for (const gx of [-21.5, 21.5]) grassBank(8, 2.2, gx)
  grassBank(8, 1.2, 0)
  box(2.6, 2.4, 2.4, 0, 2.4, far + 1.8, std(0xf3f3f0, 0.6))
  box(2.2, 0.9, 0.06, 0, 2.6, far + 0.58, m.glass)

  // Behind the pavilions, as on the aerial photo: a smaller second hockey pitch on the east,
  // clay tennis courts to the west of it and in a row below it. Everything runs the same way
  // as the main pitch.
  const clayLine = ground(0xf2efe8, 0.6)
  clayLine.polygonOffsetFactor = -4
  clayLine.polygonOffsetUnits = -4
  const fenceGlass = new THREE.MeshStandardMaterial({ color: 0x24412f, transparent: true, opacity: 0.35 })
  const fence = std(0x24412f, 0.8)
  const courtNet = new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.9, transparent: true, opacity: 0.45 })
  const courtTape = std(0xf4f4f0, 0.6)
  const netPost = std(0x2b2f35, 0.5, 0.4)
  /** A clay court (36 x 18 m with its run-off) centred on (cx, cz), length along x. */
  const court = (cx: number, cz: number) => {
    // Length along x: the court frame's z (along the court) points to world +x.
    COURT_SPOTS.tennis.push({ x: cx, z: cz, rotY: Math.PI / 2 })
    flat(cx - 18, cx + 18, cz - 9, cz + 9, clay)
    const line = (x0: number, x1: number, z0: number, z1: number) => flat(x0, x1, z0, z1, clayLine, 0.01)
    for (const lz of [-5.49, -4.11, 4.11, 5.49]) line(cx - 11.89, cx + 11.89, cz + lz - 0.05, cz + lz + 0.05)
    for (const lx of [-11.89, 11.89]) line(cx + lx - 0.05, cx + lx + 0.05, cz - 5.49, cz + 5.49)
    for (const lx of [-6.4, 6.4]) line(cx + lx - 0.05, cx + lx + 0.05, cz - 4.11, cz + 4.11)
    line(cx - 6.4, cx + 6.4, cz - 0.05, cz + 0.05)
    // Net: see-through mesh with a white band on top, and the posts outside the doubles lines.
    box(0.03, 0.85, 12.8, cx, 0.5, cz, courtNet)
    box(0.05, 0.07, 12.8, cx, 0.95, cz, courtTape)
    for (const pz of [-6.4, 6.4]) box(0.08, 1.07, 0.08, cx, 0.53, cz + pz, netPost)
  }
  /** A fenced block of courts: x0..x1, z0..z1. */
  const wire = realProps() !== null ? wireMeshMaterial() : null
  const block = (x0: number, x1: number, z0: number, z1: number) => {
    if (wire) {
      // Realistic: green-coated wire mesh on round posts, with a rail along the top.
      for (const [ax, az, bx, bz] of [[x0, z0, x1, z0], [x0, z1, x1, z1], [x0, z0, x0, z1], [x1, z0, x1, z1]]) {
        root.add(wirePanel(ax, az, bx, bz, 3, wire))
        const len = Math.hypot(bx - ax, bz - az)
        const rail = box(ax === bx ? 0.05 : len, 0.05, ax === bx ? len : 0.05, (ax + bx) / 2, 3, (az + bz) / 2, fence)
        rail.castShadow = false
        const n = Math.max(1, Math.round(len / 3))
        for (let k = 0; k <= n; k++) {
          const p = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 3.05, 6), fence)
          p.position.set(ax + ((bx - ax) * k) / n, 1.52, az + ((bz - az) * k) / n)
          root.add(p)
        }
      }
      return
    }
    for (const [fx, fz, w, d] of [[(x0 + x1) / 2, z0, x1 - x0, 0.06], [(x0 + x1) / 2, z1, x1 - x0, 0.06], [x0, (z0 + z1) / 2, 0.06, z1 - z0], [x1, (z0 + z1) / 2, 0.06, z1 - z0]] as const) {
      box(w, 3, d, fx, 1.5, fz, fenceGlass)
    }
    for (let fx = x0; fx <= x1 + 0.01; fx += 4) for (const fz of [z0, z1]) box(0.08, 3.1, 0.08, fx, 1.55, fz, fence)
  }
  const t0 = far + 12
  // West of the second pitch: two blocks of two courts side by side, the outer one by the car park.
  court(-66, t0 + 10)
  court(-66, t0 + 28)
  block(-84, -48, t0 + 1, t0 + 37)
  court(-26, t0 + 13)
  court(-26, t0 + 31)
  block(-44, -8, t0 + 4, t0 + 40)
  // The second pitch.
  const p2len = 56
  const p2wid = 46
  const p2x = 22
  const p2z = t0 + 2 + p2wid / 2 + 2
  flat(p2x - p2len / 2 - 2, p2x + p2len / 2 + 2, p2z - p2wid / 2 - 2, p2z + p2wid / 2 + 2, ground(0x24427f, 0.9))
  const p2Mat = new THREE.MeshStandardMaterial({ map: secondPitchTexture(p2len, p2wid, 12), roughness: 0.66 })
  // Pulled forward more than the surround under it, so the lines always win.
  p2Mat.polygonOffset = true
  p2Mat.polygonOffsetFactor = -4
  p2Mat.polygonOffsetUnits = -4
  const p2 = new THREE.Mesh(new THREE.PlaneGeometry(p2len, p2wid), p2Mat)
  p2.rotation.x = -Math.PI / 2
  p2.position.set(p2x, 0.03, p2z)
  p2.receiveShadow = true
  root.add(p2)
  const white = std(0xf4f4f4, 0.5)
  for (const sx of [-1, 1]) {
    const goal = new THREE.Group()
    box(0.06, 0.06, 3.66, 0, 2.14, 0, white, goal)
    for (const gz of [-1.83, 1.83]) box(0.06, 2.14, 0.06, 0, 1.07, gz, white, goal)
    goal.position.set(p2x + sx * (p2len / 2 - 0.5), 0, p2z)
    root.add(goal)
  }
  for (let fx = p2x - p2len / 2 - 2; fx <= p2x + p2len / 2 + 2.01; fx += 4) box(0.06, 3, 0.06, fx, 1.5, p2z + p2wid / 2 + 2, black)
  if (wire) {
    // Realistic: wire mesh between those posts, and tall ball-stop netting behind both goals.
    root.add(wirePanel(p2x - p2len / 2 - 2, p2z + p2wid / 2 + 2, p2x + p2len / 2 + 2, p2z + p2wid / 2 + 2, 3, wire))
    for (const sx of [-1, 1]) {
      const x = p2x + sx * (p2len / 2 + 2)
      root.add(wirePanel(x, p2z - p2wid / 2 - 2, x, p2z + p2wid / 2 + 2, 5, wire))
      for (let fz = p2z - p2wid / 2 - 2; fz <= p2z + p2wid / 2 + 2.01; fz += (p2wid + 4) / 8) box(0.08, 5, 0.08, x, 2.5, fz, black)
    }
  }
  // Below it, a row of two more courts.
  const rowZ = p2z + p2wid / 2 + 13
  court(p2x - 18, rowZ)
  court(p2x + 18, rowZ)
  block(p2x - 36, p2x + 36, rowZ - 9, rowZ + 9)

  // --- West: the street Halfweg with parked cars along it, and the park's trees beyond.
  const w0 = -PITCH.halfL - 16
  flat(w0 - 6, w0, -140, 36, asphalt)
  flat(w0, w0 + 2.4, -140, 36, ground(0x9d9d98, 0.9))
  for (let z = -80; z <= 10; z += 5.2) {
    if (rand() < 0.25) continue
    lot.add(root, w0 + 1.2, z, Math.PI / 2, pick())
  }
  const plant = treePlanter(rand, true)
  for (let i = 0; i < 26; i++) {
    const t = plant(0.85 + rand() * 0.4)
    t.position.set(w0 - 10 - rand() * 40, 0, -110 + rand() * 150)
    root.add(t)
  }
  if (realTrees()) {
    // On the photos from the clubhouse the park beyond Halfweg is a closed band of tall trees:
    // with the realistic trees (cheap as instances) as many again, on random numbers of their own.
    const own = mulberry32(78)
    const more = treePlanter(own, true)
    for (let i = 0; i < 30; i++) {
      const t = more(0.85 + own() * 0.4)
      t.position.set(w0 - 12 - own() * 40, 0, -110 + own() * 150)
      root.add(t)
    }
  }

  // --- Behind the sports halls: the car park. As on the aerial photo, from the building out: a
  // grass strip with the bike sheds, the paved car park with one loose line of cars along its
  // outer edge (a few more by the building), a grass kerb, and the road round the halls.
  const pz = at.hallBack - 6
  // Light grey paving, as on the aerial photo (the road is darker asphalt). Strips side by side.
  const pave = paved(surface('concrete', { color: dim(0xa9aaa7), tile: 3 }))
  const x0 = at.houseLeft
  const x1 = PITCH.halfL + 4
  flat(x0, x1, pz + 0.5, pz + 4, verge)
  flat(x0, x1, pz - 12, pz + 0.5, pave)
  flat(x0, x1, pz - 14.5, pz - 12, verge)
  flat(x0, x1, pz - 22, pz - 14.5, pave)
  // Bike sheds: posts and a pale green see-through roof.
  const shedRoof = new THREE.MeshStandardMaterial({ color: 0x9fc7b0, roughness: 0.4, transparent: true, opacity: 0.7 })
  for (const sx of [x0 + 14, x0 + 24, x0 + 52]) {
    box(7, 0.06, 2.6, sx, 2.3, pz + 2.25, shedRoof)
    for (const dx of [-3.4, 0, 3.4]) box(0.07, 2.3, 0.07, sx + dx, 1.15, pz + 1.1, black)
  }
  const hallRand = mulberry32(43)
  for (const [z, taken] of [[pz - 10.8, 0.65], [pz - 1.5, 0.15], [pz - 15.8, 0.2]] as const) {
    for (let x = x0 + 4; x < PITCH.halfL + 1; x += 5.9) {
      if (hallRand() > taken) continue
      lot.add(root, x + (hallRand() - 0.5) * 0.4, z, hallRand() < 0.5 ? 0 : Math.PI, carPaint(hallRand()))
    }
  }
  lot.finish()

  return {
    update(dt) {
      if (!traffic.visible) return
      for (const c of cars) {
        c.obj.position.z += c.speed * dt
        if (c.obj.position.z > z1) c.obj.position.z = z0
        else if (c.obj.position.z < z0) c.obj.position.z = z1
      }
      lot.sync()
    },
    setDetail(level) {
      traffic.visible = level < 0
      parked.visible = level >= 0
    },
  }
}

/** What the water mirrors (see `buildGantoise`). */
let waterSky: THREE.Texture | null = null

/** `sky`: the sky as a panorama (sky.ts), for the water to mirror. */
export function buildGantoise(root: THREE.Group, fans: Fan[], sky: THREE.Texture | null = null): Updatable[] {
  waterSky = sky
  const rand = mulberry32(21)
  /** The realistic scenery (scenery.ts) or the older, simpler one (quality levels 3 and up). */
  const real = realProps() !== null
  // Cast concrete, timber cladding and precast walls as photo surfaces (surfaces.ts).
  const concrete = surface('concrete', { color: 0xd8d5cf, tile: 2.5 })
  const concreteDark = surface('concrete', { color: 0xbdb9b2, tile: 2.5 })
  concreteDark.name = 'concreteDark'
  // The steps' fronts are in the shade and saw only the blue pitch: saturated blue. A little warm
  // light from the people and the concrete round them. (Not at night, when all of it is lamps.)
  if (!WEATHER.night) for (const m of [concrete, concreteDark]) m.emissive.copy(m.color).multiply(new THREE.Color().setRGB(0.09, 0.07, 0.045))
  const black = std(0x1b1d21, 0.5, 0.4)
  // Glass that picks up the sky, as on the photos.
  const glass = new THREE.MeshStandardMaterial({ color: 0x6f8ea6, roughness: 0.05, metalness: 0.35, envMapIntensity: 2.5 })
  // In the evening the rooms behind the glass are lit; at dusk the lights are on, still faint.
  if (WEATHER.night || WEATHER.dusk) litWindows(glass, WEATHER.night ? 1.4 : 0.6)
  const balustrade = new THREE.MeshStandardMaterial({ color: 0xbfd8e6, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.32 })
  // Light grey-brown vertical boards.
  // The boards themselves stay drawn (clear vertical slats from afar); the photo adds the grain.
  const cladding = surface('cladding', { map: woodTexture(), tile: 2, roughness: 0.85, normalScale: 0.6 })
  // The undersides of the roof and the balcony face the blue pitch and turned saturated blue: a little
  // warm light, as from the terrace and the crowd below them.
  if (!WEATHER.night) cladding.emissive.setRGB(0.11, 0.07, 0.032)
  const woodMat = (_w: number, _h: number): THREE.Material => cladding
  /** Where `box` puts things unless told otherwise. */
  let into: THREE.Object3D = root
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, parent: THREE.Object3D = into) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }

  // --- Main side (z < 0): concrete terraces and the clubhouse on top. As on the aerial photos they
  // sit left of the middle; the padel courts take the rest of that side, up to the corner.
  // Coordinates below are relative to MAIN_X; the terraces are centred on TC.
  const MAIN_X = -23
  const TC = 11.5
  const main = new THREE.Group()
  main.position.x = MAIN_X
  // Merged on its own, so its baked shading (baked.ts) can take its place.
  main.userData.separate = true
  main.userData.bake = 'clubhouse'
  root.add(main)
  into = main
  const rows = 8
  const rise = 0.42
  const depth = 0.85
  const front = -(PITCH.halfW + 5.4)
  const len = 49
  for (let r = 0; r < rows; r++) {
    const h = rise * (r + 1)
    box(len, h, depth, TC, h / 2, front - r * depth - depth / 2, r % 2 ? concrete : concreteDark)
  }
  const top = rise * rows
  const back = front - rows * depth
  // Two staircases through the terraces (half-height steps, slightly darker).
  const stairs = [-1, 25]
  for (const sx of stairs) {
    for (let r = 0; r < rows * 2; r++) {
      const h = (rise / 2) * (r + 1)
      box(1.6, 0.04, depth / 2, sx, h + 0.02, front - r * (depth / 2) - depth / 4, concreteDark)
    }
  }
  // Black railings: along the front of the terraces and along the top.
  const rail = (x0: number, x1: number, z: number, y: number) => {
    box(x1 - x0, 0.05, 0.05, (x0 + x1) / 2, y + 1.05, z, black)
    for (let x = x0; x <= x1 + 0.01; x += 2) box(0.04, 1.05, 0.04, x, y + 0.52, z, black)
  }
  rail(TC - len / 2, TC + len / 2, front + 0.15, 0)
  rail(TC - len / 2, -9, back + 0.3, top)
  // Terrace (top level) and the plinth under the clubhouse.
  const houseX0 = -8
  const houseX1 = 26
  const houseFront = back - 1.2
  const houseDepth = 12.5
  box(len, top, 9, TC, top / 2, back - 4.5, concrete)
  box(houseX1 - houseX0 + 6, top, houseDepth + 4, (houseX0 + houseX1) / 2, top / 2, houseFront - houseDepth / 2, concrete)
  const hx = (houseX0 + houseX1) / 2
  const hw = houseX1 - houseX0
  // Ground floor: glass front with black mullions, timber ends.
  const g0 = top
  const g1 = g0 + 3.6
  box(hw, 3.6, 0.15, hx, g0 + 1.8, houseFront, glass)
  for (let x = houseX0; x <= houseX1; x += 1.7) box(0.08, 3.6, 0.2, x, g0 + 1.8, houseFront + 0.05, black)
  box(hw, 3.6, houseDepth, hx, g0 + 1.8, houseFront - houseDepth / 2 - 0.1, woodMat(hw, 3.6))
  // First floor slab with a timber band, balcony forwards, glass balustrade.
  const slabFront = houseFront + 2.2
  box(hw + 2, 0.55, houseDepth + 2.4, hx, g1 + 0.27, slabFront - (houseDepth + 2.4) / 2, woodMat(hw + 2, 0.55))
  box(hw + 2, 1.1, 0.04, hx, g1 + 1.1, slabFront, balustrade)
  // First floor: glass front set back, timber walls.
  const f0 = g1 + 0.55
  const f1 = f0 + 3.3
  const floorFront = houseFront - 1.2
  box(hw - 2, 3.3, 0.15, hx + 1, f0 + 1.65, floorFront, glass)
  for (let x = houseX0 + 2; x <= houseX1; x += 1.7) box(0.08, 3.3, 0.2, x, f0 + 1.65, floorFront + 0.05, black)
  box(hw - 2, 3.3, houseDepth - 1.4, hx + 1, f0 + 1.65, floorFront - (houseDepth - 1.4) / 2 - 0.1, woodMat(hw, 3.3))
  // Timber block at the left end (as on the photo from the pitch): closed timber on the first
  // floor, and on the ground floor a glass front with black mullions, one storey high.
  box(6, f1 - g0 + 0.6, houseDepth + 1, houseX0 - 3, g0 + (f1 - g0 + 0.6) / 2, houseFront - houseDepth / 2 + 0.5, woodMat(6, f1 - g0))
  box(5.4, 3.2, 0.12, houseX0 - 3, g0 + 1.7, houseFront + 1.05, glass)
  for (const mx of [-2.7, -0.9, 0.9, 2.7]) box(0.1, 3.2, 0.16, houseX0 - 3 + mx, g0 + 1.7, houseFront + 1.08, black)
  box(5.6, 0.14, 0.18, houseX0 - 3, g0 + 3.33, houseFront + 1.08, black)
  // Roof: flat, flush with the first floor's front and ends (no wider overhang), so the first
  // floor reads as a timber-framed box with its glass set back, as on the photos from the pitch.
  // Timber cheeks close the ends of that frame; solar panels lie on top, out of sight.
  const roofFront = slabFront
  box(hw + 2, 0.6, houseDepth + 2.4, hx, f1 + 0.3, roofFront - (houseDepth + 2.4) / 2, woodMat(hw + 2, 0.6))
  for (const ex of [houseX0 - 0.75, houseX1 + 0.75]) box(0.5, f1 - f0, slabFront - floorFront, ex, f0 + (f1 - f0) / 2, (slabFront + floorFront) / 2, woodMat(0.5, f1 - f0))
  const solar = std(0x1d2a44, 0.25, 0.6)
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 2; j++) {
      const p = box(3.2, 0.06, 1.8, houseX0 + 3 + i * 4.4, f1 + 0.75, roofFront - 4 - j * 3, solar)
      p.rotation.x = 0.3
    }
  }
  // A few tables and parasols on the terrace.
  const table = std(0x26282c, 0.6)
  for (let i = 0; i < 8; i++) {
    const tx = houseX0 + 1.5 + i * 4
    box(0.8, 0.05, 0.8, tx, top + 0.75, back - 2.5, table)
    box(0.06, 0.75, 0.06, tx, top + 0.37, back - 2.5, table)
  }

  // Spectators: on match days the home stand is nearly full (the club's match videos). They come
  // in groups, with a gap here and there. Left of the first staircase stands the supporters' club
  // (G-Force): everyone up, in the striped shirt, children in kit at the railing. Right of the
  // second staircase sit the away fans. Children sit among the adults elsewhere.
  const v = new THREE.Vector3()
  const ultraTo = stairs[0] - 1
  const awayFrom = stairs[1] + 1
  for (let r = 0; r < rows; r++) {
    const seats = Math.round(len * 1.85)
    let fill = 0.95
    for (let i = 0; i < seats; i++) {
      // A new group every few seats, some fuller than others.
      if (i % 5 === 0) fill = 0.84 + rand() * 0.16
      const skip = rand() > fill
      const x = TC - len / 2 + 0.4 + i * (len / seats)
      const roll = rand()
      if (skip || stairs.some((sx) => Math.abs(x - sx) < 1)) continue
      const ultra = x < ultraTo
      const away = x > awayFrom
      const kid = ultra ? r < 2 && roll < 0.7 : roll < 0.08
      v.set(x, rise * (r + 1), front - r * depth - depth / 2 + (ultra ? 0.2 : 0.1))
      fans.push({
        x: v.x + MAIN_X, y: v.y, z: v.z, rot: Math.PI, phase: rand() * 6,
        team: away ? (rand() < 0.85 ? 1 : 0) : rand() < 0.97 ? 0 : 1,
        standing: ultra, ultra, kid,
      })
    }
  }
  // People standing on the terrace in front of the clubhouse, looking over the stand.
  for (let i = 0; i < 85; i++) {
    fans.push({ x: houseX0 + MAIN_X + rand() * (hw - 2), y: top, z: back - 0.6 - rand() * 2.4, rot: Math.PI, phase: rand() * 6, team: 0, standing: true, kid: rand() < 0.1 })
  }
  into = root
  if (realProps()) {
    // The supporters' banner on the front railing, flags in the G-Force block, white party tents
    // on the terrace right of the clubhouse and parasols over the terrace tables (match videos).
    const [bc, bg] = canvas2d(1024, 144)
    bg.fillStyle = '#ffffff'
    bg.fillRect(0, 0, 1024, 144)
    bg.strokeStyle = '#6cc0f0'
    bg.lineWidth = 14
    bg.strokeRect(10, 10, 1004, 124)
    bg.fillStyle = '#1f4f96'
    bg.font = 'italic 900 92px Arial, sans-serif'
    bg.textAlign = 'center'
    bg.textBaseline = 'middle'
    bg.fillText('ALLEZ GANTOISE', 512, 78)
    const bannerTex = new THREE.CanvasTexture(bc)
    bannerTex.colorSpace = THREE.SRGBColorSpace
    bannerTex.anisotropy = 4
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(8, 1.12), std(0xffffff, 0.9))
    ;(banner.material as THREE.MeshStandardMaterial).map = bannerTex
    // Tied to the railing, above the boards, as on the videos.
    banner.position.set(MAIN_X + TC - 2, 1.12, front + 0.22)
    root.add(banner)
    // Flags: light blue and white stripes, on poles held up in the block.
    const [fc, fg] = canvas2d(128, 64)
    for (let k = 0; k < 8; k++) {
      fg.fillStyle = k % 2 ? '#ffffff' : '#6cc0f0'
      fg.fillRect(k * 16, 0, 16, 64)
    }
    const flagTex = new THREE.CanvasTexture(fc)
    flagTex.colorSpace = THREE.SRGBColorSpace
    const flagMat = new THREE.MeshStandardMaterial({ map: flagTex, roughness: 0.9, side: THREE.DoubleSide })
    const poleMat = std(0x2a2a2a, 0.6)
    const flagGeo = new THREE.PlaneGeometry(1.5, 0.95, 6, 1)
    // A frozen ripple along the cloth.
    const fp = flagGeo.attributes.position as THREE.BufferAttribute
    for (let k = 0; k < fp.count; k++) fp.setZ(k, Math.sin(fp.getX(k) * 4) * 0.08)
    flagGeo.computeVertexNormals()
    for (const [fx, fr] of [[-11.5, 3], [-9, 5], [-6.4, 2], [-4, 6]] as const) {
      const z = front - fr * depth - depth / 2
      const y = rise * (fr + 1)
      box(0.04, 3.2, 0.04, MAIN_X + fx, y + 1.6, z, poleMat)
      const flag = new THREE.Mesh(flagGeo, flagMat)
      flag.position.set(MAIN_X + fx + 0.75, y + 2.7, z)
      flag.rotation.y = (fx * 0.37) % 0.8 - 0.4
      root.add(flag)
    }
    // Party tents: square white pagodas on four legs.
    const tentMat = std(0xf4f4f1, 0.75)
    const roofGeo = new THREE.ConeGeometry(2.12, 1.1, 4, 1)
    roofGeo.rotateY(Math.PI / 4)
    for (const tx of [houseX1 + 4.2, houseX1 + 7.6]) {
      const x = MAIN_X + tx
      const z = back - 3.4
      for (const [lx, lz] of [[-1.45, -1.45], [1.45, -1.45], [-1.45, 1.45], [1.45, 1.45]]) box(0.06, 2.3, 0.06, x + lx, top + 1.15, z + lz, tentMat)
      box(3, 0.28, 3, x, top + 2.3, z, tentMat)
      const roofMesh = new THREE.Mesh(roofGeo, tentMat)
      roofMesh.position.set(x, top + 2.99, z)
      roofMesh.castShadow = true
      root.add(roofMesh)
    }
    // Parasols over every other terrace table.
    const shadeMat = std(0xe9e6df, 0.85)
    shadeMat.side = THREE.DoubleSide
    const shadeGeo = new THREE.ConeGeometry(1.4, 0.45, 8, 1, true)
    for (let i = 0; i < 8; i += 2) {
      const x = MAIN_X + houseX0 + 1.5 + i * 4
      box(0.05, 2.4, 0.05, x, top + 1.2, back - 2.5, black)
      const shade = new THREE.Mesh(shadeGeo, shadeMat)
      shade.position.set(x, top + 2.45, back - 2.5)
      root.add(shade)
    }
  }

  // --- Opposite side (z > 0): black fence, dugouts, trees and houses.
  const far = PITCH.halfW + FAR_FENCE
  rail(-PITCH.halfL - 4, PITCH.halfL + 4, far, 0)
  // Realistic: black welded mesh in the railing, as round the real pitch.
  if (real) root.add(wirePanel(-PITCH.halfL - 4, far, PITCH.halfL + 4, far, 0.95, weldedMeshMaterial(), WELDED_TILE, 0.08))
  const shell = new THREE.MeshStandardMaterial({ color: 0xdcebf2, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false })
  for (const dx of DUGOUT_XS) {
    if (real) {
      // A curved polycarbonate shelter with bucket seats (scenery.ts), open to the pitch (-z).
      const d = dugout(DUGOUT_WIDTH, std(0x2a2d32, 0.5, 0.6), shell, std(0x1f4f9a, 0.55))
      d.rotation.y = Math.PI
      d.position.set(dx, 0, dugoutZ(PITCH.halfW))
      root.add(d)
      continue
    }
    const g = new THREE.Group()
    box(5, 0.08, 1.6, 0, 2.2, 0, new THREE.MeshStandardMaterial({ color: 0xcfe6f2, transparent: true, opacity: 0.45 }), g)
    for (const px of [-2.4, 2.4]) box(0.08, 2.2, 0.08, px, 1.1, 0.7, black, g)
    box(5, 1.4, 0.06, 0, 0.9, -0.75, new THREE.MeshStandardMaterial({ color: 0xcfe6f2, transparent: true, opacity: 0.35 }), g)
    box(4.6, 0.4, 0.45, 0, 0.25, -0.25, std(0x1f3a66, 0.6), g)
    // Open to the pitch (-z), like the realistic one.
    g.rotation.y = Math.PI
    g.position.set(dx, 0, dugoutZ(PITCH.halfW))
    root.add(g)
  }
  // Trees behind the pavilions (the tennis courts and the road keep their space): the wood the
  // club kept beside the tennis courts.
  const plant = treePlanter(rand, true, TREE_MIX.wood)
  for (let i = 0; i < 22; i++) {
    const x = -90 + i * 6.5 + (rand() - 0.5) * 3
    const t = plant(0.85 + rand() * 0.35)
    t.position.set(x, 0, (x < -10 ? far + 58 : far + 100) + rand() * 10)
    root.add(t)
  }
  // The red-brick house with white trim, and neighbours, further back.
  // Realistic (scenery.ts): brick and rendered walls, tiled roofs, chimneys, framed windows.
  const brick = real ? realHouse(9, 8, 6.2, { wall: 0x9a4a35, roof: 0x3b2f2c, brick: true, whiteTrim: true }, mulberry32(3)) : house(9, 8, 7.5, 0xa4523a, 0x3b2f2c)
  brick.position.set(-100, 0, far + 30)
  brick.rotation.y = Math.PI
  root.add(brick)
  const styles = [
    { wall: 0xe9e3d6, roof: 0x34383e, brick: false, whiteTrim: false },
    { wall: 0xa85a40, roof: 0x5a3a30, brick: true, whiteTrim: true },
    { wall: 0xeeece6, roof: 0x9a4430, brick: false, whiteTrim: true },
  ]
  for (let i = 0; i < 4; i++) {
    const hh = 6 + rand() * 2
    const h = real ? realHouse(8, 7, hh - 0.8, styles[i % 3], mulberry32(4 + i)) : house(8, 7, hh, [0xe9e3d6, 0xd7e3ea, 0xb35a42][i % 3], 0x2f3640)
    h.position.set(-75 + i * 13, 0, far + 75 + rand() * 4)
    h.rotation.y = Math.PI
    root.add(h)
  }

  // --- Behind the goals: tall black ball-stop nets (hidden when the camera is behind them).
  const linkTex = chainLinkTexture()
  const welded = weldedMeshMaterial()
  for (const sx of [1, -1]) {
    const end = endGroup(root, sx)
    const w = PITCH.width + 10
    const x = sx * (PITCH.halfL + 5.6)
    if (real) {
      // Realistic, as on the photo from the terrace: black welded-mesh panels between posts
      // every 2.5 m, with rails where the panels meet.
      end.add(wirePanel(x, -w / 2, x, w / 2, 6, welded, WELDED_TILE))
      const n = Math.round(w / 2.5)
      for (let i = 0; i <= n; i++) box(0.08, 6.1, 0.08, x, 3.05, -w / 2 + (i * w) / n, black, end)
      for (const y of [2, 4, 6]) box(0.05, 0.05, w, x, y, 0, black, end)
      continue
    }
    const tex = linkTex.clone()
    tex.repeat.set(w / 0.5, 6 / 0.5)
    tex.needsUpdate = true
    const net = new THREE.Mesh(
      new THREE.PlaneGeometry(w, 6),
      new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide }),
    )
    net.position.set(x, 3, 0)
    net.rotation.y = Math.PI / 2
    end.add(net)
    for (let i = 0; i <= 10; i++) box(0.1, 6.2, 0.1, x, 3.1, -w / 2 + (i * w) / 10, black, end)
  }

  // --- Three padel courts beside the clubhouse, side by side along the side-line. Each runs
  // 20 m away from the pitch: blue floor, net across the middle, glass ends and black frames.
  const padelFloor = std(0x2456a8, 0.9)
  const courtNet = new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.9, transparent: true, opacity: 0.45 })
  const courtTape = std(0xf4f4f0, 0.6)
  const padelGlass = new THREE.MeshStandardMaterial({ color: 0xd6ecf5, transparent: true, opacity: 0.22, roughness: 0.05 })
  const padelLine = std(0xffffff, 0.6)
  const padelFront = -(PITCH.halfW + 8)
  // Centre of the first court: the three run from just right of the terraces to the corner.
  const PADEL_X = MAIN_X + TC + len / 2 + 6
  const padel = new THREE.Group()
  padel.userData.separate = true
  padel.userData.bake = 'padel'
  root.add(padel)
  for (let i = 0; i < 3; i++) {
    const g = new THREE.Group()
    // Built along x (20 m) and turned a quarter so the length points away from the pitch.
    box(20, 0.05, 10, 0, 0.03, 0, padelFloor, g)
    for (const sx of [-6.95, 6.95]) box(0.05, 0.02, 9.6, sx, 0.07, 0, padelLine, g)
    box(13.9, 0.02, 0.05, 0, 0.07, 0, padelLine, g)
    // Net: see-through mesh with a white band on top, between two posts.
    box(0.03, 0.82, 10, 0, 0.47, 0, courtNet, g)
    box(0.05, 0.07, 10, 0, 0.88, 0, courtTape, g)
    for (const ez of [-5, 5]) box(0.07, 0.92, 0.07, 0, 0.46, ez, black, g)
    for (const ex of [-10, 10]) box(0.06, 3, 10, ex, 1.5, 0, padelGlass, g)
    // Side walls: glass for the first 4 m from each end, open (mesh) in between.
    for (const ez of [-5, 5]) for (const sx of [-8, 8]) box(4, 3, 0.06, sx, 1.5, ez, padelGlass, g)
    for (let p = -10; p <= 10; p += 4) for (const ez of [-5, 5]) box(0.07, 4, 0.07, p, 2, ez, black, g)
    for (const ez of [-5, 5]) box(20, 0.08, 0.08, 0, 4, ez, black, g)
    g.rotation.y = Math.PI / 2
    g.position.set(PADEL_X + i * 10.2, 0, padelFront - 10)
    // Length along z; the near side (court frame z < 0) faces the pitch, at world +z.
    COURT_SPOTS.padel.push({ x: PADEL_X + i * 10.2, z: padelFront - 10, rotY: Math.PI })
    padel.add(g)
  }

  // --- Two closed sports halls side by side behind the clubhouse and the padel courts: light
  // concrete walls, a strip of high windows, and dark roofs covered in solar panels with a few
  // skylights (as on the aerial photo).
  const hallFront = padelFront - 21.5
  const hallDepth = 34
  const solarRoof = (w: number, d: number) => {
    const tex = solarTexture()
    tex.repeat.set(w / 2.2, d / 1.4)
    tex.needsUpdate = true
    return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35, metalness: 0.3 })
  }
  const hallWall = surface('wall', { color: 0xb7bbbf, tile: 4, normalScale: 0.5 })
  const skylight = std(0xe8edf0, 0.4)
  const halls: [number, number, number][] = [
    // [left x, right x, height]: behind the clubhouse, and behind the padel courts.
    [MAIN_X - 10, PADEL_X - 6, 10.5],
    [PADEL_X - 5.5, PADEL_X + 26, 9.5],
  ]
  const hallGroup = new THREE.Group()
  hallGroup.userData.separate = true
  hallGroup.userData.bake = 'halls'
  root.add(hallGroup)
  into = hallGroup
  for (const [x0, x1, h] of halls) {
    const w = x1 - x0
    const x = (x0 + x1) / 2
    const z = hallFront - hallDepth / 2
    box(w, h, hallDepth, x, h / 2, z, hallWall)
    box(w - 4, 1.2, 0.1, x, h - 1.8, hallFront + 0.01, glass)
    for (let wx = x0 + 2; wx <= x1 - 2; wx += 3) box(0.1, 1.2, 0.14, wx, h - 1.8, hallFront + 0.03, black)
    // A low-pitched roof with its ridge along the hall, both slopes covered in solar panels, and
    // a skylight on each slope (as on the aerial photo). The gable ends are closed in concrete.
    const rise = 2.2
    const half = hallDepth / 2
    const gable = new THREE.Shape()
    gable.moveTo(-half, 0)
    gable.lineTo(half, 0)
    gable.lineTo(0, rise)
    gable.closePath()
    const gableGeo = new THREE.ExtrudeGeometry(gable, { depth: w, bevelEnabled: false })
    gableGeo.rotateY(Math.PI / 2)
    gableGeo.translate(x0, h, z)
    const attic = new THREE.Mesh(gableGeo, hallWall)
    hallGroup.add(attic)
    const slope = Math.atan2(rise, half)
    const slopeLen = Math.hypot(rise, half) + 0.4
    for (const side of [1, -1]) {
      const panel = box(w + 0.4, 0.25, slopeLen, x, h + rise / 2 + 0.12, z + (side * half) / 2, solarRoof(w, slopeLen))
      panel.rotation.x = side * slope
      for (const f of [-0.2, 0.25]) {
        const sky = box(2.4, 0.6, 2.4, x + f * w, h + rise / 2 + 0.4, z + (side * half) / 2, skylight)
        sky.rotation.x = side * slope
      }
    }
  }

  into = root

  // --- Slim floodlight masts along both sides.
  const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff6dc).multiplyScalar(3), toneMapped: false })
  const steel = std(0x9aa3ad, 0.45, 0.7)
  const lampHousing = std(0x3a3f46, 0.55, 0.5)
  for (const [i, mx] of MASTS_NEAR.entries()) {
    for (const sz of [1, -1]) {
      // Realistic (scenery.ts): a tapering pole and a head of tipped LED floodlights.
      const g = real ? floodlightMast(-sz, lampMat, steel, lampHousing) : new THREE.Group()
      if (!real) {
        box(0.25, 22, 0.25, 0, 11, 0, std(0x9aa3ad, 0.5, 0.6), g)
        box(2.6, 1.2, 0.3, 0, 22.4, 0, std(0x9aa3ad, 0.5, 0.6), g)
        for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++) {
          const l = new THREE.Mesh(new THREE.CircleGeometry(0.22, 10), lampMat)
          l.position.set(-0.9 + c * 0.6, 22.1 + r * 0.55, -sz * 0.16)
          l.rotation.y = sz > 0 ? Math.PI : 0
          g.add(l)
        }
      }
      // On the far side the masts stand well back, behind the side-line camera.
      // On the far side they stand between the tennis courts and the second pitch, and at its edges.
      g.position.set(sz > 0 ? MASTS_FAR[i] : mx, 0, sz > 0 ? MAST_Z_FAR : MAST_Z_NEAR)
      root.add(g)
    }
  }

  const roadCars = addSurroundings(root, rand, { box, concrete, concreteDark, black, glass, woodMat }, {
    far,
    hallBack: hallFront - hallDepth,
    houseLeft: MAIN_X - 14,
  })

  // The clouds are part of the sky (sky.ts).
  // The realistic trees planted above, as instanced meshes.
  const trees = realTrees()
  if (trees) instanceTrees(root, trees)
  return [roadCars]
}
