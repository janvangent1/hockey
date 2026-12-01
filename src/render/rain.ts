import * as THREE from 'three'
import type { Match } from '../sim/match'

/**
 * Falling rain: short streaks in a box that travels with the camera, so it always rains where you
 * look without filling the whole stadium. Moved on the processor (a few thousand points), drawn
 * as one batch of lines. Slow devices get fewer streaks (`setDetail`).
 */
const COUNT = 2200
const BOX = { x: 70, y: 34, z: 70 }
const FALL = 17
const STREAK = 0.55

export class Rain {
  readonly object: THREE.LineSegments
  private readonly pos: Float32Array
  private readonly drift = new THREE.Vector2(1.6, 0.8)

  constructor(night: boolean) {
    this.pos = new Float32Array(COUNT * 6)
    for (let i = 0; i < COUNT; i++) {
      const x = (Math.random() - 0.5) * BOX.x
      const y = Math.random() * BOX.y
      const z = (Math.random() - 0.5) * BOX.z
      this.set(i, x, y, z)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3))
    const mat = new THREE.LineBasicMaterial({
      color: night ? 0xc8d6ff : 0xdfe7ee,
      transparent: true,
      opacity: night ? 0.5 : 0.38,
      depthWrite: false,
      fog: false,
    })
    this.object = new THREE.LineSegments(geo, mat)
    this.object.frustumCulled = false
    this.object.renderOrder = 2
  }

  private set(i: number, x: number, y: number, z: number): void {
    const o = i * 6
    this.pos[o] = x
    this.pos[o + 1] = y
    this.pos[o + 2] = z
    // The streak points along the fall, leaning with the wind.
    this.pos[o + 3] = x - this.drift.x * 0.03
    this.pos[o + 4] = y + STREAK
    this.pos[o + 5] = z - this.drift.y * 0.03
  }

  update(dt: number, _match: Match, camera: THREE.Camera): void {
    const cx = camera.position.x
    const cz = camera.position.z
    const pos = this.pos
    const half = { x: BOX.x / 2, z: BOX.z / 2 }
    for (let i = 0; i < COUNT; i++) {
      const o = i * 6
      let x = pos[o] + this.drift.x * dt
      let y = pos[o + 1] - FALL * dt
      let z = pos[o + 2] + this.drift.y * dt
      // Keep every drop in the box round the camera; a drop that lands starts again at the top.
      if (y < 0) {
        y += BOX.y
        x = cx + (Math.random() - 0.5) * BOX.x
        z = cz + (Math.random() - 0.5) * BOX.z
      }
      if (x < cx - half.x) x += BOX.x
      else if (x > cx + half.x) x -= BOX.x
      if (z < cz - half.z) z += BOX.z
      else if (z > cz + half.z) z -= BOX.z
      this.set(i, x, y, z)
    }
    ;(this.object.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true
  }

  setDetail(level: number): void {
    const n = level >= 4 ? COUNT / 4 : level >= 2 ? COUNT / 2 : COUNT
    this.object.geometry.setDrawRange(0, n * 2)
  }
}
