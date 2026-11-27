import { aiSpeed, chooseStrike, desireFor, pressersOf, type AiSnapshot, type StrikeChoice } from './ai'
import { Ball } from './ball'
import { OPPONENTS, type OpponentTeam } from './teams'
import { DIFFICULTIES, settingsFor, type Difficulty } from './difficulty'
import { hypot } from './math'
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
  GANTOISE_SQUAD,
  squadIdentity,
  type Identity,
  JOG,
  HOME_NAME,
  TEAM_SIZE,
  SPRINT,
  stickPoint,
  turnToward,
} from './player'
import { inCircle, PITCH } from './pitch'
import {
  centerRestart,
  evaluateBallOut,
  freeHit,
  pointToSegment,
  restartForFoul,
} from './rules'
import type { Basis, CameraMode, Device, InputActions, PhaseKind, Player, Restart, RestartKind, TeamId } from './types'
import { otherTeam } from './types'

export const QUARTER_SECONDS = 180
/** Seconds of match time between rolling substitutions (made at the next stoppage). */
export const SUB_INTERVAL = 60

const BALL_DRAG = 1.35
const GRAVITY = 12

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
}

/** Things that happened this step, for animation and effects. The renderer drains the list. */
export interface SimEvent {
  kind: 'shot' | 'pass' | 'tackle' | 'steal' | 'trap' | 'save' | 'sub'
  player: number
  power: number
  /** 0..1 how much the ball was lifted (shots and passes). */
  lift?: number
  /** For a steal: the player who lost the ball. */
  victim?: number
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
  corner: 'Strafcorner',
}

export class Match {
  readonly players = createRoster()
  readonly ball = new Ball()
  readonly score: [number, number] = [0, 0]
  quarter = 1
  clock = QUARTER_SECONDS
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
  difficulty: Difficulty = DIFFICULTIES.hard
  readonly events: SimEvent[] = []
  private windups = new Map<number, Windup>()
  time = 0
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
  /** Last player of each team to play the ball (to credit goals). */
  private lastTouchBy: [number, number] = [-1, -1]
  /** Gantoise players waiting on the bench. */
  bench: Identity[] = []
  /** Latest substitution, e.g. "Aster ⇄ Cas", and the match time it happened (for the HUD). */
  subNotice = ''
  subNoticeAt = -100
  goalTeam: TeamId = 0

  private restart: Restart | null = null
  private taker = 0
  private restrict: Restrict | null = null
  private whistleCool = 0.4
  private lastTouch: TeamId = 0
  private lastTouchHit = false
  private lastTouchIsGk = false
  private eligiblePos = false
  private eligibleNeg = false
  private lastCarrier: number | null = null
  private endAfterGoal = false
  private pendingQuarter = 2
  private swapEnds = false

  constructor() {
    this.startMatch()
  }

  startMatch(): void {
    this.score[0] = 0
    this.score[1] = 0
    this.quarter = 1
    this.clock = QUARTER_SECONDS
    this.team0AttacksPositive = true
    this.cameraMode = 'side'
    this.endAfterGoal = false
    this.resetSquad()
    this.teleportFormation()
    this.applyRestart(centerRestart(0))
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
    if (this.phase === 'full') return 'Einde wedstrijd — druk K of A om opnieuw te spelen'
    if (this.phase === 'goal') return 'Goal!'
    if (this.phase === 'break') return this.message
    if (this.phase === 'set') return this.message
    if (this.restrict) {
      const left = Math.max(0, 5 - this.restrict.traveled)
      return `De bal moet eerst 5 m rollen vóór hij de cirkel in mag (nog ${left.toFixed(1)} m)`
    }
    return ''
  }

  banner(): string {
    if (this.phase === 'goal') return `Goal  ·  ${this.teamName(this.goalTeam)}`
    if (this.phase === 'full') return 'Einde wedstrijd'
    if (this.phase === 'break') return this.message
    return ''
  }

