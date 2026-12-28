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

/** The spectators' benches: seat height (m), the first row's distance outside the side-line and the rows' spacing. */
const SEAT_H = 0.45
const BENCH_Z = 2.5
const BENCH_ROW = 1.0

/**
 * The air dome ("blaashal"): a white inflated membrane over the hall, ceiling lamps,
 * a beige tiled floor round the field, benches and spectators along the side.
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

  // Team benches (blue chairs) along the far side, spectators sitting along the near side.
  const chair = std(0x2f6fd6, 0.6)
  for (let i = 0; i < 14; i++) {
    const x = -10 + i * 1.5 + (i >= 7 ? 3 : 0)
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.45, 0.45), chair)
    seat.position.set(x, 0.23, -(PITCH.halfW + 2.6))
    root.add(seat)
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.06), chair)
    back.position.set(x, 0.65, -(PITCH.halfW + 2.85))
    root.add(back)
  }
  // Two rows of spectator benches: the sitting figures sit at their seat with the feet SEAT_H
  // below it (stands.ts, crowd.glb). Set on the floor they sank into it to the knees.
  const benchMat = std(glow ? 0x1c1a2e : 0xc9a77c, 0.7)
  const legMat = std(glow ? 0x111019 : 0x4a4f57, 0.5, 0.4)
  const benchLen = PITCH.length - 6
  for (let row = 0; row < 2; row++) {
    const z = PITCH.halfW + BENCH_Z + row * BENCH_ROW
    // (The figures face the pitch, -z: their seat just behind the point they sit at.)
    const seat = new THREE.Mesh(new THREE.BoxGeometry(benchLen, 0.05, 0.36), benchMat)
    seat.position.set(0, SEAT_H - 0.025, z + 0.1)
    root.add(seat)
    for (let x = -benchLen / 2 + 0.3; x <= benchLen / 2 - 0.3; x += 1.6) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, SEAT_H - 0.05, 0.3), legMat)
      leg.position.set(x, (SEAT_H - 0.05) / 2, z + 0.1)
      root.add(leg)
    }
  }
  // Seats along the benches, 0.6 m apart; about one in five taken.
  const seats: [number, number][] = []
  for (let row = 0; row < 2; row++) for (let x = -benchLen / 2 + 0.5; x < benchLen / 2 - 0.4; x += 0.6) if (rand() < 0.22) seats.push([x + (rand() - 0.5) * 0.12, PITCH.halfW + BENCH_Z + row * BENCH_ROW])
  for (const [x, z] of seats) fans.push({ x, y: SEAT_H, z, rot: Math.PI, phase: rand() * 6, team: rand() < 0.75 ? 0 : 1, standing: false })
  // Some standing behind the benches.
  for (let i = 0; i < 14; i++) {
    const x = -PITCH.halfL + 4 + rand() * (PITCH.length - 8)
    fans.push({ x, y: 0, z: PITCH.halfW + BENCH_Z + 2 * BENCH_ROW + 0.3 + rand() * 1.2, rot: Math.PI, phase: rand() * 6, team: rand() < 0.75 ? 0 : 1, standing: true })
  }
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
