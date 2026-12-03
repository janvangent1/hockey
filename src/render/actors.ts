import * as THREE from 'three'
import { INTRO, Match, type SimEvent, type UmpireSignal } from '../sim/match'
import { MODE, PITCH } from '../sim/pitch'
import { rules } from '../sim/category'
import { attacksPositive, stickPoint } from '../sim/player'
import type { Player } from '../sim/types'
import type { OpponentTeam } from '../sim/teams'
import { ModelBody, type BodyTemplate } from './body'
import { mergeParts } from './merge'

/*
 * Player rendering.
 *
 * Each player is a small procedural skeleton in the player's local frame:
 * +X is the facing direction, +Y up, +Z the player's right.
 * Every frame a stick "pose" is chosen (ready, dribble, backswing, follow-through,
 * lunge, ...) and blended; the stick is placed from the pose, then both arms reach the
 * stick with two-bone IK and both legs reach their (gait-driven) foot targets the same way.
 */

const SKIN = [0xf0c7a4, 0xd9a47a, 0xc68642, 0x8d5524, 0xf3d3b8]
export const HAIR = [0x2b211c, 0x5a3a22, 0x1a1a1a, 0xb08850, 0x3b2a20, 0x7a4a2a]

export interface Kit {
  shirt: number
  /** Second shirt colour for vertical stripes (Gantoise: light blue and white). */
  stripe?: number
  trim: number
  shorts: number
  socks: number
  number: string
  stick: number
}

export const KITS = {
  north: { shirt: 0x6cc0f0, stripe: 0xffffff, trim: 0xffffff, shorts: 0xffffff, socks: 0xffffff, number: '#14325a', stick: 0x14325a },
  gkNorth: { shirt: 0x7b3fe4, trim: 0xffffff, shorts: 0x2a2a2a, socks: 0xd23b4a, number: '#ffffff', stick: 0x222222 },
} satisfies Record<string, Kit>

function kitOf(p: Player, opp: OpponentTeam): Kit {
  if (p.team === 0) return p.role === 'GK' ? KITS.gkNorth : KITS.north
  if (p.role === 'GK') return { shirt: opp.gk, trim: 0xffffff, shorts: 0x2a2a2a, socks: opp.gk, number: '#ffffff', stick: 0x222222 }
  return { shirt: opp.shirt, trim: opp.trim, shorts: opp.shorts, socks: opp.socks, number: opp.number, stick: opp.shirt }
}

const matCache = new Map<string, THREE.MeshStandardMaterial>()
function mat(color: number, roughness = 0.7, metalness = 0): THREE.MeshStandardMaterial {
  const key = `${color}-${roughness}-${metalness}`
  let m = matCache.get(key)
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness, metalness })
    matCache.set(key, m)
  }
  return m
}

// Unit limb: height 1 from y=0 to y=1, radius 1 at the base tapering to 0.82.
const LIMB = new THREE.CylinderGeometry(0.82, 1, 1, 16, 1)
LIMB.translate(0, 0.5, 0)
const BOXLIMB = new THREE.BoxGeometry(2, 1, 2)
BOXLIMB.translate(0, 0.5, 0)
const JOINT = new THREE.SphereGeometry(1, 16, 12)
const UP = new THREE.Vector3(0, 1, 0)

function part(geo: THREE.BufferGeometry, m: THREE.Material, shadow = true): THREE.Mesh {
  const x = new THREE.Mesh(geo, m)
  x.castShadow = shadow
  return x
}

const _d = new THREE.Vector3()
/** Stretch a unit limb mesh from a to b. */
function seg(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, r: number, rz = r): void {
  _d.subVectors(b, a)
  const len = _d.length() || 1e-4
  mesh.position.copy(a)
  mesh.quaternion.setFromUnitVectors(UP, _d.divideScalar(len))
  mesh.scale.set(r, len, rz)
}

const _dir = new THREE.Vector3()
const _perp = new THREE.Vector3()
/** Two-bone IK: writes the middle joint into `mid` and the reachable end into `end`. */
function ik(a: THREE.Vector3, target: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3, mid: THREE.Vector3, end: THREE.Vector3): void {
  _dir.subVectors(target, a)
  let dist = _dir.length()
  if (dist < 1e-5) _dir.set(0, -1, 0)
  else _dir.divideScalar(dist)
  dist = Math.min(Math.max(dist, Math.abs(l1 - l2) + 0.02), l1 + l2 - 0.002)
  const cosA = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist)
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA))
  _perp.copy(pole).addScaledVector(_dir, -pole.dot(_dir))
  if (_perp.lengthSq() < 1e-6) _perp.set(1, 0, 0)
  _perp.normalize()
  mid.copy(a).addScaledVector(_dir, l1 * cosA).addScaledVector(_perp, l1 * sinA)
  end.copy(a).addScaledVector(_dir, dist)
}

/* ---------------------------------------------------------------- poses */

/** Fastest the body is drawn turning (rad/s); the sim turns players at most 11 rad/s. */
const SHOWN_TURN = 18

/** An angle difference brought to -π..π. */
function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a))
}

interface Pose {
  /** Stick heel (bottom of the shaft) in local space. */
  hx: number
  hy: number
  hz: number
  /** Where the top of the stick should point toward. */
  gx: number
  gy: number
  gz: number
  /** Twist of the stick round its shaft (blade face). */
  roll: number
  /** Forward bend of the upper body (radians). */
  lean: number
  /** Upper body twist; negative turns the chest to the right. */
  yaw: number
  /** Sideways tilt. */
  tilt: number
  /** How much the hips drop (knee bend). */
  crouch: number
  /** Hips pushed forward, as in a lunge or step into a pass. */
  shift: number
  /** Right hand position down the shaft, 0 = top. */
  rightT: number
  /** 1 = stick in right hand only, left arm free. */
  oneHand: number
}

function pose(p: Partial<Pose>): Pose {
  return { hx: 0.68, hy: 0.05, hz: 0.22, gx: 0.28, gy: 0.95, gz: 0.2, roll: 0, lean: 0.38, yaw: 0, tilt: 0, crouch: 0.1, shift: 0, rightT: 0.32, oneHand: 0, ...p }
}

const KEYS: (keyof Pose)[] = ['hx', 'hy', 'hz', 'gx', 'gy', 'gz', 'roll', 'lean', 'yaw', 'tilt', 'crouch', 'shift', 'rightT', 'oneHand']

function mix(a: Pose, b: Pose, u: number, out: Pose): Pose {
  for (const k of KEYS) out[k] = a[k] + (b[k] - a[k]) * u
  return out
}

function copyPose(a: Pose): Pose {
  return { ...a }
}

/** Copy a pose into an existing object (no allocation). */
function copyInto(out: Pose, src: Pose): Pose {
  for (const k of KEYS) out[k] = src[k]
  return out
}

const DOWN = new THREE.Vector3(0, -1, 0)

const READY = pose({})
const RUN = pose({ hx: 0.55, hy: 0.25, hz: 0.42, gx: 0.05, gy: 0.95, gz: 0.32, lean: 0.3, crouch: 0.04, rightT: 0.02, oneHand: 1, roll: 0.3 })
const GK_READY = pose({ hx: 0.62, hy: 0.05, hz: 0.42, gx: 0.3, gy: 0.75, gz: 0.4, lean: 0.5, crouch: 0.26, rightT: 0.1, oneHand: 1 })
const ADDRESS = pose({ hx: 0.62, hy: 0.05, hz: 0.22, gx: 0.32, gy: 0.85, gz: 0.32, lean: 0.52, crouch: 0.16, rightT: 0.1, yaw: -0.1 })
const BACK_TOP = pose({ hx: -0.45, hy: 1.6, hz: 0.62, gx: 0.06, gy: 1.12, gz: 0.4, lean: 0.42, yaw: -0.7, crouch: 0.2, rightT: 0.08, roll: 0.2 })
const IMPACT = pose({ hx: 0.74, hy: 0.04, hz: 0.1, gx: 0.55, gy: 0.82, gz: 0.18, lean: 0.58, yaw: 0.05, crouch: 0.22, rightT: 0.08, shift: 0.12 })
const FOLLOW = pose({ hx: 1.45, hy: 1.25, hz: -0.5, gx: 0.6, gy: 1.25, gz: -0.08, lean: 0.32, yaw: 0.65, crouch: 0.1, rightT: 0.08, shift: 0.18, roll: -0.3 })
const PUSH_OUT = pose({ hx: 1.3, hy: 0.12, hz: 0.0, gx: 0.8, gy: 0.9, gz: 0.08, lean: 0.68, crouch: 0.26, rightT: 0.4, shift: 0.3, yaw: 0.2 })
const LUNGE = pose({ hx: 1.65, hy: 0.04, hz: -0.25, gx: 0.9, gy: 0.55, gz: -0.05, roll: 1.4, lean: 0.85, crouch: 0.3, shift: 0.42, rightT: 0.36, yaw: 0.3 })
const STUMBLE = pose({ hx: 0.35, hy: 0.7, hz: 0.45, gx: -0.05, gy: 1.15, gz: 0.3, lean: 0.02, crouch: 0.04, shift: -0.22, yaw: -0.35, tilt: 0.16 })
const TRAP = pose({ hx: 0.8, hy: 0.03, hz: 0.04, gx: 0.42, gy: 0.78, gz: 0.1, roll: 0.7, lean: 0.58, crouch: 0.22, rightT: 0.36, shift: 0.08 })
const SAVE = pose({ hx: 0.7, hy: 0.04, hz: 0.6, gx: 0.3, gy: 0.7, gz: 0.5, lean: 0.55, crouch: 0.34, shift: 0.12, rightT: 0.1, oneHand: 1 })
/** Celebrating: the stick held high in the right hand, blade up. */
const CHEER = pose({ hx: 0.3, hy: 2.85, hz: 0.55, gx: 0.12, gy: 1.9, gz: 0.32, lean: -0.06, crouch: 0.02, rightT: 0.04, oneHand: 1 })
/** Arms spread like wings: the stick held straight out to the right. */
const PLANE = pose({ hx: 0.15, hy: 1.5, hz: 1.6, gx: 0.1, gy: 1.45, gz: 0.4, lean: 0.22, crouch: 0.08, rightT: 0.03, oneHand: 1 })
/** A goal against: back bent, the stick trailing. */
const DOWNCAST = pose({ hx: 0.5, hy: 0.03, hz: 0.32, gx: 0.2, gy: 0.95, gz: 0.28, lean: 0.62, crouch: 0.06, rightT: 0.04, oneHand: 1 })
/** Line-up: standing straight, the stick upright at the right side with the blade on the turf. */
const LINEUP = pose({ hx: 0.16, hy: 0.04, hz: 0.42, gx: 0.12, gy: 1.0, gz: 0.34, lean: 0.06, crouch: 0, rightT: 0.06, oneHand: 1 })