  /** Where the 5 m ring should sit, if a restart has not been taken. */
  setPieceMark(): { x: number; z: number } | null {
    if (this.phase !== 'set' || !this.restart) return null
    return { x: this.restart.x, z: this.restart.z }
  }

  step(dt: number, actions: InputActions, basis: Basis): void {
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

    if (this.phase === 'goal') {
      this.phaseTime -= dt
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
      if (actions.pass || actions.shoot) this.startMatch()
      return
    }

    if (actions.switchPlayer && (this.phase === 'play' || (this.phase === 'set' && this.taker !== this.controlled))) {
      this.switchControl()
    }

    const prevX = this.ball.x
    const prevY = this.ball.y
    const prevZ = this.ball.z

    this.handleUserStrike(dt, actions, basis)
    if (this.phase === 'set') this.phaseTime += dt
    this.handleAiStrike(dt)

    const selfPass = this.wantsSelfPass(actions, basis)
    this.movePlayers(dt, actions, basis, selfPass)
    if (selfPass) this.giveBall(this.players[this.controlled])

    if (this.phase === 'set') {
      this.pinTaker()
      this.pushOpponents()
    } else if (this.ball.carrier !== null) {
      this.carryBall()
    } else if (!this.goalkeeperSave(dt)) {
      this.integrateBall(dt)
    } else {
      this.carryBall()
    }

    const offPitch = Math.abs(this.ball.x) > PITCH.halfL || Math.abs(this.ball.z) > PITCH.halfW
    if (this.phase !== 'set' && this.ball.carrier === null && !offPitch) this.pickup()
    this.tackles(actions)

    if (this.phase !== 'play' && this.phase !== 'set') return

    if (this.restrict) {
      this.restrict.traveled += hypot(this.ball.x - prevX, this.ball.z - prevZ)
      const attack = this.restrict.team
      if (this.lastTouch !== attack || this.restrict.traveled >= 5) {
        this.restrict = null
      } else if (inCircle(this.ball.x, this.ball.z, this.restrict.attackPositive)) {
        this.applyRestart(freeHit(otherTeam(attack), prevX, prevZ, this.team0AttacksPositive))
        this.message = 'Te vroeg in de cirkel gespeeld'
        return
      }
    }

    const event = evaluateBallOut(
      { prevX, prevY, prevZ, x: this.ball.x, y: this.ball.y, z: this.ball.z },
      this.lastTouch,
      this.lastTouchHit,
      this.lastTouchIsGk,
      this.eligiblePos,
      this.eligibleNeg,
      this.team0AttacksPositive,
    )
    if (event?.type === 'goal') {
      this.scoreGoal(event.team)
    } else if (event?.type === 'restart') {
      this.applyRestart(event.restart)
      return
    } else if (this.phase === 'play') {
      if (!inCircle(this.ball.x, this.ball.z, true)) this.eligiblePos = false
      if (!inCircle(this.ball.x, this.ball.z, false)) this.eligibleNeg = false
      if (this.whistleCool <= 0) this.fouls()
    }

    if (this.phase === 'play' || this.phase === 'set') {
      this.sinceSub += dt
      for (const p of this.players) {
        if (p.team === 0) this.stint.set(p.name, (this.stint.get(p.name) ?? 0) + dt)
      }
      this.clock -= dt
      if (this.clock < 0) this.clock = 0
      if (this.clock <= 0) this.endQuarter()
    }
    this.followPossession()
  }

  teamName(team: TeamId): string {
    return team === 0 ? HOME_NAME : this.opponent.name
  }

  /** Switch opponent: their players take the new team's names. */
  setOpponent(team: OpponentTeam): void {
    this.opponent = team
    for (const p of this.players) if (p.team === 1) p.name = team.names[p.index - TEAM_SIZE]
  }

  private scoreGoal(team: TeamId): void {
    const by = this.lastTouchBy[team]
    this.scorer = by >= 0 ? this.players[by].name : ''
    this.score[team] += 1
    this.goalTeam = team
    this.phase = 'goal'
    this.phaseTime = 2.15
    this.endAfterGoal = this.clock <= 0.02
    this.ball.vx = 0
    this.ball.vy = 0
    this.ball.vz = 0
    this.clearCarrier()
    this.restrict = null
    this.message = 'Goal'
  }

