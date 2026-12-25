import * as THREE from 'three'
import type { Match } from '../sim/match'
import { PITCH } from '../sim/pitch'

/*
 * What a goal looks like in the goal itself. The simulation stops the ball dead just over the goal
 * line when it counts a goal; here the drawn ball flies on into the goal: a low ball cracks
 * against the wooden back-board (a knock, the netting above it shivers) and rolls back a little, a raised
 * one is caught by the netting, which bulges out round it and swings back. The ball then drops
 * and lies in the goal until play starts again. Visual only: the simulation is not touched.
 *
 * The nets (scenery.ts) register here; each is a fine grid whose vertices are moved on the
 * processor, but only while it moves (a few hundred points for a second or two after a goal).
 */

/** The drawn ball's radius for contacts in the goal (it is drawn at its real size up close). */
const VIS_R = 0.04
/** Height of the back- and side-boards (m). */
const BOARD = 0.46
/** Spring of the netting against the ball (1/s²) and its damping (1/s). */
const NET_K = 2600
const NET_C = 26
/** The deepest the ball pushes the netting out (m). */
const NET_MAX = 0.55
/** The free swing of the netting after the ball left it: frequency (Hz) and damping ratio. */
const SWING_HZ = 2.3
const SWING_ZETA = 0.22
/** Size of the bulge round the ball (m). */
const BULGE_R = 0.6
const GRAVITY = 9.8

/** How firmly each point of the net is held by the frame (0 on the frame, 1 well away from it). */
function hold(x: number, y: number, z: number, depth: number, height: number, post: number): number {
  const ax = Math.abs(x)
  const az = Math.abs(z)
  // Posts and crossbar at the goal line, the back posts, the tops of the boards.
  const toPosts = Math.hypot(ax, post - az)
  const toBar = Math.hypot(ax, height - y)
  const toBack = Math.hypot(depth - ax, post - az)
  const toBoard = Math.max(0, y - BOARD)
  const d = Math.min(toPosts, toBar, toBack, toBoard)
  const t = Math.min(1, d / 0.45)
  return t * t * (3 - 2 * t)
}

interface Net {
  mesh: THREE.Mesh
  base: Float32Array
  hold: Float32Array
  /** The bulge: centre and direction (goal frame), depth (m at a fully free point) and its speed. */
  cx: number
  cy: number
  cz: number
  dx: number
  dy: number
  dz: number
  depth: number
  vel: number
  moving: boolean
}

const nets = new Map<number, Net>()

/**
 * Called by scenery.ts for every realistic net it builds: `sign` +1 / -1 for the goal at +x / -x.
 * The mesh is in the goal's frame (goal line at x = 0, the back at x = sign * depth).
 */
export function registerNet(sign: number, mesh: THREE.Mesh, depth: number, height: number, post: number): void {
  const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute
  const base = new Float32Array(pos.array as Float32Array)
  const h = new Float32Array(pos.count)
  for (let i = 0; i < pos.count; i++) h[i] = hold(base[i * 3], base[i * 3 + 1], base[i * 3 + 2], depth, height, post)
  pos.setUsage(THREE.DynamicDrawUsage)
  // The bulge reaches past the mesh's own bounds.
  mesh.geometry.computeBoundingSphere()
  if (mesh.geometry.boundingSphere) mesh.geometry.boundingSphere.radius += NET_MAX + 0.1
  // Not merged with the other static meshes of the ground (world-common.ts): it moves.
  mesh.userData.dynamic = true
  nets.set(sign, { mesh, base, hold: h, cx: 0, cy: 1, cz: 0, dx: sign, dy: 0, dz: 0, depth: 0, vel: 0, moving: false })
}

function holdAt(sign: number, x: number, y: number, z: number): number {
  return hold(x * sign, y, z, PITCH.goalDepth, PITCH.goalHeight, PITCH.post)
}

/** Push the netting at (x, y, z) in the goal's frame outwards along (dx, dy, dz) to `pen` m. */
function press(sign: number, x: number, y: number, z: number, dx: number, dy: number, dz: number, pen: number, speed: number): void {
  const net = nets.get(sign)
  if (!net) return
  const k = Math.max(0.12, holdAt(sign, x, y, z))
  net.cx = x
  net.cy = y
  net.cz = z
  net.dx = dx
  net.dy = dy
  net.dz = dz
  net.depth = pen / k
  net.vel = speed / k
  net.moving = true
}

/** The ball cracked against the back-board: the netting just above it shivers. */
function knockBoard(sign: number, power: number): void {
  const net = nets.get(sign)
  if (!net || Math.abs(net.depth) > 0.04) return
  net.cx = sign * PITCH.goalDepth
  net.cy = BOARD + 0.35
  net.cz = 0
  net.dx = sign
  net.dy = 0
  net.dz = 0
  net.vel += 1.6 * power
  net.moving = true
}

