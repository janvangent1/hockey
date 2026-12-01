/**
 * Tennis and padel at Gantoise, in the spirit of Switch Sports: the player runs to the ball
 * (or is helped there), presses one button to swing, and the moment of the swing decides where
 * the ball goes (early = cross-court, late = down the line); the stick can also aim.
 *
 * Everything here is in the court's own frame, in metres: x across the court, y up, z along it.
 * The net is at z = 0. Team 0 (the player's team) is on the near side, z < 0, facing +z; team 1
 * on the far side. Nothing here draws; see view.ts.
 */

import type { InputActions } from '../sim/types'

export type Sport = 'tennis' | 'padel'
export type TeamId = 0 | 1

export interface CourtSpec {
  sport: Sport
  /** Half the court's length (net to baseline). */
  halfLen: number
  /** Half the width that is in play (tennis singles lines, padel wall to wall). */
  halfWid: number
  /** Distance from the net to the service line. */
  serviceLine: number
  /** Net height in the middle and at the posts. */
  netH: number
  netPostH: number
  /** Padel: glass and mesh walls round the court. */
  walls: boolean
  /** Ball radius (drawn a little bigger in view.ts). */
  ballR: number
  /** Bounce: how much height (vertical) and speed (along the ground) a bounce keeps. */
  bounceUp: number
  bounceAlong: number
}

export const COURTS: Record<Sport, CourtSpec> = {
  tennis: { sport: 'tennis', halfLen: 11.885, halfWid: 4.115, serviceLine: 6.4, netH: 0.914, netPostH: 1.07, walls: false, ballR: 0.033, bounceUp: 0.74, bounceAlong: 0.74 },
  padel: { sport: 'padel', halfLen: 10, halfWid: 5, serviceLine: 6.95, netH: 0.88, netPostH: 0.92, walls: true, ballR: 0.033, bounceUp: 0.72, bounceAlong: 0.72 },
}

/** Padel walls: glass at the ends (3 m, with 1 m of mesh above) and on the sides near the ends. */
const BACK_GLASS = 3
const BACK_TOP = 4
const SIDE_TOP = 3
/** On the sides, glass covers the first 4 m from each end; the middle is mesh (a duller bounce). */
const SIDE_GLASS = 4

const G = 9.81
/** Air drag on a tennis/padel ball: a = -K |v| v. */
const DRAG = 0.018
const SUB = 1 / 240

export interface Ball {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  /** False while it is in a player's hand (serve) or gone. */
  live: boolean
}

export type BallEvent =
  | { kind: 'ground'; x: number; z: number; speed: number }
  | { kind: 'wall'; side: TeamId; glass: boolean }
  | { kind: 'net' }
  | { kind: 'out' }

function sideOf(z: number): TeamId {
  return z < 0 ? 0 : 1
}

/** Net height at a point across the court (it sags towards the middle). */
function netHeight(c: CourtSpec, x: number): number {
  const edge = c.walls ? c.halfWid : c.halfWid + 1.37
  const u = Math.min(1, Math.abs(x) / edge)
  return c.netH + (c.netPostH - c.netH) * u * u
}

/**
 * Move the ball `dt` seconds, in small steps. Calls `on` for every bounce, wall, net touch, or
 * when the ball leaves the court for good.
 */
export function stepBall(c: CourtSpec, b: Ball, dt: number, on?: (e: BallEvent) => void): void {
  if (!b.live) return
  let left = dt
  while (left > 1e-9) {
    const h = Math.min(SUB, left)
    left -= h
    const sp = Math.hypot(b.vx, b.vy, b.vz)
    const rolling = b.y <= c.ballR + 1e-5 && b.vy === 0
    b.vx -= DRAG * sp * b.vx * h
    b.vz -= DRAG * sp * b.vz * h
    if (rolling) {
      // Rolling along the ground: friction slows it.
      b.vx *= 1 - 1.6 * h
      b.vz *= 1 - 1.6 * h
    } else b.vy -= (G + DRAG * sp * b.vy) * h
    const pz = b.z
    b.x += b.vx * h
    b.y += b.vy * h
    b.z += b.vz * h
    // Net: crossing z = 0 below the top of the net.
    if ((pz < 0) !== (b.z < 0) && Math.abs(b.x) < (c.walls ? c.halfWid : c.halfWid + 1.4) && b.y - c.ballR < netHeight(c, b.x)) {
      b.z = pz < 0 ? -c.ballR : c.ballR
      b.vz = -b.vz * 0.12
      b.vx *= 0.4
      b.vy *= 0.3
      on?.({ kind: 'net' })
    }
    // Ground.
    if (b.y < c.ballR && b.vy < 0) {
      b.y = c.ballR
      const speed = Math.hypot(b.vx, b.vz)
      if (-b.vy < 0.6) {
        // Too little left to bounce: it rolls from here.
        b.vy = 0
      } else {
        b.vy = -b.vy * c.bounceUp
        b.vx *= c.bounceAlong
        b.vz *= c.bounceAlong
        on?.({ kind: 'ground', x: b.x, z: b.z, speed })
      }
    }
    if (c.walls) {
      // Ends.
      if (Math.abs(b.z) > c.halfLen - c.ballR && Math.sign(b.vz) === Math.sign(b.z)) {
        if (b.y < BACK_TOP) {
          const glass = b.y < BACK_GLASS
          b.z = Math.sign(b.z) * (c.halfLen - c.ballR)
          b.vz = -b.vz * (glass ? 0.72 : 0.35)
          b.vx *= glass ? 0.9 : 0.6
          on?.({ kind: 'wall', side: sideOf(b.z), glass })
        } else if (Math.abs(b.z) > c.halfLen + 0.3) {
          b.live = false
          on?.({ kind: 'out' })
          return
        }
      }
      // Sides.
      if (Math.abs(b.x) > c.halfWid - c.ballR && Math.sign(b.vx) === Math.sign(b.x)) {
        if (b.y < SIDE_TOP) {
          const glass = Math.abs(b.z) > c.halfLen - SIDE_GLASS
          b.x = Math.sign(b.x) * (c.halfWid - c.ballR)
          b.vx = -b.vx * (glass ? 0.72 : 0.35)
          b.vz *= glass ? 0.9 : 0.6
          on?.({ kind: 'wall', side: sideOf(b.z), glass })
        } else if (Math.abs(b.x) > c.halfWid + 0.3) {
          b.live = false
          on?.({ kind: 'out' })
          return
        }
      }
    } else if (Math.abs(b.z) > c.halfLen + 9 || Math.abs(b.x) > c.halfWid + 6) {
      // Tennis: past the fence round the court.
      b.live = false
      on?.({ kind: 'out' })
      return
    }
  }
}