/**
 * What a player does during the walk-out and after a goal: 'line' (walk on and stand in the
 * line-up), 'scorer', 'mate' (the scorer's team-mates), 'down' (the team that conceded).
 */
type Cheer = 'line' | 'scorer' | 'mate' | 'down'

function cheerOf(p: Player, match: Match): Cheer | null {
  const intro = match.introAt
  if (intro >= 0) return intro < INTRO.lineTo ? 'line' : null
  if (!match.celebrating || match.scorerIndex < 0) return null
  if (p.team !== match.goalTeam) return 'down'
  return p.index === match.scorerIndex ? 'scorer' : 'mate'
}

interface Action {
  kind: SimEvent['kind'] | 'robbed'
  t: number
  /** Keyframes: time and pose; a null pose means "the player's normal pose now". */
  keys: { at: number; pose: Pose | null }[]
  side: number
  power: number
}

/* ---------------------------------------------------------------- gait */

/** Longest distance a foot travels under the body while it is on the ground (m). */
const MAX_REACH = 0.9

/** Stride settings for a running speed: how often the legs cycle and how far each foot travels. */
export interface Stride {
  /** Leg cycles per second (two steps per cycle). */
  rate: number
  /** Share of the cycle a foot is on the ground: over half when walking, about a quarter sprinting. */
  duty: number
  /** Distance the foot travels backwards under the body while on the ground. */
  reach: number
  /** Highest point of the foot in the swing (a heel kick when running). */
  lift: number
}

export function strideFor(speed: number, out: Stride): Stride {
  out.duty = speed < 2 ? 0.6 : speed < 4.5 ? 0.6 - ((speed - 2) / 2.5) * 0.24 : Math.max(0.26, 0.36 - ((speed - 4.5) / 3.5) * 0.1)
  // Quick enough that the planted foot never has to slide; a calm rhythm at walking pace.
  out.rate = Math.max(0.8 + speed * 0.2, (speed * out.duty) / MAX_REACH)
  out.reach = (speed * out.duty) / out.rate
  out.lift = Math.min(0.42, 0.07 + speed * 0.042) * Math.min(1, speed / 1.2)
  return out
}

/** One foot in its step cycle: offset along the direction of travel, height and toe pitch. */
export interface FootPhase {
  along: number
  up: number
  /** Toe angle in radians: positive is toes up (heel strike), negative is heel up (push-off). */
  pitch: number
  /** 0..1: how much this foot carries the body right now (lowers the hips). */
  load: number
}

/**
 * u is the leg's phase (0..1). On the ground the foot moves back under the body at exactly the
 * running speed, so it stays planted on the turf; then it swings forward, rising behind the body
 * first (heel kick) and reaching forward to land heel first.
 */
export function footPhase(u: number, st: Stride, out: FootPhase): FootPhase {
  if (u < st.duty) {
    const s = u / st.duty
    out.along = st.reach * (0.42 - s)
    out.up = s > 0.75 ? 0.05 * ((s - 0.75) / 0.25) ** 2 : 0
    out.pitch = s < 0.15 ? 0.22 * (1 - s / 0.15) : s > 0.7 ? -0.55 * ((s - 0.7) / 0.3) : 0
    out.load = Math.sin(Math.PI * s)
  } else {
    const s = (u - st.duty) / (1 - st.duty)
    const e = s * s * (3 - 2 * s)
    out.along = st.reach * (-0.58 + e)
    out.up = st.lift * Math.sin(Math.PI * Math.pow(s, 0.75))
    out.pitch = s < 0.5 ? -0.55 * (1 - s * 2) : 0.22 * ((s - 0.5) * 2)
    out.load = 0
  }
  return out
}

const _stride: Stride = { rate: 0, duty: 0, reach: 0, lift: 0 }
const _feet: [FootPhase, FootPhase] = [
  { along: 0, up: 0, pitch: 0, load: 0 },
  { along: 0, up: 0, pitch: 0, load: 0 },
]

/** Phase of the cycle for one leg (the right leg half a cycle behind the left). */
export function legPhase(gait: number, leg: number): number {
  const u = gait / (Math.PI * 2) + (leg === 0 ? 0 : 0.5)
  return u - Math.floor(u)
}

function smooth(u: number): number {
  return u * u * (3 - 2 * u)
}

/* ---------------------------------------------------------------- textures */

const stripeCache = new Map<string, THREE.MeshStandardMaterial>()
/** Shirt material with vertical stripes running round the body. */
function stripedShirt(a: number, b: number): THREE.MeshStandardMaterial {
  const key = `${a}-${b}`
  let m = stripeCache.get(key)
  if (m) return m
  const c = document.createElement('canvas')
  c.width = 256
  c.height = 16
  const g = c.getContext('2d')
  if (!g) throw new Error('canvas')
  const stripes = 14
  for (let i = 0; i < stripes; i++) {
    g.fillStyle = `#${(i % 2 === 0 ? a : b).toString(16).padStart(6, '0')}`
    g.fillRect((i * 256) / stripes, 0, 256 / stripes + 1, 16)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.65 })
  stripeCache.set(key, m)
  return m
}

export function numberTexture(n: number, color: string): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 128
  c.height = 128
  const g = c.getContext('2d')
  if (!g) throw new Error('canvas')
  g.font = '800 96px "Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.lineWidth = 8
  g.strokeStyle = color === '#ffffff' ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.9)'
  g.lineWidth = 12
  g.strokeText(String(n), 64, 70)
  g.fillStyle = color
  g.fillText(String(n), 64, 70)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function blobTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 64
  c.height = 64
  const g = c.getContext('2d')
  if (!g) throw new Error('canvas')
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grad.addColorStop(0, 'rgba(0,0,0,0.45)')
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 64)
  return new THREE.CanvasTexture(c)
}

/* ---------------------------------------------------------------- rig */

const STICK_LEN = 0.95
/** The top hand's fist centre, this far down from the end of the shaft (a fist is about 9 cm wide). */
const TOP_GRIP = 0.05
/** Most the model bends further forward to reach the stick (radians). */
const MAX_REACH_LEAN = 0.45
const THIGH = 0.46
const SHIN = 0.46
const UPPER_ARM = 0.3
const FOREARM = 0.29
const HIP_H = 0.93

/** A solid of revolution from (radius, height) pairs, bottom to top, closed at both ends. */
function lathe(profile: [number, number][], scale = 1): THREE.LatheGeometry {
  const pts = profile.map(([r, y]) => new THREE.Vector2(Math.max(0.001, r * scale), y))
  return new THREE.LatheGeometry(pts, 20)
}

// Body shapes (radius, height). Scaled flatter front-to-back and wider side-to-side when used.
const TORSO_PROFILE: [number, number][] = [
  [0, 0], [0.13, 0], [0.134, 0.08], [0.143, 0.18], [0.156, 0.3], [0.162, 0.4], [0.155, 0.47],
  [0.13, 0.53], [0.085, 0.57], [0.055, 0.59], [0, 0.59],
]
const SHORTS_PROFILE: [number, number][] = [
  [0, -0.1], [0.148, -0.1], [0.157, -0.04], [0.155, 0.03], [0.142, 0.08], [0.128, 0.1], [0, 0.1],
]

interface Limb {
  upper: THREE.Mesh
  lower: THREE.Mesh
  /** Bare knee between thigh and sock (outfield players). */
  knee?: THREE.Mesh
  joint: THREE.Mesh
  end: THREE.Mesh
  sleeve?: THREE.Mesh
}

/** Name, shirt number, skin and whether they keep goal: what a player's model is made from. */
function identityOf(p: Player): string {
  return `${p.name}#${p.number}#${p.skin}#${p.role === 'GK' ? 'GK' : ''}`
}

class Rig {
  /** Face mask on or off (field players defending a penalty corner). */
  setMask(on: boolean): void {
    if (this.mask) this.mask.visible = on
    this.body?.setMask(on)
  }

  readonly root = new THREE.Group()
  readonly spine = new THREE.Group()
  readonly head = new THREE.Group()
  readonly stick = new THREE.Group()
  readonly shorts: THREE.Mesh
  readonly arms: Limb[] = []
  readonly legs: Limb[] = []
  readonly shortLegs: THREE.Mesh[] = []
  readonly aim: THREE.Mesh
  readonly gk: boolean
  readonly team: number
  /** Who this model was dressed for (see `identityOf`): another player in the spot needs a new one. */
  readonly who: string
  /** The rigged 3D body, once the model has loaded (otherwise the simple shapes are shown). */
  readonly body: ModelBody | null = null
  /** The face mask on the simple shapes (field players only). */
  private mask: THREE.Object3D | null = null
  private readonly hipH: number
  private readonly handT = [new THREE.Vector3(), new THREE.Vector3()] as [THREE.Vector3, THREE.Vector3]
  private readonly shaftT = new THREE.Vector3()
  /** Extra forward bend so the model's shorter arms reach the stick, and the lean last posed. */
  private reachLean = 0
  private posedLean = 0
  private readonly gripT: [number, number] = [1, 1]
  private readonly footT = [new THREE.Vector3(), new THREE.Vector3()] as [THREE.Vector3, THREE.Vector3]
  private readonly footPitch: [number, number] = [0, 0]
  private headYaw = 0

  pose: Pose
  action: Action | null = null
  gait = Math.random() * 6
  /** Velocity measured from how far the player actually moved (smoothed). */
  private mvx = 0
  private mvz = 0
  private lastX = NaN
  /** The facing the body is drawn with (follows the sim's, see `update`). */
  private shownFacing = NaN