  private endQuarter(): void {
    if (this.quarter >= 4) {
      this.phase = 'full'
      this.message = 'Einde wedstrijd'
      this.clearCarrier()
      this.ball.vx = 0
      this.ball.vz = 0
      return
    }
    this.swapEnds = this.quarter === 2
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
    this.clock = QUARTER_SECONDS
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
    const me = this.players[this.controlled]
    const can = me.hasBall || (this.phase === 'set' && this.taker === me.index && me.team === 0)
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
      this.hit(me, dir.x, dir.z, this.shotPower, true)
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
      this.hit(me, dir.x, dir.z, this.passPower, false)
      this.resetCharge()
    }
  }

  /** Turn one 0..1 charge into a pass or a shot, along the ground or lifted. */
  private hit(p: Player, dirX: number, dirZ: number, charge: number, lifted: boolean): void {
    if (charge < SHOT_FROM) {
      // Passes: 10..24 m/s. Lifted: a chip when soft, a high aerial when hard.
      const u = charge / SHOT_FROM
      this.strike(p, dirX, dirZ, u, false, lifted ? 0.55 + 0.45 * u : 0)
    } else {
      // Shots: carry on from the hardest pass (24 m/s) up to 32 m/s. Lifted shots rise to goal height.
      const u = (charge - SHOT_FROM) / (1 - SHOT_FROM)
      const power = (13 + u * 8) / 21
      this.strike(p, dirX, dirZ, power, true, lifted ? 0.4 : 0)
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
    return w ? 1 - w.left / w.total : null
  }

  private emit(e: SimEvent): void {
    this.events.push(e)
    if (this.events.length > 64) this.events.splice(0, this.events.length - 64)
  }

  private handleAiStrike(dt: number): void {
    if (this.phase === 'set' && this.phaseTime > 1 && this.players[this.taker].index !== this.controlled) {
      const taker = this.players[this.taker]
      const choice = chooseStrike(taker, this.snapshot(), true)
      if (choice) this.strike(taker, choice.dirX, choice.dirZ, choice.power, choice.shot)
      return
    }
    if (this.phase !== 'play' || this.ball.carrier === null) return
    const carrier = this.players[this.ball.carrier]
    if (carrier.index === this.controlled) return
    const level = settingsFor(carrier.team, this.difficulty)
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
    if (this.phase !== 'set' || this.taker !== this.controlled) return false
    if (this.players[this.controlled].team !== 0 || this.charging || this.passCharging) return false
    const wish = this.wish(actions, basis)
    return wish.mag > 0.45
  }

  private movePlayers(dt: number, actions: InputActions, basis: Basis, selfPass: boolean): void {
    const view = this.snapshot()
    const pressing = pressersOf(view)
    const wish = this.wish(actions, basis)
    for (const p of this.players) {
      const pinned = this.phase === 'set' && p.index === this.taker && !selfPass
      if (pinned) continue
      if (p.index === this.controlled && p.team === 0) {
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
        if (actions.aimActive) {
          const aim = this.aimVector(p, actions, basis)
          turnToward(p, Math.atan2(aim.z, aim.x), dt)
        } else if (wish.mag > 0.2) {
          turnToward(p, Math.atan2(wish.z, wish.x), dt)
        }
      } else {
        const desire = desireFor(p, view, pressing)
        const dx = desire.x - p.x
        const dz = desire.z - p.z
        const d = hypot(dx, dz)
        if (d < 0.4) accelerate(p, 0, 0, dt)
        else {
          const sp = aiSpeed(desire.sprint || d > 10) * (p.hasBall ? 0.94 : 1) * settingsFor(p.team, this.difficulty).speed
          accelerate(p, (dx / d) * sp, (dz / d) * sp, dt)
          turnToward(p, desire.face ?? Math.atan2(dz, dx), dt)
        }
      }
      if (p.role === 'GK') clampGoalkeeper(p, this.team0AttacksPositive)
      else clampOutfield(p)
    }
    // Everyone who isn't sprinting under the user's control gets their breath back.
    for (const p of this.players) {
      const userSprinting = p.index === this.controlled && p.team === 0 && actions.sprint && wish.mag > 0.2 && p.exhausted <= 0
      if (!userSprinting) p.stamina = Math.min(1, p.stamina + dt / RECOVER_SECONDS)
    }
    this.separate()
    for (const p of this.players) {
      if (p.role === 'GK') clampGoalkeeper(p, this.team0AttacksPositive)
      else clampOutfield(p)
    }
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
      const drag = Math.exp(-BALL_DRAG * dt)
      ball.vx *= drag
      ball.vz *= drag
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
      if (gk.role !== 'GK') continue
      const defendsPositive = !attacksPositive(gk.team, this.team0AttacksPositive)
      if (!inCircle(this.ball.x, this.ball.z, defendsPositive) && !inCircle(gk.x, gk.z, defendsPositive)) continue
      // A lifted ball above head height sails over the keeper.
      if (this.ball.y > 2.1) continue
      const d = pointToSegment(gk.x, gk.z, fromX, fromZ, nextX, nextZ)
      const reach = (speed > 20 ? 0.85 : 1.25) * settingsFor(gk.team, this.difficulty).keeperReach
      if (d <= reach) {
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
      const stick = stickPoint(p)
      const d = hypot(this.ball.x - stick.x, this.ball.z - stick.z)
      const reach = p.index === this.controlled ? 1.05 : 0.9
      if (d < reach && d < bestD) {
        best = p
        bestD = d
      }
    }
    if (!best) return
    const speed = hypot(this.ball.vx, this.ball.vz)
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

  private tackles(actions: InputActions): void {
    if (actions.tackle && this.phase === 'play' && this.ball.carrier !== this.controlled) {
      this.emit({ kind: 'tackle', player: this.controlled, power: 0 })
    }
    if (this.phase !== 'play' || this.ball.carrier === null) return
    const carrier = this.players[this.ball.carrier]
    const trySteal = (p: Player, user: boolean): boolean => {
      if (p.team === carrier.team || p.retrap > 0) return false
      const level = user ? DIFFICULTIES.hard : settingsFor(p.team, this.difficulty)
      const stick = stickPoint(p)
      const stickD = hypot(stick.x - this.ball.x, stick.z - this.ball.z)
      const body = hypot(p.x - carrier.x, p.z - carrier.z)
      const faceX = Math.cos(p.facing)
      const faceZ = Math.sin(p.facing)
      const toX = this.ball.x - p.x
      const toZ = this.ball.z - p.z
      const toLen = hypot(toX, toZ) || 1
      const facingBall = (faceX * toX + faceZ * toZ) / toLen > 0.15
      if (body < 1.5 && stickD < level.tackleReach && facingBall) {
        if (level.tackleChance < 1 && Math.random() > level.tackleChance) {
          p.think = level.tackleCooldown
          this.emit({ kind: 'tackle', player: p.index, power: 0 })
          return false
        }
        this.emit({ kind: 'steal', player: p.index, power: 1, victim: carrier.index })
        this.giveBall(p)
        p.think = 0.7
        return true
      }
      return false
    }
    if (actions.tackle) trySteal(this.players[this.controlled], true)
    if (this.ball.carrier === null) return
    const view = this.snapshot()
    for (const index of pressersOf(view)) {
      const p = this.players[index]
      if (p.think > 0) continue
      if (trySteal(p, false)) break
    }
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
          this.clearCarrier()
          this.applyRestart(restartForFoul(p.team, carrier.x, carrier.z, this.team0AttacksPositive))
          return
        }
      }
    } else if (this.ball.y < 0.28) {
      for (const p of this.players) {
        if (p.role === 'GK' || p.retrap > 0) continue
        const body = hypot(this.ball.x - p.x, this.ball.z - p.z)
        const stick = stickPoint(p)
        const stickD = hypot(stick.x - this.ball.x, stick.z - this.ball.z)
        const into = (p.vx * (this.ball.x - p.x) + p.vz * (this.ball.z - p.z)) / (body || 1)
        if (body < 0.3 && stickD > 0.7 && into > 1.2) {
          this.applyRestart(restartForFoul(p.team, p.x, p.z, this.team0AttacksPositive))
          return
        }
      }
    }
  }

  private followPossession(): void {
    if (this.ball.carrier === this.lastCarrier) return
    if (this.ball.carrier !== null && this.players[this.ball.carrier].team === 0) {
      this.controlled = this.ball.carrier
    } else if (
      this.ball.carrier !== null &&
      this.players[this.ball.carrier].team === 1 &&
      (this.lastCarrier === null || this.players[this.lastCarrier].team === 0)
    ) {
      this.controlled = this.nearestField(0)
    }
    this.lastCarrier = this.ball.carrier
  }

  private giveBall(p: Player): void {
    this.clearCarrier()
    this.ball.carrier = p.index
    p.hasBall = true
    p.think = 0.55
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
    const base = shot ? 11 + power * 21 : PASS_MIN_SPEED + power * (PASS_MAX_SPEED - PASS_MIN_SPEED)
    const speed = base * (1 - (shot ? 0.25 : 0.3) * lift)
    this.ball.vx = dx * speed
    this.ball.vz = dz * speed
    this.ball.vy = (shot ? power * 0.85 : 0.15) + lift * (shot ? 6.5 : 8.5)
    p.retrap = 0.3
    p.facing = Math.atan2(dz, dx)
    this.emit({ kind: shot ? 'shot' : 'pass', player: p.index, power, lift })
    p.hasBall = false
    this.onPlay(p, shot)
    if (this.phase === 'set') {
      this.phase = 'play'
      this.restart = null
    }
  }

  private onPlay(p: Player, hit: boolean): void {
    this.lastTouch = p.team
    this.lastTouchBy[p.team] = p.index
    this.lastTouchHit = hit
    this.lastTouchIsGk = p.role === 'GK'
    if (attacksPositive(p.team, this.team0AttacksPositive)) {
      this.eligiblePos = inCircle(this.ball.x, this.ball.z, true)
    } else {
      this.eligibleNeg = inCircle(this.ball.x, this.ball.z, false)
    }
  }

  private clearCarrier(): void {
    this.windups.clear()
    if (this.ball.carrier === null) return
    this.players[this.ball.carrier].hasBall = false
    this.ball.carrier = null
  }

  applyRestart(restart: Restart): void {
    // Play has stopped: a good moment for the rolling substitutions.
    if (this.sinceSub >= SUB_INTERVAL && this.bench.length) this.makeSubs()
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
        }
      : null
    this.taker = this.pickTaker(restart)
    this.pinTaker()
    this.pushOpponents()
    this.controlled = restart.team === 0 ? this.taker : this.nearestField(0)
    this.lastCarrier = null
    this.message = RESTART_LABEL[restart.kind]
  }

  private pickTaker(restart: Restart): number {
    if (restart.kind === 'center') return this.playerByRole(restart.team, 'CM').index
    if (restart.kind === 'corner') return this.playerByRole(restart.team, 'ST').index
    let best = this.playerByRole(restart.team, 'CM').index
    let bestD = Infinity
    for (const p of this.players) {
      if (p.team !== restart.team || p.role === 'GK') continue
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
    const face = attacksPositive(p.team, this.team0AttacksPositive) ? 0 : Math.PI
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

  private pushOpponents(): void {
    if (!this.restart) return
    const bx = this.restart.x
    const bz = this.restart.z
    for (const p of this.players) {
      if (p.team === this.restart.team || p.index === this.taker) continue
      let dx = p.x - bx
      let dz = p.z - bz
      let d = hypot(dx, dz)
      if (d >= 5) continue
      if (d < 0.05) {
        dx = 1
        dz = 0
        d = 1
      }
      p.x = bx + (dx / d) * 5.05
      p.z = bz + (dz / d) * 5.05
      if (p.role === 'GK') clampGoalkeeper(p, this.team0AttacksPositive)
      else clampOutfield(p)
    }
  }

  private teleportFormation(): void {
    for (const p of this.players) {
      const spot = formationSpot(p, this.team0AttacksPositive)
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

  /**
   * Switch to another team-mate. The first press picks the best-placed player near the ball;
   * pressing again within a moment cycles through the next nearest ones.
   */
  private resetSquad(): void {
    this.bench = []
    for (let i = 0; i < GANTOISE_SQUAD.length; i++) {
      const id = squadIdentity(i)
      if (i < TEAM_SIZE) Object.assign(this.players[i], id)
      else this.bench.push(id)
    }
    this.stint.clear()
    this.sinceSub = 0
    this.subNotice = ''
  }

  /**
   * Bring the bench players on for the outfield players who have been on longest.
   * The goalkeeper stays on. The newcomer takes over the leaver's position.
   */
  private makeSubs(): void {
    const outfield = this.players
      .filter((p) => p.team === 0 && p.role !== 'GK')
      .sort((a, b) => (this.stint.get(b.name) ?? 0) - (this.stint.get(a.name) ?? 0))
    const swaps: string[] = []
    const count = Math.min(this.bench.length, outfield.length)
    for (let k = 0; k < count; k++) {
      const leaving = outfield[k]
      const coming = this.bench.shift()
      if (!coming) break
      const left: Identity = { name: leaving.name, number: leaving.number, skin: leaving.skin }
      this.bench.push(left)
      this.stint.delete(left.name)
      Object.assign(leaving, coming)
      leaving.stamina = 1
      leaving.exhausted = 0
      this.stint.set(coming.name, 0)
      swaps.push(`${coming.name} ⇄ ${left.name}`)
      this.emit({ kind: 'sub', player: leaving.index, power: 0 })
    }
    this.sinceSub = 0
    if (swaps.length) {
      this.subNotice = swaps.join('   ')
      this.subNoticeAt = this.time
    }
  }

  private switchControl(): void {
    const quick = this.time - this.switchAt < 1.2 && this.switchOrder.length > 1
    this.switchAt = this.time
    if (quick) {
      this.switchIndex = (this.switchIndex + 1) % this.switchOrder.length
      this.controlled = this.switchOrder[this.switchIndex]
      return
    }
    const defendsPositive = !attacksPositive(0, this.team0AttacksPositive)
    const ownGoalX = defendsPositive ? PITCH.halfL : -PITCH.halfL
    const gkOk = inCircle(this.ball.x, this.ball.z, defendsPositive)
    const defending = this.ball.carrier !== null && this.players[this.ball.carrier].team === 1
    const ranked: { index: number; score: number }[] = []
    for (const p of this.players) {
      if (p.team !== 0 || p.index === this.controlled) continue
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

  private nearestField(team: TeamId): number {
    const defendsPositive = !attacksPositive(team, this.team0AttacksPositive)
    const gkOk = inCircle(this.ball.x, this.ball.z, defendsPositive)
    let best = team === 0 ? 0 : TEAM_SIZE
    let bestD = Infinity
    for (const p of this.players) {
      if (p.team !== team) continue
      if (p.role === 'GK' && !gkOk) continue
      const d = hypot(p.x - this.ball.x, p.z - this.ball.z)
      if (d < bestD) {
        bestD = d
        best = p.index
      }
    }
    return best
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
      controlled: this.controlled,
      team0AttacksPositive: this.team0AttacksPositive,
      difficulty: this.difficulty,
    }
  }
}

function formationSpot(p: Player, team0AttacksPositive: boolean): { x: number; z: number } {
  const attacksPos = attacksPositive(p.team, team0AttacksPositive)
  const defX = attacksPos ? -PITCH.halfL : PITCH.halfL
  const attX = -defX
  const x = defX + (attX - defX) * p.depth
  const leftSign = attacksPos ? 1 : -1
  const z = p.lane * leftSign * (PITCH.halfW - 4.2)
  return { x, z }
}
