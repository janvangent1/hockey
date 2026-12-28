import * as THREE from 'three'
import { OWN_MATERIALS } from './realbody'
import { Match } from '../sim/match'
import { STICK_REACH } from '../sim/player'
import { INTRO } from '../sim/ceremony'
import type { SimEvent } from '../sim/events'
import { category, rules } from '../sim/category'
import type { Player } from '../sim/types'
import type { OpponentTeam } from '../sim/teams'
import { ModelBody, type BodyPose, type BodyTemplate } from './body'
import { FLUO, FLUO_GEAR, FLUO_KITS, fluoMat, glowing, STICKERS } from './glow'
import { lookOf } from '../sim/looks'
import { mergeParts } from './merge'
import { glowStickGeometry, stickGeometry, stickMaterial } from './stick'
import { footPhase, legPhase, newFeet, newStride, strideFor } from './gait'

/*
 * Player rendering.
 *
 * Each player is a small procedural skeleton in the player's local frame:
 * +X is the facing direction, +Y up, +Z the player's right.
 * Every frame a stick "pose" is chosen (ready, dribble, backswing, follow-through,
 * lunge, ...) and blended; the stick is placed from the pose, then both arms reach the
 * stick with two-bone IK and both legs reach their (gait-driven) foot targets the same way.
 */

/** Scratch for the leg cycle (filled in every frame). */
const _stride = newStride()
const _feet = newFeet()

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
  // The glow-in-the-dark edition: everyone in fluo.
  if (glowing()) return p.team === 0 ? (p.role === 'GK' ? FLUO_KITS.homeGk : FLUO_KITS.home) : p.role === 'GK' ? FLUO_KITS.awayGk : FLUO_KITS.away
  if (p.team === 0) return p.role === 'GK' ? KITS.gkNorth : KITS.north
  if (p.role === 'GK') return { shirt: opp.gk, trim: 0xffffff, shorts: 0x2a2a2a, socks: opp.gk, number: '#ffffff', stick: 0x222222 }
  return { shirt: opp.shirt, trim: opp.trim, shorts: opp.shorts, socks: opp.socks, number: opp.number, stick: opp.shirt }
}

