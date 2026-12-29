import * as THREE from 'three'
import { PITCH } from '../sim/pitch'
import { mulberry32, std, canvas2d, type Fan } from './world-common'
import { FLUO, fluoMat, glowing } from './glow'

/* The indoor hall (an inflatable "blaashal") with its side-boards. */

/** Indoor side-boards: low white boards with a wooden top along both side-lines. */
export function addSideBoards(root: THREE.Group): void {
  // Glow-in-the-dark: the white boards glow violet, with pink fluo tape along the top.
  const white = glowing() ? fluoMat(FLUO.white, 0.45, 0.6) : std(0xf4f4f2, 0.6)
  const wood = glowing() ? fluoMat(FLUO.pink, 0.9, 0.7) : std(0xc8a06a, 0.7)
  for (const sz of [1, -1]) {
    const board = new THREE.Mesh(new THREE.BoxGeometry(PITCH.length, 0.12, 0.08), white)
    board.position.set(0, 0.06, sz * (PITCH.halfW + 0.04))
    board.userData.keepShadow = true
    root.add(board)
    const top = new THREE.Mesh(new THREE.BoxGeometry(PITCH.length, 0.02, 0.1), wood)
    top.position.set(0, 0.125, sz * (PITCH.halfW + 0.04))
    root.add(top)
  }
}

/** White membrane with seams, for the inside of the air dome. */
function membraneTexture(): THREE.CanvasTexture {
  const [c, g] = canvas2d(512, 64)
  g.fillStyle = '#f4f6f8'
  g.fillRect(0, 0, 512, 64)
  for (let x = 0; x < 512; x += 32) {
    g.fillStyle = 'rgba(150,165,180,0.35)'
    g.fillRect(x, 0, 3, 64)
    g.fillStyle = 'rgba(255,255,255,0.8)'
    g.fillRect(x + 3, 0, 4, 64)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  return tex
}

/**
 * The stand: seat height above its step (the sitting figures have their feet this far below their
 * seat, stands.ts), the front row's distance outside the side-line, and each row's depth and rise (m).
 */
const SEAT_H = 0.45
const STAND_Z = 4.3
const ROWS = 4
const ROW_DEPTH = 0.85
const ROW_RISE = 0.36
/**
 * The team benches along the far side, seven chairs each: Gantoise's on the left and the visitors'
 * on the right (as in the stand). Their centres along the field (x), the seats' distance outside
 * the side-line, and the height of a seat. The people on them are in sideline.ts.
 */
export const BENCH_XS = [-6, 6]
export const BENCH_OUT = 2.6
export const BENCH_SEAT_H = 0.48
/** Where a bench's chairs are, from its centre. */
export const BENCH_SEATS = [-3, -2, -1, 0, 1, 2, 3].map((i) => i * 0.62)

/** Half the stand's length, and half the stairs in its middle: the membrane curves in beyond it. */
const STAND_HALF = 15.5
const AISLE_HALF = 0.6

/**
 * A wooden stand along the far side, behind the team benches: there the match camera has it in the
 * picture (it stood behind the camera before). Sitting spectators on four rows either side of the
 * stairs, a few standing at the ends.
 */
function addStand(root: THREE.Group, fans: Fan[], rand: () => number, glow: boolean): void {
  const step = std(glow ? 0x17152a : 0x8b929b, 0.8)
  const riser = std(glow ? 0x100e1e : 0x6d747d, 0.85)
  const plank = std(glow ? 0x241f3d : 0xc9a77c, 0.65)
  const rail = std(glow ? 0x2a2547 : 0x59616b, 0.45, 0.5)
  const box = (m: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
    b.position.set(x, y, z)
    root.add(b)
  }
  const front = -(PITCH.halfW + STAND_Z)
  const half = STAND_HALF - AISLE_HALF
  for (let row = 0; row < ROWS; row++) {
    const y = (row + 1) * ROW_RISE
    const z = front - row * ROW_DEPTH
    // The step: a dark front with a lighter floor on it.
    box(riser, STAND_HALF * 2, y - 0.04, ROW_DEPTH, 0, (y - 0.04) / 2, z - ROW_DEPTH / 2)
    box(step, STAND_HALF * 2, 0.04, ROW_DEPTH + 0.03, 0, y - 0.02, z - ROW_DEPTH / 2 + 0.015)
    // Half a step between two rows, on the stairs.
    box(step, AISLE_HALF * 2, ROW_RISE / 2, 0.3, 0, y - ROW_RISE * 0.75, z + 0.15)
    const seatZ = z - 0.55
    for (const side of [-1, 1]) {
      box(plank, half, 0.05, 0.34, side * (AISLE_HALF + half / 2), y + SEAT_H - 0.025, seatZ - 0.08)
      for (let k = 0; k < 6; k++) box(rail, 0.05, SEAT_H - 0.05, 0.26, side * (AISLE_HALF + 0.4 + (k * (half - 0.8)) / 5), y + (SEAT_H - 0.05) / 2, seatZ - 0.08)
      // About two seats in three taken, 0.58 m apart; fuller near the middle, the visitors on the right.
      for (let x = AISLE_HALF + 0.35; x < STAND_HALF - 0.25; x += 0.58) {
        if (rand() > 0.78 - 0.3 * (x / STAND_HALF)) continue
        const at = side * x + (rand() - 0.5) * 0.1
        const away = rand() < (at > 8 ? 0.8 : 0.06)
        fans.push({ x: at, y: y + SEAT_H, z: seatZ, rot: 0, phase: rand() * 6, team: away ? 1 : 0, standing: false, kid: rand() < 0.2 })
      }
    }
  }
  // Railings at both ends and behind the top row.
  const top = ROWS * ROW_RISE
  const back = front - ROWS * ROW_DEPTH
  for (const side of [-1, 1]) {
    for (let row = 0; row < ROWS; row++) box(rail, 0.05, 0.95, 0.05, side * STAND_HALF, (row + 1) * ROW_RISE + 0.475, front - (row + 0.5) * ROW_DEPTH)
    const slope = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, Math.hypot((ROWS - 1) * ROW_DEPTH, (ROWS - 1) * ROW_RISE)), rail)
    slope.position.set(side * STAND_HALF, ((ROWS + 1) / 2) * ROW_RISE + 0.95, front - (ROWS / 2) * ROW_DEPTH)
    slope.rotation.x = Math.atan2(ROW_RISE, ROW_DEPTH)
    root.add(slope)
  }
  for (let k = 0; k <= 10; k++) box(rail, 0.05, 1.05, 0.05, -STAND_HALF + (k * STAND_HALF) / 5, top + 0.525, back + 0.03)
  for (const y of [0.55, 1.05]) box(rail, STAND_HALF * 2, 0.05, 0.05, 0, top + y, back + 0.03)
  // Some standing on the floor beside the stand.
  for (let i = 0; i < 12; i++) {
    const side = i % 2 ? 1 : -1
    fans.push({ x: side * (STAND_HALF + 0.9 + rand() * 3.2), y: 0, z: front + 0.6 - rand() * 1.5, rot: 0, phase: rand() * 6, team: side > 0 ? 1 : 0, standing: true })
  }
}

