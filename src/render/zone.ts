import * as THREE from 'three'
import type { Match } from '../sim/match'
import { positionZone } from '../sim/position-coach'

/**
 * "Mijn speler" on a fixed position: the turf a shade darker where the position belongs, a soft
 * ellipse that glides along as the team shape moves (up with the ball, back when it is lost).
 */

/** How dark the middle of the zone is. */
const DARK = 0.3
/** Seconds to cover most of the way to a new spot (the shape jumps when possession changes). */
const GLIDE = 0.45
/** Seconds to fade in or out. */
const FADE = 0.4

function softEllipse(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 128
  c.height = 128
  const g = c.getContext('2d')
  if (!g) throw new Error('canvas')
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64)
  grad.addColorStop(0, 'rgba(0,0,0,1)')
  grad.addColorStop(0.72, 'rgba(0,0,0,0.85)')
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 128, 128)
  return new THREE.CanvasTexture(c)
}

export class PositionZoneView {
  private readonly mesh: THREE.Mesh
  private readonly material: THREE.MeshBasicMaterial
  private shown = 0
  private placed = false

  constructor(scene: THREE.Scene) {
    this.material = new THREE.MeshBasicMaterial({ map: softEllipse(), color: 0x000000, transparent: true, opacity: 0, depthWrite: false, toneMapped: false })
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.material)
    this.mesh.rotation.x = -Math.PI / 2
    // On the turf, under the shadows and the rings.
    this.mesh.position.y = 0.012
    this.mesh.renderOrder = 0
    this.mesh.visible = false
    scene.add(this.mesh)
  }

  /** Every frame. `wanted`: the zone may show now (not in a menu, a replay or a celebration). */
  update(m: Match, dt: number, wanted: boolean): void {
    const zone = wanted && (m.phase === 'play' || m.phase === 'set') ? positionZone(m) : null
    this.shown = Math.max(0, Math.min(1, this.shown + (zone ? dt : -dt) / FADE))
    this.mesh.visible = this.shown > 0
    this.material.opacity = DARK * this.shown
    if (!zone) {
      if (!this.shown) this.placed = false
      return
    }
    const k = this.placed ? 1 - Math.exp(-dt / (GLIDE / 3)) : 1
    this.placed = true
    const p = this.mesh.position
    p.x += (zone.x - p.x) * k
    p.z += (zone.z - p.z) * k
    const s = this.mesh.scale
    s.x += (zone.rx * 2 - s.x) * k
    s.y += (zone.rz * 2 - s.y) * k
  }
}
