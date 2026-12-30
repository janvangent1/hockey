import { store } from '../game/storage'
import * as THREE from 'three'
import type { Match } from '../sim/match'
import { INTRO, introLine } from '../sim/ceremony'
import { attacksPositive } from '../sim/player'
import { PITCH } from '../sim/pitch'
import { category } from '../sim/category'
import type { Basis } from '../sim/types'

const BACK = 30
const HEIGHT = 20
const LOOK_AHEAD = 12
/** At full zoom the overview cameras come this much closer (0.6 = 40% of the distance left). */
const ZOOM_IN = 0.6
const ZOOM_KEY = 'fieldhockey.zoom'
/** Width : height the start menu's aerial view is framed for; wider screens get a closer camera. */
/**
 * The menu drone's circle round the club (metres, model space): its centre, a little off the
 * middle of the pitch towards the clubhouse, radius, height and speed (one round in two and a half
 * minutes). It starts over the east end, where the fixed menu view used to be.
 */
const DRONE = { x: 6, z: -8, radius: 105, height: 42, speed: (Math.PI * 2) / 150, start: Math.atan2(68, 104) }
/**
 * Slow computers: when the menu is drawn at under 25 frames a second (the middle of 90 frames,
 * after 4 s to settle in), the drone stops where it is and the picture stands still.
 */