  /** The aim arrow: straight ahead, or towards a world angle (aiming with the mouse). */
  pointAim(angle: number | null): void {
    const rel = angle === null || !Number.isFinite(this.shownFacing) ? 0 : wrapAngle(angle - this.shownFacing)
    this.aim.position.set(1.05 * Math.cos(rel), 0.035, 1.05 * Math.sin(rel))
    this.aim.rotation.y = -rel
  }
  private lastZ = NaN
  dribble = Math.random() * 6
  oneHand = 0
  // Scratch vectors.
  private P = new THREE.Vector3()
  private G = new THREE.Vector3()
  private H = new THREE.Vector3()
  private S = new THREE.Vector3()
  private mid = new THREE.Vector3()
  private end = new THREE.Vector3()
  private tgt = new THREE.Vector3()
  private hip = new THREE.Vector3()
  private q = new THREE.Quaternion()
  private qr = new THREE.Quaternion()
  // Reused every frame so the animation creates no garbage (which caused stutters).
  private readonly free = new THREE.Vector3()
  private readonly pole = new THREE.Vector3()
  private readonly baseBuf = pose({})
  private readonly targetBuf = pose({})
  private readonly cheerBuf = pose({})
  private readonly cheerTarget = pose({})
  /** Celebration / line-up (see `cheerOf`): which, how far it is blended in, and its seconds. */
  private cheer: Cheer | null = null
  private cheerW = 0
  private cheerT = 0
  /** Knee slide: how far down on the knees (0..1). */
  private kneel = 0
  /** Height of a celebration jump this frame (m). */
  private hop = 0
  /** High five: the meeting point of the hands (player-local), and the open palm's direction. */
  private readonly five = new THREE.Vector3()
  private fiveOn = false
  private readonly palmT: [THREE.Vector3 | null, THREE.Vector3 | null] = [null, null]
  private readonly palmDir = new THREE.Vector3()
  private readonly cheerAim = new THREE.Vector3()
  /** Line-up: a per-player offset, so the waves don't all start at once. */
  private readonly waveDelay = Math.floor(Math.random() * 7)
  /** The scorer is flying like a plane (arms out). */
  private plane = false