function updateNet(net: Net, dt: number, free: boolean): void {
  if (!net.moving) return
  if (free) {
    // Swing back as a damped spring.
    const w = 2 * Math.PI * SWING_HZ
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)))
    const h = dt / steps
    for (let s = 0; s < steps; s++) {
      net.vel += (-w * w * net.depth - 2 * SWING_ZETA * w * net.vel) * h
      net.depth += net.vel * h
    }
  }
  if (free && Math.abs(net.depth) < 0.002 && Math.abs(net.vel) < 0.01) {
    net.depth = 0
    net.vel = 0
    net.moving = false
  }
  const pos = net.mesh.geometry.getAttribute('position') as THREE.BufferAttribute
  const a = pos.array as Float32Array
  const b = net.base
  const r2 = 1 / (BULGE_R * BULGE_R)
  for (let i = 0; i < pos.count; i++) {
    const o = i * 3
    const ex = b[o] - net.cx
    const ey = b[o + 1] - net.cy
    const ez = b[o + 2] - net.cz
    const f = net.depth * net.hold[i] * Math.exp(-(ex * ex + ey * ey + ez * ez) * r2)
    a[o] = b[o] + net.dx * f
    a[o + 1] = b[o + 1] + net.dy * f
    a[o + 2] = b[o + 2] + net.dz * f
  }
  pos.needsUpdate = true
  // The light falls differently on the pocket the ball makes: that is what shows it.
  net.mesh.geometry.computeVertexNormals()
}

export interface GoalHit {
  /** World position of a contact and its strength 0..1 (for water and sound). */
  x: number
  y: number
  z: number
  power: number
  board: boolean
}

/** The ball's flight into the goal after a goal, and the nets. */
export class GoalFx {
  /** Contacts this frame (drained by the caller). */
  readonly hits: GoalHit[] = []
  private active = false
  private sign = 1
  /** The ball in the goal's frame, with x measured into the goal (0 at the line, depth at the back). */
  private readonly p = new THREE.Vector3()
  private readonly v = new THREE.Vector3()
  /** Where the simulation's ball stopped (world). */
  private stopX = 0
  private stopZ = 0
  private lastVx = 0
  private lastVy = 0
  private lastVz = 0
  private prevX = 0
  private prevZ = 0
  private touching = false
  private lastBoard = -1
  private t = 0
  private readonly out = new THREE.Vector3()
  private readonly before = new THREE.Vector3()
  /** Where the last ball came to rest in the goal, for when the same match is shown again after a replay. */
  private rest: { sign: number; stopX: number; stopZ: number; p: THREE.Vector3 } | null = null
  /** Distance the drawn ball rolled this frame (for its spin). */
  rolled = 0

