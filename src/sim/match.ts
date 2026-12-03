import { aiSpeed, chooseStrike, desireFor, pressersOf, type AiSnapshot, type StrikeChoice } from './ai'
import { Ball } from './ball'
import { OPPONENTS, type OpponentTeam } from './teams'
import { FULL_STRENGTH, levelOf, settingsFor, type Difficulty } from './difficulty'
import { clamp, hypot } from './math'
import {
  accelerate,
  attacksPositive,
  clampGoalkeeper,
  clampOutfield,
  createRoster,
  EXHAUSTED_SECONDS,
  RECOVER_SECONDS,
  SPRINT_SECONDS,
  TIRED,
  gantoiseSquad,
  squadIdentity,
  type Identity,
  JOG,
  HOME_NAME,
  teamShape,
  teamSize,
  SPRINT,
  stickPoint,
  turnToward,
} from './player'
import { goalXOf, inAttackingHalf, inCircle, inDefensive23, inPitch, intoField, MODE, PITCH } from './pitch'
import { rules } from './category'
import {
  centerRestart,
  evaluateBallOut,
  freeHit,
  pointToSegment,
  restartForFoul,
} from './rules'
import { applyFormation, DEFAULT_TACTIC, type Tactic } from './tactics'
import { MatchStats, type StatsSummary } from './stats'
import { turfDrag } from './weather'
import { createSession, type DrillId, type Session } from './drills'
import type { Basis, CameraMode, Device, InputActions, PhaseKind, Player, Restart, RestartKind, Role, TeamId } from './types'
import { otherTeam } from './types'

/** Length of a period in game seconds (outdoor U10: 2 halves; indoor: 4 quarters). */
export const QUARTER_SECONDS = 180
/** Indoor: these positions sit out so 6 play. Youth parks 2; senioren park 5 of the 11. */
const PARKED_YOUTH: Role[] = ['LCB', 'CM']
const PARKED_SENIOR: Role[] = ['LCB', 'RCB', 'CM', 'LW', 'RW']
/** A lifted ball above knee height near a player is dangerous (U10: high balls only at goal). */
const KNEE = 0.55
/** Seconds of match time between rolling substitutions (made at the next stoppage). */
export const SUB_INTERVAL = 60

const GRAVITY = 12

/**
 * After a goal: seconds of celebration (the scorer runs off, the team-mates chase them), then
 * seconds of walking back for the centre pass. Alone, a button press cuts the celebration short.
 */
export const CELEBRATE_SECONDS = 3.6
const GOAL_WALK = 2.2
/** A shot on goal slower than this (m/s) is a loose ball again, for team-mates too. */
const SHOT_LET_THROUGH_BELOW = 7
/** A press only skips the celebration after this long (the shot's own button press must not). */
const CELEBRATE_SKIP_AFTER = 0.8

/**
 * The walk-out before the first centre pass (seconds from its start): both teams walk on from
 * the main stand's side, line up facing the stand, then jog to their places. A press skips it.
 */
export const INTRO = { walkFrom: 0.8, walkTo: 5.4, lineTo: 9, total: 11 } as const
/** Walking pace during the walk-out (m/s). */
const INTRO_WALK = 1.9
/** Gap between two players in the line-up (m). */
const INTRO_GAP = 1.25

/**
 * Where the walk-out starts (just outside the side-line, in front of the boards; in the hall on
 * the line itself) and where the teams line up, as z. The stand is on the z < 0 side.
 */
export function introLine(): { startZ: number; lineZ: number } {
  return MODE.indoor ? { startZ: -(PITCH.halfW - 0.4), lineZ: -(PITCH.halfW - 4.5) } : { startZ: -(PITCH.halfW + 2.6), lineZ: -(PITCH.halfW - 6) }
}

/** The goal celebrations a scorer can do. */
export type CelebrationStyle = 'fist' | 'slide' | 'plane'
const CELEBRATION_STYLES: CelebrationStyle[] = ['fist', 'slide', 'plane']

/** Pass speed in m/s: a tap gives the minimum, a full hold the maximum. */
export const PASS_MIN_SPEED = 10
export const PASS_MAX_SPEED = 24
/** Seconds of holding to reach full power. */
const CHARGE_TIME = 0.9
/** Charge from which a hit becomes a shot rather than a pass (shown as a mark on the meter). */
export const SHOT_FROM = 0.6

interface Restrict {
  traveled: number
  attackPositive: boolean
  team: TeamId
  /** The player who took the free hit (-1 until someone plays it). A touch by anyone else lifts the restriction. */
  by: number
}

/** Things that happened this step, for animation and effects. The renderer drains the list. */
export interface SimEvent {
  kind: 'shot' | 'pass' | 'tackle' | 'steal' | 'trap' | 'save' | 'sub' | 'whistle' | 'board'
  player: number
  power: number
  /** 0..1 how much the ball was lifted (shots and passes). */
  lift?: number
  /** For a steal: the player who lost the ball. */
  victim?: number
  /** For a whistle: which umpire signal to show. */
  signal?: UmpireSignal
  /** For an offence: the penalty signal that follows ('free' or 'corner'). */
  penalty?: UmpireSignal
  /** For a whistle: the team that gets the ball, and where it happened. */
  team?: TeamId
  x?: number
  z?: number
  /** For a substitution: the name of the player who went off (`player` is the one who came on). */
  name?: string
}

/**
 * Umpire hand signals, after the FIH Rules of Hockey (Umpiring, Rule 4). For an offence
 * ('foot', 'obstruction') the umpire first shows the offence, then the penalty.
 */
export type UmpireSignal = 'free' | 'foot' | 'obstruction' | 'dangerous' | 'sideline' | 'back15' | 'longcorner' | 'corner' | 'stroke' | 'goal' | 'end'

/** The match state the host sends to the guest in multiplayer (about 20 times a second). */
export interface NetSnapshot {
  /** Per player: x, z, facing, vx, vz, hasBall, stamina, exhausted, retrap. */
  p: number[]
  /** Per player: name, number, skin. */
  id: (string | number)[]
  /** Players sitting out (indoor 6 against 6, training). */
  pk: number[]
  /** Ball: x, y, z, vx, vy, vz, carrier (-1 = loose). */
  b: number[]
  s: [number, number]
  q: number
  c: number
  ph: PhaseKind
  pt: number
  msg: string
  st: string
  sd: string
  stop: number
  /**
   * Humans in seat order (the host first): controlled, charging, shotPower, passCharging,
   * passPower, lift, team. An empty entry is a seat whose player left during the match.
   */
  h: number[][]
  gt: TeamId
  sc: string
  t0: boolean
  mark: [number, number] | null
  bench: Identity[]
  benchOpp: Identity[]
  sub: string
  subAt: number
  time: number
  ev: SimEvent[]
  /** Players wearing a face mask (defending a penalty corner from the goal). */
  mk?: number[]
  /** AI shot wind-ups: player index, progress 0..1, ... (so the backswing shows on the other end). */
  w?: number[]
  /** Full time: the match statistics for the end screen. */
  sx?: StatsSummary
  /** The player who scored the last goal (index), for the celebration. */
  gs?: number
  /** Seconds into the walk-out, while it is on. */
  in?: number
}

/** One remote human's input for a simulation step (multiplayer host). */
export interface RemoteInput {
  actions: InputActions
  basis: Basis
  /** The player the guest's tackle took the ball from on their own screen (see `tackleTarget`). */
  tackleClaim?: number
}

export interface HumanState {
  /** The player this human steers; -1 when they left during the match (the computer takes over). */
  controlled: number
  team: TeamId
  charging: boolean
  shotPower: number
  passCharging: boolean
  passPower: number
  lift: number
  /** Match time until which this human's last tackle press still counts (see REMOTE_TACKLE_WINDOW). */
  tackleUntil?: number
}

/**
 * A remote human (a multiplayer guest) sees the match about 0.1 s late and their buttons reach the
 * host about 0.1 s later. Checked only in the step it arrives, a tackle pressed when the opponent
 * looked close then finds the stick beside the ball and almost always misses. So a guest's tackle
 * stays active this long: it takes the ball as soon as the stick reaches it. The host's own human
 * has no delay and keeps the single-step tackle.
 */
const REMOTE_TACKLE_WINDOW = 0.35
/**
 * A guest's tackle that hit on their screen is accepted while their player is still this close to
 * the opponent with the ball (by then both have moved on for a moment).
 */
const CLAIM_REACH = 2.6

/** A remote human still in the match, with their input for this step. */
interface LiveHuman {
  h: HumanState
  input: RemoteInput
}

interface Windup {
  choice: StrikeChoice
  left: number
  total: number
}

const RESTART_LABEL: Record<RestartKind, string> = {
  center: 'Middenuitslag',
  free: 'Vrije slag',
  sideline: 'Inslag',
  back15: '15 m-slag',
  back23: '23 m-slag',
  longcorner: 'Lange corner',
  corner: 'Strafcorner',
  stroke: 'Strafbal',
}

export class Match {
  players: Player[] = []
  readonly ball = new Ball()
  readonly score: [number, number] = [0, 0]
  quarter = 1
  clock = PITCH.periodSeconds
  phase: PhaseKind = 'set'
  phaseTime = 0
  team0AttacksPositive = true
  controlled = 0
  cameraMode: CameraMode = 'side'
  inputDevice: Device = 'keyboard'
  shotPower = 0
  charging = false
  passPower = 0
  passCharging = false
  /** Lift dialled in by the user, 0..1. Builds while Space / LT is held. */
  lift = 0
  /**
   * Where this screen's player aims with the mouse while charging (world angle), or null. Only for
   * drawing: the stick and the arrow point there while the body keeps facing where it runs.
   */
  mouseAim: number | null = null
  /**
   * Nobody plays on this screen: the computer steers every player, also the one that is
   * `controlled`. For measuring the computer players against each other (and a demo).
   */
  spectate = false
  difficulty: Difficulty = FULL_STRENGTH
  readonly events: SimEvent[] = []
  private windups = new Map<number, Windup>()
  /** Wind-ups received in a snapshot (guest, replay): player index -> progress 0..1. */
  private shownWindups = new Map<number, number>()
  time = 0
  /**
   * Multiplayer: the other humans, in seat order (1 against 1 or together: one; 2 against 2:
   * three). The first human (the host, always on team 0; on a guest, the guest themselves) uses
   * the fields `controlled`, `charging`, `shotPower`, ... as before.
   */
  others: HumanState[] = []
  /** Team of the human currently being processed (0 for the first human). */
  private userTeam: TeamId = 0
  /*
   * Training mode: just the user and the opponents' keeper, a slalom of cones in front of goal,
   * a lap timer from the start line to the goal, and the ball straight back after a goal or out.
   */
  training = false
  trainingGoals = 0
  /** Lap time of the last goal in training, and the best one (seconds). */
  lastLap: number | null = null
  bestLap: number | null = null
  /** Training gates: the centre of each pair of cones, and whether the user went through. */
  readonly cones: { x: number; z: number; state: 'open' | 'done' | 'missed' }[] = []
  private lapStart: number | null = null
  private trainingResetAt = -1
  private trainingStartX = 0
  /** Training: where the start line is (x). */
  get trainingLine(): number {
    return this.trainingStartX
  }
  /** Players left out of a training session (kept off the field and hidden). */
  readonly parked = new Set<number>()
  /**
   * A shoot-out or one of the trainings with attempts (penalty corners, passing, keeper): it runs
   * the attempts and keeps the score (see drills.ts). Null in a normal match and the gates training.
   */
  session: Session | null = null
  /** Which training is on (when `training`). */
  drill: DrillId = 'gates'
  /** A draw at full time goes to a shoot-out (alone against the computer, and the tournament final). */
  shootoutOnDraw = false
  /** The shoot-out score after a shoot-out decided the match, or null. */
  shootoutScore: [number, number] | null = null
  /** Pressing pass or shoot at full time starts a new match (the tournament handles it itself). */
  restartOnPress = true
  /** Penalty corner set-up: where each player waits until the ball is injected. */
  private readonly cornerHold = new Map<number, { x: number; z: number; face: number }>()
  /**
   * The field players who defend a penalty corner from the goal wear a face mask: from the set-up
   * until the ball is well away from that goal (or the next stop in play).
   */
  private readonly masked = new Set<number>()
  private maskGoalX = 0
  /** After a corner injection: the goal (+1 / -1) where the ball must leave the circle before a goal counts. */
  private cornerExit = 0
  /** Computer players sprinting this step (they don't recover stamina meanwhile). */
  private readonly aiSprinting = new Set<number>()
  private sinceSub = 0
  /** Seconds each Gantoise player has been on the field since they last came on. */
  private stint = new Map<string, number>()
  private switchAt = -10
  private switchOrder: number[] = []
  private switchIndex = 0
  message = 'Middenuitslag'
  /** The team Gantoise plays against. */
  opponent: OpponentTeam = OPPONENTS.leeuwen
  /** Name of the player who scored the last goal. */
  scorer = ''
  /** Index of the player who scored the last goal (-1 = nobody to celebrate). */
  scorerIndex = -1
  /** Where the scorer runs to celebrate. */
  private celebrateSpot = { x: 0, z: 0 }
  /** The walk-out before the match is on, and how far it is (seconds). */
  intro = false
  introClock = 0
  /** Walk-out: where each player stands in the line-up (player index -> spot). */
  private readonly introSpots = new Map<number, { x: number; z: number }>()
  /** Last player of each team to play the ball (to credit goals). */
  private lastTouchBy: [number, number] = [-1, -1]
  /** A stoppage: play is frozen for a moment to show what the umpire whistled for. */
  stopTitle = ''
  stopDetail = ''
  private stopTime = 0
  /** Seconds the ball carrier has been standing (almost) still. */
  private carrierStill = 0
  private pendingRestart: Restart | null = null
  /** Opponent players waiting on the bench. */
  benchOpp: Identity[] = []
  /** Gantoise players waiting on the bench. */
  bench: Identity[] = []
  /** Latest substitution, e.g. "Aster ⇄ Cas", and the match time it happened (for the HUD). */
  subNotice = ''
  subNoticeAt = -100
  goalTeam: TeamId = 0

  private restart: Restart | null = null
  private taker = 0
  /**
   * Where a human taker points a free hit, penalty corner or stroke (null = the usual direction),
   * and how long they have been holding a direction. With the keys a short press turns the taker;
   * holding on (SELF_PASS_HOLD) starts a self-pass at a free hit.
   */
  private takerAim: number | null = null
  private takerHold = 0
  static readonly SELF_PASS_HOLD = 0.3
  /** How fast the taker turns (rad/s): slow enough to aim between the eight key directions. */
  static readonly TAKER_TURN = 2.8
  private restrict: Restrict | null = null
  private whistleCool = 0.4
  private lastTouch: TeamId = 0
  /** The last touch was a defender's hit towards their own back-line (over it = penalty corner). */
  private deliberateOut = false
  /** A lifted ball in the air: who played it, from where, and whether it was a shot at goal. */
  private highBall: { team: TeamId; by: number; x: number; z: number; atGoal: boolean } | null = null
  /**
   * A shot on goal from the circle is on its way: the shooter's team-mates let it through rather
   * than brush it with the stick (an unseen touch would make them the scorer). Ends when anyone
   * plays the ball, at a restart, or once the ball has slowed down (a rebound is anyone's ball).
   */
  private shotOnGoal: TeamId | null = null
  /** A penalty stroke being taken: until when, and which goal. */
  private strokeLive: { team: TeamId; goalPositive: boolean; until: number } | null = null
  private eligiblePos = false
  private eligibleNeg = false
  private lastCarrier: number | null = null
  private endAfterGoal = false
  private pendingQuarter = 2
  private swapEnds = false

  constructor() {
    this.startMatch()
  }

  /**
   * Grow or shrink the roster when the category's shape changed (8-a-side or 11-a-side).
   * Same-size switches (U10 and U12) keep the players, so a new match only reshuffles names.
   */
  syncShape(): void {
    const shape = teamShape()
    const size = shape.length
    const same =
      this.players.length === size * 2 && this.players.every((p, i) => p.role === shape[i % size].role)
    if (same) return
    this.players = createRoster()
    applyFormation(this.players, 0, this.tactics[0].formation)
    applyFormation(this.players, 1, this.tactics[1].formation)
    this.controlled = this.players.find((p) => p.team === this.userTeam && p.role !== 'GK')?.index ?? 0
    this.others = this.others.filter((o) => o.controlled < this.players.length)
  }

