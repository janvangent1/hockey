import { aiSpeed, buildUpPass, chooseStrike, desireFor, openMate, pickFlank, pressersOf, type AiSnapshot, type StrikeChoice } from './ai'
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
  HOME_NAME,
  JOG,
  RECOVER_SECONDS,
  SPRINT,
  SPRINT_SECONDS,
  stickPoint,
  teamShape,
  TIRED,
  turnToward,
  type Identity,
} from './player'
import { goalXOf, inAttackingHalf, inCircle, MODE, PITCH } from './pitch'
import { rules } from './category'
import { centerRestart, evaluateBallOut, freeHit } from './rules'
import { applyFormation, DEFAULT_TACTIC, type Tactic } from './tactics'
import { MatchStats, type StatsSummary } from './stats'
import { turfDrag } from './weather'
import { createSession, type DrillId, type Session } from './drills'
import { otherTeam, type Basis, type CameraMode, type Device, type InputActions, type PhaseKind, type Player, type Restart, type RestartKind, type Role, type TeamId } from './types'
import type { SimEvent, UmpireSignal } from './events'
import { RenderInterpolation } from './interpolation'
import type { NetSnapshot } from './net-snapshot'
import * as ballPlay from './ball-play'
import * as ceremony from './ceremony'
import { CELEBRATE_SECONDS, CELEBRATE_SKIP_AFTER, CELEBRATION_STYLES, GOAL_WALK, type CelebrationStyle } from './ceremony'
import * as control from './control'
import type { HumanState, LiveHuman, RemoteInput } from './control'
import * as gates from './gates'
import { GATE_HALF } from './gates'
import * as netSnapshot from './net-snapshot'
import * as setPieces from './set-pieces'
import * as squad from './squad'
import { SUB_INTERVAL } from './squad'

/*
 * One match (or training) of field hockey: the players, the ball, the clock and the umpires'
 * decisions, 60 steps per second, without any drawing. The parts live in their own files and work
 * on the Match they are given:
 *   control.ts     the humans: buttons, aiming, which player each of them steers
 *   ball-play.ts   the ball between the players: rolling, saves, trapping, tackles, fouls
 *   set-pieces.ts  free hits, penalty corners and strokes: who takes them, where everyone stands
 *   squad.ts       line-ups, places on the field and substitutions
 *   ceremony.ts    the walk-out before the match and the goal celebration
 *   gates.ts       the gates training
 *   net-snapshot.ts  the state the host sends to the guests in multiplayer
 * Their state stays on Match; fields without `private` that are not documented as public are
 * meant for those files, not for the renderer.
 */

/** Pass speed in m/s: a tap gives the minimum, a full hold the maximum. */
export const PASS_MIN_SPEED = 10
export const PASS_MAX_SPEED = 24

/** Seconds a human gets to take a restart; after that the ball is played for them (no time-wasting). */
export const TAKE_SECONDS = 8
/** While they are charging or aiming a hit, this much longer. */
const TAKE_EXTRA = 2
/** From this many seconds left the screen counts down. */
const TAKE_WARNING = 4
/** At full time, buttons only start a new match after this long without a press (s): whoever is still hammering pass or shoot must not lose the end screen. */
export const FULL_TIME_QUIET = 1.5

/**
 * An attacking free hit near the circle (FIH 13.2f, indoor 13.2e): the ball may not be played into
 * the circle until it has travelled 5 m (indoor 3 m), not necessarily in one direction, or a
 * defender has touched it. The taker may play it again (a self-pass) and team-mates may pass it
 * around, but that does not lift the restriction: only the distance or a defender's touch does.
 */