const matCache = new Map<string, THREE.MeshStandardMaterial>()
export function mat(color: number, roughness = 0.7, metalness = 0): THREE.MeshStandardMaterial {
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

function part(geo: THREE.BufferGeometry, m: THREE.Material | THREE.Material[], shadow = true): THREE.Mesh {
  const x = new THREE.Mesh(geo, m)
  x.castShadow = shadow
  return x
}

const _d = new THREE.Vector3()
/** Stretch a unit limb mesh from a to b. */
function seg(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, r: number, rz = r): void {
  // A simple shape taken out for the realistic model: nothing to place.
  if (!mesh.parent) return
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

/*
 * The ready stance, as real field players stand: knees bent, the back inclined forward 35-40°,
 * both arms in front of the body. The left hand at the top of the grip in front of the belly, a
 * little left of centre; the right hand some 30 cm lower, the right shoulder dropped and turned
 * forward to reach it; the stick sloping forward and down at
 * about 50° to a blade flat on the turf some 0.85 m in front of and right of the feet.
 */
const READY = pose({ hx: 0.88, hy: 0.04, hz: 0.24, gx: 0.48, gy: 0.8, gz: -0.12, lean: 0.78, crouch: 0.25, rightT: 0.37, yaw: 0.22, tilt: 0.12 })
/** Far from play: the same grip, standing taller, the blade a little closer. */
const RELAXED = pose({ hx: 0.74, hy: 0.04, hz: 0.24, gx: 0.34, gy: 0.98, gz: -0.04, lean: 0.36, crouch: 0.06, rightT: 0.24 })
/**
 * Sprinting without the ball: the stick in the right hand just below the top, the hand at the
 * hip and a little in front, the shaft pointing forward and down (the blade at knee height); the
 * left arm pumps.
 */
const RUN = pose({ hx: 0.84, hy: 0.36, hz: 0.36, gx: 0.0, gy: 1.06, gz: 0.27, lean: 0.42, crouch: 0.06, rightT: 0.02, oneHand: 1, roll: 0.3 })
/**
 * The keeper's ready crouch: feet wide, knees well bent, weight forward, the stick in the right
 * hand with its blade on the turf ahead and to the right, the left glove held out in front (see
 * KEEPER_GLOVE).
 */
const GK_READY = pose({ hx: 0.74, hy: 0.05, hz: 0.44, gx: 0.3, gy: 0.82, gz: 0.38, lean: 0.55, crouch: 0.3, rightT: 0.1, oneHand: 1 })
/** Where the keeper's left glove waits, relative to the left shoulder (player-local). */
const KEEPER_GLOVE = new THREE.Vector3(0.28, -0.34, -0.2)
/**
 * A dive (the "double leg stack"): the keeper drops onto one side with both pads stacked and
 * stretched out towards the ball, facing the shooter, the upper body propped up. Drawn as the
 * standing body with straight legs in a frame rolled onto its side (see `keeperFrame`), so these
 * stick positions are in that rolled frame. Per side: +1 = to the keeper's right (lying on the left
 * hip, the stick arm on top, the glove up in front of the chest), -1 = to the left (lying on the
 * right hip, the glove up on top). Either way the stick lies along the turf past the head.
 */
const GK_DIVE: Record<number, Pose> = {
  1: pose({ hx: 0.55, hy: 1.9, hz: -0.22, gx: 0.3, gy: 1.3, gz: 0.1, lean: 0.12, crouch: 0.02, tilt: 0.3, rightT: 0.1, oneHand: 1 }),
  [-1]: pose({ hx: 0.65, hy: 1.9, hz: 0.28, gx: 0.35, gy: 1.3, gz: 0.12, lean: 0.12, crouch: 0.02, tilt: -0.3, rightT: 0.1, oneHand: 1 }),
}
/** The left glove in a dive, player-local in the rolled frame (per side, as GK_DIVE). */
const DIVE_GLOVE: Record<number, THREE.Vector3> = { 1: new THREE.Vector3(0.48, 1.0, 0.42), [-1]: new THREE.Vector3(0.6, 1.2, -0.5) }
/** Getting up after a dive: on one knee, pushing up, the stick down. */
const GK_UP = pose({ hx: 0.7, hy: 0.05, hz: 0.45, gx: 0.3, gy: 0.75, gz: 0.38, lean: 0.85, crouch: 0.45, rightT: 0.1, oneHand: 1 })
/** A high ball: on the left the glove goes up (KEEPER_HIGH_GLOVE), on the right the stick. */
const GK_HIGH: Record<number, Pose> = {
  1: pose({ hx: 0.55, hy: 2.05, hz: 0.85, gx: 0.2, gy: 1.25, gz: 0.38, lean: 0.2, crouch: 0.12, tilt: 0.3, rightT: 0.1, oneHand: 1 }),
  [-1]: pose({ hx: 0.62, hy: 0.05, hz: 0.5, gx: 0.3, gy: 0.82, gz: 0.4, lean: 0.25, crouch: 0.12, tilt: -0.3, rightT: 0.1, oneHand: 1 }),
}
const KEEPER_HIGH_GLOVE = new THREE.Vector3(0.3, 1.95, -0.7)
/** Clearing the ball with a kick of the right pad: the body leans away, the stick out to the side. */
const GK_CLEAR = pose({ hx: 0.35, hy: 0.35, hz: 0.75, gx: 0.12, gy: 1.0, gz: 0.42, lean: 0.25, tilt: -0.18, crouch: 0.12, rightT: 0.1, oneHand: 1 })
/*
 * Penalty corner. The injector crouches very low behind the ball on the back-line, legs wide, both
 * hands low on the stick, and pushes it out with a long low push. The striker waits at the top of
 * the circle as the stopper: a deep crouch with the stick laid flat on the turf in front, facing the
 * injector. Having stopped the ball, the drag flick: the ball dragged back on the stick beside the
 * right foot in a long low stride, then slung at the goal with the stick finishing high.
 */
const INJECT_READY = pose({ hx: 0.7, hy: 0.04, hz: 0.02, gx: 0.3, gy: 0.5, gz: 0.3, lean: 1.05, crouch: 0.48, shift: 0.3, rightT: 0.55, yaw: 0.05 })
const INJECT_PUSH = pose({ hx: 1.45, hy: 0.05, hz: -0.08, gx: 1.0, gy: 0.6, gz: 0.05, lean: 1.0, crouch: 0.42, shift: 0.5, rightT: 0.55, yaw: 0.15 })
const STOPPER = pose({ hx: 0.78, hy: 0.03, hz: -0.2, gx: 0.6, gy: 0.3, gz: 0.6, roll: 1.45, lean: 0.95, crouch: 0.48, shift: 0.1, rightT: 0.5 })
const DRAG_SET = pose({ hx: 0.45, hy: 0.04, hz: 0.55, gx: 0.2, gy: 0.75, gz: 0.25, lean: 0.85, crouch: 0.36, yaw: -0.35, rightT: 0.5, shift: 0.05 })
const DRAG_BACK = pose({ hx: 0.0, hy: 0.04, hz: 0.75, gx: 0.15, gy: 0.7, gz: 0.25, lean: 0.85, crouch: 0.42, yaw: -0.6, rightT: 0.5, shift: 0.3, tilt: 0.15 })
const DRAG_RELEASE = pose({ hx: 0.95, hy: 0.05, hz: 0.35, gx: 0.6, gy: 0.6, gz: 0.2, lean: 0.95, crouch: 0.46, rightT: 0.5, shift: 0.45, tilt: 0.1 })
const FLICK_END = pose({ hx: 1.55, hy: 1.35, hz: -0.4, gx: 0.75, gy: 1.1, gz: -0.05, lean: 0.8, crouch: 0.4, shift: 0.5, yaw: 0.55, roll: -0.7, rightT: 0.45 })
/** How long after the injection the striker's shot is still a drag flick (s). */
const FLICK_WINDOW = 4
/**
 * Waiting at a restart, away from the ball: standing easy, the stick resting with its blade on the
 * turf by the right foot, the left hand free; the weight shifts from foot to foot (see `sway`).
 */
const IDLE = pose({ hx: 0.42, hy: 0.04, hz: 0.36, gx: 0.2, gy: 1.0, gz: 0.3, lean: 0.16, crouch: 0.03, rightT: 0.04, oneHand: 1, yaw: 0.08 })

/** Dive timing (s): down on the turf, lying there until, and getting back up. */
const DIVE_DOWN = 0.16
const DIVE_HOLD = 0.72
const DIVE_UP = 0.55
/** How far a dive rolls the body onto its side (rad), and lifts it so the pads clear the turf (m). */
const DIVE_ROLL = 1.45
const DIVE_LIFT = 0.11
const ADDRESS = pose({ hx: 0.62, hy: 0.05, hz: 0.22, gx: 0.32, gy: 0.85, gz: 0.32, lean: 0.62, crouch: 0.2, rightT: 0.1, yaw: -0.1 })
const BACK_TOP = pose({ hx: -0.45, hy: 1.6, hz: 0.62, gx: 0.06, gy: 1.12, gz: 0.4, lean: 0.5, yaw: -0.7, crouch: 0.22, rightT: 0.08, roll: 0.2 })
const IMPACT = pose({ hx: 0.74, hy: 0.04, hz: 0.1, gx: 0.55, gy: 0.82, gz: 0.18, lean: 0.66, yaw: 0.05, crouch: 0.25, rightT: 0.08, shift: 0.12 })
const FOLLOW = pose({ hx: 1.45, hy: 1.25, hz: -0.5, gx: 0.6, gy: 1.25, gz: -0.08, lean: 0.45, yaw: 0.65, crouch: 0.16, rightT: 0.08, shift: 0.18, roll: -0.3 })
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

/** What a keeper does with a save (see `Rig.keeperSave`), or 'clear' for a kick clearance. */
type KeeperMove = 'dive' | 'kick' | 'block' | 'glove' | 'clear'
/** A movement with its own leg work: a keeper's, or a penalty corner's injection or drag flick. */
type Move = KeeperMove | 'inject' | 'flick'

interface Action {
  kind: SimEvent['kind'] | 'robbed'
  /** A keeper's save or clearance, a corner's injection or drag flick: which movement. */
  move?: Move
  /** A keeper's save: how far to the side the ball passed (m). */
  reach?: number
  t: number
  /** Keyframes: time and pose; a null pose means "the player's normal pose now". */
  keys: { at: number; pose: Pose | null }[]
  side: number
  power: number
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

/** The name printed on the back of a shirt: the surname, in capitals ("J. De Witte" -> "DE WITTE"). */
export function shirtName(name: string): string {
  const words = name.trim().split(/\s+/).filter((w) => !/^[A-Za-z]\.$/.test(w))
  // "Rafi Dvoracek": the surname; "De Witte" and one-word names stay whole.
  const surname = words.length > 1 && !/^(de|van|der|den|le|la|du|von|vande|vanden)$/i.test(words[0]) ? words.slice(1) : words
  return surname.join(' ').toUpperCase()
}

/**
 * The back print of a realistic shirt (realbody.ts BACK_PRINT): the surname in a band above the
 * number, as on the real Gantoise shirts. Twice the number picture's resolution, so the print stays
 * crisp in close-ups and replays. 384 x 320: the number fills the lower 256-pixel square (centred),
 * the name the band above it.
 */
export function backTexture(n: number, name: string, color: string): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 384
  c.height = 320
  const g = c.getContext('2d')
  if (!g) throw new Error('canvas')
  const font = '"Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif'
  const stroke = color === '#ffffff' ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.9)'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.lineJoin = 'round'
  // The number, as numberTexture draws it, at twice the size.
  g.font = `800 192px ${font}`
  g.strokeStyle = stroke
  g.lineWidth = 24
  g.strokeText(String(n), 192, 64 + 140)
  g.fillStyle = color
  g.fillText(String(n), 192, 64 + 140)
  // The name: narrower letters for a long name, never wider than the band.
  const text = shirtName(name)
  if (text) {
    let size = 46
    g.font = `700 ${size}px ${font}`
    const width = g.measureText(text).width
    if (width > 340) {
      size = Math.max(24, Math.floor((size * 340) / width))
      g.font = `700 ${size}px ${font}`
    }
    g.lineWidth = 8
    g.strokeText(text, 192, 40)
    g.fillText(text, 192, 40)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

export function blobTexture(): THREE.CanvasTexture {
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

/**
 * A standing player's shadow on the ground, for when there are no real-time shadows: feet at the
 * bottom of the picture, the head's shadow at the top, soft-edged. Stretched to the length the
 * sun's height gives (actors.ts).
 */
export function sunShadowTexture(): THREE.CanvasTexture {
  const w = 64
  const h = 256
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')
  if (!g) throw new Error('canvas')
  // Drawn off the canvas with a blurred shadow that falls on it: soft edges in every browser.
  const off = 1000
  g.shadowColor = 'rgba(0,0,0,0.55)'
  g.shadowBlur = 7
  g.shadowOffsetX = off
  g.fillStyle = '#000'
  const x = (u: number) => w / 2 + u * w - off
  const y = (v: number) => h * (1 - v)
  g.beginPath()
  // Legs from the feet, the body widening to the shoulders, then the neck.
  g.moveTo(x(-0.14), y(0.03))
  g.lineTo(x(-0.2), y(0.45))
  g.lineTo(x(-0.3), y(0.74))
  g.lineTo(x(-0.1), y(0.8))
  g.lineTo(x(0.1), y(0.8))
  g.lineTo(x(0.3), y(0.74))
  g.lineTo(x(0.2), y(0.45))
  g.lineTo(x(0.14), y(0.03))
  g.closePath()
  g.fill()
  g.beginPath()
  g.ellipse(x(0), y(0.88), 0.12 * w, 0.07 * h, 0, 0, Math.PI * 2)
  g.fill()
  return new THREE.CanvasTexture(c)
}

/* ---------------------------------------------------------------- rig */

/**
 * A child's height against the children's model (1.42 m, made for both ages): a U10 is about 1.35 m,
 * a U12 about 1.47 m, each some 4 cm smaller or taller by their number (always the same one).
 */
export function childStature(age: string, number: number): number {
  const own = ((number * 7919) % 11) / 10 - 0.5
  return (age === 'u10' ? 0.95 : 1.035) + own * 0.056
}

/** Up to this crouch (m) women and children bend as deep as men (see `crouchOf`). */
const LIGHT_BEND = 0.16
const STICK_LEN = 0.95
/**
 * A child's stick (U10, U12): 34 inches against the adults' 37.5. Measured in the poses' metres
 * (see ModelBody.size) it is the longer one: a child's stick reaches higher up its body.
 */
const CHILD_STICK = 0.865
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
/** Girls and women: a skirt, flared, down to the middle of the thigh. */
const SKIRT_PROFILE: [number, number][] = [
  [0, -0.2], [0.215, -0.2], [0.19, -0.1], [0.162, 0.02], [0.14, 0.1], [0, 0.1],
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

/** Name, shirt number, skin, keeper or not, boy or girl, child or adult: what a player's model is made from. */
export function identityOf(p: Player): string {
  // In fluo the model is dressed again (glow.ts).
  return `${p.name}#${p.number}#${p.skin}#${p.role === 'GK' ? 'GK' : ''}#${lookOf(p).female ? 'f' : 'm'}#${category().age === 'senior' ? '' : 'y'}#${glowing() ? 'fluo' : ''}`
}

export class Rig {
  /** Face mask on or off (field players defending a penalty corner). */
  setMask(on: boolean): void {
    if (this.mask) this.mask.visible = on
    this.body?.setMask(on)
  }

  readonly root = new THREE.Group()
  /**
   * Everything the player is drawn with (body, stick), in the player's frame. Normally the same as
   * `root`; a keeper's dive rolls it onto its side and moves it towards the ball (`keeperFrame`),
   * while the shadow and the aim arrow stay on the ground in `root`.
   */
  private readonly frame = new THREE.Group()
  /** The frame is rolled or moved (a dive), so it must be put back once the dive is over. */
  private framed = false
  readonly spine = new THREE.Group()
  readonly head = new THREE.Group()
  readonly stick = new THREE.Group()
  readonly shorts: THREE.Mesh
  /** Girls and women (not the keeper) wear a skirt instead of shorts. */
  private readonly skirt: boolean
  readonly arms: Limb[] = []
  readonly legs: Limb[] = []
  readonly shortLegs: THREE.Mesh[] = []
  readonly aim: THREE.Mesh
  readonly gk: boolean
  readonly team: number
  /** Who this model was dressed for (see `identityOf`): another player in the spot needs a new one. */
  readonly who: string
  /** The rigged 3D body, once the model has loaded (otherwise the simple shapes are shown). */
  body: ModelBody | null = null
  /** The model the body is made of, and the bodies made so far per model (see `useTemplate`). */
  private template: BodyTemplate | null = null
  private readonly bodies = new Map<BodyTemplate, ModelBody>()
  private look: ConstructorParameters<typeof ModelBody>[1] | null = null
  /** The face mask on the simple shapes (field players only). */
  private mask: THREE.Object3D | null = null
  private hipH: number
  /** The stick's length (m; a child's is shorter, CHILD_STICK). */
  private stickLen = STICK_LEN
  private readonly handT = [new THREE.Vector3(), new THREE.Vector3()] as [THREE.Vector3, THREE.Vector3]
  private readonly shaftT = new THREE.Vector3()
  /**
   * Extra forward bend so the model's shorter arms reach the stick; the lean and the hips' place
   * (player-local) of the last pose put on the body, which its shoulders (ModelBody.shoulders) are
   * from. (Off camera the body isn't posed for a while, see `finishPose`.)
   */
  private reachLean = 0
  private posedLean = 0
  private readonly posedHip = new THREE.Vector3(0, HIP_H, 0)
  private readonly shoulder = new THREE.Vector3()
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
  /** Acceleration in the body's frame (smoothed): forward (+X) and sideways to the right (+Z). */
  private accF = 0
  private accR = 0
  /** Per foot: where it was planted on the turf (world x, z) and how far the drawn foot is moved
   * from its gait position to stay there (player-local x, z), so a turning or slowing body
   * doesn't drag its standing foot over the ground. */
  private readonly plant = [
    { on: false, x: 0, z: 0, ox: 0, oz: 0 },
    { on: false, x: 0, z: 0, ox: 0, oz: 0 },
  ]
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
  /** At a penalty corner before the injection: the injector or the stopper (set by `basePose`). */
  private setRole: 'inject' | 'stop' | null = null
  /** Seconds left in which this player's shot is a drag flick (the stopper, after the injection). */
  private flickFor = 0
  /** How far into the drag flick's long stride (0..1), and the hips' sideways weight shift (m). */
  private lunge = 0
  private sway = 0
  /** How far into standing easy at a restart (0..1, see IDLE). */
  private easy = 0
  /** Seconds this rig has been animated (the waiting players' own rhythm). */
  private idleT = 0
  /**
   * The body's pose worked out by `update`, put on the bones by `finishPose` once the camera of
   * this frame is known (only for figures it may show, see Actors.pose).
   */
  private bodyPose: BodyPose | null = null
  private posePending = false

  constructor(p: Player, opp: OpponentTeam, template: BodyTemplate | null = null) {
    this.who = identityOf(p)
    const kit = kitOf(p, opp)
    this.gk = p.role === 'GK'
    this.team = p.team
    const gk = this.gk
    const look = lookOf(p)
    const skin = mat(look.skin)
    this.pose = copyPose(gk ? GK_READY : READY)
    this.frame.matrixAutoUpdate = false
    // Rolled about its forward axis after turning to face the play.
    this.frame.rotation.order = 'YXZ'
    this.root.add(this.frame)

    // Legs: thigh (skin), knee, shin (sock / goalkeeper pad), shoe.
    for (let i = 0; i < 2; i++) {
      const upper = part(LIMB, skin)
      const lower = part(gk ? BOXLIMB : LIMB, gk ? mat(0xf4f4f4, 0.55) : mat(kit.socks))
      const joint = part(JOINT, gk ? mat(0xf4f4f4, 0.55) : skin, false)
      const knee = gk ? undefined : part(LIMB, skin)
      if (knee) this.frame.add(knee)
      const shoeGeo = gk ? new THREE.BoxGeometry(0.36, 0.14, 0.2) : new THREE.CapsuleGeometry(0.045, 0.15, 4, 8)
      if (!gk) shoeGeo.rotateZ(Math.PI / 2)
      const end = part(shoeGeo, gk ? mat(kit.shirt, 0.5) : mat(p.team === 0 ? 0xf2f2f2 : 0x1d1d1d, 0.45))
      const shortLeg = part(LIMB, mat(kit.shorts))
      this.frame.add(upper, lower, joint, end, shortLeg)
      this.legs.push({ upper, lower, joint, end, knee })
      this.shortLegs.push(shortLeg)
    }

    // Hips / shorts.
    this.skirt = look.female && !gk
    this.shorts = part(lathe(this.skirt ? SKIRT_PROFILE : SHORTS_PROFILE, gk ? 1.15 : 1), mat(kit.shorts))
    this.shorts.scale.set(0.78, 1, 1.18)
    this.frame.add(this.shorts)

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
    const brow = mat(look.hairColor, 0.9)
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
      const hairMat = mat(look.hairColor, 0.9)
      const cap = part(new THREE.SphereGeometry(0.122, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.52), hairMat, false)
      cap.position.set(-0.012, 0.115, 0)
      this.head.add(cap)
      if (look.hair === 'long') {
        const back = part(new THREE.SphereGeometry(0.1, 10, 8), hairMat, false)
        back.position.set(-0.06, 0.08, 0)
        back.scale.set(0.9, 1.1, 1.1)
        this.head.add(back)
      } else if (look.hair === 'bun') {
        const bun = part(new THREE.SphereGeometry(0.055, 8, 6), hairMat, false)
        bun.position.set(-0.1, 0.18, 0)
        this.head.add(bun)
      } else if (look.hair === 'ponytail') {
        const tail = part(new THREE.CapsuleGeometry(0.032, 0.14, 4, 8), hairMat, false)
        tail.position.set(-0.15, 0.02, 0)
        tail.rotation.z = -0.25
        this.head.add(tail)
      } else if (look.hair === 'buns') {
        for (const side of [-1, 1]) {
          const bun = part(new THREE.SphereGeometry(0.045, 8, 6), hairMat, false)
          bun.position.set(-0.04, 0.19, side * 0.08)
          this.head.add(bun)
        }
      }
      if (look.beard && look.beard !== 'stubble') {
        const tache = part(new THREE.BoxGeometry(0.014, 0.012, 0.05), hairMat, false)
        tache.position.set(0.112, 0.066, 0)
        this.head.add(tache)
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
    this.frame.add(this.spine)

    // Arms: short sleeve over the upper arm, forearm, hand (left glove on outfield players).
    for (let i = 0; i < 2; i++) {
      const upper = part(LIMB, skin)
      const sleeve = part(LIMB, mat(kit.shirt, 0.65))
      const lower = part(LIMB, skin)
      const joint = part(JOINT, skin, false)
      const glove = gk ? mat(0xf4f4f4, 0.55) : i === 0 ? mat(0x202020, 0.6) : skin
      const end = part(new THREE.SphereGeometry(1, 10, 8), glove, false)
      this.frame.add(upper, sleeve, lower, joint, end)
      this.arms.push({ upper, lower, joint, end, sleeve })
    }

    // Stick: shaft along local -Y from the grip (origin) to the heel, hook at the bottom.
    // A composite stick with the team's colour in its graphic (stick.ts); in fluo the older one,
    // with fluo stickers (a colour of their own per player) and a glowing grip.
    const fluo = glowing()
    if (!fluo) {
      // Too dark a stick colour (navy, black) wouldn't show on the black carbon: the shirt's then.
      const c = new THREE.Color(kit.stick)
      const accent = c.r * 0.3 + c.g * 0.59 + c.b * 0.11 < 0.25 ? kit.shirt : kit.stick
      this.stick.add(part(stickGeometry(accent, STICK_LEN), stickMaterial()))
    } else {
      // The same stick, its grip and pinstripe glowing pale violet and the band and toe in the
      // player's own fluo sticker colour; the carbon stays dark.
      const sticker = STICKERS[p.number % STICKERS.length]
      this.stick.add(part(glowStickGeometry(sticker, STICK_LEN), [stickMaterial(), fluoMat(FLUO.white, 0.6), fluoMat(sticker)]))
    }
    this.frame.add(this.stick)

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
      this.look = {
        shirt: kit.shirt,
        stripe: kit.stripe,
        trim: kit.trim,
        // The realistic kit: Gantoise's own shirt with its sponsors (not the fluo one).
        club: p.team === 0 && kit === KITS.north ? 'gantoise' : undefined,
        shorts: kit.shorts,
        socks: gk ? 0x1d1d1d : kit.socks,
        shoes: gk ? kit.shirt : p.team === 0 ? 0x1f3a66 : 0x1d1d1d,
        // Gantoise's keeper in orange pads and a black helmet; the visitors' in their keeper colour.
        gear: gk ? (glowing() ? (p.team === 0 ? FLUO_GEAR.home : FLUO_GEAR.away) : p.team === 0 ? 0xf47b20 : kit.shirt) : undefined,
        helmet: gk ? (p.team === 0 && !glowing() ? 0x1c1d21 : kit.shirt) : undefined,
        glow: glowing(),
        numberTex: numberTexture(p.number, kit.number),
        backTex: backTexture(p.number, p.name, kit.number),
        numberColor: kit.number,
        skin: look.skin,
        hair: look.hair,
        hairColor: look.hairColor,
        beard: look.beard,
        beardAmount: look.beardAmount,
        face: look.face,
        brows: look.brows,
        browShape: look.browShape,
        eyes: look.eyes,
        glove: gk ? undefined : look.glove,
        keeper: gk,
        stature: childStature(category().age, p.number),
      }
      this.template = template
      this.body = new ModelBody(template, this.look)
      this.bodies.set(template, this.body)
      this.frame.add(this.body.object)
      // Take the simple shapes out of the scene; the stick, aim arrow and shadow stay. Hidden
      // objects would still have their world matrices recomputed every frame (three.js updates
      // every child, visible or not). They are still posed (cheap): the arm and leg targets come
      // from the same code, and the spine's own matrix is updated by hand in `update`.
      this.frame.remove(this.spine, this.shorts, ...this.shortLegs)
      for (const l of [...this.legs, ...this.arms]) {
        for (const m of [l.upper, l.lower, l.joint, l.end, l.knee, l.sleeve]) if (m) this.frame.remove(m)
      }
    }
    this.hipH = this.body ? this.body.hipHeight : HIP_H
    this.fitStick()
  }

  /**
   * How far the hips come down for a pose's crouch (m, in the poses' metres). The poses are made for
   * a man's legs. A woman's hips are lower (0.87 m against 1.03) and a child's legs are short for its
   * height: the deepest crouches (a corner's injector, stopper and drag flick) brought them down
   * nearly kneeling or lying on the turf. A light bend stays as it is; what goes deeper is less.
   */
  private crouchOf(crouch: number): number {
    if ((this.size === 1 && this.hipH >= HIP_H) || crouch <= LIGHT_BEND) return crouch
    return LIGHT_BEND + (crouch - LIGHT_BEND) * (this.size === 1 ? 0.55 : 0.45)
  }

  /**
   * The body's size against the figure the poses were made for (ModelBody.size): 1 for the adults
   * and the simple shapes. The pose is worked out in that figure's metres and scaled to the body.
   */
  get size(): number {
    return this.body?.size ?? 1
  }

  /** The stick for the model's age: a child's is shorter (the stick is drawn scaled to it). */
  private fitStick(): void {
    this.stickLen = this.template?.age === 'child' ? CHILD_STICK : STICK_LEN
    this.stick.scale.setScalar(this.stickLen / STICK_LEN)
  }

  /** The model this player is drawn with (the realistic one or its low-poly version), or null for the simple shapes. */
  get model(): BodyTemplate | null {
    return this.template
  }

  /**
   * Draw this player with another model (the realistic one or its low-poly version). The body
   * made for each model is kept, so switching back and forth costs nothing after the first time.
   * Returns false when a new body had to be made (callers limit how many per frame).
   */
  /**
   * Free what was made for this player on the graphics card: their own materials (kit, skin, hair,
   * merged pieces), their number and name prints and the skeletons' bone textures, of every body
   * made (full and low-poly). Shared materials and the kit pictures stay. Each new match dresses
   * new models (another line-up), so without this every match left a few MB behind.
   */
  dispose(): void {
    const done = new Set<THREE.Material>()
    const drop = (o: THREE.Object3D) =>
      o.traverse((x) => {
        const mesh = x as THREE.SkinnedMesh
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
        for (const m of mats) {
          if (OWN_MATERIALS.has(m) && !done.has(m)) {
            done.add(m)
            m.dispose()
          }
        }
        if (mesh.isSkinnedMesh) mesh.skeleton?.dispose()
      })
    drop(this.root)
    for (const body of this.bodies.values()) drop(body.object)
    this.look?.numberTex.dispose()
    this.look?.backTex?.dispose()
  }

  useTemplate(t: BodyTemplate): boolean {
    if (!this.look || !this.body || t === this.template) return true
    let body = this.bodies.get(t)
    const made = !body
    if (!body) {
      body = new ModelBody(t, this.look)
      this.bodies.set(t, body)
    }
    this.frame.remove(this.body.object)
    this.frame.add(body.object)
    this.body = body
    this.template = t
    this.hipH = body.hipHeight
    this.fitStick()
    return !made
  }

  start(kind: Action['kind'], power: number, side: number, lift = 0): void {
    if (this.gk && (kind === 'pass' || kind === 'shot')) {
      this.keeperClear(power)
      return
    }
    const now = copyPose(this.pose)
    if (kind === 'pass' && this.setRole === 'inject') {
      this.action = {
        kind,
        t: 0,
        keys: [
          { at: 0, pose: now },
          { at: 0.1, pose: INJECT_PUSH },
          { at: 0.35, pose: INJECT_PUSH },
          { at: 0.8, pose: null },
        ],
        side,
        power,
        move: 'inject',
      }
      return
    }
    if (kind === 'pass') this.flickFor = 0
    if (kind === 'shot' && this.flickFor > 0) {
      this.flickFor = 0
      const end = copyPose(FLICK_END)
      // A higher flick: the stick finishes higher still.
      end.hy += lift * 0.4
      end.roll -= lift * 0.5
      this.action = {
        kind,
        t: 0,
        keys: [
          { at: 0, pose: now },
          { at: 0.07, pose: DRAG_RELEASE },
          { at: 0.2, pose: end },
          { at: 0.42, pose: end },
          { at: 0.85, pose: null },
        ],
        side,
        power,
        move: 'flick',
      }
      return
    }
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
      default:
        return
    }
    this.action = { kind, t: 0, keys, side, power }
  }

  /**
   * A keeper going for the ball (saved or not): `side` +1 = it passes on their right, `lateral` how
   * far to that side (m), `height` how high (m). Wide and low: a dive with the pads stacked; closer:
   * a kick save with the pad on that side; at the body: pads together; high: the glove (left) or
   * the stick (right) goes up.
   */
  keeperSave(side: number, lateral: number, height: number, power: number): void {
    if (!this.gk) return
    // Already diving (the ball deflected or was saved during the dive): finish the dive.
    if (this.action?.move === 'dive' && this.action.t < DIVE_HOLD) return
    const now = copyPose(this.pose)
    let move: KeeperMove
    let keys: Action['keys']
    if (height > 0.75) {
      move = 'glove'
      keys = [
        { at: 0, pose: now },
        { at: 0.1, pose: GK_HIGH[side] },
        { at: 0.45, pose: GK_HIGH[side] },
        { at: 0.8, pose: null },
      ]
    } else if (lateral > 0.45) {
      move = 'dive'
      keys = [
        { at: 0, pose: now },
        { at: DIVE_DOWN, pose: GK_DIVE[side] },
        { at: DIVE_HOLD, pose: GK_DIVE[side] },
        { at: DIVE_HOLD + DIVE_UP * 0.6, pose: GK_UP },
        { at: DIVE_HOLD + DIVE_UP + 0.25, pose: null },
      ]
    } else {
      move = lateral > 0.2 ? 'kick' : 'block'
      const save = copyPose(SAVE)
      if (move === 'kick') {
        save.tilt = -side * 0.32
        save.hz = side * 0.7
      } else {
        // Pads closed in front of the ball, the stick beside them.
        save.hz = 0.38
        save.crouch = 0.36
        save.lean = 0.62
      }
      keys = [
        { at: 0, pose: now },
        { at: 0.09, pose: save },
        { at: 0.4, pose: save },
        { at: 0.75, pose: null },
      ]
    }
    this.action = { kind: 'save', t: 0, keys, side, power, move, reach: lateral }
  }

  /** The keeper plays the ball away: a kick with the right pad (or gets up first after a dive). */
  private keeperClear(power: number): void {
    const a = this.action
    if (a?.move === 'dive') {
      // Still on the turf: no kick, but up a little sooner.
      if (a.t < DIVE_HOLD) a.t = DIVE_HOLD
      return
    }
    const now = copyPose(this.pose)
    this.action = {
      kind: 'pass',
      t: 0,
      keys: [
        { at: 0, pose: now },
        { at: 0.12, pose: GK_CLEAR },
        { at: 0.32, pose: GK_CLEAR },
        { at: 0.6, pose: null },
      ],
      side: 1,
      power,
      move: 'clear',
    }
  }

  /** How far into a dive the keeper is: 0 standing, 1 lying on the turf. */
  private diveAmount(): number {
    const a = this.action
    if (!a || a.move !== 'dive') return 0
    if (a.t < DIVE_DOWN) return smooth(a.t / DIVE_DOWN)
    if (a.t < DIVE_HOLD) return 1
    return 1 - smooth(Math.min(1, (a.t - DIVE_HOLD) / DIVE_UP))
  }

  /** Roll the drawn body onto its side and towards the ball for a dive (`dv` 0..1), or put it back. */
  private keeperFrame(dv: number): void {
    if (dv <= 0 && !this.framed) return
    const a = this.action
    const s = dv > 0 && a ? a.side : 0
    // Far enough over that the stretched pads reach where the ball passes.
    const off = Math.min(1.4, Math.max(0.75, (a?.reach ?? 0) + 0.15))
    this.frame.rotation.set(-s * DIVE_ROLL * dv, 0, 0)
    this.frame.position.set(0, DIVE_LIFT * dv * this.size, s * off * dv)
    this.frame.updateMatrix()
    this.framed = dv > 0
  }

  /** The pose the player holds when no action is playing. */
  private basePose(p: Player, match: Match, speed: number, ballLocal: THREE.Vector3, out: Pose): Pose {
    // A keeper stays in the ready crouch, also with the ball: a kick of the pad clears it.
    if (this.gk) return copyInto(out, GK_READY)
    // Penalty corner, before the injection: the injector and the stopper (the striker at the top of
    // the circle, straight in front of the goal).
    const r = match.phase === 'set' ? match.restart : null
    if (r?.kind === 'corner' && p.team === r.team) {
      if (p.index === match.taker) {
        this.setRole = 'inject'
        return copyInto(out, INJECT_READY)
      }
      if (match.cornerHold.has(p.index) && Math.abs(p.z) < 1) {
        this.setRole = 'stop'
        return copyInto(out, STOPPER)
      }
    }
    const isMe = p.index === match.controlled
    if (this.flickFor > 0 && (p.hasBall || match.windupOf(p.index) !== null || (isMe && (match.charging || match.passCharging)))) {
      // The drag flick's run-up: the ball drawn back beside the right foot in a long low stride.
      const windup = match.windupOf(p.index)
      const u = windup !== null ? smooth(windup) : isMe && match.charging ? match.shotPower : 0
      this.lunge = u
      return mix(DRAG_SET, DRAG_BACK, u, out)
    }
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
      // The top hand stays in front of the belly and turns the stick; the blade sweeps across in
      // front and to the right of the feet, the body low over the ball.
      copyInto(out, READY)
      out.hx = 0.74
      out.hy = 0.04
      out.hz = 0.12 + s * 0.24
      out.gx = 0.48
      out.gy = 0.82
      out.gz = -0.1 - s * 0.05
      out.roll = Math.tanh(Math.cos(this.dribble) * 3) * 1.25
      out.lean = 0.76
      out.crouch = 0.2
      out.rightT = 0.37
      return out
    }
    // Sprinting without the ball: stick in the right hand, left arm pumping.
    // Close to the ball the stance is low and ready; far from play the player stands taller.
    const near = Math.hypot(ballLocal.x, ballLocal.z)
    const alert = Math.min(1, Math.max(0, 1 - (near - 8) / 18))
    mix(RELAXED, READY, alert, out)
    if (match.phase === 'set' && speed < 1.5) {
      // Waiting for a restart: standing easy unless close to the ball or about to rush out at a
      // corner (the defenders on the back-line and the attackers round the circle stay ready).
      const ready = r?.kind === 'corner' && (match.isMasked(p.index) || (match.cornerHold.has(p.index) && near < 25)) ? 1 : Math.min(1, Math.max(0, 1 - (near - 6) / 8))
      const easy = (1 - ready) * (1 - speed / 1.5)
      if (easy > 0) {
        this.easy = easy
        mix(out, IDLE, easy, out)
        // The weight goes from one foot to the other every few seconds, each player on their own
        // rhythm; the head and shoulders follow a little.
        const t = this.idleT * 0.9 + this.waveDelay * 1.7
        this.sway = Math.sin(t) * 0.05 * easy
        out.tilt += Math.sin(t) * 0.05 * easy
        out.yaw += Math.sin(t * 0.37) * 0.12 * easy
        return out
      }
    }
    const run = Math.min(1, Math.max(0, (speed - 4.5) / 2.5))
    mix(out, RUN, run, out)
    out.hz += Math.sin(this.gait) * 0.06 * (1 - run)
    // The stick arm swings a little with the stride while sprinting.
    out.hx += Math.sin(this.gait) * 0.1 * run
    out.gx += Math.sin(this.gait) * 0.06 * run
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
    // body.pose works in the frame's world space: bring the root's world matrix up to date first.
    this.root.updateWorldMatrix(false, false)
    const dv = this.diveAmount()
    this.keeperFrame(dv)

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
        const ox = this.mvx
        const oz = this.mvz
        this.mvx += (dx / dt - this.mvx) * a
        this.mvz += (dz / dt - this.mvz) * a
        // Acceleration, turned into the body's frame: leaning into turns and into a sprint.
        const ax = (this.mvx - ox) / dt
        const az = (this.mvz - oz) / dt
        const c = Math.cos(this.shownFacing)
        const sn = Math.sin(this.shownFacing)
        const b = Math.min(1, dt * 4)
        this.accF += (ax * c + az * sn - this.accF) * b
        this.accR += (-ax * sn + az * c - this.accR) * b
      }
      this.lastX = p.x
      this.lastZ = p.z
    }
    // In the poses' metres (see `size`): a child runs with quicker, shorter strides.
    const size = this.size
    let speed = Math.hypot(this.mvx, this.mvz) / size
    if (speed < 0.15) speed = 0
    // Lying on the turf after a dive the legs don't run, whatever the keeper's spot does.
    if (dv > 0) speed *= 1 - dv
    const k = Math.min(1, speed / 3)
    const stride = strideFor(speed, _stride)
    this.gait += stride.rate * dt * Math.PI * 2
    for (let i = 0; i < 2; i++) footPhase(legPhase(this.gait, i), stride, _feet[i])
    this.dribble += dt * (6 + speed * 0.9)

    // Choose the pose: an action timeline if one is playing, else the base pose.
    const wasStopper = this.setRole === 'stop'
    this.setRole = null
    this.lunge = 0
    this.sway = 0
    this.easy = 0
    this.idleT += dt
    const base = this.basePose(p, match, speed, ballLocal, this.baseBuf)
    // The ball is in: the stopper's shot within the next seconds is a drag flick.
    if (wasStopper && this.setRole !== 'stop' && match.cornerExit !== 0) this.flickFor = FLICK_WINDOW
    else if (this.flickFor > 0) this.flickFor = Math.max(0, this.flickFor - dt)
    // Or whoever else took the injection and goes for the flick (sim: `cornerStriker`).
    if (match.cornerStriker === p.index && match.time < match.cornerStrikerUntil && p.hasBall) this.flickFor = Math.max(this.flickFor, 0.5)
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
    // A high save: up onto the toes.
    if (this.action?.move === 'glove') this.hop += 0.1 * Math.sin(Math.min(1, this.action.t / 0.6) * Math.PI)
    const rate = this.action ? 1 : 1 - Math.exp(-14 * dt)
    mix(this.pose, target, rate, this.pose)
    const ps = this.pose
    this.oneHand += (ps.oneHand - this.oneHand) * Math.min(1, dt * 10)

    // Hips.
    // The hips dip while a foot carries the body and float up in between (in the air when running).
    const dip = Math.max(_feet[0].load, _feet[1].load) * (0.015 + speed * 0.006) * Math.min(1, speed / 1.2)
    // Leaning into a turn: the body banks towards the inside (as far as the sideways pull asks,
    // up to about 17°): the hips move in over the feet and the back tilts with them. Speeding up
    // bends the body forward; braking straightens it.
    const moving = Math.min(1, speed / 2) * (1 - this.kneel)
    const bank = Math.max(-0.3, Math.min(0.3, Math.atan(this.accR / 9.81))) * moving
    const drive = Math.max(-0.16, Math.min(0.22, this.accF * 0.03)) * moving
    this.P.set(ps.shift * 0.6, this.hipH - this.crouchOf(ps.crouch) - (this.gk ? 0.04 : 0) - dip - 0.012 * k, Math.sin(bank) * this.hipH * 0.7 + this.sway)
    // Celebrations: a jump lifts the whole body; a knee slide brings the hips down to the knees.
    const standingY = this.P.y
    this.P.y += this.hop
    if (this.kneel > 0) this.P.y += (this.hipH * 0.56 - this.P.y) * this.kneel
    // The stick poses are made for a standing player: a raised stick goes up and down with the
    // body (and back with the shoulders as the body leans back on the knees), or it would hang
    // in the air above a kneeling player.
    const bodyRise = this.P.y - standingY
    const bodyBack = -0.18 * this.kneel
    this.shorts.position.set(this.P.x, this.P.y - 0.035, this.P.z)
    this.shorts.rotation.set(0, ps.yaw * 0.3, -(ps.lean + k * 0.08) * 0.25)

    // Upper body.
    this.spine.position.copy(this.P)
    const spineTilt = ps.tilt + Math.sin(this.gait) * 0.04 * k + bank * 0.4
    const spineYaw = ps.yaw + Math.sin(this.gait) * 0.08 * k * (1 - this.oneHand * 0.3)
    // On the knees the back leans backwards, arms in the air.
    const spineLean = ps.lean + k * 0.08 + drive + (-0.3 - ps.lean - k * 0.08) * this.kneel
    this.spine.rotation.set(spineTilt, spineYaw, -spineLean, 'YZX')
    this.spine.updateMatrix()
    // Head keeps an eye on the ball.
    const look = Math.atan2(-ballLocal.z, ballLocal.x) - ps.yaw
    // Celebrating or lining up, the head looks ahead instead of at the ball.
    this.headYaw = Math.max(-0.9, Math.min(0.9, look)) * (1 - this.cheerW)
    this.head.rotation.set(0, this.headYaw, ps.lean * 0.6)

    // Stick from the pose: heel at H, shaft pointing toward the grip hint.
    this.H.set(ps.hx + bodyBack + this.reachOut(ps.hy), ps.hy + bodyRise, ps.hz)
    this.G.set(ps.gx + bodyBack, ps.gy + bodyRise, ps.gz)
    _dir.subVectors(this.H, this.G).normalize()
    // The stick's length in the poses' metres.
    const stickLen = this.stickLen / size
    this.G.copy(this.H).addScaledVector(_dir, -stickLen)
    if (this.body) this.bendToStick(spineLean, dt, stickLen)
    if (this.body && this.oneHand < 0.5) {
      // The model's arms are shorter than the simple rig's: tilt the stick (blade stays put)
      // until the top hand's fist, just below the end of the shaft, is within reach.
      // (The left shoulder of the last pose, moved with the hips since.)
      const shoulder = this.shoulder.copy(this.body.shoulders[0]).sub(this.posedHip).add(this.P)
      const reach = this.body.armReach * 0.95
      const fistLen = stickLen - TOP_GRIP
      for (let i = 0; i < 8; i++) {
        this.tgt.copy(this.H).addScaledVector(_dir, -fistLen)
        const d = this.tgt.distanceTo(shoulder)
        if (d <= reach) break
        this.tgt.sub(shoulder).multiplyScalar(reach / d).add(shoulder)
        _dir.subVectors(this.H, this.tgt).normalize()
      }
      this.G.copy(this.H).addScaledVector(_dir, -stickLen)
    }
    this.stick.position.copy(this.G).multiplyScalar(size)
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
          // Free left arm pumping with the stride; a keeper holds the glove out in front.
          if (this.gk) this.keeperGlove(dv)
          else {
            // Standing easy at a restart the arm hangs loosely instead.
            const swing = 1 - this.easy
            this.free.set(Math.sin(this.gait) * 0.3 * swing + 0.06, -0.42 - 0.08 * this.easy, -0.08).add(this.S)
          }
          if (this.cheerW > 0.001) this.freeArm(this.free)
          this.tgt.lerp(this.free, this.oneHand)
        }
      } else {
        // (Not `_dir`: the left arm's IK just reused it.)
        this.tgt.copy(this.G).addScaledVector(this.shaftT, Math.max(0.06, ps.rightT * stickLen))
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
    // The drag flick's long low stride: the left foot far forward, the right one back.
    const flickT = this.action?.move === 'flick' ? this.action.t : -1
    const lunge = flickT >= 0 ? 1 - smooth(Math.min(1, Math.max(0, (flickT - 0.42) / 0.43))) : this.lunge
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1
      const leg = this.legs[i]
      this.hip.set(this.P.x, this.P.y - 0.06, this.P.z + side * (this.gk ? 0.13 : 0.1))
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
      // A foot on the ground stays where it was put down; once lifted it eases back to its stride.
      const pl = this.plant[i]
      if (foot.load > 0 && speed > 0.3 && !jumped && this.hop === 0 && this.kneel === 0 && dt > 0) {
        const c = Math.cos(this.shownFacing)
        const sn = Math.sin(this.shownFacing)
        // (On the turf in metres; the foot in the poses' metres.)
        if (!pl.on) {
          pl.on = true
          pl.x = p.x + (fx * c - fz * sn) * size
          pl.z = p.z + (fx * sn + fz * c) * size
        }
        const wx = (pl.x - p.x) / size
        const wz = (pl.z - p.z) / size
        const lx = wx * c + wz * sn
        const lz = -wx * sn + wz * c
        if (Math.hypot(lx - fx, lz - fz) > 0.3) {
          // Too far from where the stride wants it (a sharp turn): a quick step to put it down again.
          pl.x = p.x + (fx * c - fz * sn) * size
          pl.z = p.z + (fx * sn + fz * c) * size
          pl.ox = 0
          pl.oz = 0
        } else {
          pl.ox = lx - fx
          pl.oz = lz - fz
        }
      } else {
        pl.on = false
        const e = jumped ? 1 : Math.min(1, dt * 10)
        pl.ox -= pl.ox * e
        pl.oz -= pl.oz * e
      }
      fx += pl.ox
      fz += pl.oz
      const move = this.action?.move
      if (move === 'kick' && side === this.action?.side) {
        // Kick save: the pad on the ball side shoots out, as far as the ball is wide.
        const u = Math.sin(Math.min(1, (this.action?.t ?? 0) / 0.45) * Math.PI)
        const reach = Math.min(1, (this.action?.reach ?? 0.4) / 0.45)
        fx += 0.3 * u
        fz += side * 0.62 * reach * u
        fy += 0.18 * u
      } else if (move === 'block') {
        // Pads together in front of the ball.
        const u = Math.sin(Math.min(1, (this.action?.t ?? 0) / 0.55) * Math.PI)
        fz += (side * 0.07 - fz) * u
      } else if (move === 'clear' && side > 0) {
        // Kick clearance with the right pad: back a little, then through and up.
        const t = Math.min(1, (this.action?.t ?? 0) / 0.42)
        const u = Math.sin(t * Math.PI)
        fx += 0.6 * u - 0.18 * Math.sin(Math.min(1, t * 3) * Math.PI)
        fy += 0.3 * u
        fz -= 0.1 * u
      }
      if (lunge > 0) fx += (i === 0 ? 0.45 : -0.3) * lunge
      if (dv > 0) {
        // Dive: legs straight and together (stacked once the frame lies on its side).
        fx += (0.05 - fx) * dv
        fz += (side * 0.085 - fz) * dv
        fy += (0.05 - fy) * dv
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
      // Shorts legs to above the knee; under a skirt only to above its hem.
      this.tgt.copy(this.hip).lerp(this.mid, this.skirt ? 0.3 : 0.42)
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
      // (The vectors and arrays are this rig's own, kept until the next update.)
      const bp = (this.bodyPose ??= { hip: this.P, lean: 0, yaw: 0, tilt: 0, headYaw: 0, hands: this.handT, feet: this.footT, footPitch: this.footPitch, shaft: this.shaftT, grip: this.gripT, palms: this.palmT })
      bp.lean = spineLean + this.reachLean
      bp.yaw = spineYaw
      bp.tilt = spineTilt
      bp.headYaw = this.headYaw
      this.posePending = true
    }
  }

  /**
   * Put the pose of the last `update` on the body's bones: the costly part of posing (the body's
   * IK and its bone matrices). Left out for a figure the camera can't see (Actors.pose), so
   * everything else (timers, stride, actions, smoothing) still runs every frame and the figure
   * is right the moment it comes into view.
   */
  finishPose(): void {
    if (!this.posePending || !this.body || !this.bodyPose) return
    this.posePending = false
    this.body.pose(this.frame, this.bodyPose)
    this.posedLean = this.bodyPose.lean
    this.posedHip.copy(this.P)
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

  /** The keeper's free left glove (into `this.free`): out in front, or where a save takes it. */
  private keeperGlove(dv: number): void {
    // Lining up or celebrating the glove hangs at the side (`freeArm` takes it from there).
    const ready = 1 - this.cheerW
    this.free.set(0.05 + (KEEPER_GLOVE.x - 0.05) * ready, -0.42 + (KEEPER_GLOVE.y + 0.42) * ready + Math.sin(this.gait) * 0.02, -0.08 + (KEEPER_GLOVE.z + 0.08) * ready).add(this.S)
    const a = this.action
    if (a?.move === 'dive') this.free.lerp(DIVE_GLOVE[a.side], dv)
    else if (a?.move === 'glove' && a.side < 0) {
      const u = a.t < 0.1 ? a.t / 0.1 : a.t < 0.45 ? 1 : Math.max(0, 1 - (a.t - 0.45) / 0.3)
      this.free.lerp(KEEPER_HIGH_GLOVE, smooth(u))
    }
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
  private bendToStick(spineLean: number, dt: number, stickLen: number): void {
    const body = this.body as ModelBody
    let want = 0
    if (this.oneHand < 0.5) {
      const reach = body.armReach * 0.95
      // Blade to left shoulder: the stick may tilt, so only the length counts. The bottom hand
      // grips a fist below the top one; its shoulder must reach that point on the shaft.
      const topFar = stickLen - TOP_GRIP + reach
      const low = this.tgt.copy(this.H).addScaledVector(_dir, -(stickLen - TOP_GRIP - 0.1))
      const lowReach = body.armReach * 0.92
      const fits = (extra: number) => {
        // Turn each shoulder about the hips by the change in lean since the last pose (and move
        // it with the hips: after a while off camera they may be somewhere else).
        const d = spineLean + extra - this.posedLean
        const c = Math.cos(d)
        const s = Math.sin(d)
        const was = this.posedHip
        for (let i = 0; i < 2; i++) {
          const sh = body.shoulders[i]
          const rx = sh.x - was.x
          const ry = sh.y - was.y
          const x = this.P.x + rx * c + ry * s
          const y = this.P.y - rx * s + ry * c
          const z = sh.z - was.z + this.P.z
          if (i === 0 ? Math.hypot(x - this.H.x, y - this.H.y, z - this.H.z) > topFar : Math.hypot(x - low.x, y - low.y, z - low.z) > lowReach) return false
        }
        return true
      }
      while (want < MAX_REACH_LEAN && !fits(want)) want = Math.min(MAX_REACH_LEAN, want + 0.05)
    }
    this.reachLean += (want - this.reachLean) * (dt === 0 ? 1 : Math.min(1, dt * 8))
  }

  /**
   * How much further forward (the poses' metres) a smaller player puts the stick's heel when it is
   * on the turf. The game plays the ball STICK_REACH in front of every player, and the poses put the
   * blade there for the figure they were made for; scaled down to a child the blade fell 15 cm
   * short of the ball at a free hit or a push-in. So the blade reaches out to the ball, and the arms
   * and the back follow (`bendToStick`). Nothing for the adults, and nothing for a raised stick.
   */
  private reachOut(heelY: number): number {
    const size = this.size
    if (size === 1 || this.gk) return 0
    return ((STICK_REACH * (1 - size)) / size) * Math.max(0, Math.min(1, 1 - heelY / 0.5))
  }

  /** The stick heel in world space (where the ball sits while dribbling). */
  bladeWorld(out: THREE.Vector3): THREE.Vector3 {
    const size = this.size
    return out.set((this.pose.hx + this.reachOut(this.pose.hy)) * size + 0.14 * (this.stickLen / STICK_LEN), 0.12, this.pose.hz * size).applyMatrix4(this.root.matrix)
  }
}