  /** Possession, shots, passes, ... of the match under way (see stats.ts). */
  readonly stats = new MatchStats()
  /** Guest: the statistics the maker sent at full time. */
  private receivedStats: StatsSummary | null = null

  /** The end-of-match statistics (a guest shows the ones the maker sent). */
  fullTimeStats(): StatsSummary {
    return this.receivedStats ?? this.stats.summary(this.score)
  }

  /** `intro`: the teams walk out and line up first (see INTRO). */
  startMatch(intro = false): void {
    this.intro = false
    this.introClock = 0
    this.scorerIndex = -1
    this.syncShape()
    this.stats.reset()
    this.receivedStats = null
    this.session = null
    this.shootoutScore = null
    this.training = false
    this.parked.clear()
    this.score[0] = 0
    this.score[1] = 0
    this.quarter = 1
    this.clock = PITCH.periodSeconds
    this.team0AttacksPositive = true
    this.cameraMode = 'side'
    this.endAfterGoal = false
    this.strokeLive = null
    this.highBall = null
    this.resetSquad()
    this.teleportFormation()
    this.applyRestart(centerRestart(0))
    if (intro) this.beginIntro()
  }

  /** Seconds into the walk-out, or -1 when there is none. */
  get introAt(): number {
    return this.intro ? this.introClock : -1
  }

  /** The goal celebration is on (after it, everyone walks back for the centre pass). */
  get celebrating(): boolean {
    return this.phase === 'goal' && this.phaseTime > GOAL_WALK
  }

  /** Seconds since the last goal while its celebration is on. */
  get celebrationTime(): number {
    return CELEBRATE_SECONDS + GOAL_WALK - this.phaseTime
  }

  /** How the last scorer celebrates: changes from goal to goal (the same on every screen online). */
  get celebrationStyle(): CelebrationStyle {
    const i = this.scorerIndex < 0 ? 0 : this.scorerIndex * 5 + this.score[0] + this.score[1]
    return CELEBRATION_STYLES[i % CELEBRATION_STYLES.length]
  }

  /**
   * Walk-out: the teams stand in a line on the stand's side, just off the pitch, each on one side
   * of the middle (keeper first, then by shirt number), facing the pitch. Gantoise on the +x side:
   * on the left as the camera sees the line-up from the stand, as on the line-up card.
   */
  private beginIntro(): void {
    this.intro = true
    this.introClock = 0
    this.introSpots.clear()
    const { startZ, lineZ } = introLine()
    for (const team of [0, 1] as TeamId[]) {
      const own = team === 0 ? 1 : -1
      const line = this.players
        .filter((p) => p.team === team && !this.parked.has(p.index))
        .sort((a, b) => (a.role === 'GK' ? -1 : b.role === 'GK' ? 1 : a.number - b.number))
      line.forEach((p, k) => {
        const x = own * (1.4 + k * INTRO_GAP)
        this.introSpots.set(p.index, { x, z: lineZ })
        p.x = x
        p.z = startZ
        p.vx = 0
        p.vz = 0
        p.facing = Math.PI / 2
      })
    }
  }

  /** One step of the walk-out. Any human's press skips the rest of it. */
  private introStep(dt: number, actions: InputActions, remote: readonly (RemoteInput | null)[]): void {
    this.introClock += dt
    const t = this.introClock
    const press = (a: InputActions) => a.pass || a.shoot || a.tackle
    const skip = t > 0.3 && ((!this.spectate && press(actions)) || remote.some((r) => r !== null && press(r.actions)))
    if (skip || t >= INTRO.total) {
      this.intro = false
      this.applyRestart(centerRestart(0))
      return
    }
    for (const p of this.players) {
      if (this.parked.has(p.index)) continue
      const spot = this.introSpots.get(p.index)
      if (!spot) continue
      if (t < INTRO.lineTo) {
        // Walk on side by side (not before the start), then stand and face the stand.
        const dx = spot.x - p.x
        const dz = spot.z - p.z
        const d = hypot(dx, dz)
        if (t < INTRO.walkFrom || d < 0.05) {
          accelerate(p, 0, 0, dt)
          if (t >= INTRO.walkTo) turnToward(p, -Math.PI / 2, dt * 0.35)
          continue
        }
        const speed = Math.min(INTRO_WALK, d * 3)
        accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
        turnToward(p, Math.atan2(dz, dx), dt)
      } else {
        // Break up and jog to the places for the centre pass.
        const to = this.kickoffSpot(p)
        const dx = to.x - p.x
        const dz = to.z - p.z
        const d = hypot(dx, dz)
        if (d < 0.3) {
          accelerate(p, 0, 0, dt)
          turnToward(p, attacksPositive(p.team, this.team0AttacksPositive) ? 0 : Math.PI, dt)
          continue
        }
        const speed = Math.min(SPRINT, Math.max(JOG * 0.6, d / Math.max(0.4, INTRO.total - t - 0.2)))
        accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
        turnToward(p, Math.atan2(dz, dx), dt)
      }
    }
  }

  /** Open play with the current player and ball positions. Used by rule tests. */
  debugForcePlay(): void {
    this.phase = 'play'
    this.restart = null
    this.restrict = null
    this.whistleCool = 0
    for (const p of this.players) p.hasBall = false
    this.ball.carrier = null
    this.lastCarrier = null
  }

  playerByRole(team: TeamId, role: Player['role']): Player {
    const found = this.players.find((p) => p.team === team && p.role === role)
    if (!found) throw new Error(`missing ${role}`)
    return found
  }

  hudStatus(): string {
    if (this.phase === 'full') return this.restartOnPress ? 'Einde wedstrijd — druk K of A om opnieuw te spelen' : 'Einde wedstrijd'
    if (this.session) return this.session.status(this)
    if (this.stopTime > 0) return this.stopTitle
    if (this.phase === 'goal') return 'Goal!'
    if (this.phase === 'break') return this.message
    if (this.phase === 'set') return this.message
    if (this.restrict) {
      const left = Math.max(0, PITCH.freeDist - this.restrict.traveled)
      return `De bal moet eerst ${PITCH.freeDist} m rollen vóór hij de cirkel in mag (nog ${left.toFixed(1)} m)`
    }
    return ''
  }

  banner(): string {
    if (this.session?.result) return this.session.result.title
    if (this.stopTime > 0) return this.stopTitle
    // The banner opens the celebration, then makes way for it.
    if (this.phase === 'goal') return this.celebrationTime < 1.8 ? `Goal  ·  ${this.teamName(this.goalTeam)}` : ''
    if (this.phase === 'full') return 'Einde wedstrijd'
    if (this.phase === 'break') return this.message
    return ''
  }

  /** Where the 5 m ring should sit, if a restart has not been taken. */
  /** The kind of restart being set up, or null in open play. */
  restartKind(): RestartKind | null {
    return this.phase === 'set' && this.restart ? this.restart.kind : null
  }

  setPieceMark(): { x: number; z: number } | null {
    if (this.phase !== 'set' || !this.restart) return null
    return { x: this.restart.x, z: this.restart.z }
  }

  /** `remote`: the input of each of `others` (multiplayer host), in the same order; null = none this step. */
  step(dt: number, actions: InputActions, basis: Basis, remote: readonly (RemoteInput | null)[] = []): void {
    this.inputDevice = actions.device
    this.time += dt
    if (actions.toggleCamera && this.phase !== 'full') {
      this.cameraMode = this.cameraMode === 'side' ? 'broadcast' : this.cameraMode === 'broadcast' ? 'pro' : 'side'
    }
    for (const p of this.players) {
      p.retrap = Math.max(0, p.retrap - dt)
      p.think = Math.max(0, p.think - dt)
      p.exhausted = Math.max(0, p.exhausted - dt)
    }
    this.whistleCool = Math.max(0, this.whistleCool - dt)

    if (this.intro) {
      this.introStep(dt, actions, remote)
      return
    }

    // Whistle: everything stands still while the decision is shown, then the restart follows.
    if (this.stopTime > 0) {
      this.stopTime -= dt
      if (this.pendingRestart) this.retreat(this.pendingRestart, dt)
      if (this.stopTime <= 0 && this.pendingRestart) {
        const r = this.pendingRestart
        this.pendingRestart = null
        this.stopTitle = ''
        this.stopDetail = ''
        this.applyRestart(r)
      }
      return
    }

    if (this.phase === 'goal') {
      // Alone, a press cuts the celebration short (online everyone sees it whole).
      const skip = !this.spectate && !this.others.length && (actions.pass || actions.shoot || actions.tackle)
      if (this.celebrating && skip && this.celebrationTime > CELEBRATE_SKIP_AFTER) this.phaseTime = GOAL_WALK
      this.phaseTime -= dt
      if (this.celebrating) this.celebrate(dt)
      else this.walkToKickoff(dt, otherTeam(this.goalTeam))
      if (this.phaseTime <= 0) {
        if (this.endAfterGoal) this.endQuarter()
        else this.applyRestart(centerRestart(otherTeam(this.goalTeam)))
      }
      return
    }
    if (this.phase === 'break') {
      this.phaseTime -= dt
      if (this.phaseTime <= 0) this.beginQuarter()
      return
    }
    if (this.phase === 'full') {
      if (this.restartOnPress && (actions.pass || actions.shoot)) this.startMatch()
      return
    }
    // Between two attempts of a shoot-out or training: everyone waits while the result is shown.
    if (this.session?.paused) {
      this.session.tick(this, dt)
      return
    }

    if (!this.training && !this.session && actions.switchPlayer && (this.phase === 'play' || (this.phase === 'set' && this.taker !== this.controlled))) {
      this.switchControl()
    }
    // The other humans who are still playing and sent input for this step.
    const live: LiveHuman[] = []
    this.others.forEach((h, k) => {
      const input = remote[k]
      if (h.controlled >= 0 && input) live.push({ h, input })
    })
    for (const { h, input } of live) {
      if (input.actions.switchPlayer && (this.phase === 'play' || (this.phase === 'set' && this.taker !== h.controlled))) {
        this.asHuman(h, () => this.switchControl())
      }
    }

    const prevX = this.ball.x
    const prevY = this.ball.y
    const prevZ = this.ball.z

    this.handleUserStrike(dt, actions, basis)
    for (const { h, input } of live) this.asHuman(h, () => this.handleUserStrike(dt, input.actions, input.basis))
    if (this.phase === 'set') this.phaseTime += dt
    this.handleAiStrike(dt)

    // Only the taker can self-pass, so at most one human wants to.
    this.aimTaker(dt, actions, basis)
    for (const { h, input } of live) this.asHuman(h, () => this.aimTaker(dt, input.actions, input.basis))
    const selfPass = this.wantsSelfPass(actions, basis)
    const selfPasser = selfPass ? null : live.find(({ h, input }) => this.asHuman(h, () => this.wantsSelfPass(input.actions, input.basis)))
    this.movePlayers(dt, actions, basis, selfPass || !!selfPasser, live)
    if (selfPass) this.giveBall(this.players[this.controlled])
    else if (selfPasser) this.giveBall(this.players[selfPasser.h.controlled])

    if (this.phase === 'set') {
      this.pinTaker()
      this.pushOpponents()
      if (this.restart?.kind === 'center') this.keepOwnHalf()
    } else if (this.ball.carrier !== null) {
      this.carryBall()
    } else if (!this.goalkeeperSave(dt)) {
      this.integrateBall(dt)
    } else {
      this.carryBall()
    }

    const offPitch = Math.abs(this.ball.x) > PITCH.halfL || Math.abs(this.ball.z) > PITCH.halfW
    if (this.phase !== 'set' && this.ball.carrier === null && !offPitch) this.pickup()
    // How long the carrier has been standing (almost) still: a ball that isn't moving is easy to win.
    const holder = this.ball.carrier !== null ? this.players[this.ball.carrier] : null
    this.carrierStill = holder && this.phase === 'play' && hypot(holder.vx, holder.vz) < 1.2 ? this.carrierStill + dt : 0
    this.tackles(actions, live)

    if (this.phase !== 'play' && this.phase !== 'set') return

    if (this.training && !this.session) {
      this.trainingStep(prevX, prevY, prevZ)
      return
    }

    if (this.cornerExit !== 0 && !inCircle(this.ball.x, this.ball.z, this.cornerExit > 0)) this.cornerExit = 0
    if (this.session) {
      this.session.step(this, { x: prevX, y: prevY, z: prevZ })
      return
    }

    if (this.restrict) {
      this.restrict.traveled += hypot(this.ball.x - prevX, this.ball.z - prevZ)
      const attack = this.restrict.team
      if (this.lastTouch !== attack || this.restrict.traveled >= PITCH.freeDist) {
        this.restrict = null
      } else if (inCircle(this.ball.x, this.ball.z, this.restrict.attackPositive)) {
        this.callStop(freeHit(otherTeam(attack), prevX, prevZ, this.team0AttacksPositive), 'TE VROEG IN DE CIRKEL', 'free')
        return
      }
    }

    if (this.dangerousBall()) return
    const event = evaluateBallOut(
      { prevX, prevY, prevZ, x: this.ball.x, y: this.ball.y, z: this.ball.z },
      this.lastTouch,
      this.deliberateOut,
      this.eligiblePos,
      this.eligibleNeg,
      this.team0AttacksPositive,
    )
    if (event?.type === 'goal') {
      this.strokeLive = null
      this.scoreGoal(event.team)
    } else if (event?.type === 'restart') {
      if (this.strokeLive) {
        this.endStroke()
        return
      }
      const r = event.restart
      // Into the goal at a penalty corner before the ball had been outside the circle: no goal.
      const cornerNoGoal = r.kind === 'back15' && this.cornerExit !== 0 && Math.sign(this.ball.x) === this.cornerExit && Math.abs(this.ball.z) < PITCH.post
      const title = cornerNoGoal ? 'GEEN GOAL' : r.kind === 'sideline' ? 'INSLAG' : r.kind === 'back15' ? '15 M-SLAG' : r.kind === 'longcorner' ? 'LANGE CORNER' : RESTART_LABEL[r.kind].toUpperCase()
      const why = cornerNoGoal
        ? 'Strafcorner: de bal moet eerst buiten de cirkel aangenomen worden'
        : r.kind === 'sideline' ? 'Bal over de zijlijn' : r.kind === 'corner' ? 'Verdediger speelde de bal bewust over de achterlijn' : 'Bal over de achterlijn'
      this.callStop(r, title, r.kind === 'sideline' ? 'sideline' : r.kind === 'back15' ? 'back15' : r.kind === 'longcorner' ? 'longcorner' : 'corner', why)
      return
    } else if (this.phase === 'play') {
      if (!inCircle(this.ball.x, this.ball.z, true)) this.eligiblePos = false
      if (!inCircle(this.ball.x, this.ball.z, false)) this.eligibleNeg = false
      if (this.strokeLive && this.strokeOver()) {
        this.endStroke()
        return
      }
      if (this.whistleCool <= 0 && !this.strokeLive) this.fouls()
    }

    if (this.phase === 'play' || this.phase === 'set') {
      this.sinceSub += dt
      for (const p of this.players) {
        const key = `${p.team}:${p.name}`
        this.stint.set(key, (this.stint.get(key) ?? 0) + dt)
      }
      this.clock -= dt
      if (this.clock < 0) this.clock = 0
      if (this.clock <= 0) this.endQuarter()
    }
    if (this.phase === 'play') this.stats.tick(dt, this.ball.carrier !== null ? this.players[this.ball.carrier].team : null)
    this.followPossession()
  }

  /** Is this player about to take a free hit, penalty corner or stroke? */
  isTaking(index: number): boolean {
    return this.phase === 'set' && this.taker === index
  }

  /** Does this player wear a face mask now (defending a penalty corner from the goal)? */
  isMasked(index: number): boolean {
    return this.masked.has(index)
  }

  /** Is this player sitting out a training session? */
  isParked(index: number): boolean {
    return this.parked.has(index)
  }

