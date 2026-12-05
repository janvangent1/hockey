import * as THREE from 'three'
import { PITCH } from '../sim/pitch'
import { mulberry32, std, canvas2d, type Fan } from './world-common'

/* The indoor hall (an inflatable "blaashal") with its side-boards. */

/** Indoor side-boards: low white boards with a wooden top along both side-lines. */
export function addSideBoards(root: THREE.Group): void {
  const white = std(0xf4f4f2, 0.6)
  const wood = std(0xc8a06a, 0.7)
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
 * The air dome ("blaashal"): a white inflated membrane over the hall, ceiling lamps,
 * a beige tiled floor round the field, benches and spectators along the side.
 * Only the inside of the membrane is drawn, so the high camera looks in through the roof.
 */
export function buildHall(root: THREE.Group, fans: Fan[]): void {
  const rand = mulberry32(31)
  const a = PITCH.halfL + 12
  const c = PITCH.halfW + 10
  const h = 13
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(1, 64, 24, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: membraneTexture(), side: THREE.BackSide, roughness: 0.9, emissive: 0x9aa4ad, emissiveIntensity: 0.35 }),
  )
  dome.scale.set(a, h, c)
  dome.userData.dynamic = true
  root.add(dome)
  // The membrane meets the floor on a low anchoring skirt.
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.6, 64, 1, true), new THREE.MeshStandardMaterial({ color: 0xc9ced3, side: THREE.BackSide }))
  skirt.scale.set(a, 1, c)
  skirt.position.y = 0.3
  root.add(skirt)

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
  for (let i = 0; i < 46; i++) {
    const x = -PITCH.halfL + 4 + rand() * (PITCH.length - 8)
    const standing = rand() < 0.3
    fans.push({ x, y: 0, z: PITCH.halfW + 2.4 + rand() * 2.5, rot: Math.PI, phase: rand() * 6, team: rand() < 0.75 ? 0 : 1, standing })
  }
  // Entrance door (airlock) at one end.
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2.4, 1.6), std(0xe6e9ec, 0.6))
  door.position.set(a - 1.2, 1.2, c * 0.45)
  root.add(door)
}