/* ------------------------------------------------------------------ shots */

export type ShotKind = 'flat' | 'lob' | 'smash' | 'serve'

/**
 * Horizontal speed (m/s) per shot and sport, at middle power. Well below the real thing, so
 * there is time to get in place and aim. A full charge adds about a third, a tap takes a third off.
 */
const SPEED: Record<Sport, Record<ShotKind, number>> = {
  tennis: { flat: 12.5, lob: 8, smash: 17, serve: 14 },
  padel: { flat: 10, lob: 7, smash: 13.5, serve: 11 },
}
/** Holding the button this long gives full power (s). */
export const FULL_CHARGE = 0.9

/**
 * Velocity that sends the ball from `from` to land at (tx, tz): speed along the ground about
 * `vh`, lowered as needed so the ball clears the net by `clear` metres. Uses the real flight
 * (with drag), found by a few rounds of correction.
 */
export function solveShot(c: CourtSpec, from: { x: number; y: number; z: number }, tx: number, tz: number, vh: number, clear: number): { vx: number; vy: number; vz: number } {
  const dx = tx - from.x
  const dz = tz - from.z
  const d = Math.hypot(dx, dz) || 1
  const ux = dx / d
  const uz = dz / d
  let speed = vh
  let best = { vx: ux * speed, vy: 2, vz: uz * speed }
  for (let attempt = 0; attempt < 14; attempt++) {
    let reach = d
    for (let k = 0; k < 6; k++) {
      const t = reach / speed
      const vy = (0.5 * G * t * t - from.y) / t
      const v = { vx: ux * speed, vy, vz: uz * speed }
      const r = flight(c, from, v)
      best = v
      if (r.land <= 0) break
      reach *= d / r.land
    }
    const r = flight(c, from, best)
    // Clear the net if the shot crosses it.
    if (!r.crossed || r.atNet >= clear) return best
    speed *= 0.92
  }
  return best
}

/** Fly a shot without walls: where it first lands (distance along the ground) and its height at the net. */
function flight(c: CourtSpec, from: { x: number; y: number; z: number }, v: { vx: number; vy: number; vz: number }): { land: number; atNet: number; crossed: boolean } {
  const b = { x: from.x, y: from.y, z: from.z, vx: v.vx, vy: v.vy, vz: v.vz }
  let atNet = Infinity
  let crossed = false
  const h = 1 / 120
  for (let i = 0; i < 1200; i++) {
    const sp = Math.hypot(b.vx, b.vy, b.vz)
    b.vx -= DRAG * sp * b.vx * h
    b.vz -= DRAG * sp * b.vz * h
    b.vy -= (G + DRAG * sp * b.vy) * h
    const pz = b.z
    b.x += b.vx * h
    b.y += b.vy * h
    b.z += b.vz * h
    if ((pz < 0) !== (b.z < 0)) {
      crossed = true
      atNet = b.y - netHeight(c, b.x)
    }
    if (b.y <= 0) return { land: Math.hypot(b.x - from.x, b.z - from.z), atNet, crossed }
  }
  return { land: 0, atNet, crossed }
}

/* ------------------------------------------------------------------ players */

export interface RPlayer {
  team: TeamId
  /** Doubles: 0 plays the right half (as seen by the player), 1 the left. Singles: 0. */
  slot: number
  human: boolean
  x: number
  z: number
  vx: number
  vz: number
  /** Direction the player faces (radians, atan2 of z and x). */
  facing: number
  /** Swing under way: time since it started, what kind, forehand or backhand, and whether it hit. */
  swing: { t: number; kind: ShotKind; fore: boolean; hit: boolean } | null
  /** Serve under way: time since the toss. */
  toss: number | null
  /** Where the player is heading (AI or help). */
  goalX: number
  goalZ: number
  /** AI: seconds before it reacts to a new shot. */
  wait: number
  /** Power of the swing under way or of the serve being tossed (0..1). */
  power: number
  /** A person's shot being prepared (button pressed), or null. */
  charge: Charge | null
  /** Where this person's swing under way was aimed (kept from the charge until contact). */
  aim: { x: number; z: number } | null
}

/** The human's shot being prepared: how long the button is held, what kind, and where it is aimed. */
export interface Charge {
  t: number
  kind: 'flat' | 'lob'
  /** Where the ball is aimed: court coordinates on the other side. */
  x: number
  z: number
}

export interface RacketLevel {
  /** Running speed of the computer players (m/s). */
  speed: number
  /** Delay before reacting to a shot (s). */
  reaction: number
  /** Spread of their shots (m). */
  error: number
  /** How deep and wide they aim (0..1). */
  aim: number
  /** Chance a computer serve is a fault. */
  fault: number
  /** Chance a computer shot goes into the net or out, before stretching and hard balls add to it. */
  miss: number
}

export const RACKET_LEVELS: Record<'easy' | 'normal' | 'hard', RacketLevel> = {
  easy: { speed: 3.6, reaction: 0.42, error: 1.4, aim: 0.45, fault: 0.12, miss: 0.15 },
  normal: { speed: 4.2, reaction: 0.32, error: 1.1, aim: 0.6, fault: 0.08, miss: 0.12 },
  hard: { speed: 5.2, reaction: 0.2, error: 0.6, aim: 0.95, fault: 0.05, miss: 0.05 },
}

/** Human running speed (m/s) and how close the ball must come to be hit (m, with the racket). */
const HUMAN_SPEED = 5.2
const REACH = 1.6
/** The player's racket reaches a little further than the computer's: running there yourself is hard enough. */
const HUMAN_REACH = 1.95
/** A swing lasts this long; the racket can meet the ball in this part of it. */
const SWING_TIME = 0.42
const SWING_FROM = 0.04
const SWING_TO = 0.32
const SWING_SWEET = 0.17
/** Serve: when the tossed ball is at its highest, and when it has dropped too far to hit (s). */
const TOSS_TOP = 0.56
const TOSS_END = 1.05

/* ------------------------------------------------------------------ score */

