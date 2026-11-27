import * as THREE from 'three'
import type { Match } from '../sim/match'
import { attacksPositive } from '../sim/player'
import { PITCH } from '../sim/pitch'
import type { Basis } from '../sim/types'

const BACK = 30
const HEIGHT = 20
const LOOK_AHEAD = 12

export class MatchCamera {
  readonly camera = new THREE.PerspectiveCamera(46, 1, 0.2, 400)
  basis: Basis = { fwdX: 1, fwdZ: 0, rightX: 0, rightZ: -1 }
  private look = new THREE.Vector3(1, 0, 0)
  private target = new THREE.Vector3()
  private desired = new THREE.Vector3()
  private lookAt = new THREE.Vector3()

  constructor() {
    this.camera.position.set(-24, HEIGHT, 0)
    this.camera.lookAt(6, 0, 0)
    this.extract()
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height)
    this.camera.updateProjectionMatrix()
  }

  update(match: Match, dt: number): void {
    const ball = match.ball
    if (match.cameraMode === 'pro') {
      const p = match.players[match.controlled]
      const fx = Math.cos(p.facing)
      const fz = Math.sin(p.facing)
      this.desired.set(p.x - fx * 8.2, 3.5, p.z - fz * 8.2)
      this.lookAt.set(p.x + fx * 7, 1.1, p.z + fz * 7)
    } else if (match.cameraMode === 'side') {
      // High tactical view from the side-line, looking steeply down; the pitch runs left-right
      // and the camera slides along with the ball. This is the default view.
      const x = Math.max(-PITCH.halfL + 24, Math.min(PITCH.halfL - 24, ball.x))
      const z = ball.z * 0.3
      this.desired.set(x, 46, z + 36)
      this.lookAt.set(x, 0, z - 3)
    } else {
      if (ball.carrier !== null) {
        const team = match.players[ball.carrier].team
        const attacks = attacksPositive(team, match.team0AttacksPositive)
        const lx = attacks ? 1 : -1
        this.look.lerp(new THREE.Vector3(lx, 0, 0), dt === 0 ? 1 : 1 - Math.exp(-2.2 * dt))
      }
      if (this.look.lengthSq() < 1e-4) this.look.set(1, 0, 0)
      this.look.normalize()
      this.desired.set(ball.x - this.look.x * BACK, HEIGHT, ball.z * 0.45 - this.look.z * BACK)
      this.lookAt.set(ball.x + this.look.x * LOOK_AHEAD, 0.4, ball.z * 0.55)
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