/**
 * The air dome ("blaashal"): a white inflated membrane over the hall, ceiling lamps,
 * a beige tiled floor round the field, team benches and a stand with spectators along the far side.
 * Only the inside of the membrane is drawn, so the high camera looks in through the roof.
 */
export function buildHall(root: THREE.Group, fans: Fan[]): void {
  const rand = mulberry32(31)
  const a = PITCH.halfL + 12
  const c = PITCH.halfW + 10
  const h = 13
  const glow = glowing()
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(1, 64, 24, 0, Math.PI * 2, 0, Math.PI / 2),
    // Glow-in-the-dark: the lights are out, the membrane is dark with a violet sheen.
    glow
      ? new THREE.MeshStandardMaterial({ map: membraneTexture(), color: 0x2a2150, side: THREE.BackSide, roughness: 0.9, emissive: 0x1a0f45, emissiveIntensity: 0.6 })
      : new THREE.MeshStandardMaterial({ map: membraneTexture(), side: THREE.BackSide, roughness: 0.9, emissive: 0x9aa4ad, emissiveIntensity: 0.35 }),
  )
  dome.scale.set(a, h, c)
  dome.userData.dynamic = true
  root.add(dome)
  // The membrane meets the floor on a low anchoring skirt.
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.6, 64, 1, true), new THREE.MeshStandardMaterial({ color: glow ? 0x1a1533 : 0xc9ced3, side: THREE.BackSide }))
  skirt.scale.set(a, 1, c)
  skirt.position.y = 0.3
  root.add(skirt)
  if (glow) addBlacklights(root, a, c)

  // (No lamp fittings: from the high camera they got in the way. The hall is lit by the scene lights.)

  // Team benches (blue chairs) along the far side, the spectators' stand behind them.
  const chair = std(0x2f6fd6, 0.6)
  const legs = std(0x3a3f47, 0.5, 0.5)
  const z = -(PITCH.halfW + BENCH_OUT)
  const part = (m: THREE.Material, w: number, height: number, d: number, x: number, y: number, dz: number) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, height, d), m)
    b.position.set(x, y, z + dz)
    root.add(b)
  }
  for (const bx of BENCH_XS) {
    for (const sx of BENCH_SEATS) {
      const x = bx + sx
      part(chair, 0.46, 0.05, 0.42, x, BENCH_SEAT_H - 0.035, 0)
      part(chair, 0.46, 0.4, 0.04, x, BENCH_SEAT_H + 0.27, -0.23)
      for (const lx of [-0.2, 0.2]) {
        part(legs, 0.03, BENCH_SEAT_H - 0.06, 0.03, x + lx, (BENCH_SEAT_H - 0.06) / 2, 0.17)
        part(legs, 0.03, BENCH_SEAT_H + 0.2, 0.03, x + lx, (BENCH_SEAT_H + 0.2) / 2, -0.19)
      }
    }
  }
  addStand(root, fans, rand, glow)
  // Entrance door (airlock) at one end.
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2.4, 1.6), std(0xe6e9ec, 0.6))
  door.position.set(a - 1.2, 1.2, c * 0.45)
  root.add(door)
}