interface Restrict {
  traveled: number
  attackPositive: boolean
  team: TeamId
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
  /**
   * "Mijn speler": the user plays the player in this position for the whole match, and only them
   * (no switching, never substituted, the computer never steers them). Null: the user plays the
   * whole team. Only alone against the computer.
   */
  myRole: Role | null = null
  /** The player index of `myRole` in the match under way, or -1. */
  mySlot = -1
  /** "Mijn speler": when the user last asked a team-mate for the ball (match time). */
  callAt = -Infinity
  /** "Mijn speler": the team-mate who is free for a pass while the user has the ball, or -1. */
  askingFor = -1
  private askCheck = 0
  difficulty: Difficulty = FULL_STRENGTH
  readonly events: SimEvent[] = []
  windups = new Map<number, Windup>()
  /** Wind-ups received in a snapshot (guest, replay): player index -> progress 0..1. */
  shownWindups = new Map<number, number>()
  time = 0
  /**
   * Multiplayer: the other humans, in seat order (1 against 1 or together: one; 2 against 2:
   * three). The first human (the host, always on team 0; on a guest, the guest themselves) uses
   * the fields `controlled`, `charging`, `shotPower`, ... as before.
   */
  others: HumanState[] = []
  /** Team of the human currently being processed (0 for the first human). */
  userTeam: TeamId = 0
  /** A training is on (the gates, see gates.ts, or a drill with attempts, see `session`). */
  training = false
  trainingGoals = 0
  /** Lap time of the last goal in training, and the best one (seconds). */
  lastLap: number | null = null
  bestLap: number | null = null
  /** Training gates: the centre of each pair of cones, and whether the user went through. */
  readonly cones: { x: number; z: number; state: 'open' | 'done' | 'missed' }[] = []
  /** Gates training (gates.ts): when the lap started, when the next attempt begins, where the start line is. */
  lapStart: number | null = null
  trainingResetAt = -1
  trainingStartX = 0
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
  readonly cornerHold = new Map<number, { x: number; z: number; face: number }>()
  /**
   * The field players who defend a penalty corner from the goal wear a face mask: from the set-up
   * until the ball is well away from that goal (or the next stop in play).
   */
  readonly masked = new Set<number>()
  maskGoalX = 0
  /** After a corner injection: the goal (+1 / -1) where the ball must leave the circle before a goal counts. */
  cornerExit = 0
  /**
   * The computer player who received this penalty corner's injection (-1: none, -2: whoever of
   * `cornerTeam` takes it first): until `cornerStrikerUntil` they step into the circle and shoot
   * (the drag flick) instead of passing.
   */
  cornerStriker = -1
  cornerStrikerUntil = 0
  cornerTeam: TeamId = 0
  /** When this penalty corner's ball was injected (match time, s). */
  cornerInjectedAt = 0
  /** Computer players sprinting this step (they don't recover stamina meanwhile). */
  private readonly aiSprinting = new Set<number>()
  sinceSub = 0
  /** Seconds each Gantoise player has been on the field since they last came on. */
  stint = new Map<string, number>()
  switchAt = -10
  switchOrder: number[] = []
  switchIndex = 0
  message = 'Middenuitslag'
  /** The team Gantoise plays against. */
  opponent: OpponentTeam = OPPONENTS.leeuwen
  /** Name of the player who scored the last goal. */
  scorer = ''
  /** Index of the player who scored the last goal (-1 = nobody to celebrate). */
  scorerIndex = -1
  /** Where the scorer runs to celebrate. */
  celebrateSpot = { x: 0, z: 0 }
  /** The walk-out before the match is on, and how far it is (seconds). */
  intro = false
  introClock = 0
  /** Walk-out: where each player stands in the line-up (player index -> spot). */
  readonly introSpots = new Map<number, { x: number; z: number }>()
  /** Last player of each team to play the ball (to credit goals). */
  private lastTouchBy: [number, number] = [-1, -1]
  /** A stoppage: play is frozen for a moment to show what the umpire whistled for. */
  stopTitle = ''
  stopDetail = ''
  stopTime = 0
  /** Seconds the ball carrier has been standing (almost) still. */
  carrierStill = 0
  pendingRestart: Restart | null = null
  /** Opponent players waiting on the bench. */
  benchOpp: Identity[] = []
  /** Gantoise players waiting on the bench. */
  bench: Identity[] = []
  /** Latest substitution, e.g. "Aster ⇄ Cas", and the match time it happened (for the HUD). */
  subNotice = ''
  subNoticeAt = -100
  goalTeam: TeamId = 0