  /**
   * Start a training session: the user against the opponents' keeper. Dribble through the gates
   * (pairs of cones) and score as fast as possible. The clock starts at the white start line; a
   * missed gate costs 2 seconds. After each attempt the result is shown, then the ball comes back.
   */
  startTraining(): void {
    this.startMatch()
    this.training = true
    this.drill = 'gates'
    this.trainingGoals = 0
    this.lastLap = null
    this.lapStart = null
    this.stopTime = 0
    this.pendingRestart = null
    this.team0AttacksPositive = true
    const me = this.activeRole(0, ['CM', 'ST'])
    this.controlled = me.index
    const keeper = this.playerByRole(1, 'GK')
    this.parked.clear()
    for (const p of this.players) {
      if (p === me || p === keeper) continue
      this.parked.add(p.index)
      const spot = this.parkSpot(p)
      p.x = spot.x
      p.z = spot.z
      p.vx = 0
      p.vz = 0
    }
    // Gates zig-zagging towards the goal.
    this.cones.length = 0
    const n = 5
    const fromX = -PITCH.halfL * 0.12
    const toX = PITCH.halfL - PITCH.circleR - 5
    for (let i = 0; i < n; i++) {
      this.cones.push({ x: fromX + ((toX - fromX) * i) / (n - 1), z: (i % 2 === 0 ? 1 : -1) * PITCH.halfW * 0.18, state: 'open' })
    }
    this.trainingStartX = -PITCH.halfL * 0.3
    this.trainingResult = null
    this.trainingReset()
  }

  /**
   * Start one of the trainings with attempts (penalty corners, passing, keeper) or a shoot-out
   * on its own. The gates have their own `startTraining`.
   */
  startDrill(id: Exclude<DrillId, 'gates'>): void {
    this.startMatch()
    this.training = true
    this.drill = id
    this.cones.length = 0
    this.team0AttacksPositive = true
    this.session = createSession(id)
    this.session.start(this)
  }

  /** A draw at full time: the shoot-out decides (see drills.ts). */
  private startShootout(): void {
    this.session = createSession('shootout', true)
    this.session.start(this)
  }

  /** Does this position sit out in the game form being played (in the hall fewer play)? */
  sitsOut(p: Player): boolean {
    const size = teamSize()
    const out = size - PITCH.onField
    if (out <= 0) return false
    return (size > 8 ? PARKED_SENIOR : PARKED_YOUTH).slice(0, out).includes(p.role)
  }

  /** Keep only these players on the field; the others wait at the side (drills, shoot-out). */
  isolate(keep: readonly number[]): void {
    this.parked.clear()
    for (const p of this.players) {
      if (keep.includes(p.index)) continue
      this.parked.add(p.index)
      const spot = this.parkSpot(p)
      p.x = spot.x
      p.z = spot.z
      p.vx = 0
      p.vz = 0
      p.hasBall = false
    }
  }

  /** Put a player on a spot, standing still, facing `facing`. */
  place(p: Player, x: number, z: number, facing: number): void {
    p.x = x
    p.z = z
    p.vx = 0
    p.vz = 0
    p.facing = facing
    p.think = 0.4
    p.retrap = 0
  }

  /** The ball lies still and nobody has it; open play, no restart pending. */
  deadBall(x: number, z: number): void {
    this.clearCarrier()
    this.resetCharge()
    this.windups.clear()
    const b = this.ball
    b.x = x
    b.z = z
    b.y = b.radius
    b.vx = 0
    b.vy = 0
    b.vz = 0
    this.phase = 'play'
    this.restart = null
    this.restrict = null
    this.highBall = null
    this.cornerExit = 0
    this.cornerHold.clear()
    this.masked.clear()
    this.stopTime = 0
    this.pendingRestart = null
  }

  /** The team that touched the ball last. */
  get lastTouchTeam(): TeamId {
    return this.lastTouch
  }

  /**
   * Did the ball cross a line in this step (goal, or out)? For drills and the shoot-out, which
   * decide themselves what happens next. Keeps track of whether a goal may still count.
   */
  ballOutEvent(prev: { x: number; y: number; z: number }): ReturnType<typeof evaluateBallOut> {
    const event = evaluateBallOut(
      { prevX: prev.x, prevY: prev.y, prevZ: prev.z, x: this.ball.x, y: this.ball.y, z: this.ball.z },
      this.lastTouch,
      false,
      this.eligiblePos,
      this.eligibleNeg,
      this.team0AttacksPositive,
    )
    if (!inCircle(this.ball.x, this.ball.z, true)) this.eligiblePos = false
    if (!inCircle(this.ball.x, this.ball.z, false)) this.eligibleNeg = false
    return event
  }

  /** Let the whistle sound (and the crowd cheer for a goal) without stopping play. */
  whistle(signal: UmpireSignal, team: TeamId): void {
    this.emit({ kind: 'whistle', player: -1, power: signal === 'goal' ? 1 : 0, signal, team, x: 0, z: 0 })
  }

  /** Half the opening of a training gate (m). */
  static readonly GATE_HALF = 1.4

  /** Training: the ball back at the user's stick behind the start line. */
  private trainingReset(): void {
    const me = this.players[this.controlled]
    me.x = this.trainingStartX - 3
    me.z = 0
    me.vx = 0
    me.vz = 0
    me.facing = 0
    this.clearCarrier()
    this.ball.vx = 0
    this.ball.vy = 0
    this.ball.vz = 0
    this.giveBall(me)
    this.phase = 'play'
    this.restart = null
    this.restrict = null
    this.lapStart = null
    this.lapX = me.x
    this.trainingResetAt = -1
    this.trainingResult = null
    for (const c of this.cones) c.state = 'open'
    const keeper = this.playerByRole(1, 'GK')
    keeper.x = PITCH.halfL - 2
    keeper.z = 0
  }

  /** The result of the last attempt, shown big on screen for a moment (or null). */
  trainingResult: { title: string; detail: string; good: boolean } | null = null
  private lapX = 0

  /** Seconds added for missed gates in the current attempt. */
  private penalty(): number {
    return this.cones.filter((c) => c.state === 'missed').length * 2
  }

  private trainingStep(prevX: number, prevY: number, prevZ: number): void {
    const me = this.players[this.controlled]
    if (this.trainingResetAt > 0) {
      if (this.time >= this.trainingResetAt) this.trainingReset()
      return
    }
    // The clock starts when the user crosses the start line with the ball.
    if (this.lapStart === null && me.x > this.trainingStartX && this.lapX <= this.trainingStartX) this.lapStart = this.time
    // Gates: crossing a gate's line counts as through it when the player is between the cones.
    if (this.lapStart !== null) {
      for (const c of this.cones) {
        if (c.state !== 'open' || !(this.lapX < c.x && me.x >= c.x)) continue
        c.state = Math.abs(me.z - c.z) <= Match.GATE_HALF + 0.25 ? 'done' : 'missed'
      }
    }
    this.lapX = me.x
    const finish = (title: string, detail: string, good: boolean, wait: number) => {
      this.trainingResult = { title, detail, good }
      // A loose ball stays where it ended (in the net, or just over the line) while the result shows.
      if (this.ball.carrier === null) {
        this.ball.vx = 0
        this.ball.vz = 0
      }
      this.trainingResetAt = this.time + wait
      this.resultLap = good ? this.lastLap : null
    }
    // The keeper has it: try again.
    if (this.ball.carrier !== null && this.players[this.ball.carrier].team === 1) {
      finish('GERED DOOR DE KEEPER', 'Probeer opnieuw: schiet naar een hoek, weg van de keeper.', false, 2.4)
      return
    }
    const event = evaluateBallOut(
      { prevX, prevY, prevZ, x: this.ball.x, y: this.ball.y, z: this.ball.z },
      this.lastTouch,
      false,
      this.eligiblePos,
      this.eligibleNeg,
      this.team0AttacksPositive,
    )
    const shotFromInside = this.lastTouch === 0 && this.eligiblePos
    if (!inCircle(this.ball.x, this.ball.z, true)) this.eligiblePos = false
    if (event?.type === 'goal' && event.team === 0) {
      this.trainingGoals++
      this.scorer = me.name
      this.emit({ kind: 'whistle', player: -1, power: 1, signal: 'goal', team: 0, x: 0, z: 0 })
      if (this.lapStart === null) {
        finish('GOAL!', 'Zonder tijd: start achter de witte lijn om je tijd te meten.', true, 3.2)
        return
      }
      const missed = this.cones.filter((c) => c.state === 'missed' || c.state === 'open').length
      for (const c of this.cones) if (c.state === 'open') c.state = 'missed'
      const total = this.time - this.lapStart + this.penalty()
      const record = this.bestLap === null || total < this.bestLap
      this.lastLap = total
      if (record) this.bestLap = total
      const extra = missed ? `${missed} ${missed === 1 ? 'poortje' : 'poortjes'} gemist (+${missed * 2} s)` : 'Alle poortjes gehaald!'
      finish(`GOAL!  ${total.toFixed(1)} s`, `${extra} · ${record ? 'NIEUW RECORD!' : `Beste: ${this.bestLap?.toFixed(1)} s`}`, true, 3.4)
    } else if (event) {
      finish(shotFromInside ? 'NAAST!' : 'GEEN GOAL', shotFromInside ? 'Mik tussen de palen. Opnieuw!' : 'Een doelpunt telt alleen als je schiet vanuit de cirkel.', false, 2.4)
    }
  }

  /** Seconds on the clock of the current training lap (with penalties so far), or null. */
  lapTime(): number | null {
    // While the result is shown the clock stands still.
    if (this.trainingResult) return this.resultLap
    return this.lapStart === null ? null : this.time - this.lapStart + this.penalty()
  }
  private resultLap: number | null = null

  /** Name of team 0: Gantoise, or the first player's team when two people play against each other. */
  homeName = HOME_NAME

  teamName(team: TeamId): string {
    return team === 0 ? this.homeName : this.opponent.name
  }

  /** Switch opponent: their players take the new team's names, and the team plays its own tactic. */
  setOpponent(team: OpponentTeam): void {
    this.opponent = team
    this.resetOpponentSquad()
    this.setTactic(1, team.tactic ?? DEFAULT_TACTIC)
  }

  /** Each team's formation and playing style (team 0: chosen in the menu; team 1: the opponent's). */
  readonly tactics: [Tactic, Tactic] = [{ ...DEFAULT_TACTIC }, { ...DEFAULT_TACTIC }]

  /** Change a team's tactic; the players move to the formation's places straight away. */
  setTactic(team: TeamId, tactic: Tactic): void {
    this.tactics[team] = { ...tactic }
    applyFormation(this.players, team, tactic.formation)
  }