  /**
   * Every frame with the match being drawn. Returns where to draw the ball (world, the
   * simulation's centre height convention) while it flies into the goal, else null.
   */
  update(match: Match, dt: number): THREE.Vector3 | null {
    this.t += dt
    const b = match.ball
    const r = b.radius
    if (this.active) {
      // Play starts again (or the shown match changed): the simulation's ball moved on.
      if (b.carrier !== null || Math.abs(b.x - this.stopX) > 0.05 || Math.abs(b.z - this.stopZ) > 0.05 || b.vx !== 0 || b.vz !== 0) {
        this.active = false
        this.rest = { sign: this.sign, stopX: this.stopX, stopZ: this.stopZ, p: this.p.clone() }
      }
    }
    if (!this.active) {
      // Drawn between two simulation steps, the ball is still when it stands where it stood
      // last frame; the speed is the last it had while it moved.
      const still = b.carrier === null && b.vx === 0 && b.vy === 0 && b.vz === 0 && b.x === this.prevX && b.z === this.prevZ
      const was = Math.hypot(this.lastVx, this.lastVy, this.lastVz)
      const inGoal = Math.abs(b.x) > PITCH.halfL && Math.abs(b.x) < PITCH.halfL + PITCH.goalDepth && Math.abs(b.z) < PITCH.post
      if (still && inGoal && was > 3 && this.lastVx * b.x > 0) this.start(b.x, b.y - r + VIS_R, b.z)
      if (b.carrier !== null) this.lastVx = this.lastVy = this.lastVz = 0
      else if (b.vx !== 0 || b.vy !== 0 || b.vz !== 0) {
        this.lastVx = b.vx
        this.lastVy = b.vy
        this.lastVz = b.vz
      }
    }
    this.prevX = b.x
    this.prevZ = b.z
    for (const [sign, net] of nets) updateNet(net, dt, !(this.active && this.touching && sign === this.sign))
    this.rolled = 0
    if (!this.active) {
      // Back from a replay to the match where that ball lies in the goal: show it lying there.
      const m = this.rest
      if (m && b.carrier === null && b.vx === 0 && b.vz === 0 && Math.abs(b.x - m.stopX) < 0.01 && Math.abs(b.z - m.stopZ) < 0.01) return this.toWorld(m.sign, m.p, r)
      return null
    }
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)))
    this.before.copy(this.p)
    for (let s = 0; s < steps; s++) this.step(dt / steps)
    this.rolled = Math.hypot(this.p.x - this.before.x, this.p.z - this.before.z)
    return this.toWorld(this.sign, this.p, r)
  }

  private toWorld(sign: number, p: THREE.Vector3, r: number): THREE.Vector3 {
    return this.out.set(sign * (PITCH.halfL + p.x), p.y + r - VIS_R, p.z)
  }

  private start(x: number, y: number, z: number): void {
    this.active = true
    this.sign = Math.sign(x)
    this.stopX = x
    this.stopZ = z
    this.p.set(Math.abs(x) - PITCH.halfL, Math.max(VIS_R, y), z)
    this.v.set(Math.abs(this.lastVx), this.lastVy, this.lastVz)
    this.touching = false
    this.lastBoard = -1
    this.lastVx = this.lastVy = this.lastVz = 0
  }

  private hit(power: number, board: boolean): void {
    const s = this.sign
    this.hits.push({ x: s * (PITCH.halfL + this.p.x), y: this.p.y, z: this.p.z, power: Math.min(1, power), board })
  }

  private step(h: number): void {
    const p = this.p
    const v = this.v
    const s = this.sign
    const D = PITCH.goalDepth
    const H = PITCH.goalHeight
    const backH = H * 0.9
    const post = PITCH.post - 0.03
    v.y -= GRAVITY * h
    p.addScaledVector(v, h)
    // The turf inside the goal.
    if (p.y < VIS_R) {
      p.y = VIS_R
      if (v.y < -1.2) this.hit(-v.y / 10, false)
      v.y = v.y < -0.5 ? -v.y * 0.28 : 0
      const f = Math.exp(-4 * h)
      v.x *= f
      v.z *= f
      if (Math.hypot(v.x, v.z) < 0.08) v.x = v.z = 0
    }
    let touching = false
    // The back: the board low, the netting above it.
    const backPen = p.x + VIS_R - D
    if (backPen > 0) {
      if (p.y - VIS_R * 0.5 < BOARD) {
        p.x = D - VIS_R
        if (v.x > 0) {
          if (v.x > 1 && this.t - this.lastBoard > 0.15) {
            this.hit(v.x / 18, true)
            knockBoard(s, Math.min(1, v.x / 18))
            this.lastBoard = this.t
          }
          v.x *= -0.15
          v.z *= 0.8
        }
      } else {
        touching = true
        this.net(backPen, p.x, p.y, p.z, 1, 0, 0, h, v.x, (vn) => (v.x = vn))
      }
    }
    // The sides: boards low, netting above.
    for (const side of [1, -1]) {
      const pen = side * p.z + VIS_R - post
      if (pen <= 0) continue
      if (p.y - VIS_R * 0.5 < BOARD) {
        p.z = side * (post - VIS_R)
        if (side * v.z > 0) {
          if (Math.abs(v.z) > 2 && this.t - this.lastBoard > 0.15) {
            this.hit(Math.abs(v.z) / 18, true)
            this.lastBoard = this.t
          }
          v.z *= -0.35
        }
      } else {
        touching = true
        this.net(pen, p.x, p.y, p.z, 0, 0, side, h, side * v.z, (vn) => (v.z = side * vn))
      }
    }
    // The roof, sloping down from the crossbar to the top of the back.
    const roofY = H + (backH - H) * Math.min(1, Math.max(0, p.x / D))
    const roofPen = p.y + VIS_R - roofY
    if (roofPen > 0) {
      touching = true
      this.net(roofPen, p.x, p.y, p.z, 0, 1, 0, h, v.y, (vn) => (v.y = vn))
    }
    // Never back out over the goal line.
    if (p.x < 0.15) {
      p.x = 0.15
      if (v.x < 0) v.x = 0
    }
    this.touching = touching
  }

  /** The ball presses into the netting `pen` m along the axis (x into the goal, y up, z side). */
  private net(pen: number, x: number, y: number, z: number, ax: number, ay: number, az: number, h: number, vn: number, setVn: (v: number) => void): void {
    const s = this.sign
    const p = this.p
    const k = Math.max(0.12, holdAt(s, s * x, y, z))
    if (!this.touching && vn > 2) this.hit(vn / 20, false)
    // Stiffer near the frame; the netting also drags the ball along it.
    let v = vn + (-(NET_K / k) * pen - NET_C * vn) * h
    if (pen > NET_MAX * k + 0.02 && v > 0) v = 0
    setVn(v)
    const drag = Math.exp(-6 * h)
    if (ax === 0) this.v.x *= drag
    if (ay === 0 && this.v.y > 0) this.v.y *= drag
    if (az === 0) this.v.z *= drag
    const lim = NET_MAX * k + 0.02
    if (pen > lim) {
      p.x -= ax * (pen - lim)
      p.y -= ay * (pen - lim)
      p.z -= az * (pen - lim)
      pen = lim
    }
    // Where the ball touches the netting, in the goal's frame (x signed as the mesh is built).
    const bx = s * (x + ax * VIS_R - ax * pen)
    const by = y + ay * VIS_R - ay * pen
    const bz = z + az * VIS_R - az * pen
    press(s, bx, by, bz, s * ax, ay, az, pen, v)
  }
}