  restart: Restart | null = null
  taker = 0
  /**
   * Where a human taker points a free hit, penalty corner or stroke (null = the usual direction),
   * and how long they have been holding a direction. With the keys a short press turns the taker;
   * holding on (see control.ts) starts a self-pass at a free hit.
   */
  takerAim: number | null = null
  takerHold = 0
  restrict: Restrict | null = null
  private whistleCool = 0.4
  lastTouch: TeamId = 0
  /** The flank each team's attack goes down (sign of z, 0 = through the middle), see `pickFlank`. */
  flank: [number, number] = [0, 0]
  /** The team the flank plan was made for, and how long ago (a long attack gets a new plan). */
  private flankFor: TeamId | null = null
  private flankAge = 0
  /** The last touch was a defender's hit towards their own back-line (over it = penalty corner). */
  private deliberateOut = false
  /** A lifted ball in the air: who played it, from where, and whether it was a shot at goal. */
  highBall: { team: TeamId; by: number; x: number; z: number; atGoal: boolean } | null = null
  /**
   * A shot on goal from the circle is on its way: the shooter's team-mates let it through rather
   * than brush it with the stick (an unseen touch would make them the scorer). Ends when anyone
   * plays the ball, at a restart, or once the ball has slowed down (a rebound is anyone's ball).
   */
  shotOnGoal: TeamId | null = null
  /** A penalty stroke being taken: until when, and which goal. */
  strokeLive: { team: TeamId; goalPositive: boolean; until: number } | null = null
  eligiblePos = false
  eligibleNeg = false
  lastCarrier: number | null = null
  private endAfterGoal = false
  /** The penalty corner under way (the goal it is at), until it is completed: time is extended for it. */
  private cornerOn: { goalPositive: boolean } | null = null
  /** Seconds left for a human to take this restart, once they are few (else null). */
  private takeLeft: number | null = null
  /** Full time: when a button was last pressed (match time). */
  private lastFullPress: number | null = null
  private pendingQuarter = 2
  private swapEnds = false

  constructor() {
    this.startMatch()
  }

  /**
   * The line-up the players have now was drawn by a match behind the menu (one without a
   * walk-out): the next match with a walk-out plays with it instead of shuffling again. Every
   * new player on the pitch is a new model with its own materials and textures, made and drawn
   * the moment the match starts (a quarter of a second of standstill at 3440x1440); the ones the
   * menu showed are made already. Still a new line-up every match: the next one is drawn when
   * that match starts, or by a new match behind the menu.
   */
  private lineupShown = false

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
  receivedStats: StatsSummary | null = null

  /** The end-of-match statistics (a guest shows the ones the maker sent). */
  fullTimeStats(): StatsSummary {
    return this.receivedStats ?? this.stats.summary(this.score)
  }

  /** `intro`: the teams walk out and line up first (see INTRO). */
  startMatch(intro = false): void {
    this.intro = false
    this.introClock = 0
    this.scorerIndex = -1
    const roster = this.players
    this.syncShape()
    const keep = intro && this.lineupShown && this.players === roster
    this.lineupShown = !intro
    this.stats.reset()
    this.receivedStats = null
    this.session = null
    this.shootoutScore = null
    this.training = false
    this.parked.clear()
    this.score[0] = 0
    this.score[1] = 0
    this.lastFullPress = null
    this.quarter = 1
    this.clock = PITCH.periodSeconds
    this.team0AttacksPositive = true
    this.cameraMode = 'side'
    this.endAfterGoal = false
    this.strokeLive = null
    this.highBall = null
    squad.resetSquad(this, keep)
    if (this.mySlot >= 0) this.controlled = this.mySlot
    this.callAt = -Infinity
    this.askingFor = -1
    squad.teleportFormation(this)
    this.applyRestart(centerRestart(0))
    if (intro) ceremony.beginIntro(this)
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
    if (this.phase === 'set') return this.setMessage
    if (this.clock <= 0 && this.extended) return this.strokeLive ? 'Tijd is om — de strafbal wordt nog genomen' : 'Tijd is om — de strafcorner wordt uitgespeeld'
    if (this.restrict) {
      const left = Math.max(0, PITCH.freeDist - this.restrict.traveled)
      return `De bal moet eerst ${PITCH.freeDist} m rollen vóór hij de cirkel in mag (nog ${left.toFixed(1)} m)`
    }
    return ''
  }

  /** The line while a restart waits to be taken, counting down when a human takes long. */
  get setMessage(): string {
    return this.takeLeft === null ? this.message : `${this.message} — speel de bal: ${Math.ceil(this.takeLeft)}`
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

  /** The kind of restart being set up, or null in open play. */
  restartKind(): RestartKind | null {
    return this.phase === 'set' && this.restart ? this.restart.kind : null
  }

  /** Where the 5 m ring should sit, if a restart has not been taken. */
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
      ceremony.introStep(this, dt, actions, remote)
      return
    }

    // Whistle: everything stands still while the decision is shown, then the restart follows.
    if (this.stopTime > 0) {
      this.stopTime -= dt
      if (this.pendingRestart) setPieces.retreat(this, this.pendingRestart, dt)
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
      if (this.celebrating) ceremony.celebrate(this, dt)
      else ceremony.walkToKickoff(this, dt, otherTeam(this.goalTeam))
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
      this.lastFullPress ??= this.time
      if (actions.pass || actions.shoot) {
        const quiet = this.time - this.lastFullPress
        this.lastFullPress = this.time
        if (this.restartOnPress && quiet >= FULL_TIME_QUIET) this.startMatch()
      }
      return
    }
    // Between two attempts of a shoot-out or training: everyone waits while the result is shown.
    if (this.session?.paused) {
      this.session.tick(this, dt)
      return
    }

