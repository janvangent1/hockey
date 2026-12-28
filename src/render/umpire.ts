import * as THREE from 'three'
import { Match } from '../sim/match'
import type { SimEvent, UmpireSignal } from '../sim/events'
import { MODE, PITCH } from '../sim/pitch'
import { attacksPositive } from '../sim/player'
import { ModelBody, type BodyPose, type BodyTemplate } from './body'
import { SKIN_TONES } from '../sim/looks'
import { footPhase, legPhase, newFeet, newStride, strideFor } from './gait'

/** Where the right hand holds the whistle standing, and blows it (player-local). */
const _whistleHold = new THREE.Vector3(0.2, 1.2, 0.06)
const _whistleBlow = new THREE.Vector3(0.2, 1.66, 0.02)

/** Scratch for the leg cycle (filled in every frame). */
const _stride = newStride()
const _feet = newFeet()

const SIGNAL_TIME = 1.9
/** The whistle goes to the mouth first, for this long (s); then the signal. */
const WHISTLE_TIME = 0.32

/**
 * An umpire on one side-line. Follows play on their half and shows the FIH hand signal
 * after each whistle (arm in the direction of play, both arms to the goal for a penalty
 * corner, arms to the centre for a goal, arms crossed overhead at the end of a period).
 */
export class Umpire {
  readonly root = new THREE.Group()
  body: ModelBody
  /** The model the body is made of, and the bodies made so far per model (see `useTemplate`). */
  private template: BodyTemplate
  private readonly bodies = new Map<BodyTemplate, ModelBody>()
  private readonly look: ConstructorParameters<typeof ModelBody>[1]
  x = 0
  private facing: number
  private gait = 0
  private signal: UmpireSignal | null = null
  private penalty: UmpireSignal = 'free'
  private signalT = 0
  private readonly playDir = new THREE.Vector3()
  private readonly goalDir = new THREE.Vector3()
  private readonly centreDir = new THREE.Vector3()
  private readonly lineFrom = new THREE.Vector3()
  private readonly lineTo = new THREE.Vector3()
  private readonly tmpDir = new THREE.Vector3()
  private readonly hands: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()]
  /** Per hand: which way the palm faces (null = towards the body), and how far the fingers curl. */
  private readonly palms: [THREE.Vector3 | null, THREE.Vector3 | null] = [null, null]
  private readonly palmDirs: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()]
  private readonly curl: [number, number] = [0.35, 0.35]
  private readonly feet: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()]
  private readonly footPitch: [number, number] = [0, 0]
  private readonly hip = new THREE.Vector3()
  /** The pose worked out by `update`, put on the bones by `finishPose` (see Rig.finishPose). */
  private readonly bodyPose: BodyPose = { hip: this.hip, lean: 0, yaw: 0, tilt: 0, headYaw: 0, hands: this.hands, feet: this.feet, footPitch: this.footPitch, grip: this.curl, palms: this.palms }
  private posePending = false

  constructor(
    template: BodyTemplate,
    scene: THREE.Scene,
    readonly side: number,
    /** Part of the field this umpire covers, as fractions of half the field length. */
    private readonly minF: number,
    private readonly maxF: number,
  ) {
    // An empty shirt number. The canvas gets a (cleared) drawing: WebGPU can't read one that was never drawn on.
    const empty = document.createElement('canvas')
    empty.width = empty.height = 4
    empty.getContext('2d')?.clearRect(0, 0, 4, 4)
    const blank = new THREE.CanvasTexture(empty)
    this.look = {
      shirt: 0xe2408a,
      // Long dark trousers (the umpire model; the socks only show on the simple body).
      shorts: 0x17181c,
      socks: 0x17181c,
      shoes: 0x151515,
      numberTex: blank,
      numberColor: '#ffffff',
      skin: SKIN_TONES[side > 0 ? 1 : 3],
      hair: side > 0 ? 'buzzed' : 'parted',
      hairColor: 0x2b211c,
      keeper: false,
      umpire: true,
    }
    this.template = template
    this.body = new ModelBody(template, this.look)
    this.bodies.set(template, this.body)
    this.facing = side > 0 ? -Math.PI / 2 : Math.PI / 2
    this.root.matrixAutoUpdate = false
    this.root.add(this.body.object)
    scene.add(this.root)
  }

  /** The model this umpire is drawn with. */
  get model(): BodyTemplate {
    return this.template
  }

  /** Draw this umpire with another model (see Rig.useTemplate). False when a new body was made. */
  useTemplate(t: BodyTemplate): boolean {
    if (t === this.template) return true
    let body = this.bodies.get(t)
    const made = !body
    if (!body) {
      // A woman umpiring (women's matches): her hair in a bun or a ponytail.
      const look = t.kind === 'female' ? { ...this.look, hair: this.side > 0 ? ('bun' as const) : ('ponytail' as const) } : this.look
      body = new ModelBody(t, look)
      this.bodies.set(t, body)
    }
    this.root.remove(this.body.object)
    this.root.add(body.object)
    this.body = body
    this.template = t
    return !made
  }

  whistle(e: SimEvent, match: Match): void {
    if (!e.signal) return
    this.signal = e.signal
    this.penalty = e.penalty ?? 'free'
    this.signalT = 0
    const team = e.team ?? 0
    const attackDir = attacksPositive(team, match.team0AttacksPositive) ? 1 : -1
    const goalX = attackDir * PITCH.halfL
    this.playDir.set(attackDir, 0, 0)
    this.goalDir.set(goalX - this.x, 0, -this.z).normalize()
    this.centreDir.set(-this.x, 0, -this.z).normalize()
    // Long corner: a line from where the ball crossed the back-line to the spot on the 23 m line.
    const z = e.z ?? 0
    this.lineFrom.set(goalX - this.x, 0, z - this.z).normalize()
    this.lineTo.set((e.x ?? 0) - this.x, 0, z - this.z).normalize()
  }

  /** On the side-line of the field in use: just outside the boards indoors, a little further out on grass. */
  get z(): number {
    return this.side * (PITCH.halfW + (MODE.indoor ? 0.9 : 1.4))
  }

  /** True while this umpire is showing a signal. */
  get signalling(): boolean {
    return this.signal !== null && this.signalT < SIGNAL_TIME + WHISTLE_TIME
  }

  update(dt: number, match: Match): void {
    const ball = match.ball
    // Walk along the side-line with play on this half; stand still while signalling.
    const signalling = this.signal !== null && this.signalT < SIGNAL_TIME + WHISTLE_TIME
    const targetX = Math.max(this.minF * PITCH.halfL, Math.min(this.maxF * PITCH.halfL, ball.x))
    const dx = signalling ? 0 : targetX - this.x
    const step = Math.max(-6 * dt, Math.min(6 * dt, dx * 3 * dt))
    this.x += step
    const speed = dt > 0 ? Math.abs(step) / dt : 0
    // Face the ball (or the pitch while signalling).
    const want = signalling ? (this.side > 0 ? -Math.PI / 2 : Math.PI / 2) : Math.atan2(ball.z - this.z, ball.x - this.x)
    let d = want - this.facing
    while (d > Math.PI) d -= Math.PI * 2
    while (d < -Math.PI) d += Math.PI * 2
    this.facing += d * Math.min(1, dt * 6)
    this.root.position.set(this.x, 0, this.z)
    this.root.rotation.y = -this.facing
    this.root.updateMatrix()

    // Legs: a gentle walk when moving, otherwise a relaxed stance.
    const k = Math.min(1, speed / 2)
    const stride = strideFor(speed, _stride)
    this.gait += stride.rate * dt * Math.PI * 2
    const c = Math.cos(this.facing)
    const s = Math.sin(this.facing)
    const lvx = Math.sign(step) * c
    let dip = 0
    for (let i = 0; i < 2; i++) {
      const sideZ = i === 0 ? -1 : 1
      const f = footPhase(legPhase(this.gait, i), stride, _feet[i])
      this.feet[i].set(lvx * f.along, 0.045 + f.up, sideZ * 0.14 - Math.sign(step) * s * f.along)
      this.footPitch[i] = f.pitch * k
      dip = Math.max(dip, f.load)
    }
    this.hip.set(0, this.body.hipHeight - 0.02 - dip * (0.015 + speed * 0.006) * k, 0)
    // Running forwards the body leans into it a little; side-stepping it stays upright.
    const forward = Math.max(0, lvx)
    let lean = 0.04 + 0.1 * k * forward

    // Arms: relaxed by the sides, or the signal (FIH Rules of Hockey, Umpiring Rule 4).
    // Standing, the right hand holds the whistle on its lanyard at the chest, the left hangs
    // relaxed; jogging, both arms bend and swing with the stride (less when side-stepping).
    // Signals are given with open, flat hands.
    const jog = Math.min(1, Math.max(0, (speed - 1.2) / 1.8))
    const swing = Math.sin(this.gait) * (0.08 + 0.12 * forward) * jog
    this.hands[0].set(0.05 + swing + 0.12 * jog, 0.84 + 0.18 * jog, -0.26 + 0.03 * jog)
    this.hands[1].set(0.05 - swing + 0.12 * jog, 0.84 + 0.18 * jog, 0.26 - 0.03 * jog)
    const still = 1 - Math.min(1, speed / 0.8)
    this.hands[1].lerp(_whistleHold, still)
    this.palms[0] = this.palms[1] = null
    this.curl[0] = this.curl[1] = signalling ? 0 : 0.35 + 0.4 * jog
    if (still > 0.5 && !signalling) this.curl[1] = 0.8
    /** Hand `i`'s palm faces player-local (x, y, z). */
    const palm = (i: number, x: number, y: number, z: number) => {
      this.palms[i] = this.palmDirs[i].set(x, y, z)
    }
    if (signalling && this.signalT < WHISTLE_TIME) {
      // The whistle to the mouth (right hand, fist round it).
      this.signalT += dt
      this.hands[1].copy(_whistleBlow)
      this.curl[1] = 0.85
    } else if (signalling) {
      this.signalT += dt
      const toLocal = (v: THREE.Vector3) => [v.x * c + v.z * s, -v.x * s + v.z * c] as const
      /** Point an arm (0 left, 1 right) along a world direction, at shoulder height or lower, palm down. */
      const point = (i: number, v: THREE.Vector3, height = 1.42) => {
        const [lx, lz] = toLocal(v)
        this.hands[i].set(lx * 0.62, height, (i === 0 ? -0.2 : 0.2) + lz * 0.62)
        palm(i, 0, -1, 0)
      }
      const armFor = (v: THREE.Vector3) => (toLocal(v)[1] >= 0 ? 1 : 0)
      /** Penalty stroke: one arm pointing at the penalty spot, the other straight up. */
      const stroke = () => {
        const i = armFor(this.goalDir)
        point(i, this.goalDir, 1.1)
        this.hands[1 - i].set(0.04, 2.05, i === 0 ? 0.24 : -0.24)
        palm(1 - i, 1, 0, 0)
      }
      const penalty = () => {
        if (this.penalty === 'corner') {
          point(0, this.goalDir)
          point(1, this.goalDir)
        } else if (this.penalty === 'stroke') stroke()
        else point(armFor(this.playDir), this.playDir)
      }
      const offence = this.signalT - WHISTLE_TIME < 0.85
      switch (this.signal) {
        case 'goal':
          // Both arms horizontally towards the centre of the field.
          point(0, this.centreDir)
          point(1, this.centreDir)
          break
        case 'corner':
          // Penalty corner: both arms horizontally towards the goal.
          point(0, this.goalDir)
          point(1, this.goalDir)
          break
        case 'back15':
          // Over the back-line by an attacker: both arms horizontally sideways.
          this.hands[0].set(0.02, 1.42, -0.84)
          this.hands[1].set(0.02, 1.42, 0.84)
          palm(0, 0, -1, 0)
          palm(1, 0, -1, 0)
          break
        case 'longcorner': {
          // Arm well below shoulder level, drawing a line from the back-line to the 23 m spot.
          const u = Math.min(1, (this.signalT - WHISTLE_TIME) / 1.1)
          const e = u * u * (3 - 2 * u)
          this.tmpDir.copy(this.lineFrom).lerp(this.lineTo, e).normalize()
          point(armFor(this.lineFrom), this.tmpDir, 0.95)
          break
        }
        case 'stroke':
          stroke()
          break
        case 'dangerous':
          // Dangerous play: one forearm held diagonally across the chest; then the free hit.
          if (offence) {
            this.hands[1].set(0.3, 1.38, -0.18)
            this.hands[0].set(0.05, 0.84, -0.26)
            palm(1, -1, 0, 0)
          } else penalty()
          break
        case 'end':
          // Stop time: fully extended arms crossed at the wrists above the head.
          // One arm in front of the other, so they cross instead of passing through each other.
          this.hands[0].set(0.16, 2.0, 0.1)
          this.hands[1].set(-0.02, 2.0, -0.1)
          palm(0, 1, 0, 0)
          palm(1, 1, 0, 0)
          break
        case 'foot':
          // Kick: slightly raise a leg and touch it near the ankle; then the penalty.
          if (offence) {
            this.feet[1].set(0.18, 0.28, 0.16)
            this.hands[1].set(0.22, 0.36, 0.2)
            palm(1, 0, 0, -1)
            lean = 0.55
          } else penalty()
          break
        case 'obstruction':
          // Obstruction: crossed forearms in front of the chest; then the penalty.
          if (offence) {
            // Left forearm in front of and above the right one.
            this.hands[0].set(0.42, 1.28, 0.12)
            this.hands[1].set(0.3, 1.14, -0.12)
            palm(0, 0, -1, 0)
            palm(1, 0, -1, 0)
          } else penalty()
          break
        default:
          // Side-line ball and free hit: one arm raised horizontally in the direction of play.
          point(armFor(this.playDir), this.playDir)
      }
    } else {
      this.signal = null
    }
    this.bodyPose.lean = lean
    this.posePending = true
  }

  /** Put the pose of the last `update` on the body's bones (left out off camera, see Actors.pose). */
  finishPose(): void {
    if (!this.posePending) return
    this.posePending = false
    this.body.pose(this.root, this.bodyPose)
  }
}