/**
 * A message after a rally. `text` and `good` are as seen from team 0; `team` (who won the point,
 * game or match) and `kind` let other screens say it from their side (see `messageFor`).
 */
export type Message = { text: string; good: boolean; team?: TeamId; kind?: 'point' | 'game' | 'match'; why?: boolean } | null

export interface RacketEvent {
  kind: 'hit' | 'bounce' | 'wall' | 'net' | 'point' | 'game' | 'match' | 'fault'
  power?: number
  /** For point / game / match: who won it; for a hit: who hit. */
  team?: TeamId
  glass?: boolean
}

type Phase = 'serve' | 'rally' | 'over' | 'done'
const PHASES: Phase[] = ['serve', 'rally', 'over', 'done']
const SHOTS: ShotKind[] = ['flat', 'lob', 'smash', 'serve']

/** The game as the maker of an online room sends it (see `makeSnapshot`). */
export interface RacketSnapshot {
  b: number[]
  p: number[][]
  s: number[]
  m: Message
  e: RacketEvent[]
}

export class RacketGame {
  readonly court: CourtSpec
  readonly players: RPlayer[] = []
  readonly ball: Ball = { x: 0, y: 1, z: 0, vx: 0, vy: 0, vz: 0, live: false }
  /** Points in the current game, games won. */
  readonly points: [number, number] = [0, 0]
  readonly games: [number, number] = [0, 0]
  /** Games needed to win the match. */
  readonly target: number
  phase: Phase = 'serve'
  /** Who serves this game (team) and, in doubles, which of its players. */
  serveTeam: TeamId = 0
  private serveTurn = [0, 0]
  /** Second serve after a fault. */
  secondServe = false
  message: Message = null
  /** Things that happened this step, for sound and effects. */
  readonly events: RacketEvent[] = []
  winner: TeamId | null = null
  /** Rally state. */
  private lastHitter: TeamId | null = null
  private bounces = 0
  private serving = false
  private netTouched = false
  private overT = 0
  /** Side (sign of x) of the service box the current serve must land in. */
  private serveBox = 1
  private serveDelay = 0
  /** The ball's path for the AI, predicted after each shot or bounce. */
  private path: { x: number; y: number; z: number; t: number; bounced: number }[] = []
  private pathT = 0
  private rand: () => number

