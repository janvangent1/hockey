import * as THREE from 'three'
import type { Match } from '../sim/match'
import { attacksPositive } from '../sim/player'
import { PITCH } from '../sim/pitch'
import type { Basis } from '../sim/types'

const BACK = 30
const HEIGHT = 20
const LOOK_AHEAD = 12
/** At full zoom the overview cameras come this much closer (0.6 = 40% of the distance left). */
const ZOOM_IN = 0.6
const ZOOM_KEY = 'fieldhockey.zoom'

/** Phones and small tablets: the same breakpoint as the compact layout in style.css. */
export function isSmallScreen(): boolean {
  return window.matchMedia?.('(max-width: 900px), (max-height: 600px)').matches === true
}

export class MatchCamera {
  readonly camera = new THREE.PerspectiveCamera(46, 1, 0.2, 400)
  basis: Basis = { fwdX: 1, fwdZ: 0, rightX: 0, rightZ: -1 }
  private look = new THREE.Vector3(1, 0, 0)
  private target = new THREE.Vector3()
  private desired = new THREE.Vector3()
  private lookAt = new THREE.Vector3()
  /**
   * 0 = the full overview, 1 = as close as it goes. Only the overview cameras (side and tv) zoom;
   * the camera behind the player is already close. Small screens start fully zoomed in.
   */
  zoom: number

  constructor() {
    const saved = localStorage.getItem(ZOOM_KEY)
    this.zoom = saved !== null && Number.isFinite(Number(saved)) ? clamp01(Number(saved)) : isSmallScreen() ? 1 : 0
    this.camera.position.set(-24, HEIGHT, 0)
    this.camera.lookAt(6, 0, 0)
    this.extract()
  }

  /** Change the zoom by `amount` (positive = closer) and remember it on this device. */
  zoomBy(amount: number): void {
    const next = clamp01(this.zoom + amount)
    if (next === this.zoom) return
    this.zoom = next
    localStorage.setItem(ZOOM_KEY, next.toFixed(2))
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height)
    this.camera.updateProjectionMatrix()
  }

  /** `focus`: an umpire showing a signal; the camera briefly zooms in on them. */
  update(match: Match, dt: number, focus: { x: number; z: number; side: number } | null = null): void {
    const ball = match.ball
    if (focus) {
      // In front of the umpire on the pitch side, slightly to one side, at head height.
      // Indoors there is less room under the dome: come in a bit closer.
      const back = PITCH.width < 40 ? 5 : 6.5
      this.desired.set(focus.x + 2.2, 2.4, focus.z - focus.side * back)
      this.lookAt.set(focus.x, 1.25, focus.z)
    } else if (match.cameraMode === 'pro') {
      const p = match.players[match.controlled]
      const fx = Math.cos(p.facing)
      const fz = Math.sin(p.facing)
      this.desired.set(p.x - fx * 8.2, 3.5, p.z - fz * 8.2)
      this.lookAt.set(p.x + fx * 7, 1.1, p.z + fz * 7)
    } else if (match.cameraMode === 'side') {
      // High tactical view from the side-line, looking steeply down; the pitch runs left-right
      // and the camera slides along with the ball. This is the default view.
      // Scaled to the field: the smaller indoor hall gets a lower, closer camera.
      // Zoomed in, less of the field is in view: follow the ball further, also across.
      const s = PITCH.width / 55
      const f = 1 - ZOOM_IN * this.zoom
      const reach = Math.max(0, PITCH.halfL - 24 * s * f)
      const x = Math.max(-reach, Math.min(reach, ball.x))
      const z = ball.z * (0.3 + 0.4 * this.zoom)
      this.desired.set(x, (46 * s + 4) * f, z + (36 * s + 2) * f)
      this.lookAt.set(x, 0, z - 3 * s)
    } else {
      if (ball.carrier !== null) {
        const team = match.players[ball.carrier].team
        const attacks = attacksPositive(team, match.team0AttacksPositive)
        const lx = attacks ? 1 : -1
        this.look.lerp(new THREE.Vector3(lx, 0, 0), dt === 0 ? 1 : 1 - Math.exp(-2.2 * dt))
      }
      if (this.look.lengthSq() < 1e-4) this.look.set(1, 0, 0)
      this.look.normalize()
      const f = 1 - ZOOM_IN * this.zoom
      const ahead = LOOK_AHEAD * (0.5 + 0.5 * f)
      const follow = 0.45 + 0.4 * this.zoom
      this.desired.set(ball.x - this.look.x * BACK * f, HEIGHT * f, ball.z * follow - this.look.z * BACK * f)
      this.lookAt.set(ball.x + this.look.x * ahead, 0.4, ball.z * (follow + 0.1))
    }
    const k = dt === 0 ? 1 : 1 - Math.exp(-5 * dt)
    this.camera.position.lerp(this.desired, k)
    this.target.lerp(this.lookAt, k)
    this.camera.lookAt(this.target)
    this.extract()
  }

  private extract(): void {
    this.camera.updateMatrixWorld(true)
    const e = this.camera.matrixWorld.elements
    const fwdX = -e[8]
    const fwdZ = -e[10]
    const fl = Math.hypot(fwdX, fwdZ) || 1
    const rightX = e[0]
    const rightZ = e[2]
    const rl = Math.hypot(rightX, rightZ) || 1
    this.basis = { fwdX: fwdX / fl, fwdZ: fwdZ / fl, rightX: rightX / rl, rightZ: rightZ / rl }
  }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}