    if (!this.training && !this.session && actions.switchPlayer && (this.phase === 'play' || (this.phase === 'set' && this.taker !== this.controlled))) {
      control.switchControl(this)
    }
    // The other humans who are still playing and sent input for this step.
    const live: LiveHuman[] = []
    this.others.forEach((h, k) => {
      const input = remote[k]
      if (h.controlled >= 0 && input) live.push({ h, input })
    })
    for (const { h, input } of live) {
      if (input.actions.switchPlayer && (this.phase === 'play' || (this.phase === 'set' && this.taker !== h.controlled))) {
        control.asHuman(this, h, () => control.switchControl(this))
      }
    }

    const prevX = this.ball.x
    const prevY = this.ball.y
    const prevZ = this.ball.z

    control.handleUserStrike(this, dt, actions, basis)
    for (const { h, input } of live) control.asHuman(this, h, () => control.handleUserStrike(this, dt, input.actions, input.basis))
    if (this.phase === 'set') this.phaseTime += dt
    this.planFlank(dt)
    this.handleAiStrike(dt)

    // Only the taker can self-pass, so at most one human wants to.
    control.aimTaker(this, dt, actions, basis)
    for (const { h, input } of live) control.asHuman(this, h, () => control.aimTaker(this, dt, input.actions, input.basis))
    const selfPass = control.wantsSelfPass(this, actions, basis)
    const selfPasser = selfPass ? null : live.find(({ h, input }) => control.asHuman(this, h, () => control.wantsSelfPass(this, input.actions, input.basis)))
    this.movePlayers(dt, actions, basis, selfPass || !!selfPasser, live)
    if (selfPass) this.giveBall(this.players[this.controlled])
    else if (selfPasser) this.giveBall(this.players[selfPasser.h.controlled])

    if (this.phase === 'set') {
      setPieces.pinTaker(this)
      setPieces.pushOpponents(this)
      if (this.restart?.kind === 'center') setPieces.keepOwnHalf(this)
    } else if (this.ball.carrier !== null) {
      ballPlay.carryBall(this)
    } else if (!ballPlay.goalkeeperSave(this, dt)) {
      ballPlay.integrateBall(this, dt)
    } else {
      ballPlay.carryBall(this)
    }

    const offPitch = Math.abs(this.ball.x) > PITCH.halfL || Math.abs(this.ball.z) > PITCH.halfW
    if (this.phase !== 'set' && this.ball.carrier === null && !offPitch) ballPlay.pickup(this)
    // How long the carrier has been standing (almost) still: a ball that isn't moving is easy to win.
    const holder = this.ball.carrier !== null ? this.players[this.ball.carrier] : null
    this.carrierStill = holder && this.phase === 'play' && hypot(holder.vx, holder.vz) < 1.2 ? this.carrierStill + dt : 0
    ballPlay.tackles(this, actions, live)

    if (this.phase !== 'play' && this.phase !== 'set') return

    if (this.training && !this.session) {
      gates.trainingStep(this, prevX, prevY, prevZ)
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

    if (ballPlay.dangerousBall(this)) return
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
        setPieces.endStroke(this)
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
      if (this.strokeLive && setPieces.strokeOver(this)) {
        setPieces.endStroke(this)
        return
      }
      if (this.whistleCool <= 0 && !this.strokeLive) ballPlay.fouls(this)
    }