/**
 * Glow-in-the-dark: the blacklights. UV tubes in a ring round the hall on the membrane, their
 * violet glow on the wall above and below them, and a few beams of light slanting down from the
 * roof, as on the tournament's poster.
 */
function addBlacklights(root: THREE.Group, a: number, c: number): void {
  const tube = new THREE.MeshBasicMaterial({ color: 0xb48cff, toneMapped: false })
  // A soft glow round each tube (no hard edges).
  // (Round on the canvas, stretched to an oval on the plane, faded out well before its edge.)
  const [hc, hg] = canvas2d(64, 64)
  const rad = hg.createRadialGradient(32, 32, 0, 32, 32, 31)
  rad.addColorStop(0, 'rgba(255,255,255,1)')
  rad.addColorStop(0.3, 'rgba(255,255,255,0.4)')
  rad.addColorStop(1, 'rgba(255,255,255,0)')
  hg.fillStyle = rad
  hg.fillRect(0, 0, 64, 64)
  const haloTex = new THREE.CanvasTexture(hc)
  const halo = new THREE.MeshBasicMaterial({ color: 0x7a4cff, map: haloTex, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false })
  const n = 28
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2
    // On the membrane at about 3 m high (the dome is an ellipsoid: a bit inside its foot).
    const x = Math.cos(t) * a * 0.93
    const z = Math.sin(t) * c * 0.93
    const rot = -t + Math.PI / 2
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.08, 0.08), tube)
    bar.position.set(x, 3.2, z)
    bar.rotation.y = rot
    root.add(bar)
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 1.6), halo)
    glow.position.set(x * 0.995, 3.2, z * 0.995)
    glow.rotation.y = rot
    glow.userData.dynamic = true
    root.add(glow)
  }
  // Beams from the roof: long, faint violet cones that fade out before the floor.
  const [bc, bg] = canvas2d(4, 64)
  const fade = bg.createLinearGradient(0, 0, 0, 64)
  fade.addColorStop(0, 'rgba(255,255,255,1)')
  fade.addColorStop(0.6, 'rgba(255,255,255,0.35)')
  fade.addColorStop(1, 'rgba(255,255,255,0)')
  bg.fillStyle = fade
  bg.fillRect(0, 0, 4, 64)
  const beamTex = new THREE.CanvasTexture(bc)
  const beam = new THREE.MeshBasicMaterial({ color: 0x7c4dff, map: beamTex, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, toneMapped: false })
  for (const [x, z, tilt] of [[-14, -8, 0.35], [-4, 9, -0.3], [8, -9, 0.3], [17, 7, -0.35]] as const) {
    const cone = new THREE.Mesh(new THREE.ConeGeometry(2.2, 12, 20, 1, true), beam)
    cone.position.set(x, 6, z)
    cone.rotation.set(tilt, 0, tilt * 0.6)
    cone.userData.dynamic = true
    root.add(cone)
  }
}