  constructor(p: Player, opp: OpponentTeam, template: BodyTemplate | null = null) {
    this.who = identityOf(p)
    const kit = kitOf(p, opp)
    this.gk = p.role === 'GK'
    this.team = p.team
    const gk = this.gk
    const skin = mat(SKIN[p.skin])
    this.pose = copyPose(gk ? GK_READY : READY)

    // Legs: thigh (skin), knee, shin (sock / goalkeeper pad), shoe.
    for (let i = 0; i < 2; i++) {
      const upper = part(LIMB, skin)
      const lower = part(gk ? BOXLIMB : LIMB, gk ? mat(0xf4f4f4, 0.55) : mat(kit.socks))
      const joint = part(JOINT, gk ? mat(0xf4f4f4, 0.55) : skin, false)
      const knee = gk ? undefined : part(LIMB, skin)
      if (knee) this.root.add(knee)
      const shoeGeo = gk ? new THREE.BoxGeometry(0.36, 0.14, 0.2) : new THREE.CapsuleGeometry(0.045, 0.15, 4, 8)
      if (!gk) shoeGeo.rotateZ(Math.PI / 2)
      const end = part(shoeGeo, gk ? mat(kit.shirt, 0.5) : mat(p.team === 0 ? 0xf2f2f2 : 0x1d1d1d, 0.45))
      const shortLeg = part(LIMB, mat(kit.shorts))
      this.root.add(upper, lower, joint, end, shortLeg)
      this.legs.push({ upper, lower, joint, end, knee })
      this.shortLegs.push(shortLeg)
    }

    // Hips / shorts.
    this.shorts = part(lathe(SHORTS_PROFILE, gk ? 1.15 : 1), mat(kit.shorts))
    this.shorts.scale.set(0.78, 1, 1.18)
    this.root.add(this.shorts)

    // Upper body hangs off the spine group (origin at the hips).
    const bulk = gk ? 1.28 : 1
    const shirtMat = kit.stripe !== undefined ? stripedShirt(kit.shirt, kit.stripe) : mat(kit.shirt, 0.65)
    // Shaped upper body: narrow waist, broader chest, rounded shoulders.
    const torso = part(lathe(TORSO_PROFILE, bulk), shirtMat)
    torso.scale.set(0.72, 1, 1.22)
    this.spine.add(torso)
    for (const side of [-1, 1]) {
      if (kit.stripe === undefined) {
        // Trim stripe down each side of a plain shirt.
        const stripe = part(new THREE.BoxGeometry(0.045, 0.36, 0.012), mat(kit.trim), false)
        stripe.position.set(0, 0.27, side * 0.193 * bulk)
        this.spine.add(stripe)
      }
      const shoulder = part(new THREE.SphereGeometry(0.066 * bulk, 12, 10), mat(kit.shirt, 0.65), false)
      shoulder.position.set(0.0, 0.485, side * 0.185 * bulk)
      this.spine.add(shoulder)
    }
    const collar = part(new THREE.TorusGeometry(0.056, 0.016, 6, 16), mat(kit.trim), false)
    collar.rotation.x = Math.PI / 2
    collar.position.y = 0.572
    this.spine.add(collar)
    // Number on the back, small badge on the chest.
    const num = new THREE.Mesh(
      new THREE.PlaneGeometry(0.22, 0.22),
      new THREE.MeshStandardMaterial({ map: numberTexture(p.number, kit.number), transparent: true, roughness: 0.7 }),
    )
    num.position.set(-0.121 * bulk, 0.34, 0)
    num.rotation.y = -Math.PI / 2
    this.spine.add(num)
    const badge = part(new THREE.CircleGeometry(0.035, 12), mat(kit.trim), false)
    badge.position.set(0.116 * bulk, 0.43, -0.07)
    badge.rotation.y = Math.PI / 2
    this.spine.add(badge)

    // Head: neck, face, hair (style varies by shirt number), keeper helmet.
    const neck = part(new THREE.CylinderGeometry(0.048, 0.056, 0.12, 10), skin, false)
    neck.position.y = 0.6
    this.spine.add(neck)
    this.head.position.y = 0.66
    const face = part(new THREE.SphereGeometry(0.115, 16, 12), skin)
    face.position.y = 0.1
    face.scale.set(1, 1.12, 0.94)
    this.head.add(face)
    const nose = part(new THREE.SphereGeometry(0.02, 8, 6), skin, false)
    nose.position.set(0.112, 0.09, 0)
    nose.scale.set(1, 1.2, 0.9)
    this.head.add(nose)
    // Face: eyes, eyebrows, mouth, ears.
    const white = mat(0xffffff, 0.4)
    const dark = mat(0x1a1410, 0.4)
    const brow = mat(HAIR[(p.number + p.team * 3) % HAIR.length], 0.9)
    for (const side of [-1, 1]) {
      const eye = part(new THREE.SphereGeometry(0.02, 10, 8), white, false)
      eye.position.set(0.094, 0.118, side * 0.042)
      eye.scale.set(0.6, 1, 1)
      this.head.add(eye)
      const pupil = part(new THREE.SphereGeometry(0.011, 8, 6), dark, false)
      pupil.position.set(0.105, 0.118, side * 0.042)
      this.head.add(pupil)
      const eyebrow = part(new THREE.BoxGeometry(0.012, 0.011, 0.036), brow, false)
      eyebrow.position.set(0.104, 0.148, side * 0.043)
      eyebrow.rotation.x = side * 0.12
      this.head.add(eyebrow)
      const ear = part(new THREE.SphereGeometry(0.026, 8, 6), skin, false)
      ear.position.set(-0.005, 0.1, side * 0.108)
      ear.scale.set(0.8, 1.15, 0.45)
      this.head.add(ear)
    }
    const mouth = part(new THREE.BoxGeometry(0.008, 0.009, 0.04), mat(0x8a3b35, 0.6), false)
    mouth.position.set(0.106, 0.052, 0)
    this.head.add(mouth)
    if (gk) {
      const helmet = part(new THREE.SphereGeometry(0.15, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.62), mat(kit.shirt, 0.3))
      helmet.position.y = 0.12
      this.head.add(helmet)
      const cage = part(new THREE.SphereGeometry(0.15, 10, 8, -Math.PI / 2.6, Math.PI / 1.3, Math.PI * 0.35, Math.PI * 0.42), new THREE.MeshStandardMaterial({ color: 0xe8e8e8, wireframe: true }), false)
      cage.position.set(0.015, 0.1, 0)
      cage.rotation.y = Math.PI / 2
      this.head.add(cage)
    } else {
      // Face mask for defending a penalty corner (shown only then); the face looks along +x here.
      const mask = new THREE.Group()
      const shell = part(new THREE.SphereGeometry(0.13, 16, 10, Math.PI - Math.PI / 2.7, Math.PI / 1.35, Math.PI * 0.3, Math.PI * 0.42), new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.35, side: THREE.DoubleSide }), false)
      shell.position.y = 0.1
      mask.add(shell)
      const slit = part(new THREE.BoxGeometry(0.02, 0.02, 0.15), mat(0x15171c, 0.5), false)
      slit.position.set(0.125, 0.12, 0)
      mask.add(slit)
      mask.visible = false
      this.head.add(mask)
      this.mask = mask
      const hairMat = mat(HAIR[(p.number + p.team * 3) % HAIR.length], 0.9)
      const cap = part(new THREE.SphereGeometry(0.122, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.52), hairMat, false)
      cap.position.set(-0.012, 0.115, 0)
      this.head.add(cap)
      const style = (p.number * 7 + p.team) % 4
      if (style === 1) {
        const back = part(new THREE.SphereGeometry(0.1, 10, 8), hairMat, false)
        back.position.set(-0.06, 0.08, 0)
        back.scale.set(0.9, 1.1, 1.1)
        this.head.add(back)
      } else if (style === 2) {
        const bun = part(new THREE.SphereGeometry(0.055, 8, 6), hairMat, false)
        bun.position.set(-0.1, 0.18, 0)
        this.head.add(bun)
      } else if (style === 3) {
        const band = part(new THREE.TorusGeometry(0.118, 0.014, 6, 16), mat(kit.trim), false)
        band.rotation.x = Math.PI / 2
        band.rotation.z = 0.25
        band.position.set(0, 0.15, 0)
        this.head.add(band)
      }
    }
    // The head's parts and the upper body's parts each move as one piece, so each becomes one mesh
    // (vertex colours keep their colours). The renderer's cost goes by the number of meshes, not
    // their detail: a figure went from ~46 meshes to ~24 and took twice as long to draw as the
    // rigged model. Textured, transparent and wireframe parts (shirt stripes, number, keeper cage)
    // and the face mask group stay separate. Arms and legs stay separate parts: each segment moves
    // on its own. Not needed when the model replaces these shapes (they are taken out below).
    if (!template) {
      mergeParts(this.head, 0.75)
      mergeParts(this.spine, 0.65)
    }
    this.spine.add(this.head)
    this.root.add(this.spine)

    // Arms: short sleeve over the upper arm, forearm, hand (left glove on outfield players).
    for (let i = 0; i < 2; i++) {
      const upper = part(LIMB, skin)
      const sleeve = part(LIMB, mat(kit.shirt, 0.65))
      const lower = part(LIMB, skin)
      const joint = part(JOINT, skin, false)
      const glove = gk ? mat(0xf4f4f4, 0.55) : i === 0 ? mat(0x202020, 0.6) : skin
      const end = part(new THREE.SphereGeometry(1, 10, 8), glove, false)
      this.root.add(upper, sleeve, lower, joint, end)
      this.arms.push({ upper, lower, joint, end, sleeve })
    }

    // Stick: shaft along local -Y from the grip (origin) to the heel, hook at the bottom.
    const shaftMat = mat(0x1b1b1b, 0.4)
    const shaft = part(new THREE.CylinderGeometry(0.019, 0.017, STICK_LEN, 8), shaftMat)
    shaft.position.y = -STICK_LEN / 2
    this.stick.add(shaft)
    const grip = part(new THREE.CylinderGeometry(0.024, 0.024, 0.26, 8), mat(0xe8e8e8, 0.85), false)
    grip.position.y = -0.13
    this.stick.add(grip)
    const accent = part(new THREE.CylinderGeometry(0.021, 0.021, 0.18, 8), mat(kit.stick, 0.35), false)
    accent.position.y = -STICK_LEN * 0.62
    this.stick.add(accent)
    // The hook: a short curve forward and up from the heel.
    const hook = part(new THREE.TorusGeometry(0.055, 0.022, 6, 12, Math.PI * 0.9), mat(kit.stick === 0x1d1d1d ? 0x444444 : kit.stick, 0.35))
    hook.position.set(0.055, -STICK_LEN + 0.01, 0)
    hook.rotation.z = Math.PI
    this.stick.add(hook)
    const toe = part(new THREE.CapsuleGeometry(0.021, 0.05, 4, 6), mat(kit.stick, 0.35), false)
    toe.position.set(0.11, -STICK_LEN + 0.05, 0)
    this.stick.add(toe)
    // One draw call for the whole stick.
    mergeParts(this.stick, 0.4)
    this.root.add(this.stick)

    // Ground aim arrow.
    const shape = new THREE.Shape()
    shape.moveTo(0, -0.09)
    shape.lineTo(0.75, -0.09)
    shape.lineTo(0.75, -0.22)
    shape.lineTo(1, 0)
    shape.lineTo(0.75, 0.22)
    shape.lineTo(0.75, 0.09)
    shape.lineTo(0, 0.09)
    shape.closePath()
    const aimGeo = new THREE.ShapeGeometry(shape)
    aimGeo.rotateX(-Math.PI / 2)
    this.aim = new THREE.Mesh(aimGeo, new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false }))
    this.aim.position.set(1.05, 0.035, 0)
    this.aim.visible = false
    this.aim.renderOrder = 2
    this.root.add(this.aim)

    if (template) {
      const style = p.number % 5 === 4 ? 2 : (p.number + p.team) % 2
      this.body = new ModelBody(template, {
        shirt: kit.shirt,
        stripe: kit.stripe,
        shorts: kit.shorts,
        socks: gk ? 0x1d1d1d : kit.socks,
        shoes: gk ? kit.shirt : p.team === 0 ? 0x1f3a66 : 0x1d1d1d,
        // Gantoise's keeper in orange pads and a black helmet; the visitors' in their keeper colour.
        gear: gk ? (p.team === 0 ? 0xf47b20 : kit.shirt) : undefined,
        helmet: gk ? (p.team === 0 ? 0x1c1d21 : kit.shirt) : undefined,
        numberTex: numberTexture(p.number, kit.number),
        numberColor: kit.number,
        skin: p.skin,
        hair: style,
        hairColor: HAIR[(p.number + p.team * 3) % HAIR.length],
        keeper: gk,
      })
      this.root.add(this.body.object)
      // Take the simple shapes out of the scene; the stick, aim arrow and shadow stay. Hidden
      // objects would still have their world matrices recomputed every frame (three.js updates
      // every child, visible or not). They are still posed (cheap): the arm and leg targets come
      // from the same code, and the spine's own matrix is updated by hand in `update`.
      this.root.remove(this.spine, this.shorts, ...this.shortLegs)
      for (const l of [...this.legs, ...this.arms]) {
        for (const m of [l.upper, l.lower, l.joint, l.end, l.knee, l.sleeve]) if (m) this.root.remove(m)
      }
    }
    this.hipH = this.body ? this.body.hipHeight : HIP_H
  }

  start(kind: Action['kind'], power: number, side: number, lift = 0): void {
    const now = copyPose(this.pose)
    let keys: Action['keys']
    // Where hitting isn't allowed (the hall), shots are drawn as a push: the stick stays low.
    if (kind === 'shot' && !rules().hitting) kind = 'pass'
    switch (kind) {
      case 'shot': {
        const follow = mix(IMPACT, FOLLOW, 0.45 + 0.55 * power, pose({}))
        // A lifted shot: open blade under the ball and a higher finish.
        follow.hy += lift * 0.6
        follow.gy += lift * 0.2
        follow.roll -= lift * 0.9
        keys = [
          { at: 0, pose: now },
          { at: 0.06, pose: IMPACT },
          { at: 0.22, pose: follow },
          { at: 0.36, pose: follow },
          { at: 0.65, pose: null },
        ]
        break
      }
      case 'pass': {
        // Without hitting (the hall) every pass is a push that ends low, without the follow-through of a hit.
        const hard = power > 0.45 && rules().hitting
        const out = hard ? mix(PUSH_OUT, FOLLOW, (power - 0.45) * 1.2, pose({})) : copyPose(PUSH_OUT)
        // Scoop / aerial: blade opens and the stick lifts the ball up and away.
        if (lift > 0.05) {
          out.hy += lift * 1.1
          out.gy += lift * 0.3
          out.hx += lift * 0.1
          out.roll -= lift * 1.2
          out.lean -= lift * 0.15
        }
        keys = [
          { at: 0, pose: now },
          { at: 0.06, pose: IMPACT },
          { at: 0.2, pose: out },
          { at: 0.3, pose: out },
          { at: 0.55, pose: null },
        ]
        break
      }
      case 'tackle':
        keys = [
          { at: 0, pose: now },
          { at: 0.12, pose: LUNGE },
          { at: 0.3, pose: LUNGE },
          { at: 0.55, pose: null },
        ]
        break
      case 'steal':
        keys = [
          { at: 0, pose: now },
          { at: 0.1, pose: LUNGE },
          { at: 0.24, pose: TRAP },
          { at: 0.45, pose: null },
        ]
        break
      case 'robbed':
        keys = [
          { at: 0, pose: now },
          { at: 0.14, pose: STUMBLE },
          { at: 0.3, pose: STUMBLE },
          { at: 0.6, pose: null },
        ]
        break
      case 'trap':
        keys = [
          { at: 0, pose: now },
          { at: 0.08, pose: TRAP },
          { at: 0.3, pose: null },
        ]
        break
      case 'save': {
        const save = copyPose(SAVE)
        save.tilt = -side * 0.32
        save.hz = side * 0.7
        keys = [
          { at: 0, pose: now },
          { at: 0.09, pose: save },
          { at: 0.4, pose: save },
          { at: 0.75, pose: null },
        ]
        break
      }
      default:
        return
    }
    this.action = { kind, t: 0, keys, side, power }
  }

  /** The pose the player holds when no action is playing. */
  private basePose(p: Player, match: Match, speed: number, out: Pose): Pose {
    const isMe = p.index === match.controlled
    if (isMe && (match.charging || match.passCharging)) {
      // Backswing grows with the charge, whichever button is held.
      const power = match.charging ? match.shotPower : match.passPower
      // A push (no hitting, the hall) has no real backswing: the stick only draws back a little.
      mix(ADDRESS, BACK_TOP, 0.1 + (rules().hitting ? 0.9 : 0.2) * power, out)
      // Dialling in lift opens the blade and drops the hips to get under the ball.
      out.roll -= match.lift * 0.9
      out.crouch += match.lift * 0.08
      out.lean += match.lift * 0.08
      // Aiming with the mouse: the body keeps facing where it runs; the stick turns towards the
      // aim (up to about 95° either way) and the chest turns a third of the way with it.
      if (match.mouseAim !== null) {
        const rel = Math.max(-1.65, Math.min(1.65, wrapAngle(match.mouseAim - p.facing)))
        const c = Math.cos(rel)
        const s = Math.sin(rel)
        ;[out.hx, out.hz] = [out.hx * c - out.hz * s, out.hx * s + out.hz * c]
        ;[out.gx, out.gz] = [out.gx * c - out.gz * s, out.gx * s + out.gz * c]
        out.yaw -= rel * 0.35
      }
      return out
    }
    const windup = match.windupOf(p.index)
    if (windup !== null) return mix(ADDRESS, BACK_TOP, rules().hitting ? 0.3 + 0.7 * smooth(windup) : 0.1 + 0.2 * smooth(windup), out)
    if (p.hasBall) {
      // Indian dribble: the blade sweeps across the ball and flips between forehand and reverse.
      const s = Math.sin(this.dribble)
      // Written field by field: this runs every frame for every player, so no new objects.
      copyInto(out, READY)
      out.hx = 0.66
      out.hy = 0.04
      out.hz = s * 0.2
      out.gx = 0.34
      out.gy = 0.95
      out.gz = 0.12 + s * 0.06
      out.roll = Math.tanh(Math.cos(this.dribble) * 3) * 1.25
      out.lean = 0.5
      out.crouch = 0.14
      out.rightT = 0.3
      return out
    }
    if (this.gk) return copyInto(out, GK_READY)
    // Sprinting without the ball: stick in the right hand, left arm pumping.
    const run = Math.min(1, Math.max(0, (speed - 4.5) / 2.5))
    mix(READY, RUN, run, out)
    out.hz += Math.sin(this.gait) * 0.06 * (1 - run)
    return out
  }

  update(p: Player, match: Match, dt: number, ballLocal: THREE.Vector3): void {
    const jumped = !Number.isFinite(this.lastX) || Math.hypot(p.x - this.lastX, p.z - this.lastZ) > 3
    // The body is drawn turning at most SHOWN_TURN rad/s. Normal turns in the sim are slower and
    // pass straight through; a sudden snap (the strike turns the player into the hit, e.g. a pass
    // aimed sideways with the mouse) becomes a quick turn instead of a jump. Teleports snap.
    if (jumped || dt <= 0 || !Number.isFinite(this.shownFacing)) this.shownFacing = p.facing
    else {
      const d = wrapAngle(p.facing - this.shownFacing)
      const max = SHOWN_TURN * dt
      this.shownFacing += Math.max(-max, Math.min(max, d))
    }
    this.root.position.set(p.x, 0, p.z)
    this.root.rotation.y = -this.shownFacing
    this.root.updateMatrix()

    // Animate from real movement, not the sim's velocity: during goals, breaks and pauses
    // positions are frozen while the stored velocity is not, which made legs run on the spot.
    if (dt > 0) {
      const dx = p.x - this.lastX
      const dz = p.z - this.lastZ
      if (!Number.isFinite(dx) || Math.hypot(dx, dz) > 3) {
        this.mvx = 0
        this.mvz = 0
      } else {
        const a = Math.min(1, dt * 14)
        this.mvx += (dx / dt - this.mvx) * a
        this.mvz += (dz / dt - this.mvz) * a
      }
      this.lastX = p.x
      this.lastZ = p.z
    }
    let speed = Math.hypot(this.mvx, this.mvz)
    if (speed < 0.15) speed = 0
    const k = Math.min(1, speed / 3)
    const stride = strideFor(speed, _stride)
    this.gait += stride.rate * dt * Math.PI * 2
    for (let i = 0; i < 2; i++) footPhase(legPhase(this.gait, i), stride, _feet[i])
    this.dribble += dt * (6 + speed * 0.9)

    // Choose the pose: an action timeline if one is playing, else the base pose.
    const base = this.basePose(p, match, speed, this.baseBuf)
    let target = base
    if (this.action) {
      const a = this.action
      a.t += dt
      const keys = a.keys
      const last = keys[keys.length - 1]
      if (a.t >= last.at) this.action = null
      else {
        let i = 0
        while (i < keys.length - 2 && a.t > keys[i + 1].at) i++
        const k0 = keys[i]
        const k1 = keys[i + 1]
        const u = smooth(Math.min(1, (a.t - k0.at) / Math.max(1e-3, k1.at - k0.at)))
        target = mix(k0.pose ?? base, k1.pose ?? base, u, this.targetBuf)
      }
    }
    target = this.celebrationPose(p, match, dt, speed, target)
    const rate = this.action ? 1 : 1 - Math.exp(-14 * dt)
    mix(this.pose, target, rate, this.pose)
    const ps = this.pose
    this.oneHand += (ps.oneHand - this.oneHand) * Math.min(1, dt * 10)

    // Hips.
    // The hips dip while a foot carries the body and float up in between (in the air when running).
    const dip = Math.max(_feet[0].load, _feet[1].load) * (0.015 + speed * 0.006) * Math.min(1, speed / 1.2)
    this.P.set(ps.shift * 0.6, this.hipH - ps.crouch - (this.gk ? 0.04 : 0) - dip - 0.012 * k, 0)
    // Celebrations: a jump lifts the whole body; a knee slide brings the hips down to the knees.
    const standingY = this.P.y
    this.P.y += this.hop
    if (this.kneel > 0) this.P.y += (this.hipH * 0.56 - this.P.y) * this.kneel
    // The stick poses are made for a standing player: a raised stick goes up and down with the
    // body (and back with the shoulders as the body leans back on the knees), or it would hang
    // in the air above a kneeling player.
    const bodyRise = this.P.y - standingY
    const bodyBack = -0.18 * this.kneel
    this.shorts.position.set(this.P.x, this.P.y - 0.035, 0)
    this.shorts.rotation.set(0, ps.yaw * 0.3, -(ps.lean + k * 0.08) * 0.25)

    // Upper body.
    this.spine.position.copy(this.P)
    const spineTilt = ps.tilt + Math.sin(this.gait) * 0.04 * k
    const spineYaw = ps.yaw + Math.sin(this.gait) * 0.08 * k * (1 - this.oneHand * 0.3)
    // On the knees the back leans backwards, arms in the air.
    const spineLean = ps.lean + k * 0.08 + (-0.3 - ps.lean - k * 0.08) * this.kneel
    this.spine.rotation.set(spineTilt, spineYaw, -spineLean, 'YZX')
    this.spine.updateMatrix()
    // Head keeps an eye on the ball.
    const look = Math.atan2(-ballLocal.z, ballLocal.x) - ps.yaw
    // Celebrating or lining up, the head looks ahead instead of at the ball.
    this.headYaw = Math.max(-0.9, Math.min(0.9, look)) * (1 - this.cheerW)
    this.head.rotation.set(0, this.headYaw, ps.lean * 0.6)

    // Stick from the pose: heel at H, shaft pointing toward the grip hint.
    this.H.set(ps.hx + bodyBack, ps.hy + bodyRise, ps.hz)
    this.G.set(ps.gx + bodyBack, ps.gy + bodyRise, ps.gz)
    _dir.subVectors(this.H, this.G).normalize()
    this.G.copy(this.H).addScaledVector(_dir, -STICK_LEN)
    if (this.body) this.bendToStick(spineLean, dt)
    if (this.body && this.oneHand < 0.5) {
      // The model's arms are shorter than the simple rig's: tilt the stick (blade stays put)
      // until the top hand's fist, just below the end of the shaft, is within reach.
      const shoulder = this.body.shoulders[0]
      const reach = this.body.armReach * 0.95
      const fistLen = STICK_LEN - TOP_GRIP
      for (let i = 0; i < 8; i++) {
        this.tgt.copy(this.H).addScaledVector(_dir, -fistLen)
        const d = this.tgt.distanceTo(shoulder)
        if (d <= reach) break
        this.tgt.sub(shoulder).multiplyScalar(reach / d).add(shoulder)
        _dir.subVectors(this.H, this.tgt).normalize()
      }
      this.G.copy(this.H).addScaledVector(_dir, -STICK_LEN)
    }
    this.stick.position.copy(this.G)
    // Kept for the hands: `_dir` is reused by the arm and leg IK below.
    this.shaftT.copy(_dir)
    this.q.setFromUnitVectors(DOWN, _dir)
    this.qr.setFromAxisAngle(UP, ps.roll)
    this.stick.quaternion.copy(this.q).multiply(this.qr)

    // Arms reach the stick: left hand on top, right hand further down (or the left arm swings free).
    const bulk = this.gk ? 1.28 : 1
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1
      const arm = this.arms[i]
      this.S.set(0.0, 0.5, side * 0.2 * bulk).applyMatrix4(this.spine.matrix)
      if (i === 0) {
        this.tgt.copy(this.G).addScaledVector(this.shaftT, TOP_GRIP)
        if (this.oneHand > 0.01) {
          // Free left arm pumping with the stride.
          this.free.set(Math.sin(this.gait) * 0.3 + 0.05, -0.42, -0.08).add(this.S)
          if (this.cheerW > 0.001) this.freeArm(this.free)
          this.tgt.lerp(this.free, this.oneHand)
        }
      } else {
        // (Not `_dir`: the left arm's IK just reused it.)
        this.tgt.copy(this.G).addScaledVector(this.shaftT, Math.max(0.06, ps.rightT * STICK_LEN))
      }
      this.handT[i].copy(this.tgt)
      // The left hand lets go of the stick while it swings free (a fist when punching the air).
      this.gripT[i] = i === 0 ? 1 - this.oneHand + this.oneHand * this.cheerW * (this.fiveOn || this.cheer === 'line' ? 0 : 0.5) : 1
      this.palmT[0] = this.fiveOn && this.cheerW > 0.5 ? this.palmDir : null
      this.pole.set(-0.35, -0.5, side * 0.9)
      ik(this.S, this.tgt, UPPER_ARM, FOREARM, this.pole, this.mid, this.end)
      seg(arm.upper, this.S, this.mid, 0.048 * bulk)
      this.tgt.copy(this.S).lerp(this.mid, 0.55)
      if (arm.sleeve) seg(arm.sleeve, this.S, this.tgt, 0.066 * bulk)
      seg(arm.lower, this.mid, this.end, 0.042 * bulk)
      arm.joint.position.copy(this.mid)
      arm.joint.scale.setScalar(0.045 * bulk)
      arm.end.position.copy(this.end)
      arm.end.scale.setScalar(this.gk ? 0.085 : i === 0 ? 0.052 : 0.046)
    }

    // Legs: feet follow a stride along the direction of travel; idle in a staggered stance.
    let lvx = 0
    let lvz = 0
    if (speed > 0.05) {
      const c = Math.cos(p.facing)
      const s = Math.sin(p.facing)
      lvx = (this.mvx * c + this.mvz * s) / speed
      lvz = (-this.mvx * s + this.mvz * c) / speed
    }
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1
      const leg = this.legs[i]
      this.hip.set(this.P.x, this.P.y - 0.06, side * (this.gk ? 0.13 : 0.1))
      const foot = _feet[i]
      const along = foot.along
      const lift = foot.up
      const width = this.gk ? 0.28 : 0.15 + ps.crouch * 0.3
      const stanceX = (i === 0 ? 0.14 : -0.1) + (i === 0 ? ps.shift * 1.4 : -ps.shift * 0.3)
      let fx = stanceX * (1 - k) + lvx * along + ps.shift * 0.4 * k
      // Sideways steps are shorter, and a foot never crosses the body's midline.
      let fz = side * width + lvz * along * 0.6
      fz = side < 0 ? Math.min(fz, -0.06) : Math.max(fz, 0.06)
      let fy = 0.045 + lift + this.hop
      // Goalkeeper kick save: the leg on the ball side shoots out.
      if (this.action?.kind === 'save' && side === this.action.side) {
        const u = Math.sin(Math.min(1, this.action.t / 0.45) * Math.PI)
        fx += 0.25 * u
        fz += side * 0.6 * u
        fy += 0.2 * u
      }
      if (this.kneel > 0) {
        // Knee slide: the feet behind, toes down, the knees on the turf.
        fx += (-0.52 - fx) * this.kneel
        fz += (side * 0.16 - fz) * this.kneel
        fy += (0.07 - fy) * this.kneel
      }
      this.tgt.set(fx, fy, fz)
      this.footT[i].set(fx, fy, fz)
      ik(this.hip, this.tgt, THIGH, SHIN, this.pole.set(1, 0, side * 0.15), this.mid, this.end)
      seg(leg.upper, this.hip, this.mid, this.gk ? 0.1 : 0.082)
      this.tgt.copy(this.hip).lerp(this.mid, 0.42)
      seg(this.shortLegs[i], this.hip, this.tgt, this.gk ? 0.11 : 0.092)
      if (this.gk) seg(leg.lower, this.mid, this.end, 0.1, 0.11)
      else if (leg.knee) {
        // Bare knee, then the sock (with shin guard bulk) down to the ankle.
        this.tgt.copy(this.mid).lerp(this.end, 0.18)
        seg(leg.knee, this.mid, this.tgt, 0.064)
        seg(leg.lower, this.tgt, this.end, 0.068)
      }
      leg.joint.position.copy(this.mid)
      leg.joint.scale.setScalar(this.gk ? 0.11 : 0.066)
      leg.end.position.set(this.end.x + 0.05, Math.max(0.045, this.end.y - 0.01), this.end.z)
      leg.end.rotation.set(0, Math.atan2(-lvz, Math.max(0.2, lvx)) * k * 0.6, foot.pitch * Math.min(1, speed / 2))
      this.footPitch[i] = foot.pitch * Math.min(1, speed / 2) * (1 - this.kneel) - 1.3 * this.kneel
    }

    if (this.body) {
      this.body.pose(this.root, {
        hip: this.P,
        lean: spineLean + this.reachLean,
        yaw: spineYaw,
        tilt: spineTilt,
        headYaw: this.headYaw,
        hands: this.handT,
        feet: this.footT,
        footPitch: this.footPitch,
        shaft: this.shaftT,
        grip: this.gripT,
        palms: this.palmT,
      })
    }
  }

  /**
   * The walk-out's line-up and the goal celebrations, laid over the normal pose: which pose to
   * blend towards, how high to jump and how far down on the knees. Also works out a high five
   * with a team-mate close by (see `freeArm`).
   */
  private celebrationPose(p: Player, match: Match, dt: number, speed: number, target: Pose): Pose {
    const now = cheerOf(p, match)
    if (now) {
      this.cheer = now
      this.cheerT = now === 'line' ? match.introAt : match.celebrationTime
    }
    this.cheerW += ((now ? 1 : 0) - this.cheerW) * Math.min(1, dt * (now ? 5 : 3))
    this.hop = 0
    this.fiveOn = false
    this.plane = false
    let kneel = 0
    if (this.cheerW < 0.001 || !this.cheer) {
      this.cheerW = 0
      this.kneel = 0
      return target
    }
    const t = this.cheerT
    const style = match.celebrationStyle
    const scorer = match.scorerIndex >= 0 ? match.players[match.scorerIndex] : null
    const toScorer = scorer && scorer !== p ? Math.hypot(scorer.x - p.x, scorer.z - p.z) : Infinity
    // Jumps: each player on their own rhythm.
    const jump = (height: number) => Math.abs(Math.sin(t * 7.5 + p.index * 1.3)) * height
    let to: Pose | null = null
    switch (this.cheer) {
      case 'line':
        to = LINEUP
        break
      case 'down':
        to = DOWNCAST
        break
      case 'mate':
        if (this.gk) to = CHEER
        else if (toScorer < 4) {
          to = CHEER
          if (speed < 2.5) this.hop = jump(0.2)
        }
        if (toScorer < 1.9 && scorer) this.highFive(p, scorer)
        break
      case 'scorer': {
        to = style === 'plane' && t > 0.5 && t < 3 ? PLANE : CHEER
        if (style === 'slide') kneel = smooth(Math.min(1, Math.max(0, (t - 1.15) / 0.25)))
        else if (style === 'fist' && speed < 1.5) this.hop = jump(0.26)
        // A team-mate close by: a high five (not on the knees).
        if (kneel < 0.5) {
          let best: Player | null = null
          let bestD = 1.9
          for (const q of match.players) {
            if (q === p || q.team !== p.team || q.role === 'GK' || match.isParked(q.index)) continue
            const d = Math.hypot(q.x - p.x, q.z - p.z)
            if (d < bestD) {
              bestD = d
              best = q
            }
          }
          if (best) this.highFive(p, best)
        }
        break
      }
    }
    this.kneel = kneel * this.cheerW
    this.hop *= this.cheerW
    if (!to) return target
    const pumped = copyInto(this.cheerTarget, to)
    if (to === CHEER && this.cheer === 'scorer' && style === 'fist') {
      // Punching the air with the stick.
      const pump = Math.sin(t * 9) * 0.12
      pumped.hy += pump
      pumped.gy += pump
    }
    if (to === PLANE) {
      this.plane = true
      pumped.tilt = (p.x > 0 ? -1 : 1) * 0.25
    }
    return mix(target, pumped, this.cheerW, this.cheerBuf)
  }

  /** Reach the free (left) hand to the point between this player and `other`, head high. */
  private highFive(p: Player, other: Player): void {
    const c = Math.cos(p.facing)
    const s = Math.sin(p.facing)
    const dx = (other.x - p.x) / 2
    const dz = (other.z - p.z) / 2
    // World to this player's frame (+X forward, +Z right).
    this.five.set(dx * c + dz * s, 1.95, -dx * s + dz * c)
    const len = Math.hypot(this.five.x, this.five.z) || 1
    this.palmDir.set(this.five.x / len, 0.3, this.five.z / len).normalize()
    this.fiveOn = true
  }

  /** The free left arm while celebrating or lining up (blended in by `cheerW`). */
  private freeArm(free: THREE.Vector3): void {
    const t = this.cheerT
    const w = this.cheerW
    if (this.fiveOn) {
      free.lerp(this.five, w)
      return
    }
    switch (this.cheer) {
      case 'line': {
        // A wave to the stand once the line stands, each player a moment after the one before.
        const from = INTRO.walkTo + 0.5 + (this.waveDelay % 7) * 0.09
        const wave = smooth(Math.min(1, Math.max(0, (t - from) / 0.3))) * smooth(Math.min(1, Math.max(0, (from + 1.9 - t) / 0.3)))
        this.cheerAim.set(0.12, 0.55, -0.28 + Math.sin(t * 11 + this.waveDelay) * 0.12).add(this.S)
        free.lerp(this.cheerAim, wave * w)
        break
      }
      case 'down':
        this.cheerAim.set(0.04, -0.5, -0.04).add(this.S)
        free.lerp(this.cheerAim, w)
        break
      default:
        if (this.plane) this.cheerAim.set(0.02, 0.02, -0.62).add(this.S)
        else this.cheerAim.set(0.1, 0.58 + Math.sin(t * 9) * 0.06, -0.12).add(this.S)
        free.lerp(this.cheerAim, w)
    }
  }

  /**
   * The model's arms are shorter than the simple rig's, and the stick poses were made for that
   * rig: standing that upright, the model can't get both hands on the stick. Bend the back a
   * little further, just as much as needed (both shoulders within reach of their grip).
   * Uses the shoulders from the last pose and turns them about the hips to test each lean.
   */
  private bendToStick(spineLean: number, dt: number): void {
    const body = this.body as ModelBody
    let want = 0
    if (this.oneHand < 0.5) {
      const reach = body.armReach * 0.95
      // Blade to left shoulder: the stick may tilt, so only the length counts. The bottom hand
      // grips a fist below the top one; its shoulder must reach that point on the shaft.
      const topFar = STICK_LEN - TOP_GRIP + reach
      const low = this.tgt.copy(this.H).addScaledVector(_dir, -(STICK_LEN - TOP_GRIP - 0.1))
      const lowReach = body.armReach * 0.92
      const fits = (extra: number) => {
        // Turn each shoulder about the hips by the change in lean since the last pose.
        const d = spineLean + extra - this.posedLean
        const c = Math.cos(d)
        const s = Math.sin(d)
        for (let i = 0; i < 2; i++) {
          const sh = body.shoulders[i]
          const rx = sh.x - this.P.x
          const ry = sh.y - this.P.y
          const x = this.P.x + rx * c + ry * s
          const y = this.P.y - rx * s + ry * c
          if (i === 0 ? Math.hypot(x - this.H.x, y - this.H.y, sh.z - this.H.z) > topFar : Math.hypot(x - low.x, y - low.y, sh.z - low.z) > lowReach) return false
        }
        return true
      }
      while (want < MAX_REACH_LEAN && !fits(want)) want = Math.min(MAX_REACH_LEAN, want + 0.05)
    }
    this.reachLean += (want - this.reachLean) * (dt === 0 ? 1 : Math.min(1, dt * 8))
    this.posedLean = spineLean + this.reachLean
  }

  /** The stick heel in world space (where the ball sits while dribbling). */
  bladeWorld(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.pose.hx + 0.14, 0.12, this.pose.hz).applyMatrix4(this.root.matrix)
  }
}