    if (this.phase === 'play' || this.phase === 'set') {
      this.sinceSub += dt
      for (const p of this.players) {
        const key = `${p.team}:${p.name}`
        this.stint.set(key, (this.stint.get(key) ?? 0) + dt)
      }
      this.clock -= dt
      if (this.clock < 0) this.clock = 0
      this.watchCorner()
      if (this.clock <= 0 && !this.extended) this.endQuarter()
    }
    if (this.phase === 'play') this.stats.tick(dt, this.ball.carrier !== null ? this.players[this.ball.carrier].team : null)
    control.followPossession(this)
    this.updateAsking(dt)
  }

  /** "Mijn speler": the user steers one player all match (not in a training). */
  get locked(): boolean {
    return this.mySlot >= 0 && !this.training && this.session === null
  }

  /** Did the user just ask for the ball (for the computer carrier: play it to them)? */
  get calling(): boolean {
    return this.locked && this.time - this.callAt < 2
  }

  /** "Mijn speler" with the ball: which team-mate is free for a pass (a ring under them). */
  private updateAsking(dt: number): void {
    const me = this.players[this.controlled]
    if (!this.locked || this.phase !== 'play' || this.ball.carrier !== me.index) {
      this.askingFor = -1
      return
    }
    this.askCheck -= dt
    if (this.askCheck > 0) return
    this.askCheck = 0.4
    this.askingFor = openMate(me, this.snapshot())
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
    gates.startGates(this)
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
    return squad.sitsOut(p)
  }

  /** Seconds on the clock of the current gates lap (with penalties so far), or null. */
  lapTime(): number | null {
    return gates.lapTime(this)
  }

  /** Keep only these players on the field; the others wait at the side (drills, shoot-out). */
  isolate(keep: readonly number[]): void {
    this.parked.clear()
    for (const p of this.players) {
      if (keep.includes(p.index)) continue
      this.parked.add(p.index)
      const spot = squad.parkSpot(p)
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
    control.resetCharge(this)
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
    this.cornerStriker = -1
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
  static readonly GATE_HALF = GATE_HALF

  /** The result of the last attempt, shown big on screen for a moment (or null). */
  trainingResult: { title: string; detail: string; good: boolean } | null = null
  lapX = 0

  resultLap: number | null = null

  /** Name of team 0: Gantoise, or the first player's team when two people play against each other. */
  homeName = HOME_NAME

  teamName(team: TeamId): string {
    return team === 0 ? this.homeName : this.opponent.name
  }

  /** Switch opponent: their players take the new team's names, and the team plays its own tactic. */
  setOpponent(team: OpponentTeam): void {
    this.opponent = team
    squad.resetOpponentSquad(this)
    this.setTactic(1, team.tactic ?? DEFAULT_TACTIC)
  }

  /** Each team's formation and playing style (team 0: chosen in the menu; team 1: the opponent's). */
  readonly tactics: [Tactic, Tactic] = [{ ...DEFAULT_TACTIC }, { ...DEFAULT_TACTIC }]

  /** Change a team's tactic; the players move to the formation's places straight away. */
  setTactic(team: TeamId, tactic: Tactic): void {
    this.tactics[team] = { ...tactic }
    applyFormation(this.players, team, tactic.formation)
  }

  /** Blow the whistle: freeze, show the decision, then restart. */
  callStop(restart: Restart, title: string, signal: UmpireSignal, why = '', penalty?: UmpireSignal): void {
    this.pendingRestart = restart
    this.stopTime = 1.8
    this.stopTitle = title
    const forTeam = `voor ${this.teamName(restart.team)}`
    this.stopDetail = why ? `${why} — ${forTeam}` : forTeam
    this.clearCarrier()
    control.resetCharge(this)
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

  /**
   * Players who aren't alert for the current pass: they don't turn towards the ball in time,
   * so it can still hit their feet. Re-rolled every time the ball is played.
   */
  private readonly unaware = new Set<number>()
  /** Chance per player per pass of not reacting in time. */
  static readonly UNAWARE_CHANCE = 0.05

  /** Smooth drawing between two simulation steps (see interpolation.ts). */
  private readonly interpolation = new RenderInterpolation()

  /** Keep the state before a simulation step, to draw in between. */
  savePrevious(): void {
    this.interpolation.savePrevious(this.players, this.ball)
  }

  /** Put players and ball at their in-between positions for drawing (alpha 0..1). */
  beginRender(alpha: number): void {
    this.interpolation.begin(this.players, this.ball, alpha)
  }

  /** Guest: put players and ball between two of the maker's snapshots for drawing. */
  beginRenderBetween(pa: number[], ba: number[], pb: number[], bb: number[], alpha: number): void {
    this.interpolation.beginBetween(this.players, this.ball, pa, ba, pb, bb, alpha)
  }

  /** Restore the real simulation state after drawing. */
  endRender(): void {
    this.interpolation.end(this.players, this.ball)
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

  /**
   * A penalty corner or stroke given before time is played to its end (FIH 5.2, 13.6): time is
   * extended until it is over. The clock then stands at 0:00.
   */
  private get extended(): boolean {
    return this.cornerOn !== null || this.strokeLive !== null || (this.phase === 'set' && this.restart?.kind === 'stroke')
  }

  /** The corner is over once the ball is more than 5 m (indoor 3 m) outside the circle. */
  private watchCorner(): void {
    const c = this.cornerOn
    if (!c || this.phase !== 'play') return
    const dx = this.ball.x - goalXOf(c.goalPositive)
    const dz = Math.max(0, Math.abs(this.ball.z) - PITCH.post)
    if (hypot(dx, dz) > PITCH.circleR + PITCH.freeDist) this.cornerOn = null
  }

  private endQuarter(): void {
    this.cornerOn = null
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
    squad.teleportFormation(this)
    const taker: TeamId = this.quarter % 2 === 1 ? 0 : 1
    this.applyRestart(centerRestart(taker))
  }

  /** 0..1 progress of an AI shot wind-up, or null. Used to animate the backswing. */
  windupOf(index: number): number | null {
    const w = this.windups.get(index)
    return w ? 1 - w.left / w.total : (this.shownWindups.get(index) ?? null)
  }

  emit(e: SimEvent): void {
    this.events.push(e)
    if (this.events.length > 64) this.events.splice(0, this.events.length - 64)
  }

  /** A human taker's time is up (not in a training or shoot-out, which have no match clock). */
  private tookTooLong(): boolean {
    this.takeLeft = null
    if (this.training || this.session) return false
    const charging = this.charging || this.passCharging || this.others.some((h) => h.charging || h.passCharging)
    const left = TAKE_SECONDS + (charging ? TAKE_EXTRA : 0) - this.phaseTime
    if (left <= 0) return true
    if (left <= TAKE_WARNING) this.takeLeft = left
    return false
  }

  private handleAiStrike(dt: number): void {
    // Training: while the result of an attempt shows, nobody plays the ball.
    if (this.training && this.trainingResetAt > 0) return
    if (this.phase === 'set' && this.phaseTime > 1 && (!this.isHuman(this.taker) || this.tookTooLong())) {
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
          this.cornerStriker = -2
          this.cornerTeam = taker.team
          this.cornerInjectedAt = this.time
          this.cornerStrikerUntil = this.time + 6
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
      // The centre pass and the 15 m hit are built up calmly, to a free team-mate.
      const calm = this.restart?.kind === 'center' || this.restart?.kind === 'back15' ? buildUpPass(taker, this.snapshot()) : null
      const choice = calm ?? chooseStrike(taker, this.snapshot(), true)
      if (choice) this.strike(taker, choice.dirX, choice.dirZ, choice.power, choice.shot)
      return
    }
    if (this.phase !== 'play' || this.ball.carrier === null) return
    const carrier = this.players[this.ball.carrier]
    if (this.isHuman(carrier.index)) return
    // A drill plays some balls itself (a team-mate passing back to the user).
    if (this.session?.ownsStrike?.(this, carrier)) return
    // Penalty corner: first take the ball out of the circle (it dribbles out, see the movement).
    if (setPieces.waitsOutsideCircle(this, carrier)) return
    const level = levelOf(carrier, this.difficulty)
    // A shot is telegraphed by a short backswing; the ball can still be tackled away meanwhile.
    const pending = this.windups.get(carrier.index)
    if (pending) {
      pending.left -= dt
      if (pending.left > 0) return
      this.windups.delete(carrier.index)
      const c = pending.choice
      this.strike(carrier, c.dirX, c.dirZ, c.power, c.shot, c.lift ?? this.aiShotLift(carrier, c))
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
    // The corner's flicker has made up their mind already: shoot as soon as they're in the circle.
    const flick = this.flicksCorner(carrier)
    if (carrier.think > 0 && !flick) return
    const choice = chooseStrike(carrier, this.snapshot(), false, flick)
    if (!choice) {
      carrier.think = flick ? 0 : level.recheckDelay
      return
    }
    if (choice.shot && level.shotWindup > 0) {
      // A drag flick has no backswing: the drag itself is the run-up, so only a short one.
      const windup = flick ? Math.min(level.shotWindup, 0.15) : level.shotWindup
      this.windups.set(carrier.index, { choice, left: windup, total: windup })
      return
    }
    this.strike(carrier, choice.dirX, choice.dirZ, choice.power, choice.shot, choice.lift ?? this.aiShotLift(carrier, choice))
    carrier.think = level.decisionDelay
  }

  /** A computer defender from behind the back-line, in the moment just after the injection. */
  private lineRunnerWaits(p: Player): boolean {
    if (this.cornerStriker === -1 || p.team === this.cornerTeam || !this.masked.has(p.index)) return false
    return this.time - this.cornerInjectedAt < 0.9 - 0.55 * settingsFor(p.team, this.difficulty).cover
  }

  /** The computer striker on the ball from their penalty corner: goes for the drag flick. */
  private flicksCorner(p: Player): boolean {
    if (this.cornerStriker === -1 || this.ball.carrier !== p.index || this.time >= this.cornerStrikerUntil || this.cornerExit !== 0 || MODE.indoor) return false
    if (this.cornerStriker === -2 && p.team === this.cornerTeam) this.cornerStriker = p.index
    return p.index === this.cornerStriker
  }

  /**
   * Indoors a shot is a push along the floor, but a shot at goal may be raised (FIH indoor 9.9):
   * the computer flicks some of its shots from inside the circle, better players more often.
   * Outdoors the hit itself already rises a little: no extra lift.
   */
  private aiShotLift(p: Player, choice: StrikeChoice): number {
    if (!MODE.indoor || !choice.shot || !inCircle(p.x, p.z, attacksPositive(p.team, this.team0AttacksPositive))) return 0
    const vision = levelOf(p, this.difficulty).vision
    return Math.random() < 0.25 + 0.25 * vision ? 0.3 + Math.random() * 0.4 : 0
  }

  private movePlayers(dt: number, actions: InputActions, basis: Basis, selfPass: boolean, live: readonly LiveHuman[] = []): void {
    const view = this.snapshot()
    const pressing = pressersOf(view)
    const wish = control.wishOf(actions, basis)
    // The humans: which player each steers, with their own input and camera.
    const humans: { index: number; team: TeamId; actions: InputActions; basis: Basis; wish: { x: number; z: number; mag: number } }[] = [
      { index: this.controlled, team: this.players[this.controlled]?.team ?? 0, actions, basis, wish },
    ]
    if (this.spectate) humans.length = 0
    for (const { h, input } of live) {
      humans.push({ index: h.controlled, team: h.team, actions: input.actions, basis: input.basis, wish: control.wishOf(input.actions, input.basis) })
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
          const aim = control.aimVector(p, actions, basis)
          turnToward(p, Math.atan2(aim.z, aim.x), dt)
        } else if (p.role === 'GK' && !p.hasBall && this.phase === 'play') {
          // The keeper stays square to the ball and steps sideways or back, as in the real game.
          faceBall(p)
        } else if (wish.mag > 0.2) {
          turnToward(p, Math.atan2(wish.z, wish.x), dt)
        }
        if (incoming(p)) faceBall(p)
      } else {
        const desire = this.session?.desire?.(this, p) ?? desireFor(p, view, pressing)
        // After a corner injection the attackers take the ball outside the circle first, as in
        // the real game: nobody runs into the circle to meet it, the carrier dribbles out.
        if (setPieces.waitsOutsideCircle(this, p)) setPieces.outsideCircle(desire, this.cornerExit > 0)
        // The corner's striker, once the ball has been outside the circle: a step or two back in
        // towards the goal for the drag flick.
        // The defenders behind the back-line react to the injection a moment late (as in the corner
        // drill: the line runners need a step to get going), longer on the easier levels.
        if (this.lineRunnerWaits(p)) {
          desire.x = p.x
          desire.z = p.z
          desire.sprint = false
        }
        if (this.flicksCorner(p)) {
          const goalX = goalXOf(attacksPositive(p.team, this.team0AttacksPositive))
          desire.x = goalX - Math.sign(goalX) * (PITCH.circleR - 1.5)
          desire.z = p.z * 0.5
        }
        // At a restart the computer players respect the distance to the ball. Team-mates of the
        // taker may stand closer in their own half, but they keep clear as well so nobody stands
        // inside the circle drawn on the field.
        if (this.phase === 'set' && this.restart && (setPieces.mustKeepDistance(this, p, this.restart) || setPieces.givesRoom(this, p, this.restart))) {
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
      if (cornerSet && this.restart?.kind === 'corner' && p.team === attackingTeam && this.isHuman(p.index) && p.index !== this.taker) setPieces.keepOutOfCircle(this, p)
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
    const atGoal = shot && inCircle(p.x, p.z, attacksPos)
    this.highBall = this.ball.vy > 2 ? { team: p.team, by: p.index, x: p.x, z: p.z, atGoal } : null
    // Indoor (FIH indoor 9.9, also the youth): the ball may only be raised for a shot at goal. A
    // lifted pass, or a lifted ball from outside the circle, is a free push to the other team.
    if (MODE.indoor && lift > 0 && !atGoal && !this.session && !this.training && this.phase !== 'goal') {
      this.highBall = null
      this.callStop(freeHit(otherTeam(p.team), p.x, p.z, this.team0AttacksPositive), 'HOGE BAL', 'dangerous', 'In de zaal mag de bal enkel hoog bij een schot op doel', 'free')
      return
    }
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

  onPlay(p: Player, hit: boolean): void {
    this.shotOnGoal = null
    this.lastTouch = p.team
    this.lastTouchBy[p.team] = p.index
    void hit
    this.deliberateOut = false
    // Free hit near the circle: a defender's touch ends the restriction (a team-mate's does not).
    if (this.restrict && p.team !== this.restrict.team) this.restrict = null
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
    if (this.sinceSub >= SUB_INTERVAL && this.bench.length && restart.kind !== 'corner' && restart.kind !== 'stroke') squad.makeSubs(this)
    this.strokeLive = null
    this.highBall = null
    this.shotOnGoal = null
    this.deliberateOut = false
    // Centre pass: everyone in their own half.
    if (restart.kind === 'center') squad.teleportFormation(this)
    this.phase = 'set'
    this.phaseTime = 0
    this.takeLeft = null
    this.restart = restart
    this.cornerOn = restart.kind === 'corner' ? { goalPositive: restart.x > 0 } : null
    control.resetCharge(this)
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
        }
      : null
    this.taker = setPieces.pickTaker(this, restart)
    this.takerAim = null
    this.takerHold = 0
    this.cornerExit = 0
    this.cornerStriker = -1
    this.cornerHold.clear()
    this.masked.clear()
    if (restart.kind === 'corner') {
      setPieces.setupCorner(this, restart)
      this.stats.onCorner(restart.team)
    }
    if (restart.kind === 'stroke') setPieces.setupStroke(this, restart)
    setPieces.pinTaker(this)
    setPieces.pushOpponents(this)
    // Each human gets the taker if it's their restart (the first human of that team), otherwise
    // the player nearest the ball that no other human steers.
    const humans = control.humanList(this)
    const assigned: number[] = []
    humans.forEach((h, k) => {
      if (restart.team === h.team && !assigned.includes(this.taker)) h.set(this.taker)
      else h.set(control.nearestField(this, h.team, -1, [...assigned, ...humans.slice(k + 1).map((o) => o.get())]))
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

  /**
   * Guest: does a tackle by this player hit, as the match looks on this screen? Returns the
   * player it takes the ball from, or -1 (see ball-play.ts).
   */
  tackleTarget(index: number): number {
    return ballPlay.tackleTarget(this, index)
  }

  /** Host: pack the state for the guest. `events` are the events since the last snapshot. */
  makeSnapshot(events: SimEvent[]): NetSnapshot {
    return netSnapshot.makeSnapshot(this, events)
  }

  /**
   * Guest: take over the host's state (see net-snapshot.ts). Returns the players whose identity
   * changed (a substitute came on), so their models can be rebuilt.
   */
  applySnapshot(s: NetSnapshot, seat = 1): number[] {
    return netSnapshot.applySnapshot(this, s, seat)
  }

  /** Is this player steered by a human (any of them)? */
  isHuman(index: number): boolean {
    if (index < 0) return false
    return (!this.spectate && index === this.controlled) || this.others.some((h) => h.controlled === index)
  }

  /**
   * The team on the ball as the computer players see it: the carrier's, or while a restart waits
   * to be taken the team that takes it, else the team that touched it last. (At a 15 m hit the
   * attackers touched it last: by that measure the defenders took up their defending shape while
   * about to restart, and the attackers stayed in theirs around the circle.)
   */
  get possessionTeam(): TeamId {
    if (this.ball.carrier !== null) return this.players[this.ball.carrier].team
    if (this.phase === 'set' && this.restart) return this.restart.team
    return this.lastTouch
  }

  /** A new plan for each attack: when the ball changes team, and after 12 s on the ball. */
  private planFlank(dt: number): void {
    const team = this.possessionTeam
    this.flankAge += dt
    if (team === this.flankFor && this.flankAge < 12) return
    this.flankFor = team
    this.flankAge = 0
    this.flank[team] = pickFlank(this.ball.z)
  }

  snapshot(): AiSnapshot {
    return {
      players: this.players,
      ballX: this.ball.x,
      ballZ: this.ball.z,
      ballVx: this.ball.vx,
      ballVz: this.ball.vz,
      carrier: this.ball.carrier,
      humans: control.humanPlayers(this),
      calling: this.calling ? this.controlled : -1,
      struckBy: this.lastTouchBy[this.lastTouch],
      parked: this.parked,
      possession: this.possessionTeam,
      team0AttacksPositive: this.team0AttacksPositive,
      difficulty: this.difficulty,
      tactics: this.tactics,
      flank: this.flank,
    }
  }
}