  constructor(
    readonly sport: Sport,
    private readonly level: RacketLevel,
    games: number,
    seed = Date.now() % 100000,
  ) {
    this.court = COURTS[sport]
    this.target = games
    let s = seed >>> 0 || 1
    this.rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0
      return s / 4294967296
    }
    const doubles = sport === 'padel'
    for (const team of [0, 1] as const) {
      for (let slot = 0; slot < (doubles ? 2 : 1); slot++) {
        this.players.push({ team, slot, human: team === 0 && slot === 0, x: 0, z: 0, vx: 0, vz: 0, facing: team === 0 ? Math.PI / 2 : -Math.PI / 2, swing: null, toss: null, goalX: 0, goalZ: 0, wait: 0, power: 0.5, charge: null, aim: null })
      }
    }
    this.setUpServe()
  }

  get doubles(): boolean {
    return this.sport === 'padel'
  }

  /** The player who serves now. */
  get server(): RPlayer {
    return this.teamPlayers(this.serveTeam)[this.doubles ? this.serveTurn[this.serveTeam] : 0]
  }

  /** Which player is steered on this screen (0 alone; online, the player of this seat). */
  meIndex = 0

  /** The player steered on this screen. */
  get me(): RPlayer {
    return this.players[this.meIndex]
  }

  /** The shot this screen's player is preparing (for the aim line and the power meter). */
  get charge(): Charge | null {
    return this.me.charge
  }

  /** Online: which players people steer (the rest is the computer). */
  setHumans(indices: number[]): void {
    this.players.forEach((p, i) => (p.human = indices.includes(i)))
  }

  teamPlayers(team: TeamId): RPlayer[] {
    return this.players.filter((p) => p.team === team)
  }

  /** "Right" half for a team, as seen by its players: team 0 faces +z, so its right is -x. */
  private rightSign(team: TeamId): number {
    return team === 0 ? -1 : 1
  }

  /** Serving from the right (deuce) half on even point totals. */
  private get fromRight(): boolean {
    return (this.points[0] + this.points[1]) % 2 === 0
  }

  /** Score as shown: "15", "40", "AV" (advantage) per team. */
  pointText(team: TeamId): string {
    const [a, b] = team === 0 ? this.points : [this.points[1], this.points[0]]
    if (a >= 3 && b >= 3) return a === b ? '40' : a > b ? 'AV' : '40'
    return ['0', '15', '30', '40'][Math.min(a, 3)]
  }

  /* -------------------------------------------------------------- serve */

  private setUpServe(): void {
    const c = this.court
    this.phase = 'serve'
    this.ball.live = false
    this.lastHitter = null
    this.bounces = 0
    this.serving = false
    this.netTouched = false
    this.serveDelay = this.server.human ? 0 : 1.1
    const right = this.fromRight
    for (const team of [0, 1] as const) {
      const dir = team === 0 ? -1 : 1
      const rs = this.rightSign(team)
      const players = this.teamPlayers(team)
      players.forEach((p, i) => {
        p.swing = null
        p.toss = null
        p.vx = p.vz = 0
        p.facing = team === 0 ? Math.PI / 2 : -Math.PI / 2
        if (team === this.serveTeam && p === this.server) {
          // Behind the baseline, on the serving half.
          p.x = rs * (right ? 1 : -1) * (this.doubles ? 2.5 : 0.8)
          p.z = dir * (c.halfLen + 0.4)
        } else if (team === this.serveTeam) {
          // Padel partner of the server: at the net on the other half.
          p.x = -rs * (right ? 1 : -1) * 2.5
          p.z = dir * 3
        } else if (this.doubles) {
          // Receiving pair: the receiver diagonal to the server, deep; the partner a little further up.
          const receiving = i === (right ? 0 : 1)
          const half = p.slot === 0 ? rs : -rs
          p.x = half * 2.5
          p.z = dir * (receiving ? c.halfLen - 0.8 : c.halfLen - 3)
        } else {
          // Singles receiver: diagonal to the server, near the baseline.
          p.x = rs * (right ? 1 : -1) * 2.6
          p.z = dir * (c.halfLen + 0.6)
        }
        p.goalX = p.x
        p.goalZ = p.z
      })
    }
    // Doubles: the receiving players keep their halves; slot 0 on the right half.
    const ball = this.ball
    const s = this.server
    ball.x = s.x
    ball.z = s.z
    ball.y = 1
    ball.vx = ball.vy = ball.vz = 0
  }

  /** The serve leaves the racket. */
  private launchServe(): void {
    const c = this.court
    const s = this.server
    const dir = s.team === 0 ? 1 : -1
    // Diagonal: from the right half to the receiver's right half, i.e. across.
    const boxSign = -Math.sign(s.x || 1)
    this.serveBox = boxSign
    const y = c.sport === 'tennis' ? 2.55 : 0.8
    const from = { x: s.x, y, z: s.z + dir * 0.4 }
    let tx = boxSign * c.halfWid * 0.5
    let tz = dir * c.serviceLine * 0.72
    let speed = SPEED[c.sport].serve * (this.secondServe ? 0.85 : 1)
    if (s.human && s.charge) {
      // Where the player aimed; a well-timed serve is hard and lands close to the aim.
      const off = 1 - s.power
      tx = s.charge.x + (this.rand() - 0.5) * (0.2 + 1.2 * off)
      tz = s.charge.z + (this.rand() - 0.5) * (0.2 + 1.6 * off)
      speed *= 0.7 + 0.5 * s.power
      s.charge = null
    } else if (this.rand() < this.level.fault * (this.secondServe ? 0.5 : 1)) {
      // A computer fault: long or wide.
      if (this.rand() < 0.5) tz = dir * (c.serviceLine + 0.6 + this.rand() * 0.8)
      else tx = boxSign * (c.halfWid + 0.4)
    } else {
      tx += (this.rand() - 0.5) * c.halfWid * 0.5
    }
    const v = solveShot(c, from, tx, tz, speed, 0.15)
    Object.assign(this.ball, from, v, { live: true })
    s.toss = null
    this.lastHitter = s.team
    this.bounces = 0
    this.serving = true
    this.netTouched = false
    this.phase = 'rally'
    s.swing = { t: SWING_SWEET, kind: 'serve', fore: true, hit: true }
    this.events.push({ kind: 'hit', power: 1, team: s.team })
    this.predict()
  }

  /* -------------------------------------------------------------- input */

  /** Serve power from the moment of the second press: best at the top of the toss. */
  servePower(toss: number): number {
    return clamp(1 - Math.abs(toss - TOSS_TOP) / 0.42, 0.15, 1)
  }


  /**
   * While the button is held the stick aims: left/right across the court, up/down deeper or
   * shorter (for a serve: within the service box). Without the stick: deep in the middle.
   */
  private aimCharge(me: RPlayer, input: InputActions): void {
    const ch = me.charge as Charge
    const c = this.court
    const ax = clamp(input.moveX, -1, 1)
    const ay = clamp(input.moveY, -1, 1)
    // Each player looks at the court from behind their own baseline: right on the stick is their
    // right, up is towards the other side.
    const rs = this.rightSign(me.team)
    const dir = me.team === 0 ? 1 : -1
    if (this.phase === 'serve') {
      const box = -Math.sign(me.x || 1)
      ch.x = clamp(box * c.halfWid * 0.5 + rs * ax * c.halfWid * 0.45, box > 0 ? 0.3 : -c.halfWid + 0.3, box > 0 ? c.halfWid - 0.3 : -0.3)
      ch.z = dir * c.serviceLine * (0.7 + 0.2 * ay)
      return
    }
    ch.x = rs * ax * c.halfWid * 0.85
    const deep = ch.kind === 'lob' ? 0.82 : 0.62
    ch.z = dir * c.halfLen * clamp(deep + 0.28 * ay, 0.3, 0.92)
  }

  /**
   * One step of the game. `input`: the controls of this screen's player. Online the maker passes
   * `others`: the controls of the other people, by player index.
   */
  step(dt: number, input: InputActions, others?: Map<number, InputActions>): void {
    this.events.length = 0
    const inputs = this.players.map((p, i) => (!p.human ? null : i === this.meIndex ? input : (others?.get(i) ?? null)))
    const c = this.court

    if (this.phase === 'serve') {
      const s = this.server
      const si = inputs[this.players.indexOf(s)]
      if (s.human && si) {
        // Press: toss the ball up. Press again when it is at the top: the closer to the top, the
        // harder (and straighter) the serve. The stick aims in the service box meanwhile.
        const pressed = si.pass || si.shoot
        if (s.toss === null && pressed) {
          s.toss = 0
          s.charge = { t: 0, kind: 'flat', x: 0, z: 0 }
        } else if (s.toss !== null && s.toss > 0.08 && pressed) {
          s.power = this.servePower(s.toss)
          this.launchServe()
        }
        if (s.charge) this.aimCharge(s, si)
      } else if (!s.human) {
        this.serveDelay -= dt
        if (this.serveDelay <= 0 && s.toss === null) s.toss = 0
      }
      if (s.toss !== null && this.phase === 'serve') {
        s.toss += dt
        const tt = s.toss
        // Tennis: tossed up and met overhead. Padel: dropped, bounced once, met at hip height.
        if (c.sport === 'tennis') this.ball.y = 1.2 + 5.5 * tt - 0.5 * G * tt * tt
        else this.ball.y = tt < 0.36 ? Math.max(0.05, 0.95 - 0.5 * G * tt * tt) : Math.max(0.05, 3.2 * (tt - 0.36) - 0.5 * G * (tt - 0.36) ** 2)
        // Tossed a little in front of the server.
        this.ball.x = s.x
        this.ball.z = s.z + (s.team === 0 ? 0.4 : -0.4)
        if (!s.human && tt >= TOSS_TOP) {
          s.power = 0.75
          this.launchServe()
        } else if (s.human && tt >= TOSS_END) {
          // Not hit at all: a soft serve, just to get it in.
          s.power = 0.15
          this.launchServe()
        }
      }
    } else if (this.phase === 'over') {
      this.overT -= dt
      if (this.overT <= 0) {
        this.message = null
        if (this.winner !== null) this.phase = 'done'
        else this.setUpServe()
      }
    }

    // Rally, as in Mario Tennis: press once the other side has hit; keep holding for more power.
    // Run on meanwhile (a little slower); the stick also aims. The swing comes by itself when the
    // ball is in reach.
    this.players.forEach((me, i) => {
      const inp = inputs[i]
      if (!inp) return
      if (this.phase !== 'rally') {
        if (this.phase !== 'serve') me.charge = null
        return
      }
      const coming = this.lastHitter !== null && this.lastHitter !== me.team
      if (!me.charge && (inp.pass || inp.shoot) && coming && !me.swing) me.charge = { t: 0, kind: inp.shoot ? 'lob' : 'flat', x: 0, z: 0 }
      if (!me.charge) return
      if (inp.passHeld || inp.shootHeld) me.charge.t = Math.min(FULL_CHARGE, me.charge.t + dt)
      this.aimCharge(me, inp)
      if (!me.swing && this.canHit(me) && this.inReach(me, 0.08)) {
        me.power = Math.max(0.1, me.charge.t / FULL_CHARGE)
        me.swing = { t: SWING_SWEET - 0.07, kind: me.charge.kind, fore: this.foreSide(me), hit: false }
        me.aim = { x: me.charge.x, z: me.charge.z }
        me.charge = null
      } else if (!coming) me.charge = null
    })

    this.movePlayers(dt, inputs)
    for (const p of this.players) this.advanceSwing(p, dt)

    if (this.ball.live) stepBall(this.court, this.ball, dt, (e) => this.onBall(e))
    this.pathT += dt
  }

  private foreSide(p: RPlayer): boolean {
    // Right-handed: the forehand is on the player's right (team 0: -x).
    const across = (this.ball.x - p.x) * this.rightSign(p.team)
    return across >= -0.1
  }

  /* -------------------------------------------------------------- movement */

  private movePlayers(dt: number, inputs: (InputActions | null)[]): void {
    const c = this.court
    const none = NO_INPUT
    for (const [i, p] of this.players.entries()) {
      const input = inputs[i] ?? none
      if (p.wait > 0) p.wait -= dt
      let ax = 0
      let az = 0
      const maxSpeed = p.human ? HUMAN_SPEED : this.level.speed
      // While a shot is prepared the player still runs, a little slower; the stick aims as well.
      const charging = p.human && p.charge !== null
      const manual = p.human && (Math.abs(input.moveX) > 0.15 || Math.abs(input.moveY) > 0.15)
      if (this.phase === 'serve') {
        // Only the human server may slide along the baseline before serving.
        if (manual && p === this.server && p.toss === null) {
          // Stays on the half it serves from.
          const half = Math.sign(p.x || 1)
          p.x = half * clamp(half * (p.x + this.rightSign(p.team) * input.moveX * maxSpeed * 0.5 * dt), 0.2, c.halfWid - 0.3)
        }
        continue
      }
      if (manual) {
        // From behind the player's own baseline: right is their right, up is towards the net.
        ax = this.rightSign(p.team) * input.moveX
        az = (p.team === 0 ? 1 : -1) * input.moveY
      } else if (p.human) {
        // The player runs to the ball themselves: no help.
      } else {
        this.chooseGoal(p)
        const dx = p.goalX - p.x
        const dz = p.goalZ - p.z
        const d = Math.hypot(dx, dz)
        if (d > 0.08 && p.wait <= 0) {
          const k = Math.min(1, d / 0.8)
          ax = (dx / d) * k
          az = (dz / d) * k
        }
      }
      const slow = charging ? 0.65 : 1
      const tvx = ax * maxSpeed * slow
      const tvz = az * maxSpeed * slow
      const acc = 22 * dt
      p.vx += clamp(tvx - p.vx, -acc, acc)
      p.vz += clamp(tvz - p.vz, -acc, acc)
      p.x += p.vx * dt
      p.z += p.vz * dt
      // Own half only, a little room behind the baseline (padel: inside the walls).
      const back = c.walls ? c.halfLen - 0.3 : c.halfLen + 5
      const side = c.walls ? c.halfWid - 0.3 : c.halfWid + 3.5
      p.x = clamp(p.x, -side, side)
      p.z = p.team === 0 ? clamp(p.z, -back, -0.6) : clamp(p.z, 0.6, back)
      // Face the ball, turned towards the other side.
      const fx = this.ball.x - p.x
      const fz = (p.team === 0 ? 1 : -1) * Math.max(1.5, Math.abs(this.ball.z - p.z))
      p.facing = Math.atan2(fz, fx)
    }
  }

  /** Where a player should go: to meet the ball if it is theirs, otherwise back to a ready spot. */
  private chooseGoal(p: RPlayer): void {
    const c = this.court
    const dir = p.team === 0 ? -1 : 1
    const homeX = this.doubles ? (p.slot === 0 ? this.rightSign(p.team) : -this.rightSign(p.team)) * 2.5 : 0
    const homeZ = dir * (this.doubles ? c.halfLen - 3.2 : c.halfLen + 0.8)
    p.goalX = homeX
    p.goalZ = homeZ
    if (this.phase !== 'rally' || this.lastHitter === p.team || this.lastHitter === null) {
      // After our own shot: back to the ready position (tennis: middle of the baseline).
      return
    }
    if (!this.responsible(p)) return
    const spot = this.intercept(p)
    if (spot) {
      // Stand beside the ball at contact, on the forehand side.
      p.goalX = spot.x + this.rightSign(p.team) * -0.55
      p.goalZ = spot.z + dir * 0.35
    }
  }

  /** Doubles: the player whose half the ball is coming to (or the nearer one) takes it. */
  private responsible(p: RPlayer): boolean {
    if (!this.doubles) return true
    const mates = this.teamPlayers(p.team)
    const target = this.path.find((q) => sideOf(q.z) === p.team && q.y < 1.6)
    const x = target ? target.x : this.ball.x
    const dist = (q: RPlayer) => Math.abs(q.x - x) + 0.4 * Math.abs(q.z - (target ? target.z : this.ball.z))
    return dist(p) <= Math.min(...mates.map(dist)) + 1e-6
  }

  /** The first point on the ball's predicted path this player can reach in time to hit. */
  private intercept(p: RPlayer): { x: number; y: number; z: number } | null {
    const speed = p.human ? HUMAN_SPEED : this.level.speed
    const mustBounce = this.serving
    let last: { x: number; y: number; z: number } | null = null
    for (const q of this.path) {
      const t = q.t - this.pathT
      if (t < 0.05) continue
      if (sideOf(q.z) !== p.team || Math.abs(q.z) < 0.8) continue
      if (mustBounce && q.bounced === 0) continue
      if (q.bounced > 1) break
      if (q.y < 0.25 || q.y > (q.bounced === 0 ? 2.6 : 1.7)) continue
      last = q
      const need = Math.hypot(q.x - p.x, q.z - p.z) - REACH * 0.6
      if (need / speed + (p.human ? 0 : this.level.reaction * 0.5) <= t) return q
    }
    return last
  }

  /** Predict the ball's flight (walls and all) for the AI, after each shot or bounce. */
  private predict(): void {
    const b = { ...this.ball }
    this.path = []
    this.pathT = 0
    let bounced = 0
    let t = 0
    const h = 1 / 60
    for (let i = 0; i < 240 && b.live; i++) {
      stepBall(this.court, b, h, (e) => {
        if (e.kind === 'ground' && sideOf(e.z) !== this.lastHitter) bounced++
      })
      t += h
      this.path.push({ x: b.x, y: b.y, z: b.z, t, bounced })
      if (bounced > 1) break
    }
  }

  /* -------------------------------------------------------------- hitting */

  private advanceSwing(p: RPlayer, dt: number): void {
    const s = p.swing
    if (!s) {
      // The computer swings by itself when the ball is about to be in reach.
      if (!p.human && this.canHit(p) && this.inReach(p, 0.12)) {
        p.swing = { t: SWING_SWEET - 0.02, kind: this.ball.y > 2.1 && this.bounces === 0 ? 'smash' : 'flat', fore: this.foreSide(p), hit: false }
      }
      return
    }
    s.t += dt
    if (!s.hit && s.t >= SWING_FROM && s.t <= SWING_TO && s.kind !== 'serve' && this.canHit(p) && this.inReach(p, 0)) {
      this.hit(p, s)
    }
    if (s.t >= SWING_TIME) p.swing = null
  }

  /** May this player hit the ball now? */
  private canHit(p: RPlayer): boolean {
    if (this.phase !== 'rally' || !this.ball.live) return false
    if (this.lastHitter === p.team) return false
    // The serve must bounce before it is returned.
    if (this.serving && this.bounces === 0) return false
    if (this.bounces > 1) return false
    // Only on your own side of the net.
    return sideOf(this.ball.z) === p.team
  }

  /** Is the ball within reach (looking `ahead` seconds forward along its flight)? */
  private inReach(p: RPlayer, ahead: number): boolean {
    const b = this.ball
    const x = b.x + b.vx * ahead
    const z = b.z + b.vz * ahead
    const y = b.y + b.vy * ahead
    const reach = p.human ? HUMAN_REACH : REACH * 0.95
    return Math.hypot(x - p.x, z - p.z) < reach && y > 0.08 && y < 3
  }

  private hit(p: RPlayer, s: { t: number; kind: ShotKind; fore: boolean; hit: boolean }): void {
    const c = this.court
    const b = this.ball
    s.hit = true
    const dir = p.team === 0 ? 1 : -1
    // Timing: -1 early .. 1 late (the computer is a little off at random, by its level).
    const timing = p.human ? clamp((s.t - SWING_SWEET) / ((SWING_TO - SWING_FROM) / 2), -1, 1) * 0.4 : (this.rand() - 0.5) * (1 - this.level.aim)
    let kind: ShotKind = s.kind
    if (kind === 'flat' && b.y > 2.1 && this.bounces === 0) kind = 'smash'
    // The computer mixes in a lob now and then.
    if (!p.human && kind === 'flat' && this.rand() < (this.doubles ? 0.18 : 0.08)) kind = 'lob'
    // Where to: deep on the other side; across from early swings, along the line from late ones.
    const line = Math.sign(p.x || 1)
    let tx: number
    let aimed: { x: number; z: number } | null = null
    if (p.human && p.aim) {
      aimed = p.aim
      tx = p.aim.x
    } else if (p.human) tx = line * timing * c.halfWid * 0.75
    else {
      // The computer aims wide, and the better it is the more often away from whoever must return it.
      const away = this.players.filter((q) => q.team !== p.team).reduce((s2, q) => s2 + q.x, 0)
      const side = this.rand() < this.level.aim * 0.7 ? -Math.sign(away || 1) : this.rand() < 0.5 ? 1 : -1
      // Sharp angles only on the higher levels: on easy the ball comes back within reach.
      tx = side * c.halfWid * (0.15 + 0.55 * this.level.aim * this.level.aim + this.rand() * 0.15)
    }
    let tz = aimed ? aimed.z : dir * c.halfLen * (kind === 'lob' ? 0.82 : kind === 'smash' ? 0.55 : 0.55 + 0.25 * (p.human ? 0.8 : this.level.aim))
    // Misses: a bad timing or hard hitting (human) or the computer's level spread the shot.
    const spread = p.human ? 0.2 + 1.2 * timing * timing + 0.6 * p.power * p.power : this.level.error
    tx += (this.rand() - 0.5) * spread * 1.6
    tz += (this.rand() - 0.5) * spread * 1.2
    // A miss: into the net, long or wide. More likely when stretched, against hard balls, and
    // (for the human) with a swing far too early or late.
    const stretch = Math.min(1, Math.hypot(b.x - p.x, b.z - p.z) / (p.human ? HUMAN_REACH : REACH))
    const incoming = Math.hypot(b.vx, b.vz)
    const missChance = p.human
      ? 0.02 + Math.max(0, Math.abs(timing) - 0.6) * 0.9 + stretch ** 3 * 0.15 + Math.max(0, p.power - 0.8) * 0.4
      : this.level.miss * (this.doubles ? 1.4 : 1) + stretch ** 3 * 0.2 + Math.max(0, incoming - 13) * 0.012 + (kind === 'smash' ? 0.05 : 0)
    let intoNet = false
    if (this.rand() < missChance) {
      const r = this.rand()
      if (r < 0.4) intoNet = true
      else if (r < 0.75) tz = dir * (c.halfLen + 0.6 + this.rand() * 1.5)
      else tx = Math.sign(tx || 1) * (c.halfWid + 0.4 + this.rand())
    }
    const from = { x: b.x, y: Math.max(0.3, b.y), z: b.z }
    const clear = kind === 'lob' ? 2.2 : kind === 'smash' ? 0.1 : 0.35
    // Power: the human's from holding the button; the computer's by its level.
    const power = p.human ? p.power : 0.2 + 0.55 * this.level.aim * this.level.aim + this.rand() * 0.15
    const v = solveShot(c, from, tx, tz, SPEED[c.sport][kind] * (0.7 + 0.6 * power) * (kind === 'flat' ? 0.92 + 0.08 * (1 - Math.abs(timing)) : 1), clear)
    if (intoNet) {
      // Hit down too much: it drops into the net.
      v.vy = Math.min(v.vy, 0.2) - 1.5
    }
    b.vx = v.vx
    b.vy = v.vy
    b.vz = v.vz
    this.lastHitter = p.team
    this.bounces = 0
    this.serving = false
    this.netTouched = false
    this.events.push({ kind: 'hit', power: kind === 'smash' ? 1 : kind === 'lob' ? 0.35 : 0.4 + 0.6 * power, team: p.team })
    // The other side reacts after a moment.
    for (const q of this.players) if (q.team !== p.team && !q.human) q.wait = this.level.reaction
    this.predict()
  }

  /* -------------------------------------------------------------- rules */

  private onBall(e: BallEvent): void {
    if (this.phase !== 'rally') {
      if (e.kind === 'ground') this.events.push({ kind: 'bounce', power: Math.min(1, e.speed / 15) })
      return
    }
    const c = this.court
    const hitter = this.lastHitter as TeamId
    const other: TeamId = hitter === 0 ? 1 : 0
    switch (e.kind) {
      case 'net':
        this.netTouched = true
        this.events.push({ kind: 'net' })
        return
      case 'wall':
        this.events.push({ kind: 'wall', glass: e.glass })
        // Straight into the other side's wall or fence, before bouncing there: out.
        if (e.side === other && this.bounces === 0) return this.serving ? this.fault() : this.pointTo(other, 'UIT')
        // Padel serve that hits the mesh after the bounce: a fault.
        if (this.serving && !e.glass) return this.fault()
        if (this.bounces > 0) this.predict()
        return
      case 'out':
        if (this.bounces > 0) return this.pointTo(hitter, null)
        return this.serving ? this.fault() : this.pointTo(other, 'UIT')
      case 'ground': {
        this.events.push({ kind: 'bounce', power: Math.min(1, e.speed / 15) })
        const side = sideOf(e.z)
        if (this.serving && this.bounces === 0) {
          const dir = hitter === 0 ? 1 : -1
          const box = this.serveBox
          const inBox = side === other && Math.abs(e.z) <= c.serviceLine && Math.sign(e.x) === box && Math.abs(e.x) <= c.halfWid && dir * e.z > 0
          if (!inBox) return this.fault()
          if (this.netTouched) return this.let()
          this.bounces = 1
          this.predict()
          return
        }
        if (side === hitter) {
          // Didn't get over (or came back after bouncing on the other side).
          return this.bounces === 0 ? this.pointTo(other, this.netTouched ? 'NET' : null) : this.pointTo(hitter, null)
        }
        this.bounces++
        if (this.bounces === 1) {
          const inside = Math.abs(e.x) <= c.halfWid + 0.02 && Math.abs(e.z) <= c.halfLen + 0.02
          if (!inside) return this.pointTo(other, 'UIT')
          this.predict()
          return
        }
        // Second bounce: the other side didn't get there.
        return this.pointTo(hitter, null)
      }
    }
  }

  private fault(): void {
    this.events.push({ kind: 'fault' })
    if (this.secondServe) {
      this.secondServe = false
      return this.pointTo(this.serveTeam === 0 ? 1 : 0, 'DUBBELE FOUT')
    }
    this.secondServe = true
    this.over({ text: 'FOUT', good: false }, 1.3)
  }

  private let(): void {
    this.over({ text: 'NET — OPNIEUW', good: true }, 1.3)
  }

  /** End the rally and show a message for a moment; the next serve follows. */
  private over(msg: Message, seconds: number): void {
    this.phase = 'over'
    this.message = msg
    this.overT = seconds
  }

  private pointTo(team: TeamId, why: string | null): void {
    this.secondServe = false
    this.points[team]++
    this.events.push({ kind: 'point', team })
    const o = team === 0 ? 1 : 0
    const [a, b] = [this.points[team], this.points[o]]
    let text = why ?? (team === 0 ? 'PUNT!' : 'PUNT TEGEN')
    if (a >= 4 && a - b >= 2) {
      this.games[team]++
      this.points[0] = this.points[1] = 0
      this.events.push({ kind: 'game', team })
      text = `GAME ${team === 0 ? 'GANTOISE' : 'TEGENSTANDER'}`
      // The serve goes to the other side; in doubles each pair takes turns.
      this.serveTurn[this.serveTeam] = (this.serveTurn[this.serveTeam] + 1) % 2
      this.serveTeam = this.serveTeam === 0 ? 1 : 0
      if (this.games[team] >= this.target) {
        this.winner = team
        this.events.push({ kind: 'match', team })
        text = team === 0 ? 'GEWONNEN!' : 'VERLOREN'
      }
    }
    // (After a game both scores are back at 0; after a point the winner has at least 1.)
    const kind = this.winner !== null ? 'match' : this.points[0] === 0 && this.points[1] === 0 ? 'game' : 'point'
    this.over({ text, good: team === 0, team, kind, why: why !== null && kind === 'point' }, this.winner !== null ? 2.5 : 1.6)
  }

  /** The message as the players of `local` see it ("PUNT!" for them is "PUNT TEGEN" for the others). */
  messageFor(local: TeamId): { text: string; good: boolean } | null {
    const m = this.message
    if (!m) return null
    if (m.team === undefined || !m.kind) return { text: m.text, good: m.good }
    const mine = m.team === local
    if (m.kind === 'match') return { text: mine ? 'GEWONNEN!' : 'VERLOREN', good: mine }
    if (m.kind === 'game') return { text: mine ? 'GAME!' : 'GAME TEGEN', good: mine }
    return { text: m.why ? m.text : mine ? 'PUNT!' : 'PUNT TEGEN', good: mine }
  }

  /* -------------------------------------------------------------- online */

  /**
   * The whole game in a small object, sent by the maker of an online room about 20 times a
   * second. Positions in centimetres; the events since the last picture go along.
   */
  makeSnapshot(events: RacketEvent[]): RacketSnapshot {
    const r = (v: number) => Math.round(v * 100)
    const b = this.ball
    return {
      b: [r(b.x), r(b.y), r(b.z), r(b.vx), r(b.vy), r(b.vz), b.live ? 1 : 0],
      p: this.players.map((p) => [
        r(p.x), r(p.z), r(p.vx), r(p.vz), Math.round(p.facing * 1000),
        p.swing ? Math.round(p.swing.t * 1000) : -1, p.swing ? SHOTS.indexOf(p.swing.kind) : 0,
        p.toss === null ? -1 : Math.round(p.toss * 1000),
        p.charge ? Math.round(p.charge.t * 1000) : -1, p.charge ? r(p.charge.x) : 0, p.charge ? r(p.charge.z) : 0, p.charge?.kind === 'lob' ? 1 : 0,
      ]),
      s: [this.points[0], this.points[1], this.games[0], this.games[1], this.serveTeam, PHASES.indexOf(this.phase), this.winner ?? -1, this.lastHitter ?? -1, this.bounces, this.serving ? 1 : 0],
      m: this.message,
      e: events,
    }
  }

  /** Take over the maker's picture of the game (on the other screens). */
  applySnapshot(s: RacketSnapshot): void {
    const b = this.ball
    ;[b.x, b.y, b.z, b.vx, b.vy, b.vz] = s.b.slice(0, 6).map((v) => v / 100)
    b.live = s.b[6] === 1
    s.p.forEach((q, i) => {
      const p = this.players[i]
      if (!p) return
      p.x = q[0] / 100
      p.z = q[1] / 100
      p.vx = q[2] / 100
      p.vz = q[3] / 100
      p.facing = q[4] / 1000
      p.swing = q[5] < 0 ? null : { t: q[5] / 1000, kind: SHOTS[q[6]] ?? 'flat', fore: true, hit: true }
      p.toss = q[7] < 0 ? null : q[7] / 1000
      p.charge = q[8] < 0 ? null : { t: q[8] / 1000, x: q[9] / 100, z: q[10] / 100, kind: q[11] === 1 ? 'lob' : 'flat' }
    })
    const [p0, p1, g0, g1, serveTeam, phase, winner, lastHitter, bounces, serving] = s.s
    this.points[0] = p0
    this.points[1] = p1
    this.games[0] = g0
    this.games[1] = g1
    this.serveTeam = serveTeam === 1 ? 1 : 0
    this.phase = PHASES[phase] ?? 'serve'
    this.winner = winner < 0 ? null : (winner as TeamId)
    const hitterBefore = this.lastHitter
    this.lastHitter = lastHitter < 0 ? null : (lastHitter as TeamId)
    const bouncesBefore = this.bounces
    this.bounces = bounces
    this.serving = serving === 1
    this.message = s.m
    this.events.length = 0
    for (const e of s.e) this.events.push(e)
    // The landing ring follows the ball's new flight.
    if (this.lastHitter !== hitterBefore || this.bounces !== bouncesBefore) this.predict()
  }

  /** Between two pictures from the maker: let the ball fly on and the players run on. */
  coast(dt: number): void {
    this.events.length = 0
    if (this.ball.live) stepBall(this.court, this.ball, dt)
    for (const p of this.players) {
      p.x += p.vx * dt
      p.z += p.vz * dt
      if (p.swing) p.swing.t = Math.min(SWING_TIME, p.swing.t + dt)
      if (p.toss !== null) p.toss += dt
    }
    this.pathT += dt
  }

  /** The swing's progress (0..1), for drawing; -1 when not swinging. */
  swingPhase(p: RPlayer): number {
    if (p.toss !== null && this.phase === 'serve') return -1
    return p.swing ? Math.min(1, p.swing.t / SWING_TIME) : -1
  }

  /**
   * While the button is held: the flight the ball would take if hit now, from about where the
   * player meets it to the aimed spot and a little past the bounce. Empty when not charging.
   */
  aimPath(out: { x: number; y: number; z: number }[] = []): { x: number; y: number; z: number }[] {
    out.length = 0
    const me = this.me
    const ch = me.charge
    if (!ch) return out
    const c = this.court
    const serve = this.phase === 'serve'
    const dir = me.team === 0 ? 1 : -1
    const power = serve ? (me.toss !== null ? this.servePower(me.toss) : 0.5) : Math.max(0.1, ch.t / FULL_CHARGE)
    const from = serve ? { x: me.x, y: c.sport === 'tennis' ? 2.55 : 0.8, z: me.z + 0.4 * dir } : { x: me.x + this.rightSign(me.team) * 0.5, y: 1, z: me.z + 0.3 * dir }
    const kind: ShotKind = serve ? 'serve' : ch.kind
    const clear = kind === 'lob' ? 2.2 : kind === 'serve' ? 0.15 : 0.35
    const v = solveShot(c, from, ch.x, ch.z, SPEED[c.sport][kind] * (serve ? 0.7 + 0.5 * power : 0.7 + 0.6 * power), clear)
    const b: Ball = { ...from, ...v, live: true }
    let bounced = false
    let after = 0
    for (let i = 0; i < 120 && b.live; i++) {
      stepBall(c, b, 1 / 30, (e) => {
        if (e.kind === 'ground') bounced = true
      })
      out.push({ x: b.x, y: b.y, z: b.z })
      if (bounced && ++after > 5) break
    }
    return out
  }

  /** Where this player should stand to meet the ball (for help in tests), or null. */
  ballSpot(p: RPlayer): { x: number; z: number } | null {
    if (this.phase !== 'rally' || this.lastHitter === p.team) return null
    const s = this.intercept(p)
    if (!s) return null
    return { x: s.x + this.rightSign(p.team) * -0.55, z: s.z + (p.team === 0 ? -0.35 : 0.35) }
  }

  /** The ball's predicted landing spot (first bounce on the side it is heading to), for a marker. */
  landing(): { x: number; z: number } | null {
    if (this.phase !== 'rally' || this.bounces > 0) return null
    for (const q of this.path) if (q.t > this.pathT && q.y < 0.05) return { x: q.x, z: q.z }
    return null
  }
}

/** No buttons and no stick (a person whose controls have not arrived yet). */
const NO_INPUT: InputActions = {
  moveX: 0, moveY: 0, aimX: 0, aimY: 0, aimActive: false, sprint: false, pass: false, passHeld: false, passReleased: false,
  shoot: false, shootHeld: false, shootReleased: false, lift: 0, tackle: false, switchPlayer: false, toggleCamera: false, menu: false, device: 'keyboard',
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}