/* ---------------------------------------------------------------- particles */

const SPRAY = 260

class Spray {
  readonly mesh: THREE.InstancedMesh
  private pos: THREE.Vector3[] = []
  private vel: THREE.Vector3[] = []
  private life = new Float32Array(SPRAY)
  private next = 0
  private dummy = new THREE.Object3D()

  constructor(scene: THREE.Scene) {
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.035, 0.035, 0.035), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), SPRAY)
    this.mesh.frustumCulled = false
    for (let i = 0; i < SPRAY; i++) {
      this.pos.push(new THREE.Vector3())
      this.vel.push(new THREE.Vector3())
      this.dummy.scale.setScalar(0)
      this.dummy.updateMatrix()
      this.mesh.setMatrixAt(i, this.dummy.matrix)
    }
    const color = new THREE.Color()
    for (let i = 0; i < SPRAY; i++) this.mesh.setColorAt(i, color.setHex(i % 3 === 0 ? 0xcfe8c0 : 0xffffff))
    scene.add(this.mesh)
  }

  burst(at: THREE.Vector3, dirX: number, dirZ: number, count: number, strength: number): void {
    for (let n = 0; n < count; n++) {
      const i = this.next
      this.next = (this.next + 1) % SPRAY
      this.pos[i].copy(at)
      this.pos[i].y = 0.05
      const a = Math.random() * Math.PI * 2
      const spread = 0.8 + Math.random() * 1.6
      this.vel[i].set(Math.cos(a) * spread + dirX * strength * Math.random(), 1.2 + Math.random() * 2.4 * (0.5 + strength * 0.3), Math.sin(a) * spread + dirZ * strength * Math.random())
      this.life[i] = 0.35 + Math.random() * 0.35
    }
  }

  update(dt: number): void {
    for (let i = 0; i < SPRAY; i++) {
      if (this.life[i] <= 0) continue
      this.life[i] -= dt
      const v = this.vel[i]
      v.y -= 9 * dt
      this.pos[i].addScaledVector(v, dt)
      if (this.pos[i].y < 0.02) {
        this.pos[i].y = 0.02
        v.multiplyScalar(0.4)
      }
      this.dummy.position.copy(this.pos[i])
      this.dummy.scale.setScalar(this.life[i] > 0 ? Math.min(1, this.life[i] * 4) : 0)
      this.dummy.updateMatrix()
      this.mesh.setMatrixAt(i, this.dummy.matrix)
    }
    this.mesh.instanceMatrix.needsUpdate = true
  }
}