  /** The opponent's line-up for a new match: shuffled, as many names as this category's squad. */
  private resetOpponentSquad(): void {
    const names = this.opponent.names.slice(0, gantoiseSquad().length)
    const order = names.map((_, i) => i)
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[order[i], order[j]] = [order[j], order[i]]
    }
    this.benchOpp = []
    const slots = this.players.filter((p) => p.team === 1 && !this.parked.has(p.index))
    order.forEach((squadIndex, k) => {
      const id: Identity = { name: names[squadIndex], number: squadIndex + 1, skin: (squadIndex * 2 + 3) % 5 }
      if (k < slots.length) Object.assign(slots[k], id)
      else this.benchOpp.push(id)
    })
  }

  /** Blow the whistle: freeze, show the decision, then restart. */
  private callStop(restart: Restart, title: string, signal: UmpireSignal, why = '', penalty?: UmpireSignal): void {
    this.pendingRestart = restart
    this.stopTime = 1.8
    this.stopTitle = title
    const forTeam = `voor ${this.teamName(restart.team)}`
    this.stopDetail = why ? `${why} — ${forTeam}` : forTeam
    this.clearCarrier()
    this.resetCharge()
    this.windups.clear()
    this.ball.vx = 0
    this.ball.vy = 0
    this.ball.vz = 0
    for (const p of this.players) {
      p.vx = 0
      p.vz = 0
    }
    this.restrict = null
    this.emit({ kind: 'whistle', player: -1, power: 0, signal, penalty, team: restart.team, x: restart.x, z: restart.z })
  }

  /*
   * Render interpolation. The simulation runs at a fixed 60 steps per second; screens often run
   * faster (120/144 Hz). Before each step the previous state is kept, and while drawing a frame
   * the players and ball are placed between the last two steps, so motion stays smooth.
   */
  /**
   * Players who aren't alert for the current pass: they don't turn towards the ball in time,
   * so it can still hit their feet. Re-rolled every time the ball is played.
   */
  private readonly unaware = new Set<number>()
  /** Chance per player per pass of not reacting in time. */
  static readonly UNAWARE_CHANCE = 0.05

  private readonly prevX = new Float32Array(32)
  private readonly prevZ = new Float32Array(32)
  private readonly prevF = new Float32Array(32)
  private readonly prevBall = new Float32Array(3)
  private readonly saved = new Float32Array(32 * 3 + 3)
  private rendering = false

  savePrevious(): void {
    this.players.forEach((p, i) => {
      this.prevX[i] = p.x
      this.prevZ[i] = p.z
      this.prevF[i] = p.facing
    })
    this.prevBall[0] = this.ball.x
    this.prevBall[1] = this.ball.y
    this.prevBall[2] = this.ball.z
  }

  /** Put players and ball at their in-between positions for drawing (alpha 0..1). */
  beginRender(alpha: number): void {
    if (this.rendering) return
    this.rendering = true
    const a = Math.max(0, Math.min(1, alpha))
    this.players.forEach((p, i) => {
      this.saved[i * 3] = p.x
      this.saved[i * 3 + 1] = p.z
      this.saved[i * 3 + 2] = p.facing
      const jump = Math.abs(p.x - this.prevX[i]) + Math.abs(p.z - this.prevZ[i]) > 3
      if (jump) return // teleported (restart): no smearing across the pitch
      p.x = this.prevX[i] + (p.x - this.prevX[i]) * a
      p.z = this.prevZ[i] + (p.z - this.prevZ[i]) * a
      let d = p.facing - this.prevF[i]
      while (d > Math.PI) d -= Math.PI * 2
      while (d < -Math.PI) d += Math.PI * 2
      p.facing = this.prevF[i] + d * a
    })
    const b = this.ball
    const o = 32 * 3
    this.saved[o] = b.x
    this.saved[o + 1] = b.y
    this.saved[o + 2] = b.z
    if (Math.abs(b.x - this.prevBall[0]) + Math.abs(b.z - this.prevBall[2]) < 3) {
      b.x = this.prevBall[0] + (b.x - this.prevBall[0]) * a
      b.y = this.prevBall[1] + (b.y - this.prevBall[1]) * a
      b.z = this.prevBall[2] + (b.z - this.prevBall[2]) * a
    }
  }

  /**
   * Guest: put players and ball between two of the maker's pictures for drawing (`pa`/`pb` are
   * the `p` lists of two snapshots, `ba`/`bb` their balls). Alpha above 1 carries the movement
   * on a little past the newest picture, for when the next one is late.
   */
  beginRenderBetween(pa: number[], ba: number[], pb: number[], bb: number[], alpha: number): void {
    if (this.rendering) return
    this.rendering = true
    const a = Math.max(0, Math.min(1.6, alpha))
    this.players.forEach((p, i) => {
      this.saved[i * 3] = p.x
      this.saved[i * 3 + 1] = p.z
      this.saved[i * 3 + 2] = p.facing
      const o = i * 9
      if (pb[o] === undefined || pa[o] === undefined) return
      // Teleported (a restart): show the new place at once, no smearing across the pitch.
      const jump = Math.abs(pb[o] - pa[o]) + Math.abs(pb[o + 1] - pa[o + 1]) > 3
      const k = jump ? 1 : a
      p.x = pa[o] + (pb[o] - pa[o]) * k
      p.z = pa[o + 1] + (pb[o + 1] - pa[o + 1]) * k
      let d = pb[o + 2] - pa[o + 2]
      while (d > Math.PI) d -= Math.PI * 2
      while (d < -Math.PI) d += Math.PI * 2
      p.facing = pa[o + 2] + d * Math.min(1, k)
    })
    const b = this.ball
    const o = 32 * 3
    this.saved[o] = b.x
    this.saved[o + 1] = b.y
    this.saved[o + 2] = b.z
    const k = Math.abs(bb[0] - ba[0]) + Math.abs(bb[2] - ba[2]) > 3 ? 1 : a
    b.x = ba[0] + (bb[0] - ba[0]) * k
    b.y = Math.max(0, ba[1] + (bb[1] - ba[1]) * k)
    b.z = ba[2] + (bb[2] - ba[2]) * k
  }

  /** Restore the real simulation state after drawing. */
  endRender(): void {
    if (!this.rendering) return
    this.rendering = false
    this.players.forEach((p, i) => {
      p.x = this.saved[i * 3]
      p.z = this.saved[i * 3 + 1]
      p.facing = this.saved[i * 3 + 2]
    })
    const o = 32 * 3
    this.ball.x = this.saved[o]
    this.ball.y = this.saved[o + 1]
    this.ball.z = this.saved[o + 2]
  }

  /** True while play is frozen for a decision. */
  get stopped(): boolean {
    return this.stopTime > 0
  }

  private scoreGoal(team: TeamId): void {
    const by = this.lastTouchBy[team]
    this.scorer = by >= 0 ? this.players[by].name : ''
    this.scorerIndex = by >= 0 && !this.parked.has(by) ? by : -1
    this.stats.onGoal(team, by >= 0 ? this.players[by] : null, this.time)
    this.score[team] += 1
    this.goalTeam = team
    this.emit({ kind: 'whistle', player: -1, power: 1, signal: 'goal', team, x: 0, z: 0 })
    this.phase = 'goal'
    this.phaseTime = CELEBRATE_SECONDS + GOAL_WALK
    if (by >= 0) {
      // The scorer runs off towards the main stand (z < 0), staying on this end of the pitch.
      const s = this.players[by]
      const reach = PITCH.halfL - (MODE.indoor ? 3 : 6)
      this.celebrateSpot = { x: clamp(s.x * 0.85, -reach, reach), z: -(PITCH.halfW - (MODE.indoor ? 1.8 : 3)) }
    }
    this.endAfterGoal = this.clock <= 0.02
    this.ball.vx = 0
    this.ball.vy = 0
    this.ball.vz = 0
    this.clearCarrier()
    this.restrict = null
    this.message = 'Goal'
  }

  private endQuarter(): void {
    this.emit({ kind: 'whistle', player: -1, power: 2, signal: 'end', team: 0, x: this.ball.x, z: this.ball.z })
    this.strokeLive = null
    this.highBall = null
    if (this.quarter >= PITCH.periods) {
      if (this.shootoutOnDraw && !this.training && !this.session && this.score[0] === this.score[1]) {
        this.startShootout()
        return
      }
      this.phase = 'full'
      this.message = 'Einde wedstrijd'
      this.clearCarrier()
      this.ball.vx = 0
      this.ball.vz = 0
      return
    }
    this.swapEnds = this.quarter === PITCH.periods / 2
    this.pendingQuarter = this.quarter + 1
    this.phase = 'break'
    this.phaseTime = 2.6
    this.message = this.swapEnds ? 'Rust' : `Kwart ${this.pendingQuarter}`
    this.clearCarrier()
    this.ball.vx = 0
    this.ball.vz = 0
  }

  private beginQuarter(): void {
    this.quarter = this.pendingQuarter
    this.clock = PITCH.periodSeconds
    if (this.swapEnds) this.team0AttacksPositive = !this.team0AttacksPositive
    this.swapEnds = false
    this.teleportFormation()
    const taker: TeamId = this.quarter % 2 === 1 ? 0 : 1
    this.applyRestart(centerRestart(taker))
  }

  /**
   * Two buttons, same charge: one plays the ball along the ground, the other lifts it.
   * Tap = soft pass, hold = harder pass, full charge (past SHOT_FROM) = a shot.
   * passCharging/passPower track the ground button, charging/shotPower the lifted one.
   */
  private handleUserStrike(dt: number, actions: InputActions, basis: Basis): void {
    if (this.spectate) return
    const me = this.players[this.controlled]
    const can = me.hasBall || (this.phase === 'set' && this.taker === me.index && me.team === this.userTeam)
    if (!can) {
      this.resetCharge()
      return
    }
    // Lifted (shoot button).
    if (actions.shoot && !this.passCharging) {
      this.charging = true
      this.shotPower = 0
    }
    if (this.charging && actions.shootHeld) this.shotPower = Math.min(1, this.shotPower + dt / CHARGE_TIME)
    this.lift = this.charging ? 1 : 0
    if (this.charging && (actions.shootReleased || (actions.shoot && !actions.shootHeld))) {
      const dir = this.aimVector(me, actions, basis)
      const aimed = this.assistAim(me, dir.x, dir.z, this.shotPower >= SHOT_FROM, actions.device, actions.aimActive)
      this.hit(me, aimed.x, aimed.z, this.shotPower, true)
      this.resetCharge()
      return
    }
    if (this.charging) return
    // Along the ground (pass button).
    if (actions.pass) {
      this.passCharging = true
      this.passPower = 0
    }
    if (this.passCharging && actions.passHeld) this.passPower = Math.min(1, this.passPower + dt / CHARGE_TIME)
    if (this.passCharging && (actions.passReleased || (actions.pass && !actions.passHeld))) {
      const dir = this.aimVector(me, actions, basis)
      const aimed = this.assistAim(me, dir.x, dir.z, this.passPower >= SHOT_FROM, actions.device, actions.aimActive)
      this.hit(me, aimed.x, aimed.z, this.passPower, false)
      this.resetCharge()
    }
  }

  /** Turn one 0..1 charge into a pass or a shot, along the ground or lifted. */
  /**
   * Aim assist for keyboard and touch, which only have 8 directions. A shot roughly towards
   * goal bends part of the way towards a random spot inside the goal; a pass roughly towards
   * a team-mate bends part of the way towards where they are running. Directions far off are
   * left alone, and the bend is partial, so aiming still matters. No assist on a gamepad, nor
   * when aiming precisely (right stick or the mouse: `aimed`).
   */
  private assistAim(p: Player, dx: number, dz: number, shot: boolean, device: InputActions['device'], aimed = false): { x: number; z: number } {
    if (device === 'gamepad' || aimed) return { x: dx, z: dz }
    const facing = Math.atan2(dz, dx)
    const bend = (target: number, maxAngle: number, strength: number): { x: number; z: number } | null => {
      let d = target - facing
      while (d > Math.PI) d -= Math.PI * 2
      while (d < -Math.PI) d += Math.PI * 2
      if (Math.abs(d) > maxAngle) return null
      const a = facing + d * strength
      return { x: Math.cos(a), z: Math.sin(a) }
    }
    if (shot) {
      const attacksPos = attacksPositive(p.team, this.team0AttacksPositive)
      const goalX = attacksPos ? PITCH.halfL : -PITCH.halfL
      if (Math.abs(goalX - p.x) < 25) {
        // A random spot inside the goal, towards the side the player is aiming at.
        const aimSide = Math.sign(p.z + dz * 10) || 1
        const spot = aimSide * PITCH.post * (0.1 + Math.random() * 0.6)
        const bent = bend(Math.atan2(spot - p.z, goalX - p.x), (40 * Math.PI) / 180, 0.85)
        if (bent) return bent
      }
      return { x: dx, z: dz }
    }
    // Pass: the team-mate closest to the aimed direction, where they will be in a moment.
    let best: { angle: number; target: number } | null = null
    for (const q of this.players) {
      if (q.team !== p.team || q === p || q.role === 'GK') continue
      const tx = q.x + q.vx * 0.35 - p.x
      const tz = q.z + q.vz * 0.35 - p.z
      const dist = Math.hypot(tx, tz)
      if (dist < 5 || dist > 30) continue
      const target = Math.atan2(tz, tx)
      let d = Math.abs(target - facing)
      if (d > Math.PI) d = Math.PI * 2 - d
      if (!best || d < best.angle) best = { angle: d, target }
    }
    if (best) {
      const bent = bend(best.target, (30 * Math.PI) / 180, 0.7)
      if (bent) return bent
    }
    return { x: dx, z: dz }
  }

  private hit(p: Player, dirX: number, dirZ: number, charge: number, lifted: boolean): void {
    if (charge < SHOT_FROM) {
      // Passes: 10..24 m/s. Lifted: a chip when soft, a high aerial when hard.
      const u = charge / SHOT_FROM
      // vy = 0.15 + lift * 8.5 m/s: from a ~1.5 m chip to an aerial peaking around 5 m.
      this.strike(p, dirX, dirZ, u, false, lifted ? 0.7 + 0.6 * u : 0)
    } else {
      // Shots: carry on from the hardest pass (24 m/s) up to 32 m/s. Lifted shots rise to goal height.
      const u = (charge - SHOT_FROM) / (1 - SHOT_FROM)
      const power = (13 + u * 8) / 21
      // A raised shot: about 1.1 m high at the goal from the edge of the circle.
      this.strike(p, dirX, dirZ, power, true, lifted ? 0.75 : 0)
    }
  }

  private resetCharge(): void {
    this.charging = false
    this.shotPower = 0
    this.passCharging = false
    this.passPower = 0
  }

  /** 0..1 progress of an AI shot wind-up, or null. Used to animate the backswing. */
  windupOf(index: number): number | null {
    const w = this.windups.get(index)
    return w ? 1 - w.left / w.total : (this.shownWindups.get(index) ?? null)
  }

  private emit(e: SimEvent): void {
    this.events.push(e)
    if (this.events.length > 64) this.events.splice(0, this.events.length - 64)
  }

  private handleAiStrike(dt: number): void {
    // Training: while the result of an attempt shows, nobody plays the ball.
    if (this.training && this.trainingResetAt > 0) return
    if (this.phase === 'set' && this.phaseTime > 1 && !this.isHuman(this.taker)) {
      const taker = this.players[this.taker]
      if (this.restart?.kind === 'stroke') {
        // Penalty stroke: a push towards one corner of the goal, sometimes flicked up.
        const goalPositive = attacksPositive(taker.team, this.team0AttacksPositive)
        const aimZ = (Math.random() < 0.5 ? -1 : 1) * PITCH.post * (0.45 + Math.random() * 0.4)
        this.strike(taker, goalXOf(goalPositive) - this.ball.x, aimZ - this.ball.z, 0.55 + Math.random() * 0.3, true, Math.random() < 0.4 ? 0.35 : 0)
        return
      }
      if (this.restart?.kind === 'corner') {
        // Inject hard along the ground to the striker at the top of the circle.
        const striker = this.players.find((q) => q.team === taker.team && q.role === 'ST')
        if (striker) {
          this.strike(taker, striker.x - this.ball.x, striker.z - this.ball.z, 1, false)
          // An injection is a hard push: fast enough to reach the striker at a pace they can stop
          // (the hardest pass would roll out a few metres short of the top of the circle).
          const d = hypot(striker.x - this.ball.x, striker.z - this.ball.z)
          const speed = hypot(this.ball.vx, this.ball.vz) || 1
          const want = Math.min(30, 4 + d * turfDrag())
          if (want > speed) {
            this.ball.vx *= want / speed
            this.ball.vz *= want / speed
          }
          return
        }
      }
      const choice = chooseStrike(taker, this.snapshot(), true)
      if (choice) this.strike(taker, choice.dirX, choice.dirZ, choice.power, choice.shot)
      return
    }
    if (this.phase !== 'play' || this.ball.carrier === null) return
    const carrier = this.players[this.ball.carrier]
    if (this.isHuman(carrier.index)) return
    // A drill plays some balls itself (a team-mate passing back to the user).
    if (this.session?.ownsStrike?.(this, carrier)) return
    // Penalty corner: first take the ball out of the circle (it dribbles out, see the movement).
    if (this.waitsOutsideCircle(carrier)) return
    const level = levelOf(carrier, this.difficulty)
    // A shot is telegraphed by a short backswing; the ball can still be tackled away meanwhile.
    const pending = this.windups.get(carrier.index)
    if (pending) {
      pending.left -= dt
      if (pending.left > 0) return
      this.windups.delete(carrier.index)
      const c = pending.choice
      this.strike(carrier, c.dirX, c.dirZ, c.power, c.shot)
      carrier.think = level.decisionDelay
      return
    }
    // A keeper with the ball clears it straight away: holding it on the goal line only invites
    // an attacker to take it off them and walk it in.
    if (carrier.role === 'GK') {
      carrier.think = Math.min(carrier.think, 0.2)
      if (carrier.think > 0) return
      const clear = chooseStrike(carrier, this.snapshot(), true)
      if (clear) this.strike(carrier, clear.dirX, clear.dirZ, clear.power, false)
      carrier.think = level.decisionDelay
      return
    }
    if (carrier.think > 0) return
    const choice = chooseStrike(carrier, this.snapshot())
    if (!choice) {
      carrier.think = level.recheckDelay
      return
    }
    if (choice.shot && level.shotWindup > 0) {
      this.windups.set(carrier.index, { choice, left: level.shotWindup, total: level.shotWindup })
      return
    }
    this.strike(carrier, choice.dirX, choice.dirZ, choice.power, choice.shot)
    carrier.think = level.decisionDelay
  }

  private wantsSelfPass(actions: InputActions, basis: Basis): boolean {
    if (this.spectate || this.phase !== 'set' || this.taker !== this.controlled || this.restart?.kind === 'corner' || this.restart?.kind === 'stroke') return false
    if (this.players[this.controlled].team !== this.userTeam || this.charging || this.passCharging) return false
    const wish = this.wish(actions, basis)
    // With the keys a direction first turns the taker (to aim the pass); holding on runs off with the ball.
    if (actions.device === 'keyboard' && this.takerHold < Match.SELF_PASS_HOLD) return false
    return wish.mag > 0.45
  }

  /**
   * A human taking a set piece turns on the spot to aim it: with the direction keys or left
   * stick, the right stick, or the mouse. (Called once for each human; only the taker's counts.)
   */
  private aimTaker(dt: number, actions: InputActions, basis: Basis): void {
    if (this.spectate || this.phase !== 'set' || this.taker !== this.controlled) return
    const p = this.players[this.taker]
    if (!p || p.team !== this.userTeam) return
    const wish = this.wish(actions, basis)
    this.takerHold = wish.mag > 0.45 ? this.takerHold + dt : 0
    let target: number | null = null
    if (actions.aimActive) {
      const aim = this.aimVector(p, actions, basis)
      target = Math.atan2(aim.z, aim.x)
    } else if (wish.mag > 0.2) target = Math.atan2(wish.z, wish.x)
    if (target === null) return
    let d = target - (this.takerAim ?? p.facing)
    while (d > Math.PI) d -= Math.PI * 2
    while (d < -Math.PI) d += Math.PI * 2
    const max = Match.TAKER_TURN * dt
    this.takerAim = (this.takerAim ?? p.facing) + Math.max(-max, Math.min(max, d))
  }

  private movePlayers(dt: number, actions: InputActions, basis: Basis, selfPass: boolean, live: readonly LiveHuman[] = []): void {
    const view = this.snapshot()
    const pressing = pressersOf(view)
    const wish = this.wish(actions, basis)
    // The humans: which player each steers, with their own input and camera.
    const humans: { index: number; team: TeamId; actions: InputActions; basis: Basis; wish: { x: number; z: number; mag: number } }[] = [
      { index: this.controlled, team: this.players[this.controlled]?.team ?? 0, actions, basis, wish },
    ]
    if (this.spectate) humans.length = 0
    for (const { h, input } of live) {
      humans.push({ index: h.controlled, team: h.team, actions: input.actions, basis: input.basis, wish: this.wish(input.actions, input.basis) })
    }
    // A loose ball rolling towards a player: they turn to face it so the stick, not the feet, takes it.
    const ball = this.ball
    const ballSpeed = hypot(ball.vx, ball.vz)
    const incoming = (p: Player): boolean => {
      if (ball.carrier !== null || this.phase !== 'play' || ballSpeed < 2 || this.unaware.has(p.index)) return false
      const dx = p.x - ball.x
      const dz = p.z - ball.z
      const d = hypot(dx, dz)
      if (d > 7 || d < 0.05) return false
      return (ball.vx * dx + ball.vz * dz) / (ballSpeed * d) > 0.55
    }
    const faceBall = (p: Player) => turnToward(p, Math.atan2(ball.z - p.z, ball.x - p.x), dt)
    const cornerSet = this.cornerHold.size > 0 && (this.phase === 'set' || this.strokeLive !== null)
    // The corner is over once the ball is well out of the circle: masks off.
    if (this.masked.size && this.phase === 'play' && Math.abs(ball.x - this.maskGoalX) > PITCH.circleR + 6) this.masked.clear()
    const attackingTeam = this.restart?.team
    for (const p of this.players) {
      if (this.parked.has(p.index)) continue
      const pinned = this.phase === 'set' && p.index === this.taker && !selfPass
      if (pinned) continue
      // Penalty corner: everyone waits on their mark (the user may still move an attacker).
      const mark = cornerSet ? this.cornerHold.get(p.index) : undefined
      if (mark && !(this.isHuman(p.index) && p.team === attackingTeam && this.restart?.kind === 'corner')) {
        p.x = mark.x
        p.z = mark.z
        p.vx = 0
        p.vz = 0
        p.facing = mark.face
        continue
      }
      const human = humans.find((h) => h.index === p.index)
      if (human) {
        const { actions, basis, wish } = human
        // Sprinting is limited: it drains stamina, and an empty tank leaves you slower than a jog for a moment.
        const sprinting = actions.sprint && wish.mag > 0.2 && p.exhausted <= 0 && p.stamina > 0
        if (sprinting) {
          p.stamina -= dt / SPRINT_SECONDS
          if (p.stamina <= 0) {
            p.stamina = 0
            p.exhausted = EXHAUSTED_SECONDS
          }
        }
        const base = p.exhausted > 0 ? TIRED : sprinting ? SPRINT : JOG
        const speed = base * (p.hasBall ? 0.94 : 1)
        accelerate(p, wish.x * speed * Math.min(1, wish.mag), wish.z * speed * Math.min(1, wish.mag), dt)
        // The right stick turns the player towards the aim. The mouse doesn't: the player keeps
        // facing where they run and only the stick shows the aim (see Actors), so running with
        // the keys while aiming doesn't make them glide sideways.
        if (actions.aimActive && actions.device !== 'keyboard') {
          const aim = this.aimVector(p, actions, basis)
          turnToward(p, Math.atan2(aim.z, aim.x), dt)
        } else if (wish.mag > 0.2) {
          turnToward(p, Math.atan2(wish.z, wish.x), dt)
        }
        if (incoming(p)) faceBall(p)
      } else {
        const desire = this.session?.desire?.(this, p) ?? desireFor(p, view, pressing)
        // After a corner injection the attackers take the ball outside the circle first, as in
        // the real game: nobody runs into the circle to meet it, the carrier dribbles out.
        if (this.waitsOutsideCircle(p)) this.outsideCircle(desire, this.cornerExit > 0)
        // At a restart the computer players respect the distance to the ball. Team-mates of the
        // taker may stand closer in their own half, but they keep clear as well so nobody stands
        // inside the circle drawn on the field.
        if (this.phase === 'set' && this.restart && (this.mustKeepDistance(p, this.restart) || this.givesRoom(p, this.restart))) {
          const r = this.restart
          const ox = desire.x - r.x
          const oz = desire.z - r.z
          const od = hypot(ox, oz)
          const need = PITCH.freeDist + 0.4
          if (od < need) {
            const ux = od > 0.05 ? ox / od : p.x - r.x || 1
            const uz = od > 0.05 ? oz / od : p.z - r.z
            const ul = hypot(ux, uz) || 1
            desire.x = r.x + (ux / ul) * need
            desire.z = r.z + (uz / ul) * need
            desire.sprint = false
          }
        }
        const dx = desire.x - p.x
        const dz = desire.z - p.z
        const d = hypot(dx, dz)
        if (d < 0.4) {
          accelerate(p, 0, 0, dt)
          // Arrived (e.g. right next to the ball): still turn to face it, or the stick never gets there.
          if (desire.face !== null) turnToward(p, desire.face, dt)
        } else {
          const level = levelOf(p, this.difficulty)
          // Computer players have the same sprint energy as the user: they save it when low,
          // unless they are on the ball or pressing it, and slow down when they run out.
          const wants = desire.sprint || d > 10
          const urgent = p.hasBall || pressing.has(p.index)
          const sprinting = wants && p.exhausted <= 0 && p.stamina > 0 && (urgent || p.stamina > 0.3) && p.role !== 'GK'
          if (sprinting) {
            this.aiSprinting.add(p.index)
            p.stamina -= dt / SPRINT_SECONDS
            if (p.stamina <= 0) {
              p.stamina = 0
              p.exhausted = EXHAUSTED_SECONDS
            }
          }
          const base = p.exhausted > 0 ? TIRED : sprinting || (p.role === 'GK' && wants) ? aiSpeed(true) : aiSpeed(false)
          const sp = base * (p.hasBall ? 0.94 : 1) * (p.role === 'GK' ? level.keeperSpeed : level.speed)
          const dir = this.steerAround(p, dx / d, dz / d, pressing.has(p.index))
          accelerate(p, dir.x * sp, dir.z * sp, dt)
          turnToward(p, desire.face ?? Math.atan2(dz, dx), dt)
        }
        if (incoming(p)) faceBall(p)
      }
      if (p.role === 'GK') clampGoalkeeper(p, this.team0AttacksPositive)
      else clampOutfield(p)
      // Penalty corner: attackers steered by a human stay outside the circle until the injection.
      if (cornerSet && this.restart?.kind === 'corner' && p.team === attackingTeam && this.isHuman(p.index) && p.index !== this.taker) this.keepOutOfCircle(p)
    }
    // Everyone who isn't sprinting gets their breath back.
    for (const p of this.players) {
      const h = humans.find((x) => x.index === p.index)
      const userSprinting = h !== undefined && h.actions.sprint && h.wish.mag > 0.2 && p.exhausted <= 0
      if (!userSprinting && !this.aiSprinting.has(p.index)) p.stamina = Math.min(1, p.stamina + dt / RECOVER_SECONDS)
    }
    this.aiSprinting.clear()
    this.separate()
    for (const p of this.players) {
      if (cornerSet && this.cornerHold.has(p.index)) continue
      if (this.parked.has(p.index)) continue
      if (p.role === 'GK') clampGoalkeeper(p, this.team0AttacksPositive)
      else clampOutfield(p)
    }
  }

  /**
   * Walk around players standing in the way instead of pushing into them (two players running
   * straight at each other would otherwise get stuck). A player chasing the ball keeps going for it.
   */
  private steerAround(p: Player, ux: number, uz: number, chasing: boolean): { x: number; z: number } {
    let sx = 0
    let sz = 0
    for (const q of this.players) {
      if (q === p || this.parked.has(q.index)) continue
      if (chasing && q.index === this.ball.carrier) continue
      const ox = q.x - p.x
      const oz = q.z - p.z
      const along = ox * ux + oz * uz
      if (along <= 0 || along > 2.4) continue
      const lat = ox * -uz + oz * ux
      if (Math.abs(lat) > 1) continue
      // Step to the side away from them (a fixed side when exactly in line).
      const away = lat > 0.02 ? -1 : lat < -0.02 ? 1 : p.index % 2 ? 1 : -1
      const w = (1 - along / 2.4) * (1 - Math.abs(lat))
      sx += -uz * away * w * 1.6
      sz += ux * away * w * 1.6
    }
    if (sx === 0 && sz === 0) return { x: ux, z: uz }
    const nx = ux + sx
    const nz = uz + sz
    const n = hypot(nx, nz) || 1
    return { x: nx / n, z: nz / n }
  }

  private separate(): void {
    const min = 0.84
    for (let i = 0; i < this.players.length; i++) {
      for (let j = i + 1; j < this.players.length; j++) {
        const a = this.players[i]
        const b = this.players[j]
        const dx = b.x - a.x
        const dz = b.z - a.z
        const d = hypot(dx, dz)
        if (d >= min || d < 1e-4) continue
        const push = (min - d) * 0.5
        const nx = dx / d
        const nz = dz / d
        a.x -= nx * push
        a.z -= nz * push
        b.x += nx * push
        b.z += nz * push
      }
    }
  }

  private carryBall(): void {
    if (this.ball.carrier === null) return
    const p = this.players[this.ball.carrier]
    const stick = stickPoint(p)
    this.ball.x = stick.x
    this.ball.z = stick.z
    this.ball.y = 0.2
    this.ball.vx = p.vx
    this.ball.vz = p.vz
    this.ball.vy = 0
  }

  private integrateBall(dt: number): void {
    const ball = this.ball
    ball.vy -= GRAVITY * dt
    ball.x += ball.vx * dt
    ball.y += ball.vy * dt
    ball.z += ball.vz * dt
    if (ball.y <= ball.radius) {
      ball.y = ball.radius
      if (ball.vy < 0) ball.vy *= -0.28
      if (Math.abs(ball.vy) < 0.45) ball.vy = 0
      // Indoor the ball runs on a smooth floor and slows down much less.
      const drag = Math.exp(-turfDrag() * dt)
      ball.vx *= drag
      ball.vz *= drag
    }
    // Indoor side-boards: the ball rebounds off them.
    if (MODE.indoor) {
      const edge = PITCH.halfW - ball.radius
      if (Math.abs(ball.z) > edge && Math.abs(ball.x) < PITCH.halfL) {
        ball.z = Math.sign(ball.z) * edge
        if (Math.sign(ball.vz) === Math.sign(ball.z)) {
          ball.vz *= -0.7
          ball.vx *= 0.9
          this.emit({ kind: 'board', player: -1, power: Math.min(1, Math.abs(ball.vz) / 12) })
        }
      }
    }
    if (ball.y <= ball.radius && hypot(ball.vx, ball.vz) < 0.12) {
      ball.vx = 0
      ball.vz = 0
    }
    const speed = hypot(ball.vx, ball.vz)
    if (speed > 34) {
      ball.vx = (ball.vx / speed) * 34
      ball.vz = (ball.vz / speed) * 34
    }
  }

  private goalkeeperSave(dt: number): boolean {
    if (this.ball.carrier !== null) return false
    const speed = hypot(this.ball.vx, this.ball.vz)
    const fromX = this.ball.x
    const fromZ = this.ball.z
    const nextX = fromX + this.ball.vx * dt
    const nextZ = fromZ + this.ball.vz * dt
    for (const gk of this.players) {
      // A keeper who just missed can't grab the same ball again straight away.
      if (gk.role !== 'GK' || gk.retrap > 0) continue
      const defendsPositive = !attacksPositive(gk.team, this.team0AttacksPositive)
      if (!inCircle(this.ball.x, this.ball.z, defendsPositive) && !inCircle(gk.x, gk.z, defendsPositive)) continue
      // A lifted ball above head height sails over the keeper.
      if (this.ball.y > 2.1) continue
      const d = pointToSegment(gk.x, gk.z, fromX, fromZ, nextX, nextZ)
      // A keeper steered by a person saves what they get to, as any human player takes a ball.
      const level = this.isHuman(gk.index) ? FULL_STRENGTH : settingsFor(gk.team, this.difficulty)
      const reach = (speed > 20 ? 0.85 : 1.25) * level.keeperReach
      if (d <= reach) {
        if (level.keeperSaveChance < 1 && Math.random() > level.keeperSaveChance) {
          gk.retrap = 0.6
          continue
        }
        this.stats.onSave(gk, this.time)
        this.giveBall(gk)
        this.emit({ kind: 'save', player: gk.index, power: Math.min(1, speed / 28) })
        return true
      }
    }
    return false
  }

  private pickup(): void {
    if (this.ball.y > 1.3) return
    let best: Player | null = null
    let bestD = Infinity
    for (const p of this.players) {
      if (p.retrap > 0) continue
      if (p.team === this.shotOnGoal) continue
      if (this.session?.mayTrap && !this.session.mayTrap(this, p)) continue
      const stick = stickPoint(p)
      const d = hypot(this.ball.x - stick.x, this.ball.z - stick.z)
      const reach = this.isHuman(p.index) ? 1.05 : 0.9
      if (d < reach && d < bestD) {
        best = p
        bestD = d
      }
    }
    const speed = hypot(this.ball.vx, this.ball.vz)
    if (this.shotOnGoal !== null && speed < SHOT_LET_THROUGH_BELOW) this.shotOnGoal = null
    if (!best) return
    // On easier levels opponents often fail to stop a fast ball going past them.
    const level = this.isHuman(best.index) ? FULL_STRENGTH : levelOf(best, this.difficulty)
    const stopChance = best.role === 'GK' ? level.keeperSaveChance : level.interceptChance
    if (speed > 12 && stopChance < 1 && Math.random() > stopChance) {
      best.retrap = 0.3
      return
    }
    if (speed < 16 || bestD < 0.48) {
      this.giveBall(best)
      this.emit({ kind: 'trap', player: best.index, power: Math.min(1, speed / 16) })
    }
    else if (bestD < 0.75) {
      this.onPlay(best, false)
      this.ball.vx *= 0.55
      this.ball.vz *= 0.55
      best.retrap = 0.12
    }
  }

  private tackles(actions: InputActions, live: readonly LiveHuman[] = []): void {
    if (actions.tackle && this.phase === 'play' && this.ball.carrier !== this.controlled) {
      this.emit({ kind: 'tackle', player: this.controlled, power: 0 })
    }
    for (const { h, input } of live) {
      if (input.actions.tackle && this.phase === 'play' && this.ball.carrier !== h.controlled) {
        this.emit({ kind: 'tackle', player: h.controlled, power: 0 })
        h.tackleUntil = this.time + REMOTE_TACKLE_WINDOW
      }
    }
    if (this.phase !== 'play' || this.ball.carrier === null) return
    const trySteal = (p: Player, user: boolean): boolean => {
      // The carrier now: an earlier tackle this step may have won the ball already.
      if (this.ball.carrier === null) return false
      const carrier = this.players[this.ball.carrier]
      if (p.team === carrier.team || p.retrap > 0) return false
      const level = user ? FULL_STRENGTH : levelOf(p, this.difficulty)
      if (this.inTackleRange(p, carrier, level.tackleReach)) {
        // Standing still with the ball: after a second or so every tackle gets more likely,
        // also on easy, so the ball can't be kept forever by not moving.
        const chance = level.tackleChance + (1 - level.tackleChance) * clamp((this.carrierStill - 1.2) / 3, 0, 1)
        if (chance < 1 && Math.random() > chance) {
          p.think = level.tackleCooldown
          this.emit({ kind: 'tackle', player: p.index, power: 0 })
          return false
        }
        this.takeBall(p, carrier)
        return true
      }
      return false
    }
    if (actions.tackle) trySteal(this.players[this.controlled], true)
    // Remote humans whose screen showed the tackle hitting (see `tackleTarget`): the host accepts
    // it while that opponent still has the ball and is still close.
    for (const { h, input } of live) {
      const claim = input.tackleClaim ?? -1
      if (claim < 0 || this.ball.carrier !== claim) continue
      const p = this.players[h.controlled]
      const carrier = this.players[claim]
      if (carrier.team === h.team || hypot(p.x - carrier.x, p.z - carrier.z) > CLAIM_REACH) continue
      this.takeBall(p, carrier)
      h.tackleUntil = 0
    }
    // Remote humans: a tackle pressed in the last REMOTE_TACKLE_WINDOW seconds still counts.
    for (const h of this.others) {
      if (h.controlled < 0 || (h.tackleUntil ?? 0) <= this.time || this.ball.carrier === null) continue
      if (trySteal(this.players[h.controlled], true)) h.tackleUntil = 0
    }
    if (this.ball.carrier === null) return
    const view = this.snapshot()
    for (const index of pressersOf(view)) {
      const p = this.players[index]
      if (p.think > 0) continue
      if (trySteal(p, false)) break
    }
  }

  /**
   * Would a tackle by `p` reach the carrier's ball right now? Face to face with the stick on the
   * ball, the bodies are about 1.6 m apart.
   */
  private inTackleRange(p: Player, carrier: Player, reach: number): boolean {
    const stick = stickPoint(p)
    const stickD = hypot(stick.x - this.ball.x, stick.z - this.ball.z)
    const body = hypot(p.x - carrier.x, p.z - carrier.z)
    const toX = this.ball.x - p.x
    const toZ = this.ball.z - p.z
    const toLen = hypot(toX, toZ) || 1
    const facingBall = (Math.cos(p.facing) * toX + Math.sin(p.facing) * toZ) / toLen > 0.15
    return body < 1.9 && stickD < reach && facingBall
  }

  private takeBall(p: Player, carrier: Player): void {
    this.stats.onSteal(p)
    this.emit({ kind: 'steal', player: p.index, power: 1, victim: carrier.index })
    this.giveBall(p)
    p.think = 0.7
  }

  /**
   * Guest: does a tackle by this player hit, as the match looks on this screen? Returns the
   * player it takes the ball from, or -1. The guest sends this with the button, and the host
   * accepts it (a guest's screen runs about 0.2 s behind the host; judged on the host the same
   * tackle would find the stick beside the ball).
   */
  tackleTarget(index: number): number {
    if (this.phase !== 'play' || this.ball.carrier === null || index < 0) return -1
    const p = this.players[index]
    const carrier = this.players[this.ball.carrier]
    if (p.team === carrier.team || p.retrap > 0) return -1
    return this.inTackleRange(p, carrier, FULL_STRENGTH.tackleReach) ? carrier.index : -1
  }

  private fouls(): void {
    if (this.ball.carrier !== null) {
      const carrier = this.players[this.ball.carrier]
      for (const p of this.players) {
        if (p.team === carrier.team) continue
        if (p.role === 'GK' && inCircle(p.x, p.z, !attacksPositive(p.team, this.team0AttacksPositive))) continue
        const body = hypot(p.x - carrier.x, p.z - carrier.z)
        const stick = stickPoint(p)
        const stickD = hypot(stick.x - this.ball.x, stick.z - this.ball.z)
        if (body < 0.68 && stickD > 0.95) {
          const inAttackCircle = inCircle(carrier.x, carrier.z, attacksPositive(carrier.team, this.team0AttacksPositive))
          if (!inAttackCircle) continue
          // Stopping a likely goal (close in front of the goal) counts as deliberate: penalty stroke.
          const goalX = goalXOf(attacksPositive(carrier.team, this.team0AttacksPositive))
          const probable = Math.abs(goalX - carrier.x) < 9 && Math.abs(carrier.z) < 5
          const r = restartForFoul(p.team, carrier.x, carrier.z, this.team0AttacksPositive, probable)
          const title = r.kind === 'stroke' ? 'OBSTRUCTIE — STRAFBAL' : r.kind === 'corner' ? 'OBSTRUCTIE — STRAFCORNER' : 'OBSTRUCTIE'
          this.callStop(r, title, 'obstruction', r.kind === 'stroke' ? 'Fout die een doelpunt verhinderde' : 'Lichaamscontact', r.kind === 'stroke' ? 'stroke' : r.kind === 'corner' ? 'corner' : 'free')
          return
        }
      }
    } else if (this.ball.y < 0.35) {
      // Foot foul ("voetfout"): a low ball strikes a field player's feet instead of the stick,
      // either because it was played at them or because they ran into it.
      const ballSpeed = hypot(this.ball.vx, this.ball.vz)
      for (const p of this.players) {
        if (p.role === 'GK' || p.retrap > 0 || this.parked.has(p.index)) continue
        const body = hypot(this.ball.x - p.x, this.ball.z - p.z)
        if (body > 0.32) continue
        const stick = stickPoint(p)
        const stickD = hypot(stick.x - this.ball.x, stick.z - this.ball.z)
        const into = (p.vx * (this.ball.x - p.x) + p.vz * (this.ball.z - p.z)) / (body || 1)
        if (stickD > 0.55 && (ballSpeed > 2.5 || into > 1.2)) {
          const r = restartForFoul(p.team, p.x, p.z, this.team0AttacksPositive)
          this.callStop(r, r.kind === 'corner' ? 'VOETFOUT — STRAFCORNER' : 'VOETFOUT', 'foot', `Bal tegen de voet van ${p.name}`, r.kind === 'corner' ? 'corner' : 'free')
          return
        }
      }
    }
  }

  private followPossession(): void {
    if (this.ball.carrier === this.lastCarrier) return
    const carrier = this.ball.carrier !== null ? this.players[this.ball.carrier] : null
    const lastTeam = this.lastCarrier !== null ? this.players[this.lastCarrier].team : null
    const humans = this.humanList()
    for (const h of humans) {
      if (carrier && carrier.team === h.team) {
        // Our team won the ball: steer the carrier (with two humans on the team, the one whose
        // player is nearer).
        if (this.isHuman(carrier.index)) continue
        // The keeper clears the ball by themselves; the human takes over whoever receives it.
        if (carrier.role === 'GK') continue
        const mine = this.players[h.get()]
        const myDist = Math.hypot(mine.x - carrier.x, mine.z - carrier.z)
        const nearer = humans.some((o) => {
          if (o === h || o.team !== h.team) return false
          const theirs = this.players[o.get()]
          return Math.hypot(theirs.x - carrier.x, theirs.z - carrier.z) < myDist
        })
        if (nearer) continue
        h.set(carrier.index)
      } else if (carrier && (lastTeam === null || lastTeam === h.team)) {
        // The other team won it: take the defender nearest the ball (not another human's).
        h.set(this.nearestField(h.team, h.get(), humans.filter((o) => o !== h).map((o) => o.get())))
      }
    }
    this.lastCarrier = this.ball.carrier
  }


  giveBall(p: Player): void {
    this.stats.onReceive(p, this.time)
    this.clearCarrier()
    this.ball.carrier = p.index
    this.highBall = null
    p.hasBall = true
    // A moment to control the ball before deciding; a player with vision plays it on sooner.
    p.think = this.isHuman(p.index) ? 0.55 : 0.25 + 0.3 * (1 - levelOf(p, this.difficulty).vision)
    this.onPlay(p, false)
    if (this.phase === 'set') {
      this.phase = 'play'
      this.restart = null
    }
  }

  /**
   * Hit or pass the ball. `lift` (0..1) trades ground speed for height:
   * a fully lifted shot rises about 2 m over 10 m; a fully lifted pass is an aerial of ~25 m.
   */
  strike(p: Player, dirX: number, dirZ: number, power: number, shot: boolean, lift = 0): void {
    const n = hypot(dirX, dirZ) || 1
    const dx = dirX / n
    const dz = dirZ / n
    this.clearCarrier()
    const stick = stickPoint(p)
    this.ball.x = stick.x + dx * 0.35
    this.ball.z = stick.z + dz * 0.35
    this.ball.y = 0.16
    // Indoor (U10) hitting is not allowed, only pushing: a shot leaves the stick no faster than the
    // hardest push and stays on the floor unless it is lifted on purpose (allowed at goal).
    const push = shot && !rules().hitting
    const hitSpeed = 11 + power * 21
    const base = shot ? (push ? Math.min(hitSpeed, PASS_MAX_SPEED) : hitSpeed) : PASS_MIN_SPEED + power * (PASS_MAX_SPEED - PASS_MIN_SPEED)
    const speed = base * (1 - (shot ? 0.25 : 0.3) * lift)
    this.ball.vx = dx * speed
    this.ball.vz = dz * speed
    this.ball.vy = (shot && !push ? power * 0.85 : 0.15) + lift * (shot ? 6.5 : 8.5)
    p.retrap = 0.3
    p.facing = Math.atan2(dz, dx)
    this.emit({ kind: shot ? 'shot' : 'pass', player: p.index, power, lift })
    if (shot) this.stats.onShot(p, this.time)
    else this.stats.onPass(p, this.time)
    const attacksPos = attacksPositive(p.team, this.team0AttacksPositive)
    // A lifted ball: remember who played it and from where (dangerous if it reaches a player high).
    this.highBall = this.ball.vy > 2 ? { team: p.team, by: p.index, x: p.x, z: p.z, atGoal: shot && inCircle(p.x, p.z, attacksPos) } : null
    if (this.phase === 'set' && this.restart?.kind === 'stroke') {
      // Penalty stroke: one attempt. The keeper may move now, everyone else waits until it's over.
      const goalPositive = attacksPos
      this.strokeLive = { team: p.team, goalPositive, until: this.time + 2.2 }
      for (const q of this.players) if (q.role === 'GK' && q.team !== p.team) this.cornerHold.delete(q.index)
      p.retrap = 3
    }
    if (this.phase === 'set' && this.restart?.kind === 'corner') {
      this.cornerExit = attacksPos ? 1 : -1
      this.cornerHold.clear()
    }
    this.unaware.clear()
    for (const q of this.players) if (q !== p && Math.random() < Match.UNAWARE_CHANCE) this.unaware.add(q.index)
    p.hasBall = false
    this.onPlay(p, shot)
    if (shot && inCircle(p.x, p.z, attacksPos)) {
      // Heading between the posts (with a little margin)? Then it's a shot on goal.
      const goalX = attacksPos ? PITCH.halfL : -PITCH.halfL
      const ahead = (goalX - this.ball.x) / (dx || 1e-6)
      const zAtLine = this.ball.z + dz * ahead
      if (ahead > 0 && Math.abs(zAtLine) < PITCH.post + 1) this.shotOnGoal = p.team
    }
    // Hit towards their own back-line by a defender in their own half: over it is "on purpose".
    const ownLine = attacksPos ? -1 : 1
    this.deliberateOut = p.role !== 'GK' && dx * ownLine > 0.6 && !inAttackingHalf(p.x, attacksPos)
    if (this.phase === 'set') {
      this.phase = 'play'
      this.restart = null
    }
  }

  private onPlay(p: Player, hit: boolean): void {
    this.shotOnGoal = null
    this.lastTouch = p.team
    this.lastTouchBy[p.team] = p.index
    void hit
    this.deliberateOut = false
    // Free hit near the circle (U10): the restriction ends once another player touches the ball.
    if (this.restrict) {
      if (this.restrict.by < 0) this.restrict.by = p.index
      else if (p.index !== this.restrict.by) this.restrict = null
    }
    // After a corner injection a goal only counts once the ball has been outside the circle.
    if (attacksPositive(p.team, this.team0AttacksPositive)) {
      this.eligiblePos = this.cornerExit !== 1 && inCircle(this.ball.x, this.ball.z, true)
    } else {
      this.eligibleNeg = this.cornerExit !== -1 && inCircle(this.ball.x, this.ball.z, false)
    }
  }

  clearCarrier(): void {
    this.windups.clear()
    if (this.ball.carrier === null) return
    this.players[this.ball.carrier].hasBall = false
    this.ball.carrier = null
  }

  applyRestart(restart: Restart): void {
    // Play has stopped: a good moment for the rolling substitutions.
    // No substitutions at a penalty corner (KBHB U10: "Wissels elk moment behalve tijdens PC").
    if (this.sinceSub >= SUB_INTERVAL && this.bench.length && restart.kind !== 'corner' && restart.kind !== 'stroke') this.makeSubs()
    this.strokeLive = null
    this.highBall = null
    this.shotOnGoal = null
    this.deliberateOut = false
    // Centre pass: everyone in their own half.
    if (restart.kind === 'center') this.teleportFormation()
    this.phase = 'set'
    this.phaseTime = 0
    this.restart = restart
    this.resetCharge()
    this.whistleCool = 0.5
    this.clearCarrier()
    for (const p of this.players) p.hasBall = false
    this.ball.x = restart.x
    this.ball.z = restart.z
    this.ball.y = this.ball.radius
    this.ball.vx = 0
    this.ball.vy = 0
    this.ball.vz = 0
    this.eligiblePos = false
    this.eligibleNeg = false
    this.restrict = restart.restrictCircle
      ? {
          traveled: 0,
          attackPositive: attacksPositive(restart.team, this.team0AttacksPositive),
          team: restart.team,
          by: -1,
        }
      : null
    this.taker = this.pickTaker(restart)
    this.takerAim = null
    this.takerHold = 0
    this.cornerExit = 0
    this.cornerHold.clear()
    this.masked.clear()
    if (restart.kind === 'corner') {
      this.setupCorner(restart)
      this.stats.onCorner(restart.team)
    }
    if (restart.kind === 'stroke') this.setupStroke(restart)
    this.pinTaker()
    this.pushOpponents()
    // Each human gets the taker if it's their restart (the first human of that team), otherwise
    // the player nearest the ball that no other human steers.
    const humans = this.humanList()
    const assigned: number[] = []
    humans.forEach((h, k) => {
      if (restart.team === h.team && !assigned.includes(this.taker)) h.set(this.taker)
      else h.set(this.nearestField(h.team, -1, [...assigned, ...humans.slice(k + 1).map((o) => o.get())]))
      assigned.push(h.get())
    })
    for (const h of this.others) {
      h.charging = false
      h.passCharging = false
      h.shotPower = 0
      h.passPower = 0
      h.tackleUntil = 0
    }
    this.lastCarrier = null
    this.message = RESTART_LABEL[restart.kind]
  }

  private pickTaker(restart: Restart): number {
    if (restart.kind === 'center') return this.activeRole(restart.team, ['CM', 'ST']).index
    // A midfielder injects; the striker waits at the top of the circle to shoot.
    if (restart.kind === 'corner') return this.activeRole(restart.team, ['LM', 'RM']).index
    if (restart.kind === 'stroke') return this.activeRole(restart.team, ['ST', 'CM']).index
    let best = this.activeRole(restart.team, ['CM', 'ST']).index
    let bestD = Infinity
    for (const p of this.players) {
      if (p.team !== restart.team || p.role === 'GK' || this.parked.has(p.index)) continue
      const d = hypot(p.x - restart.x, p.z - restart.z)
      if (d < bestD) {
        bestD = d
        best = p.index
      }
    }
    return best
  }

  private pinTaker(): void {
    if (!this.restart) return
    const p = this.players[this.taker]
    let face = attacksPositive(p.team, this.team0AttacksPositive) ? 0 : Math.PI
    if (this.restart.kind === 'stroke') face = Math.atan2(-this.restart.z, goalXOf(attacksPositive(p.team, this.team0AttacksPositive)) - this.restart.x)
    else if (this.restart.kind === 'corner') {
      // The injector faces the top of the circle, where the striker waits.
      const goalPositive = attacksPositive(p.team, this.team0AttacksPositive)
      const topX = (goalPositive ? PITCH.halfL : -PITCH.halfL) + (goalPositive ? -1 : 1) * (PITCH.circleR + 0.8)
      face = Math.atan2(-this.restart.z, topX - this.restart.x)
    }
    // A human taker who has aimed: that way (the taker steps round the ball).
    if (this.takerAim !== null && this.isHuman(this.taker)) face = this.takerAim
    p.facing = face
    p.x = this.restart.x - Math.cos(face) * 0.78
    p.z = this.restart.z - Math.sin(face) * 0.78
    p.vx = 0
    p.vz = 0
    this.ball.x = this.restart.x
    this.ball.z = this.restart.z
    this.ball.y = this.ball.radius
    this.ball.vx = 0
    this.ball.vy = 0
    this.ball.vz = 0
  }

  /**
   * Penalty corner, U10 rules (KBHB / ARBH 2025-26): the ball on the back-line at least 10 m from
   * the post, the injector with a foot outside the field. Defending: the keeper in the goal and
   * 3 defenders (U12: 4, see category.ts) behind the back-line; all other defenders wait in the other circle (indoor: near
   * the far back-line) until the ball is played. Everyone except the injector stays outside the
   * circle and 5 m from the injector. The striker waits at the top of the circle to take the ball
   * outside it (a goal only counts once the ball has been out), two attackers wait at the sides
   * of the circle, the rest stays back as cover.
   */
  private setupCorner(r: Restart): void {
    const att = r.team
    const goalPositive = attacksPositive(att, this.team0AttacksPositive)
    const goalX = goalXOf(goalPositive)
    const into = intoField(goalPositive)
    const R = PITCH.circleR
    const hold = (p: Player, x: number, z: number, faceX: number, faceZ: number) => {
      this.cornerHold.set(p.index, { x, z, face: Math.atan2(faceZ - z, faceX - x) })
      p.x = x
      p.z = z
      p.vx = 0
      p.vz = 0
    }
    const active = (p: Player) => !this.parked.has(p.index)
    const attackers = this.players.filter((p) => p.team === att && p.role !== 'GK' && p.index !== this.taker && active(p))
    const striker = attackers.find((p) => p.role === 'ST') ?? attackers[0]
    const others = attackers.filter((p) => p !== striker)
    const ring = others.slice(0, 2)
    const cover = others.slice(2)
    // Far enough out that the ball is stopped outside the circle, not on its line.
    if (striker) hold(striker, goalX + into * (R + 3), 0, r.x, r.z)
    // Around the circle, but away from the injector's side so nobody is within 5 m of the ball.
    const side = Math.sign(r.z) || 1
    const angles = [-side * 40, side * 30]
    ring.forEach((p, i) => {
      const a = (angles[i] * Math.PI) / 180
      let rad = R + 1.4
      let x = goalX + into * Math.cos(a) * rad
      let z = Math.sin(a) * rad + Math.sign(Math.sin(a)) * PITCH.post
      for (let k = 0; k < 20 && (inCircle(x, z, goalPositive) || hypot(x - r.x, z - r.z) < PITCH.five + 0.5); k++) {
        rad += 0.6
        x = goalX + into * Math.cos(a) * rad
        z = Math.sin(a) * rad + Math.sign(Math.sin(a)) * PITCH.post
      }
      hold(p, x, z, goalX, 0)
    })
    // Cover: spread out well behind the circle, ready for a counter-attack.
    cover.forEach((p, i) => hold(p, goalX + into * (R + 10 + (i % 2) * 6), (i - (cover.length - 1) / 2) * PITCH.halfW * 0.45, goalX, 0))

    const def = otherTeam(att)
    const keeper = this.players.find((p) => p.team === def && p.role === 'GK')
    // The keeper and the defenders stand in one row on the goal line, between the posts.
    if (keeper) hold(keeper, goalX + into * 0.05, 0, r.x, r.z)
    const defenders = this.players
      .filter((p) => p.team === def && p.role !== 'GK' && active(p))
      .sort((a, b) => Math.abs(a.x - goalX) - Math.abs(b.x - goalX))
    // On the goal line beside the keeper, with a face mask on: U10 three, U11/U12 four. Two by
    // the posts, the others either side of the keeper (feet just behind the line, as the rule asks).
    const lineZ = [-0.86 * PITCH.post, 0.86 * PITCH.post, side * 0.43 * PITCH.post, -side * 0.43 * PITCH.post]
    this.maskGoalX = goalX
    const onLine = Math.min(rules().cornerDefenders, lineZ.length)
    // The rest of the defenders: youth and indoor wait in the other circle (indoor: within 9 m of
    // the far back-line). Senioren outdoors wait beyond the centre line.
    const farX = -goalX
    const farInto = -into
    const halfway = rules().cornerRest === 'halfway'
    let k = 0
    const rest = defenders.length - onLine
    defenders.forEach((p, i) => {
      if (i < onLine) {
        hold(p, goalX - into * 0.05, lineZ[i], r.x, r.z)
        this.masked.add(p.index)
      } else if (halfway) {
        hold(p, into * (6 + (k % 2) * 3), (k - (rest - 1) / 2) * 4, goalX, 0)
        k++
      } else {
        hold(p, farX + farInto * (3.5 + (k % 2) * 2.5), (k - (rest - 1) / 2) * 3, goalX, 0)
        k++
      }
    })
  }

  /**
   * Penalty stroke (U10 outdoor): the ball on the penalty spot, the taker behind it, the defending
   * keeper on the goal line. Everyone else waits beyond the 23 m line until the stroke is over.
   */
  private setupStroke(r: Restart): void {
    const goalPositive = attacksPositive(r.team, this.team0AttacksPositive)
    const goalX = goalXOf(goalPositive)
    const into = intoField(goalPositive)
    const hold = (p: Player, x: number, z: number, faceX: number, faceZ: number) => {
      this.cornerHold.set(p.index, { x, z, face: Math.atan2(faceZ - z, faceX - x) })
      p.x = x
      p.z = z
      p.vx = 0
      p.vz = 0
    }
    const keeper = this.players.find((p) => p.team !== r.team && p.role === 'GK')
    if (keeper) hold(keeper, goalX + into * 0.2, 0, r.x, r.z)
    const others = this.players.filter((p) => p !== keeper && p.index !== this.taker && !this.parked.has(p.index))
    others.forEach((p, i) => {
      const z = -PITCH.halfW * 0.75 + (i * PITCH.halfW * 1.5) / Math.max(1, others.length - 1)
      hold(p, goalX + into * (PITCH.area23 + 2 + (i % 2) * 2), z, goalX, 0)
    })
  }

  /** The stroke has been taken and came to nothing (saved, stopped or too long ago). */
  private strokeOver(): boolean {
    const s = this.strokeLive
    if (!s) return false
    if (this.time > s.until) return true
    const c = this.ball.carrier
    if (c !== null && this.players[c].team !== s.team) return true
    return hypot(this.ball.vx, this.ball.vz) < 0.3 && this.time > s.until - 1.6
  }

  /** No goal from the stroke: free hit for the defenders, 15 m in front of the goal. */
  private endStroke(): void {
    const s = this.strokeLive
    this.strokeLive = null
    this.cornerHold.clear()
    if (!s) return
    const goalX = goalXOf(s.goalPositive)
    const r = freeHit(otherTeam(s.team), goalX + intoField(s.goalPositive) * 15, 0, this.team0AttacksPositive)
    this.callStop(r, 'STRAFBAL GEMIST', 'free', 'Vrije slag op 15 m')
  }

  /**
   * Dangerous play (U10): a lifted ball above knee height near a player. High balls are only
   * allowed as a shot at goal. Free hit to the other team where the ball was lifted.
   */
  private dangerousBall(): boolean {
    const h = this.highBall
    if (!h || this.phase !== 'play' || this.ball.carrier !== null) return false
    if (this.ball.y <= this.ball.radius + 0.02 && this.ball.vy === 0) {
      this.highBall = null
      return false
    }
    if (h.atGoal || this.strokeLive || this.ball.y < KNEE || this.ball.y > 2.4) return false
    for (const p of this.players) {
      if (p.index === h.by || this.parked.has(p.index)) continue
      if (p.role === 'GK' && inCircle(p.x, p.z, !attacksPositive(p.team, this.team0AttacksPositive))) continue
      if (hypot(p.x - this.ball.x, p.z - this.ball.z) > 1.8) continue
      // Youth: any high ball near a player, except a shot at goal. Senioren: only near an opponent.
      if (!rules().highOnlyAtGoal && p.team === h.team) continue
      this.highBall = null
      const r = freeHit(otherTeam(h.team), h.x, h.z, this.team0AttacksPositive)
      const why = rules().highOnlyAtGoal
        ? `Hoge bal bij ${p.name} — enkel op doel mag de bal hoog`
        : `Hoge bal gevaarlijk bij ${p.name}`
      this.callStop(r, 'GEVAARLIJK SPEL', 'dangerous', why, 'free')
      return true
    }
    return false
  }

  /**
   * Who must keep the free-hit distance (5 m outdoor, 3 m indoor) from the ball at this restart:
   * the opponents; in the opponents' half (U10 outdoor) everyone except the taker. Players on a
   * set position (penalty corner, stroke) are placed separately.
   */
  private mustKeepDistance(p: Player, r: Restart): boolean {
    if (this.parked.has(p.index) || p.index === this.taker || this.cornerHold.has(p.index)) return false
    if (r.kind === 'corner' || r.kind === 'stroke') return false
    if (p.team !== r.team) return true
    return this.teammatesMustStepBack(r)
  }

  /** Team-mates of the taker keep the distance too: the whole attacking half (youth), or only the 23 m zone (senioren). */
  private teammatesMustStepBack(r: Restart): boolean {
    const set = rules()
    if (!set.everyoneAwayInAttackingHalf) return false
    if (r.kind !== 'free' && r.kind !== 'sideline' && r.kind !== 'longcorner') return false
    const attack = attacksPositive(r.team, this.team0AttacksPositive)
    return set.teammatesAway === 'zone23' ? inDefensive23(r.x, r.z, attack) : inAttackingHalf(r.x, attack)
  }

  /** A computer team-mate of the taker at a free hit: not required, but stays out of the circle. */
  private givesRoom(p: Player, r: Restart): boolean {
    if (p.team !== r.team || p.index === this.taker || this.parked.has(p.index) || this.cornerHold.has(p.index)) return false
    return r.kind !== 'corner' && r.kind !== 'stroke' && r.kind !== 'center'
  }

  /** Put a player `dist` from the point, as close to where they stand as the field allows. */
  private placeAway(p: Player, x: number, z: number, dist: number): void {
    let dx = p.x - x
    let dz = p.z - z
    if (hypot(dx, dz) < 0.05) {
      dx = attacksPositive(p.team, this.team0AttacksPositive) ? -1 : 1
      dz = 0
    }
    const base = Math.atan2(dz, dx)
    for (let k = 0; k <= 12; k++) {
      for (const sign of k === 0 ? [1] : [1, -1]) {
        const a = base + sign * k * (Math.PI / 12)
        const nx = x + Math.cos(a) * dist
        const nz = z + Math.sin(a) * dist
        if (!inPitch(nx, nz, 0.5)) continue
        p.x = nx
        p.z = nz
        return
      }
    }
  }

  /** At a restart: everyone who must, stands the free-hit distance from the ball. */
  private pushOpponents(): void {
    const r = this.restart
    if (!r) return
    const need = PITCH.freeDist
    for (const p of this.players) {
      if (!this.mustKeepDistance(p, r) && !(this.givesRoom(p, r) && !this.isHuman(p.index))) continue
      if (hypot(p.x - r.x, p.z - r.z) >= need) continue
      this.placeAway(p, r.x, r.z, need + 0.05)
      if (p.role === 'GK') clampGoalkeeper(p, this.team0AttacksPositive)
    }
  }

  /** While the umpire shows the decision, players walk away from where the ball will be put. */
  private retreat(r: Restart, dt: number): void {
    const need = PITCH.freeDist + 0.3
    // The player of the restart team nearest the spot will take it.
    let takerGuess = -1
    let best = Infinity
    for (const p of this.players) {
      if (p.team !== r.team || p.role === 'GK' || this.parked.has(p.index)) continue
      const d = hypot(p.x - r.x, p.z - r.z)
      if (d < best) {
        best = d
        takerGuess = p.index
      }
    }
    const everyone = this.teammatesMustStepBack(r)
    for (const p of this.players) {
      if (this.parked.has(p.index) || p.index === takerGuess || r.kind === 'corner' || r.kind === 'stroke' || r.kind === 'center') continue
      if (p.team === r.team && !everyone) continue
      const dx = p.x - r.x
      const dz = p.z - r.z
      const d = hypot(dx, dz)
      if (d >= need) {
        p.vx *= 0.8
        p.vz *= 0.8
        continue
      }
      const ux = d > 0.05 ? dx / d : 1
      const uz = d > 0.05 ? dz / d : 0
      accelerate(p, ux * JOG * 0.9, uz * JOG * 0.9, dt)
      turnToward(p, Math.atan2(-uz, -ux), dt)
      if (p.role === 'GK') clampGoalkeeper(p, this.team0AttacksPositive)
      else clampOutfield(p)
    }
  }

  /** Where a player lines up for a centre pass: in their own half, opponents 5 m (3 m) from the ball. */
  private kickoffSpot(p: Player): { x: number; z: number } {
    const attacksPos = attacksPositive(p.team, this.team0AttacksPositive)
    const defX = attacksPos ? -PITCH.halfL : PITCH.halfL
    const depth = Math.min(p.depth, 0.44)
    const x = defX + -defX * 2 * depth
    const z = p.lane * (attacksPos ? 1 : -1) * (PITCH.halfW - 4.2)
    return { x, z }
  }

  /** Parked players (indoor 6 against 6) wait off the field, out of sight. */
  parkSpot(p: Player): { x: number; z: number } {
    return { x: -PITCH.halfL + 2 + p.index * 1.5, z: PITCH.halfW + 40 }
  }

  /**
   * Goal celebration. The scorer runs off towards the stand: straight there with a fist in the
   * air ('fist'), into a knee slide ('slide'), or in a wide curve with the arms spread ('plane').
   * The team-mates chase the scorer and gather round; the keeper stays back. The other team walks
   * back to its places, slowly. (The arms, the jumps and the slide itself are drawn by the renderer.)
   */
  private celebrate(dt: number): void {
    const t = this.celebrationTime
    const scorer = this.scorerIndex >= 0 ? this.players[this.scorerIndex] : null
    const style = this.celebrationStyle
    const mates = scorer ? this.players.filter((p) => p.team === scorer.team && p !== scorer && p.role !== 'GK' && !this.parked.has(p.index)) : []
    for (const p of this.players) {
      if (this.parked.has(p.index)) continue
      if (!scorer || p.team !== this.goalTeam) {
        // Heads down, a slow walk back.
        const spot = this.kickoffSpot(p)
        const dx = spot.x - p.x
        const dz = spot.z - p.z
        const d = hypot(dx, dz)
        if (d < 0.3) accelerate(p, 0, 0, dt)
        else {
          const speed = Math.min(1.4, d)
          accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
          turnToward(p, Math.atan2(dz, dx), dt * 0.5)
        }
        continue
      }
      if (p === scorer) {
        this.runScorer(p, style, t, dt)
        continue
      }
      if (p.role === 'GK') {
        // The keeper celebrates from the goal.
        accelerate(p, 0, 0, dt)
        turnToward(p, Math.atan2(scorer.z - p.z, scorer.x - p.x), dt)
        continue
      }
      // Team-mates: after a moment's surprise, sprint to a place round the scorer.
      const k = mates.indexOf(p)
      const a = scorer.facing + Math.PI + ((k + 0.5) / Math.max(1, mates.length) - 0.5) * Math.PI * 1.6
      const ring = 1.25 + (k % 2) * 0.55
      const tx = scorer.x + Math.cos(a) * ring
      const tz = scorer.z + Math.sin(a) * ring
      const dx = tx - p.x
      const dz = tz - p.z
      const d = hypot(dx, dz)
      if (t < 0.35 || d < 0.25) accelerate(p, scorer.vx * 0.9, scorer.vz * 0.9, dt)
      else {
        const speed = Math.min(SPRINT, d * 2.2 + hypot(scorer.vx, scorer.vz) * 0.8)
        accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
      }
      const toScorer = Math.atan2(scorer.z - p.z, scorer.x - p.x)
      turnToward(p, hypot(scorer.x - p.x, scorer.z - p.z) < 4 ? toScorer : Math.atan2(p.vz, p.vx), dt)
      clampOutfield(p)
    }
  }

  /** The scorer's own run (see `celebrate`). */
  private runScorer(p: Player, style: CelebrationStyle, t: number, dt: number): void {
    const dx = this.celebrateSpot.x - p.x
    const dz = this.celebrateSpot.z - p.z
    const d = hypot(dx, dz)
    if (style === 'slide' && t > 1.25) {
      // Down on the knees: glide on, slowing down.
      const f = Math.exp(-1.7 * dt)
      p.vx *= f
      p.vz *= f
      p.x += p.vx * dt
      p.z += p.vz * dt
    } else if (style === 'plane' && t > 0.5 && t < 3) {
      // Arms spread, banking round in a wide curve.
      const heading = Math.atan2(p.vz, p.vx) + (p.x > 0 ? 1 : -1) * 1.15 * dt
      accelerate(p, Math.cos(heading) * 6.2, Math.sin(heading) * 6.2, dt)
      turnToward(p, heading, dt)
    } else if (d < 0.6 || t > 2.6) {
      // Arrived: stand and celebrate facing the stand and the camera.
      accelerate(p, 0, 0, dt)
      turnToward(p, Math.atan2(-1, 0) + (p.x > 0 ? 0.6 : -0.6), dt * 0.5)
    } else {
      const speed = Math.min(style === 'slide' ? SPRINT : SPRINT * 0.85, d * 2)
      accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
      turnToward(p, Math.atan2(dz, dx), dt)
    }
    clampOutfield(p)
  }

  /** After a goal: everyone jogs back to their own half for the centre pass. */
  private walkToKickoff(dt: number, kicker: TeamId): void {
    void kicker
    const left = Math.max(0.35, this.phaseTime - 0.15)
    for (const p of this.players) {
      if (this.parked.has(p.index)) continue
      const spot = this.kickoffSpot(p)
      const dx = spot.x - p.x
      const dz = spot.z - p.z
      const d = hypot(dx, dz)
      if (d < 0.3) {
        accelerate(p, 0, 0, dt)
        turnToward(p, attacksPositive(p.team, this.team0AttacksPositive) ? 0 : Math.PI, dt)
        continue
      }
      const speed = Math.min(SPRINT, Math.max(JOG * 0.6, d / left))
      accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
      turnToward(p, Math.atan2(dz, dx), dt)
    }
  }

  /** Centre pass not taken yet: nobody crosses into the other half. */
  private keepOwnHalf(): void {
    for (const p of this.players) {
      if (p.index === this.taker || this.parked.has(p.index)) continue
      if (attacksPositive(p.team, this.team0AttacksPositive)) p.x = Math.min(p.x, -0.3)
      else p.x = Math.max(p.x, 0.3)
    }
  }

  /** Penalty corner: an attacker may not enter the circle or come within 5 m of the injector. */
  /** An attacker (not the keeper) while their penalty corner ball has not yet left the circle. */
  private waitsOutsideCircle(p: Player): boolean {
    return this.cornerExit !== 0 && p.role !== 'GK' && attacksPositive(p.team, this.team0AttacksPositive) === this.cornerExit > 0
  }

  /**
   * Move a point out of the circle at the `goalPositive` end (straight away from the goal), with
   * room to spare: a player reaches a little in front of himself, and should stop the ball outside.
   */
  private outsideCircle(pt: { x: number; z: number }, goalPositive: boolean): void {
    const goalX = goalXOf(goalPositive)
    let moved = false
    for (let k = 0; k < 40 && inCircle(pt.x, pt.z, goalPositive); k++) {
      const dx = pt.x - goalX
      const d = hypot(dx, pt.z) || 1
      pt.x += (dx / d) * 0.3
      pt.z += (pt.z / d) * 0.3
      moved = true
    }
    if (!moved) return
    const dx = pt.x - goalX
    const d = hypot(dx, pt.z) || 1
    pt.x += (dx / d) * 3
    pt.z += (pt.z / d) * 3
  }

  private keepOutOfCircle(p: Player): void {
    const r = this.restart
    if (!r) return
    const goalPositive = attacksPositive(r.team, this.team0AttacksPositive)
    const goalX = goalXOf(goalPositive)
    for (let k = 0; k < 30 && inCircle(p.x, p.z, goalPositive); k++) {
      const dx = p.x - goalX
      const dz = p.z
      const d = hypot(dx, dz) || 1
      p.x += (dx / d) * 0.25
      p.z += (dz / d) * 0.25
    }
    if (hypot(p.x - r.x, p.z - r.z) < PITCH.five) this.placeAway(p, r.x, r.z, PITCH.five + 0.05)
  }

  private teleportFormation(): void {
    for (const p of this.players) {
      const spot = this.parked.has(p.index) ? this.parkSpot(p) : this.kickoffSpot(p)
      p.x = spot.x
      p.z = spot.z
      p.vx = 0
      p.vz = 0
      p.facing = attacksPositive(p.team, this.team0AttacksPositive) ? 0 : Math.PI
      p.hasBall = false
      p.think = 0.6
      p.retrap = 0
    }
    this.ball.carrier = null
  }

  /** The first of these positions that is on the field (indoor some positions sit out). */
  private activeRole(team: TeamId, roles: Role[]): Player {
    for (const role of roles) {
      const p = this.players.find((q) => q.team === team && q.role === role && !this.parked.has(q.index))
      if (p) return p
    }
    return this.players.find((q) => q.team === team && q.role !== 'GK' && !this.parked.has(q.index)) ?? this.playerByRole(team, 'GK')
  }

  /** Indoors fewer play than the shape has: the spare positions sit out. */
  private parkForMode(): void {
    this.parked.clear()
    const size = teamSize()
    const out = size - PITCH.onField
    if (out <= 0) return
    const roles = (size > 8 ? PARKED_SENIOR : PARKED_YOUTH).slice(0, out)
    for (const p of this.players) if (roles.includes(p.role)) this.parked.add(p.index)
  }

  /**
   * Switch to another team-mate. The first press picks the best-placed player near the ball;
   * pressing again within a moment cycles through the next nearest ones.
   */
  /**
   * Line-up for a new match: the whole squad is shuffled, so the keeper and who starts on the
   * bench change every match. Everyone keeps their own shirt number.
   */
  private resetSquad(): void {
    this.bench = []
    this.parkForMode()
    const order = gantoiseSquad().map((_, i) => i)
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[order[i], order[j]] = [order[j], order[i]]
    }
    // The players on the field get the first names of the shuffled squad; the rest wait on the bench.
    const slots = this.players.filter((p) => p.team === 0 && !this.parked.has(p.index))
    order.forEach((squadIndex, k) => {
      const id = squadIdentity(squadIndex)
      if (k < slots.length) Object.assign(slots[k], id)
      else this.bench.push(id)
    })
    this.resetOpponentSquad()
    this.stint.clear()
    this.sinceSub = 0
    this.subNotice = ''
  }

  /**
   * Bring the bench players on for the outfield players who have been on longest.
   * The goalkeeper stays on. The newcomer takes over the leaver's position.
   */
  private makeSubs(): void {
    const swaps = [...this.subTeam(0, this.bench), ...this.subTeam(1, this.benchOpp).map((t) => `${this.opponent.short}: ${t}`)]
    this.sinceSub = 0
    if (swaps.length) {
      this.subNotice = swaps.join('   ')
      this.subNoticeAt = this.time
    }
  }

  /** One team's rolling substitutions: the bench comes on for the outfield players on longest. */
  private subTeam(team: TeamId, bench: Identity[]): string[] {
    const key = (name: string) => `${team}:${name}`
    const outfield = this.players
      .filter((p) => p.team === team && p.role !== 'GK' && !this.parked.has(p.index))
      .sort((a, b) => (this.stint.get(key(b.name)) ?? 0) - (this.stint.get(key(a.name)) ?? 0))
    const swaps: string[] = []
    // At most two changes at a time (indoor the bench has four).
    const count = Math.min(bench.length, outfield.length, 2)
    for (let k = 0; k < count; k++) {
      const leaving = outfield[k]
      const coming = bench.shift()
      if (!coming) break
      const left: Identity = { name: leaving.name, number: leaving.number, skin: leaving.skin }
      bench.push(left)
      this.stint.delete(key(left.name))
      Object.assign(leaving, coming)
      leaving.stamina = 1
      leaving.exhausted = 0
      this.stint.set(key(coming.name), 0)
      swaps.push(`${coming.name} ⇄ ${left.name}`)
      this.emit({ kind: 'sub', player: leaving.index, power: 0, team, name: left.name })
    }
    return swaps
  }


  private switchControl(): void {
    const quick = this.time - this.switchAt < 1.2 && this.switchOrder.length > 1
    this.switchAt = this.time
    if (quick) {
      this.switchIndex = (this.switchIndex + 1) % this.switchOrder.length
      const next = this.switchOrder[this.switchIndex]
      if (this.players[next]?.team === this.userTeam && (next === this.controlled || !this.isHuman(next))) this.controlled = next
      return
    }
    const team = this.userTeam
    const defendsPositive = !attacksPositive(team, this.team0AttacksPositive)
    const ownGoalX = defendsPositive ? PITCH.halfL : -PITCH.halfL
    const gkOk = inCircle(this.ball.x, this.ball.z, defendsPositive)
    const defending = this.ball.carrier !== null && this.players[this.ball.carrier].team !== team
    const ranked: { index: number; score: number }[] = []
    for (const p of this.players) {
      // Never switch onto the other human's player.
      if (p.team !== team || this.isHuman(p.index) || this.parked.has(p.index)) continue
      if (p.role === 'GK' && !gkOk) continue
      let score = hypot(p.x - this.ball.x, p.z - this.ball.z)
      // When defending, prefer players between the ball and our goal.
      if (defending && Math.abs(p.x - ownGoalX) < Math.abs(this.ball.x - ownGoalX)) score -= 3
      ranked.push({ index: p.index, score })
    }
    ranked.sort((x, y) => x.score - y.score)
    if (!ranked.length) return
    this.switchOrder = [...ranked.slice(0, 4).map((r) => r.index), this.controlled]
    this.switchIndex = 0
    this.controlled = this.switchOrder[0]
  }

  private nearestField(team: TeamId, current = -1, exclude: readonly number[] = []): number {
    const defendsPositive = !attacksPositive(team, this.team0AttacksPositive)
    const gkOk = inCircle(this.ball.x, this.ball.z, defendsPositive)
    let best = current >= 0 ? current : team === 0 ? 0 : teamSize()
    let bestD = Infinity
    for (const p of this.players) {
      // `exclude`: other humans' players, which must not be taken over.
      if (p.team !== team || exclude.includes(p.index) || this.parked.has(p.index)) continue
      if (p.role === 'GK' && !gkOk) continue
      const d = hypot(p.x - this.ball.x, p.z - this.ball.z)
      if (d < bestD) {
        bestD = d
        best = p.index
      }
    }
    return best
  }

  /** Host: pack the state for the guest. `events` are the events since the last snapshot. */
  makeSnapshot(events: SimEvent[]): NetSnapshot {
    const r = (v: number) => Math.round(v * 100) / 100
    const p: number[] = []
    const id: (string | number)[] = []
    for (const q of this.players) {
      p.push(r(q.x), r(q.z), r(q.facing), r(q.vx), r(q.vz), q.hasBall ? 1 : 0, r(q.stamina), r(q.exhausted), r(q.retrap))
      id.push(q.name, q.number, q.skin)
    }
    const b = this.ball
    const hum = (c: number, ch: boolean, sp: number, pc: boolean, pp: number, l: number, team: TeamId) => [c, ch ? 1 : 0, r(sp), pc ? 1 : 0, r(pp), r(l), team]
    return {
      p,
      id,
      pk: [...this.parked],
      b: [r(b.x), r(b.y), r(b.z), r(b.vx), r(b.vy), r(b.vz), b.carrier ?? -1],
      s: [this.score[0], this.score[1]],
      q: this.quarter,
      c: r(this.clock),
      ph: this.phase,
      pt: r(this.phaseTime),
      msg: this.message,
      st: this.stopTitle,
      sd: this.stopDetail,
      stop: r(this.stopTime),
      h: [
        hum(this.controlled, this.charging, this.shotPower, this.passCharging, this.passPower, this.lift, 0),
        ...this.others.map((o) => (o.controlled >= 0 ? hum(o.controlled, o.charging, o.shotPower, o.passCharging, o.passPower, o.lift, o.team) : [])),
      ],
      gt: this.goalTeam,
      sc: this.scorer,
      t0: this.team0AttacksPositive,
      mark: this.restart && this.phase === 'set' ? [r(this.restart.x), r(this.restart.z)] : null,
      bench: this.bench,
      benchOpp: this.benchOpp,
      sub: this.subNotice,
      subAt: r(this.subNoticeAt),
      time: r(this.time),
      ev: events,
      mk: [...this.masked],
      w: [...this.windups].flatMap(([i, w]) => [i, r(1 - w.left / w.total)]),
      ...(this.phase === 'full' ? { sx: this.stats.summary(this.score) } : {}),
      ...(this.scorerIndex >= 0 ? { gs: this.scorerIndex } : {}),
      ...(this.intro ? { in: r(this.introClock) } : {}),
    }
  }

  /**
   * Guest: take over the host's state. The guest's own human (seat `seat`, 1 or more) is put in
   * the fields the HUD and camera read (`controlled`, `charging`, ...); the other humans go in
   * `others`. Returns the players whose identity changed (a substitute came on), so their models
   * can be rebuilt.
   */
  applySnapshot(s: NetSnapshot, seat = 1): number[] {
    const changed: number[] = []
    this.players.forEach((q, i) => {
      const o = i * 9
      q.x = s.p[o]
      q.z = s.p[o + 1]
      q.facing = s.p[o + 2]
      q.vx = s.p[o + 3]
      q.vz = s.p[o + 4]
      q.hasBall = s.p[o + 5] === 1
      q.stamina = s.p[o + 6]
      q.exhausted = s.p[o + 7]
      q.retrap = s.p[o + 8]
      const name = String(s.id[i * 3])
      const number = Number(s.id[i * 3 + 1])
      const skin = Number(s.id[i * 3 + 2])
      if (q.name !== name || q.number !== number || q.skin !== skin) {
        q.name = name
        q.number = number
        q.skin = skin
        changed.push(i)
      }
    })
    this.parked.clear()
    for (const i of s.pk ?? []) this.parked.add(i)
    this.masked.clear()
    for (const i of s.mk ?? []) this.masked.add(i)
    const b = this.ball
    ;[b.x, b.y, b.z, b.vx, b.vy, b.vz] = s.b
    b.carrier = s.b[6] < 0 ? null : s.b[6]
    this.score[0] = s.s[0]
    this.score[1] = s.s[1]
    this.quarter = s.q
    this.clock = s.c
    this.phase = s.ph
    this.phaseTime = s.pt
    this.message = s.msg
    this.stopTitle = s.st
    this.stopDetail = s.sd
    this.stopTime = s.stop
    const mine = s.h[seat]
    if (mine && mine.length) {
      this.controlled = mine[0]
      this.charging = mine[1] === 1
      this.shotPower = mine[2]
      this.passCharging = mine[3] === 1
      this.passPower = mine[4]
      this.lift = mine[5]
    }
    this.others = []
    s.h.forEach((e, k) => {
      if (k === seat || !e || !e.length) return
      // The host is always on team 0 (older snapshots have no team field).
      const team: TeamId = e[6] === 1 ? 1 : 0
      this.others.push({ controlled: e[0], team, charging: e[1] === 1, shotPower: e[2], passCharging: e[3] === 1, passPower: e[4], lift: e[5] })
    })
    this.goalTeam = s.gt
    this.scorer = s.sc
    this.scorerIndex = s.gs ?? -1
    this.intro = s.in !== undefined
    this.introClock = s.in ?? 0
    this.team0AttacksPositive = s.t0
    this.restart = s.mark ? { team: 0, kind: 'free', x: s.mark[0], z: s.mark[1], restrictCircle: false } : null
    this.bench = s.bench
    this.benchOpp = s.benchOpp
    this.subNotice = s.sub
    this.subNoticeAt = s.subAt
    this.shownWindups.clear()
    const w = s.w ?? []
    for (let k = 0; k + 1 < w.length; k += 2) this.shownWindups.set(w[k], w[k + 1])
    this.time = s.time
    this.receivedStats = s.sx ?? null
    for (const e of s.ev) this.events.push(e)
    return changed
  }

  /** Is this player steered by a human (any of them)? */
  isHuman(index: number): boolean {
    if (index < 0) return false
    return (!this.spectate && index === this.controlled) || this.others.some((h) => h.controlled === index)
  }

  /** The humans still in the match (the first human first), as getter/setter pairs for their player. */
  private humanList(): { team: TeamId; get: () => number; set: (i: number) => void }[] {
    const list = this.spectate ? [] : [{ team: 0 as TeamId, get: () => this.controlled, set: (i: number) => (this.controlled = i) }]
    for (const h of this.others) {
      if (h.controlled >= 0) list.push({ team: h.team, get: () => h.controlled, set: (i: number) => (h.controlled = i) })
    }
    return list
  }

  /** Players steered by a human, for the computer players to leave alone. */
  private humanPlayers(): number[] {
    const list = this.spectate ? [] : [this.controlled]
    for (const h of this.others) if (h.controlled >= 0) list.push(h.controlled)
    return list
  }

  /**
   * Run some per-human logic for another human: their controlled player and charge state are
   * swapped into the fields the first human uses, then swapped back.
   */
  private asHuman<T>(h: HumanState, fn: () => T): T {
    const swap = () => {
      ;[this.controlled, h.controlled] = [h.controlled, this.controlled]
      ;[this.charging, h.charging] = [h.charging, this.charging]
      ;[this.shotPower, h.shotPower] = [h.shotPower, this.shotPower]
      ;[this.passCharging, h.passCharging] = [h.passCharging, this.passCharging]
      ;[this.passPower, h.passPower] = [h.passPower, this.passPower]
      ;[this.lift, h.lift] = [h.lift, this.lift]
    }
    swap()
    const team = this.userTeam
    this.userTeam = h.team
    try {
      return fn()
    } finally {
      this.userTeam = team
      swap()
    }
  }

  private wish(actions: InputActions, basis: Basis): { x: number; z: number; mag: number } {
    const x = basis.rightX * actions.moveX + basis.fwdX * actions.moveY
    const z = basis.rightZ * actions.moveX + basis.fwdZ * actions.moveY
    const mag = hypot(x, z)
    if (mag < 1e-4) return { x: 0, z: 0, mag: 0 }
    return { x: x / mag, z: z / mag, mag: Math.min(1, mag) }
  }

  private aimVector(p: Player, actions: InputActions, basis: Basis): { x: number; z: number } {
    if (actions.aimActive) {
      const x = basis.rightX * actions.aimX + basis.fwdX * actions.aimY
      const z = basis.rightZ * actions.aimX + basis.fwdZ * actions.aimY
      const mag = hypot(x, z) || 1
      return { x: x / mag, z: z / mag }
    }
    return { x: Math.cos(p.facing), z: Math.sin(p.facing) }
  }

  private snapshot(): AiSnapshot {
    return {
      players: this.players,
      ballX: this.ball.x,
      ballZ: this.ball.z,
      ballVx: this.ball.vx,
      ballVz: this.ball.vz,
      carrier: this.ball.carrier,
      humans: this.humanPlayers(),
      struckBy: this.lastTouchBy[this.lastTouch],
      parked: this.parked,
      possession: this.ball.carrier !== null ? this.players[this.ball.carrier].team : this.lastTouch,
      team0AttacksPositive: this.team0AttacksPositive,
      difficulty: this.difficulty,
      tactics: this.tactics,
    }
  }
}