const DRONE_WATCH = { settleMs: 4000, frames: 90, slowMs: 40 }
/** People who ask their system for less motion keep the fixed view. */
const REDUCED_MOTION = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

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
    const saved = store.getItem(ZOOM_KEY)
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
    store.setItem(ZOOM_KEY, next.toFixed(2))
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
      // and the camera slides along with the ball. This is the default view. When the teams
      // change ends at half-time the camera moves to the other side-line, so the player's own
      // team keeps attacking to the right of the screen.
      // Scaled to the field: the smaller indoor hall gets a lower, closer camera.
      // Zoomed in, less of the field is in view: follow the ball further, also across.
      const s = PITCH.width / 55
      const f = 1 - ZOOM_IN * this.zoom
      const reach = Math.max(0, PITCH.halfL - 24 * s * f)
      const x = Math.max(-reach, Math.min(reach, ball.x))
      const z = ball.z * (0.3 + 0.4 * this.zoom)
      const side = this.sideOf(match)
      this.desired.set(x, (46 * s + 4) * f, z + side * (36 * s + 2) * f)
      this.lookAt.set(x, 0, z - side * 3 * s)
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

  /** Distance from the camera to the point it looks at (m): what a close camera keeps sharp. */
  focusDistance(): number {
    return this.camera.position.distanceTo(this.target)
  }

  /**
   * Replay camera: close to the action from the side-line, low enough to see sticks and feet.
   * For a foul it frames both the ball and the spot of the foul. `snap` jumps there at once.
   */
  replay(match: Match, dt: number, spot: { x: number; z: number } | null, snap: boolean): void {
    const ball = match.ball
    const tx = spot ? ball.x * 0.6 + spot.x * 0.4 : ball.x
    const tz = spot ? ball.z * 0.6 + spot.z * 0.4 : ball.z
    // Indoors the hall is small: stay a bit closer.
    const back = PITCH.width < 40 ? 8 : 11
    // A little toward the middle of the field: the view looks toward the goal at that end.
    this.desired.set(tx - Math.sign(tx || 1) * 3.5, back * 0.45, tz + this.sideOf(match) * back)
    this.lookAt.set(tx, 0.7, tz)
    const k = snap || dt === 0 ? 1 : 1 - Math.exp(-4 * dt)
    this.camera.position.lerp(this.desired, k)
    this.target.lerp(this.lookAt, k)
    this.camera.lookAt(this.target)
  }

  /**
   * Walk-out (see INTRO in sim/match.ts). While the teams walk on, the camera sweeps down from
   * high over the far side, round the end, to the front of the line on the stand's side. During
   * the line-up it slides slowly along the faces. When the line breaks up, `update` takes over.
   */
  intro(match: Match, dt: number): void {
    const t = match.introAt
    const s = PITCH.width / 55
    const { lineZ } = introLine()
    if (t < INTRO.walkTo) {
      const u = smooth01(t / INTRO.walkTo)
      // Round the line's middle: from behind it (far side, high) to in front of it (stand side, low).
      const a = THREE.MathUtils.lerp(Math.PI / 2 - 0.55, -Math.PI / 2, u)
      const r = THREE.MathUtils.lerp(62, 8, u) * s
      const h = THREE.MathUtils.lerp(34 * s, 2.3, u)
      this.desired.set(Math.cos(a) * r, h, lineZ + Math.sin(a) * r)
      this.lookAt.set(0, 1.2 * u, lineZ)
    } else {
      const u = (t - INTRO.walkTo) / (INTRO.lineTo - INTRO.walkTo)
      const x = THREE.MathUtils.lerp(7, -7, u) * s
      const h = figureHeight()
      this.desired.set(x, 2.1 * h, lineZ - 6.8 * Math.max(0.7, s))
      this.lookAt.set(x * 0.8, 1.35 * h, lineZ)
    }
    const k = dt === 0 ? 1 : 1 - Math.exp(-2.6 * dt)
    this.camera.position.lerp(this.desired, k)
    this.target.lerp(this.lookAt, k)
    this.camera.lookAt(this.target)
    this.extract()
  }

  /** Goal celebration: circle slowly round the scorer at head height (a child's in the youth categories). */
  celebrate(match: Match, dt: number): void {
    const p = match.players[match.scorerIndex]
    if (!p) {
      this.update(match, dt)
      return
    }
    const t = match.celebrationTime
    if (t < this.celebrateLast) {
      // A new celebration: start the circle from where the camera stands now.
      this.celebrateFrom = Math.atan2(this.camera.position.z - p.z, this.camera.position.x - p.x)
    }
    this.celebrateLast = t
    const r = PITCH.width < 40 ? 5.2 : 6.4
    const a = this.celebrateFrom + t * 0.42
    // Look a little ahead of a running scorer, so the camera doesn't trail behind.
    const lx = p.x + p.vx * 0.25
    const lz = p.z + p.vz * 0.25
    const h = figureHeight()
    this.desired.set(lx + Math.cos(a) * r, 2.2 * h, lz + Math.sin(a) * r)
    this.lookAt.set(lx, 1.15 * h, lz)
    const k = dt === 0 ? 1 : 1 - Math.exp(-3.2 * dt)
    this.camera.position.lerp(this.desired, k)
    this.target.lerp(this.lookAt, k)
    this.camera.lookAt(this.target)
    this.extract()
  }
  private celebrateFrom = 0
  private celebrateLast = Infinity

  /**
   * Start menu: a drone flying a wide, slow circle round the ground, high up, looking down at the
   * club: the pitch, the clubhouse with the stand, the padel courts, the sports halls and the road
   * by the water pass by in turn. It starts where the old fixed view over the east end was.
   * Starting a match flies the camera down to the match view; after it, it flies back up and on.
   * Indoors a fixed view over a corner of the hall; people who ask for less motion keep the fixed
   * view over the east end.
   */
  overview(dt: number, frameMs = 0): void {
    this.watchDrone(frameMs)
    if (PITCH.width < 40) {
      // Indoors: over a corner of the hall.
      this.desired.set(38, 24, 30)
      this.lookAt.set(0, 0, -2)
    } else if (REDUCED_MOTION) {
      this.desired.set(110, 40, 60)
      this.lookAt.set(40, 0, -40)
    } else {
      if (!this.droneStill) this.droneAngle += dt * DRONE.speed
      this.desired.set(DRONE.x + Math.cos(this.droneAngle) * DRONE.radius, DRONE.height, DRONE.z + Math.sin(this.droneAngle) * DRONE.radius)
      this.lookAt.set(DRONE.x, 0, DRONE.z)
    }
    const k = dt === 0 ? 1 : 1 - Math.exp(-2.5 * dt)
    this.camera.position.lerp(this.desired, k)
    this.target.lerp(this.lookAt, k)
    this.camera.lookAt(this.target)
    this.extract()
  }
  /** Where the menu drone is on its circle (radians, see DRONE). */
  private droneAngle = DRONE.start
  /** The drone has stopped for the rest of the visit: the menu was drawn too slowly (DRONE_WATCH). */
  droneStill = false
  private droneTimes: number[] = []
  private droneShownMs = 0
  private droneLastCall = 0

  /** Times the menu's frames; on a slow computer the drone stops (see DRONE_WATCH). */
  private watchDrone(frameMs: number): void {
    const now = performance.now()
    // Back in the menu after a match or a hidden tab: settle in again before measuring.
    if (now - this.droneLastCall > 1000) {
      this.droneShownMs = 0
      this.droneTimes.length = 0
    }
    this.droneLastCall = now
    if (this.droneStill || frameMs <= 0) return
    this.droneShownMs += frameMs
    if (this.droneShownMs < DRONE_WATCH.settleMs) return
    this.droneTimes.push(frameMs)
    if (this.droneTimes.length < DRONE_WATCH.frames) return
    const middle = this.droneTimes.sort((a, b) => a - b)[DRONE_WATCH.frames >> 1]
    this.droneTimes.length = 0
    if (middle > DRONE_WATCH.slowMs) {
      this.droneStill = true
      console.info(`Menu drone stopped: ${(1000 / middle).toFixed(0)} fps`)
    }
  }

  /** Which side-line the camera stands on (+1 / -1): the one from where the player's team attacks to the right. */
  private sideOf(match: Match): number {
    const team = match.players[match.controlled]?.team ?? 0
    return attacksPositive(team, match.team0AttacksPositive) ? 1 : -1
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

function smooth01(u: number): number {
  const v = clamp01(u)
  return v * v * (3 - 2 * v)
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

/**
 * How tall the players are against adults, for the close cameras (line-up, celebration): the U10
 * and U12 are children of about 1.42 m (render/body.ts, ModelBody.size).
 */
function figureHeight(): number {
  return category().age === 'senior' ? 1 : 0.8
}