/* ---------------------------------------------------------------- actors */

const TRAIL = 14

/* ---------------------------------------------------------------- umpires */

const SIGNAL_TIME = 1.9

/**
 * An umpire on one side-line. Follows play on their half and shows the FIH hand signal
 * after each whistle (arm in the direction of play, both arms to the goal for a penalty
 * corner, arms to the centre for a goal, arms crossed overhead at the end of a period).
 */
class Umpire {
  readonly root = new THREE.Group()
  readonly body: ModelBody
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
    this.body = new ModelBody(template, {
      shirt: 0xe2408a,
      shorts: 0x151515,
      socks: 0x151515,
      shoes: 0x151515,
      numberTex: blank,
      numberColor: '#ffffff',
      skin: side > 0 ? 1 : 3,
      hair: side > 0 ? 0 : 1,
      hairColor: 0x2b211c,
      keeper: false,
    })
    this.facing = side > 0 ? -Math.PI / 2 : Math.PI / 2
    this.root.matrixAutoUpdate = false
    this.root.add(this.body.object)
    scene.add(this.root)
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
    return this.signal !== null && this.signalT < SIGNAL_TIME
  }

  update(dt: number, match: Match): void {
    const ball = match.ball
    // Walk along the side-line with play on this half; stand still while signalling.
    const signalling = this.signal !== null && this.signalT < SIGNAL_TIME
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
    let lean = 0.04

    // Arms: relaxed by the sides, or the signal (FIH Rules of Hockey, Umpiring Rule 4).
    // Hanging relaxed, fingers lightly curled; signals are given with open, flat hands.
    this.hands[0].set(0.05, 0.84, -0.26)
    this.hands[1].set(0.05, 0.84, 0.26)
    this.palms[0] = this.palms[1] = null
    this.curl[0] = this.curl[1] = signalling ? 0 : 0.35
    /** Hand `i`'s palm faces player-local (x, y, z). */
    const palm = (i: number, x: number, y: number, z: number) => {
      this.palms[i] = this.palmDirs[i].set(x, y, z)
    }
    if (signalling) {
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
      const offence = this.signalT < 0.85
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
          const u = Math.min(1, this.signalT / 1.1)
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
    this.body.pose(this.root, { hip: this.hip, lean, yaw: 0, tilt: 0, headYaw: 0, hands: this.hands, feet: this.feet, footPitch: this.footPitch, grip: this.curl, palms: this.palms })
  }
}

export class Actors {
  private readonly rigs: Rig[]
  private readonly scene: THREE.Scene
  private readonly contact: THREE.MeshBasicMaterial
  private opponent: OpponentTeam
  private template: BodyTemplate | null = null
  private umpires: Umpire[] = []
  /** The umpire nearest the ball when the whistle went: the camera zooms in on them. */
  private focus: Umpire | null = null
  private readonly ring: THREE.Mesh
  /** Multiplayer: a ring under each other human's player (blue when on your team, red when against). */
  private readonly otherRings: THREE.Mesh[] = []
  private readonly marker: THREE.Mesh
  /** Passing training: a big ring under the team-mate to pass to. */
  private readonly targetRing: THREE.Mesh
  private readonly five: THREE.Mesh
  private readonly ball: THREE.Mesh
  private readonly blob: THREE.Mesh
  private readonly spray: Spray
  private readonly trail: THREE.Mesh[] = []
  private readonly trailPos: THREE.Vector3[] = []
  private readonly carried = new THREE.Vector3()
  private readonly tmp = new THREE.Vector3()
  private readonly ballLocal = new THREE.Vector3()
  private spin = 0
  private t = 0

  constructor(scene: THREE.Scene, match: Match) {
    const contact = new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false })
    this.contact = contact
    this.scene = scene
    this.opponent = match.opponent
    this.rigs = match.players.map((p) => this.makeRig(p))

    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.6, 0.74, 40),
      new THREE.MeshBasicMaterial({ color: 0xffe08a, side: THREE.DoubleSide, transparent: true, depthWrite: false, toneMapped: false }),
    )
    this.ring.rotation.x = -Math.PI / 2
    this.ring.renderOrder = 1
    scene.add(this.ring)
    // Up to three other humans (2 against 2).
    const otherRing = new THREE.RingGeometry(0.6, 0.74, 40)
    for (let k = 0; k < 3; k++) {
      const ring = new THREE.Mesh(
        otherRing,
        new THREE.MeshBasicMaterial({ color: 0x7fd0ff, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.renderOrder = 1
      ring.visible = false
      scene.add(ring)
      this.otherRings.push(ring)
    }

    this.targetRing = new THREE.Mesh(
      new THREE.RingGeometry(0.85, 1.15, 40),
      new THREE.MeshBasicMaterial({ color: 0xffd400, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false }),
    )
    this.targetRing.rotation.x = -Math.PI / 2
    this.targetRing.renderOrder = 1
    this.targetRing.visible = false
    scene.add(this.targetRing)

    const cone = new THREE.ConeGeometry(0.17, 0.32, 3)
    cone.rotateX(Math.PI)
    this.marker = new THREE.Mesh(cone, new THREE.MeshBasicMaterial({ color: 0xff7a59, toneMapped: false }))
    scene.add(this.marker)

    this.five = new THREE.Mesh(
      new THREE.RingGeometry(4.9, 5.05, 64),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }),
    )
    this.five.rotation.x = -Math.PI / 2
    this.five.position.y = 0.05
    scene.add(this.five)

    this.ball = new THREE.Mesh(
      new THREE.SphereGeometry(match.ball.radius, 16, 12),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, emissive: 0x222222 }),
    )
    this.ball.castShadow = true
    scene.add(this.ball)
    this.blob = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), contact.clone())
    this.blob.rotation.x = -Math.PI / 2
    this.blob.position.y = 0.025
    scene.add(this.blob)

    this.spray = new Spray(scene)

    const trailMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, toneMapped: false })
    for (let i = 0; i < TRAIL; i++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(match.ball.radius * (1 - i / TRAIL) * 0.9, 8, 6), trailMat.clone())
      m.visible = false
      scene.add(m)
      this.trail.push(m)
      this.trailPos.push(new THREE.Vector3())
    }
  }

  private makeRig(p: Player): Rig {
    const rig = new Rig(p, this.opponent, this.template)
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.1), this.contact)
    shadow.rotation.x = -Math.PI / 2
    shadow.position.y = 0.02
    rig.root.add(shadow)
    rig.root.matrixAutoUpdate = false
    this.scene.add(rig.root)
    return rig
  }

  private readonly camPos = new THREE.Vector3(0, 50, 40)
  private readonly cones: THREE.Mesh[] = []
  private conesKey = ''

  private readonly coneMats = {
    open: new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.5 }),
    done: new THREE.MeshStandardMaterial({ color: 0x3ad16b, roughness: 0.5 }),
    missed: new THREE.MeshStandardMaterial({ color: 0xe23b3b, roughness: 0.5 }),
  }
  private startLine: THREE.Mesh | null = null

  /**
   * Training: the gates (two cones each: orange to do, green when gone through, red when missed)
   * and the white start line. Shown only during a training session.
   */
  private syncCones(match: Match): void {
    const key = match.training ? match.cones.map((c) => `${c.x.toFixed(1)},${c.z.toFixed(1)}`).join(';') : ''
    if (key !== this.conesKey) {
      this.conesKey = key
      for (const c of this.cones) this.scene.remove(c)
      this.cones.length = 0
      if (this.startLine) this.scene.remove(this.startLine)
      this.startLine = null
      if (match.training) {
        const geo = new THREE.ConeGeometry(0.22, 0.6, 14)
        geo.translate(0, 0.3, 0)
        for (const c of match.cones) {
          for (const side of [-1, 1]) {
            const m = new THREE.Mesh(geo, this.coneMats.open)
            m.position.set(c.x, 0, c.z + side * Match.GATE_HALF)
            m.castShadow = true
            this.scene.add(m)
            this.cones.push(m)
          }
        }
        const line = new THREE.Mesh(
          new THREE.PlaneGeometry(0.25, PITCH.halfW * 1.2),
          new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false }),
        )
        line.rotation.x = -Math.PI / 2
        line.position.set(match.trainingLine, 0.03, 0)
        line.renderOrder = 1
        this.scene.add(line)
        this.startLine = line
      }
    }
    if (!match.training) return
    match.cones.forEach((c, i) => {
      const mat = this.coneMats[c.state]
      this.cones[i * 2].material = mat
      this.cones[i * 2 + 1].material = mat
    })
  }

  /** Players closer to the camera than this (m) get their full detail (lowered on slow devices). */
  detailRange = 15

  /** Tell the actors where the camera is, so far-away details can be skipped. */
  setCamera(pos: THREE.Vector3): void {
    this.camPos.copy(pos)
  }

  /** Where the camera should look while an umpire signals, or null. */
  umpireFocus(): { x: number; z: number; side: number } | null {
    const u = this.focus
    if (!u || !u.signalling) return null
    return { x: u.x, z: u.z, side: u.side }
  }

  /** Swap every player to the rigged 3D body once the model has loaded. */
  useBodies(template: BodyTemplate, match: Match): void {
    this.template = template
    // Two umpires, one on each side-line, each looking after one half.
    this.umpires = [new Umpire(template, this.scene, 1, -0.18, 0.87), new Umpire(template, this.scene, -1, -0.87, 0.18)]
    match.players.forEach((p, i) => {
      this.scene.remove(this.rigs[i].root)
      this.rigs[i] = this.makeRig(p)
    })
  }

  private handleEvents(match: Match): void {
    for (const e of match.events) {
      if (e.kind === 'board') continue
      if (e.kind === 'whistle') {
        for (const u of this.umpires) u.whistle(e, match)
        let best = Infinity
        for (const u of this.umpires) {
          const d = Math.abs(u.x - match.ball.x) + Math.abs(u.z - match.ball.z) * 0.2
          if (d < best) {
            best = d
            this.focus = u
          }
        }
        continue
      }
      const p = match.players[e.player]
      if (e.kind === 'sub') {
        // A substitute came on: rebuild the model with the new player's number, skin and hair.
        this.scene.remove(this.rigs[e.player].root)
        this.rigs[e.player] = this.makeRig(p)
        this.spray.burst(this.tmp.set(p.x, 0, p.z), 0, 0, 18, 0)
        continue
      }
      const rig = this.rigs[e.player]
      const fx = Math.cos(p.facing)
      const fz = Math.sin(p.facing)
      if (e.kind === 'save') {
        // Which side of the keeper the ball is on, in the keeper's frame.
        const rz = -(match.ball.x - p.x) * fz + (match.ball.z - p.z) * fx
        rig.start('save', e.power, rz >= 0 ? 1 : -1)
        this.spray.burst(this.tmp.set(match.ball.x, 0, match.ball.z), fx, fz, 14, 2)
        continue
      }
      rig.start(e.kind, e.power, 1, e.lift ?? 0)
      if (e.kind === 'shot' || (e.kind === 'pass' && e.power > 0.45)) {
        this.spray.burst(this.tmp.set(match.ball.x, 0, match.ball.z), fx, fz, 10 + Math.round(e.power * 14), 2 + e.power * 4)
      } else if (e.kind === 'steal' || e.kind === 'tackle') {
        rig.bladeWorld(this.tmp)
        this.spray.burst(this.tmp.set(p.x + fx * 1.4, 0, p.z + fz * 1.4), fx, fz, e.kind === 'steal' ? 16 : 8, 1.5)
      }
      if (e.kind === 'steal' && e.victim !== undefined) this.rigs[e.victim].start('robbed', 0, 1)
    }
    match.events.length = 0
  }

  /** Rebuild every model so the rig count matches the roster (8-a-side or 11-a-side). */
  fit(match: Match): void {
    while (this.rigs.length > match.players.length) {
      const rig = this.rigs.pop()
      if (rig) this.scene.remove(rig.root)
    }
    for (let i = 0; i < match.players.length; i++) {
      if (this.rigs[i]) this.scene.remove(this.rigs[i].root)
      const rig = this.makeRig(match.players[i])
      if (i < this.rigs.length) this.rigs[i] = rig
      else this.rigs.push(rig)
    }
  }

  /** Rebuild one player's model (multiplayer: the host put a different player in this spot). */
  rebuild(index: number, match: Match): void {
    this.scene.remove(this.rigs[index].root)
    this.rigs[index] = this.makeRig(match.players[index])
  }

  sync(match: Match, dt: number): void {
    this.t += dt
    if (match.opponent !== this.opponent) {
      // A different opponent was picked: dress their players in the new kit.
      this.opponent = match.opponent
      match.players.forEach((p, i) => {
        if (p.team !== 1) return
        this.scene.remove(this.rigs[i].root)
        this.rigs[i] = this.makeRig(p)
      })
    }
    this.handleEvents(match)
    const ball = match.ball
    match.players.forEach((p, i) => {
      // A different player in this spot (a new match shuffles the squad and picks another keeper;
      // online the host decides): dress the model for them, so the shirt number is theirs.
      if (this.rigs[i] && this.rigs[i].who !== identityOf(p)) {
        this.scene.remove(this.rigs[i].root)
        this.rigs[i] = this.makeRig(p)
      }
      const rig = this.rigs[i]
      // Ball position in this player's frame, for head tracking.
      const c = Math.cos(p.facing)
      const s = Math.sin(p.facing)
      const bx = ball.x - p.x
      const bz = ball.z - p.z
      this.ballLocal.set(bx * c + bz * s, 0, -bx * s + bz * c)
      rig.root.visible = !match.isParked(i)
      if (!rig.root.visible) return
      rig.update(p, match, dt, this.ballLocal)
      rig.setMask(match.isMasked(i))
      rig.body?.setDetail(this.camPos.distanceToSquared(rig.root.position) < this.detailRange * this.detailRange)

      const isMe = p.index === match.controlled
      const charging = isMe && (match.charging || match.passCharging)
      // The arrow shows where the ball will go: with the ball, while charging, and when taking a set piece.
      rig.aim.visible = isMe && (p.hasBall || charging || match.isTaking(i))
      if (rig.aim.visible) {
        rig.pointAim(charging ? match.mouseAim : null)
        const power = match.charging ? match.shotPower : match.passCharging ? match.passPower : 0
        rig.aim.scale.set(1 + power * 2.6, 1, 1 + power * 0.4)
        ;(rig.aim.material as THREE.MeshBasicMaterial).color.setHex(match.charging ? 0xff6b3d : 0xffe08a)
      }
    })

    const me = match.players[match.controlled]
    // Not during the walk-out and the goal celebration: nothing to steer then.
    const ceremony = match.introAt >= 0 || match.celebrating
    this.ring.visible = !ceremony
    this.marker.visible = !ceremony
    const pulse = 1 + Math.sin(this.t * 6) * 0.06
    this.ring.position.set(me.x, 0.04, me.z)
    this.ring.scale.setScalar(pulse)
    this.marker.position.set(me.x, 2.3 + Math.sin(this.t * 4) * 0.07, me.z)
    this.marker.rotation.y += dt * 2
    const target = match.session?.target ?? -1
    this.targetRing.visible = target >= 0 && !match.session?.paused
    if (this.targetRing.visible) {
      const t = match.players[target]
      this.targetRing.position.set(t.x, 0.05, t.z)
      this.targetRing.scale.setScalar(1 + Math.sin(this.t * 7) * 0.1)
    }
    const others = match.others.filter((h) => h.controlled >= 0)
    this.otherRings.forEach((ring, k) => {
      const other = others[k]
      ring.visible = other !== undefined && !ceremony
      if (!other) return
      const o = match.players[other.controlled]
      ring.position.set(o.x, 0.04, o.z)
      ;(ring.material as THREE.MeshBasicMaterial).color.setHex(o.team === me.team ? 0x7fd0ff : 0xff5a5a)
    })

    // The distance to keep: 5 m outdoors, 3 m indoors; 5 m from the injector at a penalty corner.
    const mark = match.restartKind() === 'stroke' ? null : match.setPieceMark()
    this.five.visible = mark !== null
    if (mark) {
      this.five.position.set(mark.x, 0.05, mark.z)
      this.five.scale.setScalar((match.restartKind() === 'corner' ? PITCH.five : PITCH.freeDist) / 5)
    }

    if (ball.carrier !== null) {
      // The ball rides on the blade, so dribbling is visible.
      this.rigs[ball.carrier].bladeWorld(this.carried)
      const p = match.players[ball.carrier]
      const sp = stickPoint(p)
      // Keep within a few cm of the sim position along the facing line.
      this.carried.x += (sp.x - this.carried.x) * 0.35
      this.carried.z += (sp.z - this.carried.z) * 0.12
      this.ball.position.copy(this.carried)
      this.spin += Math.hypot(p.vx, p.vz) * dt
      this.ball.rotation.z = -this.spin / ball.radius
    } else {
      this.ball.position.set(ball.x, ball.y, ball.z)
      const speed = Math.hypot(ball.vx, ball.vz)
      this.spin += speed * dt
      this.ball.rotation.z = -this.spin / ball.radius
    }
    this.blob.position.set(this.ball.position.x, 0.025, this.ball.position.z)
    // Height cues for the high camera: the ball grows a little in the air, its shadow shrinks and fades.
    const air = Math.max(0, this.ball.position.y - 0.12)
    this.ball.scale.setScalar(1 + Math.min(1.2, air * 0.3))
    this.blob.scale.setScalar(Math.max(0.45, 1 - air * 0.12))
    ;(this.blob.material as THREE.MeshBasicMaterial).opacity = Math.max(0.35, 1 - air * 0.15)

    const fast = ball.carrier === null && Math.hypot(ball.vx, ball.vz) > 13
    for (let i = TRAIL - 1; i > 0; i--) this.trailPos[i].copy(this.trailPos[i - 1])
    this.trailPos[0].copy(this.ball.position)
    this.trail.forEach((m, i) => {
      m.visible = fast && i > 0
      m.position.copy(this.trailPos[i])
      ;(m.material as THREE.MeshBasicMaterial).opacity = 0.45 * (1 - i / TRAIL)
    })
    this.spray.update(dt)
    this.syncCones(match)
    for (const u of this.umpires) {
      u.root.visible = true
      u.update(dt, match)
      u.body.setDetail(this.camPos.distanceToSquared(u.root.position) < this.detailRange * this.detailRange)
    }
  }
}
