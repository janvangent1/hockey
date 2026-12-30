import type { Desire } from './ai'
import type { Match } from './match'
import { inCircle, PITCH } from './pitch'
import { rules } from './category'
import { settingsFor } from './difficulty'
import { stickPoint } from './player'
import { turfDrag } from './weather'
import { penaltyCorner, pointToSegment } from './rules'
import { clamp, hypot } from './math'
import type { Player, Role, TeamId } from './types'
import { otherTeam } from './types'
import { t as tr } from '../i18n/i18n'

/**
 * Sessions of attempts: the shoot-out, and the trainings next to the gates (which live in
 * match.ts). Each attempt is set up from scratch, played with the normal match physics and
 * computer players, and judged here: goal, saved, wide, or out of time. Between attempts the
 * result is shown for a moment while everyone stands still (`paused`).
 *
 *  - shootout: 1 against the keeper from the 23 m line, 8 seconds, five each, then sudden death.
 *    Gantoise attacks with the user; when the other team attacks, the user is the keeper.
 *  - corner: a series of 10 penalty corners. The computer injects, the user is the striker at the
 *    top of the circle; the keeper and the line defenders run out.
 *  - passing: 60 seconds of passes to three team-mates running across the field. Only the one with
 *    the ring counts; a defender in the middle reads the passes.
 *  - keeper: the user is the keeper; 10 attackers come at the goal one after the other.
 */
export type DrillId = 'gates' | 'corner' | 'passing' | 'keeper' | 'shootout'

export const DRILLS: Record<DrillId, { label: string; small: string; help: string; scoreLabel: string; lowerIsBetter: boolean }> = {
  gates: {
    label: tr('Poortjes'),
    small: tr('dribbelen op tijd'),
    help: tr('Dribbel door de <i>5 poortjes</i> (oranje kegels) en scoor zo snel mogelijk. De tijd start aan de <i>witte lijn</i> · gemist poortje = <i>+2 s</i> · schieten vanuit de cirkel.'),
    scoreLabel: tr('tijd'),
    lowerIsBetter: true,
  },
  corner: {
    label: tr('Strafcorner'),
    small: tr('10 corners'),
    help: tr('De bal wordt ingespeeld naar jou, aan de rand van de cirkel. <i>Stop hem buiten de cirkel</i>, dribbel binnen en scoor voor de verdedigers er zijn. <i>10 corners</i>.'),
    scoreLabel: tr('goals op 10'),
    lowerIsBetter: false,
  },
  passing: {
    label: tr('Passen'),
    small: tr('60 seconden'),
    help: tr('Pass naar de ploegmaat met de <i>gele ring</i>: hij loopt heen en weer en komt naar je pass toe. Hoe verder weg, hoe <i>langer inhouden</i>. Speel om de verdediger heen. <i>60 seconden</i>.'),
    scoreLabel: tr('passes'),
    lowerIsBetter: false,
  },
  keeper: {
    label: tr('Keeper'),
    small: tr('jij in doel'),
    help: tr('Jij bent de <i>keeper</i>. Tien aanvallers komen op je af: loop naar de bal en sta in de weg. <i>Tackelen</i> mag ook. Hoeveel hou je er tegen?'),
    scoreLabel: tr('gered op 10'),
    lowerIsBetter: false,
  },
  shootout: {
    label: tr('Shoot-out'),
    small: tr('tegen een ploeg'),
    help: tr('Vijf pogingen per ploeg: <i>8 seconden</i> om vanaf de 23 m-lijn te scoren tegen de keeper. Valt de tegenstander aan, dan ben <i>jij de keeper</i>. Gelijk? Dan om beurt tot iemand mist.'),
    scoreLabel: '',
    lowerIsBetter: false,
  },
}

export const DRILL_ORDER: DrillId[] = ['gates', 'corner', 'passing', 'keeper', 'shootout']

export interface SessionResult {
  title: string
  detail: string
  /** Good news for the user (shown in Gantoise colours). */
  good: boolean
}

export interface Session {
  readonly kind: Exclude<DrillId, 'gates'>
  /** The result of the last attempt, shown big while `paused`. */
  result: SessionResult | null
  /** Between attempts: everyone stands still. */
  paused: boolean
  /** Ring under this player (passing: who to pass to), or -1. */
  target: number
  /** Increases each time a series is completed; `finished` holds its score. */
  finishedCount: number
  finished: { score: number; text: string } | null
  start(m: Match): void
  tick(m: Match, dt: number): void
  step(m: Match, prev: { x: number; y: number; z: number }): void
  status(m: Match): string
  desire?(m: Match, p: Player): Desire | null
  ownsStrike?(m: Match, carrier: Player): boolean
  /** May this player take a loose ball now? (Passing: team-mates let a pass for another roll through.) */
  mayTrap?(m: Match, p: Player): boolean
}

/** `inMatch`: the shoot-out after a drawn match (it ends the match), not the training on its own. */
export function createSession(id: Exclude<DrillId, 'gates'>, inMatch = false): Session {
  if (id === 'shootout') return new Shootout(inMatch)
  if (id === 'corner') return new CornerDrill()
  if (id === 'passing') return new PassingDrill()
  return new KeeperDrill()
}

/** The first of these positions that plays in this game form (in the hall some sit out). */
const byRole = (m: Match, team: TeamId, roles: Role[], not: readonly Player[] = []): Player | undefined => {
  for (const role of roles) {
    const p = m.players.find((q) => q.team === team && q.role === role && !m.sitsOut(q) && !not.includes(q))
    if (p) return p
  }
  return undefined
}

abstract class Attempts implements Session {
  abstract readonly kind: Exclude<DrillId, 'gates'>
  result: SessionResult | null = null
  paused = false
  target = -1
  finishedCount = 0
  finished: { score: number; text: string } | null = null
  /** Seconds left to show the result; then `next` runs. */
  protected wait = 0
  protected next: (m: Match) => void = () => {}
  protected startedAt = 0

  abstract start(m: Match): void
  abstract step(m: Match, prev: { x: number; y: number; z: number }): void
  abstract status(m: Match): string

  tick(m: Match, dt: number): void {
    this.wait -= dt
    if (this.wait > 0) return
    this.paused = false
    this.result = null
    this.next(m)
  }

  /** Show a result and stop for a moment; `then` sets up what comes next. */
  protected show(m: Match, result: SessionResult, seconds: number, then: (m: Match) => void): void {
    this.result = result
    this.paused = true
    this.wait = seconds
    this.next = then
    m.clearCarrier()
    for (const p of m.players) {
      p.vx = 0
      p.vz = 0
    }
    m.ball.vx = 0
    m.ball.vy = 0
    m.ball.vz = 0
  }

  protected elapsed(m: Match): number {
    return m.time - this.startedAt
  }

  /** A series is over: remember its score (for the best score and the leaderboard). */
  protected complete(score: number, text: string): void {
    this.finished = { score, text }
    this.finishedCount++
  }
}

/* ------------------------------------------------------------------------------ shoot-out */

/** Seconds per shoot-out attempt (FIH: 8). */
export const SHOOTOUT_SECONDS = 8
const SHOOTOUT_ROUNDS = 5

/** How a computer attacker takes on the keeper in a one-against-one (see OneOnOne). */
type Move = 'shot' | 'feint' | 'round'

/**
 * A computer attacker one against the keeper (shoot-out, keeper training), with the moves of the
 * real game, one per attempt:
 *  - shot: dribble in a little off-centre and hit it hard from the edge of the circle,
 *  - feint: run at one side, cut back sharply the other way and shoot while the keeper is still
 *    going the wrong way,
 *  - round: dribble straight at the keeper, then take the ball round them and push it into the
 *    open goal.
 * Every shot goes where the keeper covers least: the point on the goal line furthest from the
 * keeper's reach. Better attackers shoot harder, closer to the post and take the keeper on more
 * often. (Before, the attacker always shot softly from 13 m close to the middle: a keeper who
 * stood still in the middle saved every one on easy and normal.)
 */
class OneOnOne {
  readonly move: Move
  /** The way the move goes first: +1 towards +z. */
  private readonly side: number
  /** Match time the cut (feint, round) began, or -1. */
  private cutAt = -1
  private cutSide = 1
  /** Towards the goal along x: +1 or -1. */
  private readonly dir: number

  constructor(
    readonly attacker: number,
    private readonly goalX: number,
    private readonly skill: number,
    private readonly seconds: number,
  ) {
    this.dir = Math.sign(goalX)
    const r = Math.random()
    const shot = 0.45 - 0.2 * skill
    this.move = r < shot ? 'shot' : r < shot + 0.3 ? 'feint' : 'round'
    this.side = Math.random() < 0.5 ? -1 : 1
  }

  /** Distance from a point to the goal line, along the pitch. */
  private toLine(x: number): number {
    return (this.goalX - x) * this.dir
  }

  /** Where the attacker dribbles. */
  desire(m: Match, p: Player, keeper: Player | undefined): Desire {
    const circle = PITCH.circleR
    const at = (fromLine: number, z: number): Desire => ({ x: this.goalX - this.dir * fromLine, z, sprint: true, face: null })
    if (this.move === 'shot') return at(circle * 0.55, this.side * 1.4)
    if (this.move === 'feint') {
      const wide = Math.min(3.2, PITCH.post + 1.4)
      if (this.cutAt < 0) {
        // Run at one side; near the shooting distance, or out wide enough, cut back.
        if (this.toLine(p.x) < circle * 0.75 || Math.abs(p.z - this.side * wide) < 0.6) this.cut(m, -this.side)
        return at(circle * 0.5, this.side * wide)
      }
      return at(circle * 0.35, this.cutSide * wide)
    }
    // Round the keeper: straight at them, then past on the side with more room.
    const kx = keeper?.x ?? this.goalX
    const kz = keeper?.z ?? 0
    if (this.cutAt < 0) {
      const close = hypot(p.x - kx, p.z - kz) < 3.4 || this.toLine(p.x) < 4
      if (close) this.cut(m, Math.abs(kz - p.z) > 0.3 ? Math.sign(p.z - kz) : this.side)
      return { x: kx - this.dir * 0.5, z: kz, sprint: true, face: null }
    }
    // Beside the keeper, but in front of the goal line (a keeper on the line can't be passed behind).
    const fromLine = Math.max(1.8, this.toLine(kx) - 0.6)
    return at(fromLine, clamp(kz + this.cutSide * 2.8, -PITCH.post - 1.5, PITCH.post + 1.5))
  }

  private cut(m: Match, side: number): void {
    this.cutAt = m.time
    this.cutSide = side
  }

  /** Shoot now? Returns true while this attacker's ball is handled here (always). */
  strike(m: Match, carrier: Player, keeper: Player | undefined, elapsed: number): boolean {
    if (carrier.think > 0) return true
    const fromLine = this.toLine(carrier.x)
    const inside = inCircle(carrier.x, carrier.z, this.goalX > 0)
    // Time running out: shoot whatever the move (a shot from outside the circle doesn't count).
    const urgent = this.seconds - elapsed < 1.4
    let power = 0
    if (this.move === 'shot') {
      if (inside && fromLine < PITCH.circleR * (0.85 - 0.15 * this.skill)) power = 0.62 + 0.33 * this.skill
    } else if (this.move === 'feint') {
      // Once across to the other side, while the keeper is still moving the wrong way.
      const since = this.cutAt >= 0 ? m.time - this.cutAt : -1
      const across = carrier.z * this.cutSide > 0.8
      if (inside && since > 0.3 && (across || since > 0.9)) power = 0.55 + 0.35 * this.skill
    } else if (this.cutAt >= 0) {
      // Round the keeper: shoot once they are no longer between the ball and the goal.
      const kx = keeper?.x ?? this.goalX
      const kz = keeper?.z ?? 0
      const past = Math.abs(carrier.z - kz) > 1.6 || this.toLine(carrier.x) < this.toLine(kx) + 0.4
      if (inside && (past || m.time - this.cutAt > 1.4)) power = 0.4 + 0.3 * this.skill
    }
    if (power === 0 && urgent && inside) power = 0.6 + 0.3 * this.skill
    if (power === 0) return true
    // Aim from where the ball leaves: the stick, which is beside the player when they dribble
    // sideways (aiming from the body sent those shots wide of the post).
    const from = stickPoint(carrier)
    const aimZ = this.openSpot(from, keeper)
    const lift = rules().hitting && this.move === 'shot' && this.skill > 0.4 && Math.random() < 0.3 ? 0.3 : 0
    m.strike(carrier, this.goalX - from.x, aimZ - from.z, Math.min(1, power + Math.random() * 0.06), true, lift)
    return true
  }

  /**
   * The point on the goal line the keeper covers least: of a row of points between the posts, the
   * one whose shot line passes furthest from the keeper's body and stick. Weaker attackers aim
   * less precisely.
   */
  private openSpot(from: { x: number; z: number }, keeper: Player | undefined): number {
    const margin = 0.12 + 0.3 * (1 - this.skill)
    const half = PITCH.post - margin
    let best = 0
    let bestGap = -1
    for (let i = 0; i <= 8; i++) {
      const z = -half + (2 * half * i) / 8
      let gap = 10
      if (keeper) {
        const stick = stickPoint(keeper)
        gap = Math.min(
          pointToSegment(keeper.x, keeper.z, from.x, from.z, this.goalX, z),
          pointToSegment(stick.x, stick.z, from.x, from.z, this.goalX, z) + 0.2,
        )
      }
      if (gap > bestGap) {
        bestGap = gap
        best = z
      }
    }
    const miss = (Math.random() * 2 - 1) * 0.45 * (1 - this.skill)
    return clamp(best + miss, -PITCH.post + 0.05, PITCH.post - 0.05)
  }
}

class Shootout extends Attempts {
  readonly kind = 'shootout' as const
  readonly kicks: [boolean[], boolean[]] = [[], []]
  private turn: TeamId = 0
  private first: TeamId = 0
  private attacker = -1
  /** The computer attacker's move this attempt. */
  private plan: OneOnOne | null = null

  constructor(private readonly inMatch: boolean) {
    super()
  }

  start(m: Match): void {
    this.kicks[0].length = 0
    this.kicks[1].length = 0
    // Who starts is drawn, as with the coin toss.
    this.first = Math.random() < 0.5 ? 0 : 1
    this.turn = this.first
    if (this.inMatch) m.shootoutScore = [0, 0]
    this.result = { title: 'SHOOT-OUT', detail: `${m.teamName(this.first)} begint · 8 seconden per poging`, good: this.first === 0 }
    this.paused = true
    this.wait = 2.6
    this.next = (mm) => this.attempt(mm)
    m.deadBall(0, 0)
    m.isolate([])
  }

  goals(team: TeamId): number {
    return this.kicks[team].filter(Boolean).length
  }

  private attempt(m: Match): void {
    const att = this.turn
    const def = otherTeam(att)
    // Both teams take their attempts at the same goal (the positive one).
    m.team0AttacksPositive = att === 0
    const goalX = PITCH.halfL
    const takers = m.players.filter((p) => p.team === att && p.role !== 'GK' && !m.sitsOut(p))
    const order = (['ST', 'CM', 'LM', 'RM', 'RW', 'LW', 'LB', 'RB', 'LCB', 'RCB'] as Role[])
      .map((r) => takers.find((p) => p.role === r))
      .filter((p): p is Player => !!p)
    const attacker = order[this.kicks[att].length % order.length]
    const keeper = m.players.find((p) => p.team === def && p.role === 'GK')
    if (!attacker || !keeper) return
    this.attacker = attacker.index
    this.plan = new OneOnOne(attacker.index, goalX, clamp(settingsFor(att, m.difficulty).vision, 0, 1), SHOOTOUT_SECONDS)
    m.isolate([attacker.index, keeper.index])
    m.deadBall(goalX - PITCH.area23 + 0.8, 0)
    m.place(attacker, goalX - PITCH.area23, 0, 0)
    m.place(keeper, goalX - 0.4, 0, Math.PI)
    m.giveBall(attacker)
    // The user attacks for Gantoise and keeps goal against the other team.
    const home = m.players.find((p) => p.team === 0 && p.role === 'GK')
    m.controlled = att === 0 ? attacker.index : (home?.index ?? m.controlled)
    this.startedAt = m.time
  }

  step(m: Match, prev: { x: number; y: number; z: number }): void {
    const att = this.turn
    const def = otherTeam(att)
    const ev = m.ballOutEvent(prev)
    const name = m.players[this.attacker]?.name ?? ''
    if (ev?.type === 'goal' && ev.team === att) return this.record(m, true, 'GOAL!', `${name} scoort`)
    if (ev) return this.record(m, false, 'MIS!', ev.type === 'goal' ? 'Eigen doelpunt telt niet' : `${name} schiet naast`)
    const c = m.ball.carrier
    if (c !== null && m.players[c].team === def) return this.record(m, false, 'GERED!', `De keeper van ${m.teamName(def)} houdt hem tegen`)
    if (this.elapsed(m) > SHOOTOUT_SECONDS) return this.record(m, false, 'TIJD OM!', 'Binnen 8 seconden scoren')
  }

  private record(m: Match, goal: boolean, title: string, detail: string): void {
    const att = this.turn
    this.kicks[att].push(goal)
    if (goal) m.whistle('goal', att)
    const g0 = this.goals(0)
    const g1 = this.goals(1)
    if (this.inMatch) m.shootoutScore = [g0, g1]
    const over = this.decided()
    this.turn = otherTeam(att)
    const good = goal === (att === 0)
    this.show(m, { title, detail: `${detail} · ${g0}–${g1}`, good }, 2.2, (mm) => (over ? this.finish(mm) : this.attempt(mm)))
  }

  /** Can one team no longer be caught, or (after five each) did one score and the other not? */
  private decided(): boolean {
    const [a, b] = this.kicks
    const ga = this.goals(0)
    const gb = this.goals(1)
    if (a.length <= SHOOTOUT_ROUNDS && b.length <= SHOOTOUT_ROUNDS) {
      const leftA = SHOOTOUT_ROUNDS - a.length
      const leftB = SHOOTOUT_ROUNDS - b.length
      if (ga > gb + leftB || gb > ga + leftA) return true
      return a.length === SHOOTOUT_ROUNDS && b.length === SHOOTOUT_ROUNDS && ga !== gb
    }
    // Sudden death: after both teams had the same number of attempts.
    return a.length === b.length && ga !== gb
  }

  private finish(m: Match): void {
    const g0 = this.goals(0)
    const g1 = this.goals(1)
    m.whistle('end', g0 > g1 ? 0 : 1)
    const won = g0 > g1
    if (this.inMatch) {
      // The shoot-out ends the match; the score of the match itself stays a draw.
      m.shootoutScore = [g0, g1]
      m.session = null
      m.isolate([])
      m.team0AttacksPositive = true
      m.phase = 'full'
      m.message = 'Einde wedstrijd'
      return
    }
    this.complete(g0, `${g0}–${g1}`)
    this.show(m, { title: won ? `GEWONNEN ${g0}–${g1}` : `VERLOREN ${g0}–${g1}`, detail: 'Nog een shoot-out? Hij begint zo opnieuw.', good: won }, 5, (mm) => this.start(mm))
  }

  /** The computer's attempts: a real one-against-one move (see OneOnOne). */
  ownsStrike(m: Match, carrier: Player): boolean {
    if (!this.plan || carrier.index !== this.attacker || m.isHuman(carrier.index)) return false
    const keeper = m.players.find((p) => p.team !== carrier.team && p.role === 'GK')
    return this.plan.strike(m, carrier, keeper, this.elapsed(m))
  }

  desire(m: Match, p: Player): Desire | null {
    if (!this.plan || this.paused || p.index !== this.attacker || m.ball.carrier !== p.index || m.isHuman(p.index)) return null
    return this.plan.desire(m, p, m.players.find((q) => q.team !== p.team && q.role === 'GK'))
  }

  status(m: Match): string {
    const dots = (team: TeamId) => {
      const k = this.kicks[team]
      const shown = Math.max(SHOOTOUT_ROUNDS, Math.max(this.kicks[0].length, this.kicks[1].length))
      return Array.from({ length: shown }, (_, i) => (i < k.length ? (k[i] ? '●' : '○') : '·')).join('')
    }
    const left = this.paused ? '' : ` · nog ${Math.max(0, Math.ceil(SHOOTOUT_SECONDS - this.elapsed(m)))} s`
    const who = this.paused ? '' : this.turn === 0 ? ' · jij valt aan' : ' · jij bent de keeper'
    return `SHOOT-OUT · ${m.teamName(0)} ${dots(0)} ${this.goals(0)}–${this.goals(1)} ${dots(1)} ${m.teamName(1)}${who}${left}`
  }
}

/* ------------------------------------------------------------------------------ penalty corners */

const CORNERS = 10
const CORNER_SECONDS = 11

class CornerDrill extends Attempts {
  readonly kind = 'corner' as const
  private done = 0
  private goalsScored = 0
  /** When the ball was injected (-1: not yet). */
  private injectedAt = -1

  start(m: Match): void {
    this.done = 0
    this.goalsScored = 0
    this.attempt(m)
  }

  private attempt(m: Match): void {
    m.team0AttacksPositive = true
    const injector = byRole(m, 0, ['LM', 'RM'])
    const striker = byRole(m, 0, ['ST', 'CM'])
    const keeper = byRole(m, 1, ['GK'])
    if (!injector || !striker || !keeper) return
    const defenders = m.players
      .filter((p) => p.team === 1 && p.role !== 'GK' && !m.sitsOut(p))
      .sort((a, b) => a.depth - b.depth)
      .slice(0, rules().cornerDefenders)
    m.isolate([injector.index, striker.index, keeper.index, ...defenders.map((p) => p.index)])
    m.deadBall(0, 0)
    m.applyRestart(penaltyCorner(0, true, this.done % 2 === 0 ? 1 : -1))
    // The computer injects; the user is the striker waiting at the top of the circle.
    m.controlled = striker.index
    this.startedAt = m.time
    this.injectedAt = -1
  }

  /**
   * The defenders on the goal line react to the injection a moment late (the line runners need a
   * step to get going): longer on easy, shorter on hard, so the striker has a fair chance to shoot.
   */
  desire(m: Match, p: Player): Desire | null {
    if (p.team !== 1 || p.role === 'GK' || this.injectedAt < 0) return null
    const delay = 0.9 - 0.55 * settingsFor(1, m.difficulty).cover
    if (m.time - this.injectedAt >= delay) return null
    return { x: p.x, z: p.z, sprint: false, face: Math.atan2(m.ball.z - p.z, m.ball.x - p.x) }
  }

  step(m: Match, prev: { x: number; y: number; z: number }): void {
    if (this.injectedAt < 0 && m.phase === 'play') this.injectedAt = m.time
    const ev = m.ballOutEvent(prev)
    if (ev?.type === 'goal' && ev.team === 0) return this.record(m, true, 'GOAL!', 'Mooi afgewerkt')
    if (ev) return this.record(m, false, 'MIS!', ev.type === 'restart' && ev.restart.kind === 'back15' ? 'De bal moet eerst buiten de cirkel gestopt worden, en dan binnen geschoten' : 'Naast het doel')
    const c = m.ball.carrier
    if (c !== null && m.players[c].team === 1) return this.record(m, false, 'GESTOPT!', 'De verdediging was er eerst bij: sneller schieten')
    if (this.elapsed(m) > CORNER_SECONDS) return this.record(m, false, 'TE LANG!', 'Snel stoppen en schieten')
  }

  private record(m: Match, goal: boolean, title: string, detail: string): void {
    this.done++
    if (goal) {
      this.goalsScored++
      m.whistle('goal', 0)
    }
    if (this.done < CORNERS) {
      this.show(m, { title, detail: `${detail} · ${this.goalsScored}/${this.done}`, good: goal }, 2, (mm) => this.attempt(mm))
      return
    }
    this.complete(this.goalsScored, `${this.goalsScored}/${CORNERS}`)
    this.show(m, { title: `${this.goalsScored} OP ${CORNERS}`, detail: `${title} ${detail} · nieuwe reeks begint zo`, good: this.goalsScored >= CORNERS / 2 }, 4.5, (mm) => this.start(mm))
  }

  status(): string {
    return `STRAFCORNERS · corner ${Math.min(CORNERS, this.done + 1)}/${CORNERS} · goals ${this.goalsScored}`
  }
}

/* ------------------------------------------------------------------------------ passing */

const PASSING_SECONDS = 60

class PassingDrill extends Attempts {
  readonly kind = 'passing' as const
  private user = -1
  private runners: number[] = []
  private defender = -1
  private passes = 0
  private lastCarrier: number | null = null
  private heldSince = 0
  private backAt = -1
  /** Since when the ball lies dead with nobody on it (-1: it doesn't). */
  private deadSince = -1
  /** A short line in the status ("Goed!", "Verkeerde speler") and until when. */
  private note = ''
  private noteUntil = 0

  start(m: Match): void {
    m.team0AttacksPositive = true
    const user = byRole(m, 0, ['CM', 'LB', 'RB', 'LCB'])
    const runners: Player[] = []
    for (const role of ['LM', 'ST', 'RM', 'LW', 'RW', 'RB', 'LB'] as Role[]) {
      const r = runners.length < 3 ? byRole(m, 0, [role], user ? [user, ...runners] : runners) : undefined
      if (r) runners.push(r)
    }
    const defender = byRole(m, 1, ['CM', 'ST', 'LM'])
    if (!user || !defender) return
    this.user = user.index
    this.runners = runners.map((p) => p.index)
    this.defender = defender.index
    m.isolate([user.index, ...this.runners, defender.index])
    const x0 = this.baseX()
    m.deadBall(x0, 0)
    m.place(user, x0 - 0.8, 0, 0)
    this.runners.forEach((i, k) => m.place(m.players[i], this.laneX(k), this.laneZ(k, 0), Math.PI))
    m.place(defender, x0 + 8, 0, Math.PI)
    m.giveBall(user)
    m.controlled = user.index
    this.passes = 0
    this.lastCarrier = user.index
    this.backAt = -1
    this.pickTarget()
    this.startedAt = m.time
  }

  private baseX(): number {
    return -PITCH.halfL * 0.45
  }

  /**
   * How far in front of the user each runner's lane is: 9, 14 and 19 m. The hardest ground pass
   * rolls about 18 m on dry turf, so even the far runner can be reached (he comes to meet it).
   */
  private laneX(k: number): number {
    return Math.min(PITCH.halfL - 6, this.baseX() + 9 + 5 * k)
  }

  /** Where runner `k` is across the field `t` seconds into the round. */
  private laneZ(k: number, t: number): number {
    return Math.sin(t * (0.42 + k * 0.13) + k * 2.1) * PITCH.halfW * 0.45
  }

  private pickTarget(): void {
    const others = this.runners.filter((i) => i !== this.target)
    this.target = others[Math.floor(Math.random() * others.length)] ?? this.runners[0] ?? -1
  }

  /** A pass from the user is on its way (the ball rolls, nobody has it). */
  private passOnItsWay(m: Match): boolean {
    return m.ball.carrier === null && m.lastTouchTeam === 0 && this.lastCarrier === this.user && hypot(m.ball.vx, m.ball.vz) > 1
  }

  /**
   * Where the target meets a pass: the point on the ball's path nearest to him (no further than
   * where it will stop), standing so that his stick, not his body, is on that line, facing the ball.
   * Null when the ball goes nowhere near him.
   */
  private meetPoint(m: Match, p: Player): Desire | null {
    const b = m.ball
    const speed = hypot(b.vx, b.vz)
    const ux = b.vx / speed
    const uz = b.vz / speed
    const roll = speed / turfDrag()
    const along = clamp((p.x - b.x) * ux + (p.z - b.z) * uz, 0.5, roll + 0.5)
    const px = b.x + ux * along
    const pz = b.z + uz * along
    if (hypot(p.x - px, p.z - pz) > 6) return null
    // Facing the ball, the stick reaches 0.82 m in front: stand that far beyond the point.
    return { x: px + ux * 0.8, z: pz + uz * 0.8, sprint: true, face: Math.atan2(-uz, -ux) }
  }

  /** Runners go to and fro across the field, each at their own pace; the defender reads the pass. */
  desire(m: Match, p: Player): Desire | null {
    const k = this.runners.indexOf(p.index)
    const ball = m.ball
    const faceBall = Math.atan2(ball.z - p.z, ball.x - p.x)
    if (k >= 0) {
      if (p.hasBall) return { x: p.x, z: p.z, sprint: false, face: faceBall }
      if (p.index === this.target && ball.carrier === null) {
        // The pass is coming: go and meet it. A ball that stopped near him: fetch it.
        const meet = this.passOnItsWay(m) ? this.meetPoint(m, p) : null
        if (meet) return meet
        const d = hypot(ball.x - p.x, ball.z - p.z)
        if (hypot(ball.vx, ball.vz) <= 1 && d < 14 && m.lastTouchTeam === 0) {
          return { x: ball.x - ((ball.x - p.x) / (d || 1)) * 0.7, z: ball.z - ((ball.z - p.z) / (d || 1)) * 0.7, sprint: true, face: faceBall }
        }
      }
      return { x: this.laneX(k), z: this.laneZ(k, m.time - this.startedAt), sprint: false, face: faceBall }
    }
    if (p.index === this.defender) {
      if (p.hasBall) return { x: p.x, z: p.z, sprint: false, face: faceBall }
      const user = m.players[this.user]
      const target = m.players[this.target]
      if (!user || !target) return null
      const cover = settingsFor(1, m.difficulty).cover
      // While a pass rolls he stays where he is; only a clever defender (hard) steps towards it.
      if (this.passOnItsWay(m) && cover < 0.9) return { x: p.x, z: p.z, sprint: false, face: faceBall }
      // Seven metres in front of the user, covering the straight ball. On higher levels he leans
      // a little towards the line to the target; passing at an angle gets round him.
      const lean = 0.05 + 0.22 * cover
      const x = user.x + 5
      const z = user.z + (target.z - user.z) * lean
      return { x, z: clamp(z, -PITCH.halfW + 2, PITCH.halfW - 2), sprint: false, face: faceBall }
    }
    return null
  }

  /** A pass on its way is for the target: the other runners let it roll through to him. */
  mayTrap(m: Match, p: Player): boolean {
    return !(this.runners.includes(p.index) && p.index !== this.target && this.passOnItsWay(m))
  }

  /** The runners play the ball straight back to the user; the defender just keeps it. */
  ownsStrike(m: Match, carrier: Player): boolean {
    if (this.runners.includes(carrier.index)) {
      if (m.time - this.heldSince < 0.45) return true
      const user = m.players[this.user]
      const dx = user.x + user.vx * 0.5 - carrier.x
      const dz = user.z + user.vz * 0.5 - carrier.z
      const d = hypot(dx, dz)
      m.strike(carrier, dx, dz, clamp((d - 2) / 18, 0.2, 0.9), false)
      return true
    }
    return carrier.index === this.defender
  }

  step(m: Match, prev: { x: number; y: number; z: number }): void {
    const c = m.ball.carrier
    if (c !== this.lastCarrier && c !== null) {
      this.heldSince = m.time
      if (this.runners.includes(c)) {
        if (c === this.target) {
          this.passes++
          this.flash(m, 'Goed!')
          this.pickTarget()
        } else this.flash(m, 'Verkeerde speler: naar de gele ring')
      } else if (c === this.defender) {
        this.flash(m, 'Onderschept!')
        this.backAt = m.time + 1
      }
      this.lastCarrier = c
    }
    // A ball that died where nobody goes for it (deflected off the defender, or a pass far too
    // soft): after a moment it comes back as well, so the round never stalls.
    const dead = c === null && hypot(m.ball.vx, m.ball.vz) < 0.3
    if (!dead) this.deadSince = -1
    else if (this.deadSince < 0) this.deadSince = m.time
    const deadTooLong = dead && m.time - this.deadSince > 2.5
    // Out, intercepted or dead: the ball comes back to the user's stick.
    const ev = m.ballOutEvent(prev)
    if (ev || deadTooLong || (this.backAt > 0 && m.time >= this.backAt)) {
      const user = m.players[this.user]
      m.deadBall(user.x, user.z)
      m.giveBall(user)
      this.lastCarrier = user.index
      this.backAt = -1
      this.deadSince = -1
      if (ev) this.flash(m, 'Bal uit')
      else if (deadTooLong) this.flash(m, 'Bal terug')
    }
    if (this.elapsed(m) >= PASSING_SECONDS) {
      const word = this.passes === 1 ? 'pass' : 'passes'
      this.complete(this.passes, `${this.passes} ${word}`)
      this.target = -1
      this.show(m, { title: `${this.passes} ${word.toUpperCase()}`, detail: 'Nieuwe ronde van 60 seconden begint zo', good: this.passes > 0 }, 4.5, (mm) => this.start(mm))
    }
  }

  private flash(m: Match, text: string): void {
    this.note = text
    this.noteUntil = m.time + 1.4
  }

  status(m: Match): string {
    const left = Math.max(0, Math.ceil(PASSING_SECONDS - this.elapsed(m)))
    const note = m.time < this.noteUntil ? ` · ${this.note}` : ''
    return `PASSEN · ${this.passes} ${this.passes === 1 ? 'pass' : 'passes'} · nog ${left} s${note}`
  }
}

/* ------------------------------------------------------------------------------ keeper */

const KEEPER_SHOTS = 10
const KEEPER_SECONDS = 7

class KeeperDrill extends Attempts {
  readonly kind = 'keeper' as const
  private done = 0
  private saves = 0
  private attacker = -1
  private plan: OneOnOne | null = null

  start(m: Match): void {
    this.done = 0
    this.saves = 0
    this.attempt(m)
  }

  private attempt(m: Match): void {
    // Gantoise defends the goal at the negative end.
    m.team0AttacksPositive = true
    const keeper = byRole(m, 0, ['GK'])
    const takers = (['ST', 'LM', 'RM', 'CM', 'LW', 'RW'] as Role[]).map((r) => byRole(m, 1, [r])).filter((p): p is Player => !!p)
    const attacker = takers[this.done % takers.length]
    if (!keeper || !attacker) return
    m.isolate([keeper.index, attacker.index])
    const goalX = -PITCH.halfL
    const a = (Math.random() * 2 - 1) * 1.05
    const r = PITCH.circleR + 3 + Math.random() * 5
    const x = goalX + Math.cos(a) * r
    // Inside the lines (the hall is much narrower than the field).
    const z = clamp(Math.sin(a) * r, -PITCH.halfW + 2.5, PITCH.halfW - 2.5)
    this.attacker = attacker.index
    this.plan = new OneOnOne(attacker.index, goalX, clamp(settingsFor(1, m.difficulty).vision, 0, 1), KEEPER_SECONDS)
    m.deadBall(x, z)
    m.place(attacker, x + 0.8, z, Math.atan2(-z, goalX - x))
    m.place(keeper, goalX + 1, 0, 0)
    m.giveBall(attacker)
    m.controlled = keeper.index
    this.startedAt = m.time
  }

  /** The attacker takes the keeper on with a real one-against-one move (see OneOnOne). */
  ownsStrike(m: Match, carrier: Player): boolean {
    if (!this.plan || carrier.index !== this.attacker) return false
    return this.plan.strike(m, carrier, m.players[m.controlled], this.elapsed(m))
  }

  desire(m: Match, p: Player): Desire | null {
    if (!this.plan || this.paused || p.index !== this.attacker || m.ball.carrier !== p.index) return null
    return this.plan.desire(m, p, m.players[m.controlled])
  }

  step(m: Match, prev: { x: number; y: number; z: number }): void {
    const ev = m.ballOutEvent(prev)
    if (ev?.type === 'goal' && ev.team === 1) return this.record(m, false, 'GOAL TEGEN', 'Ga dichter naar de bal staan')
    if (ev) return this.record(m, true, 'NAAST!', 'Goed in de weg gestaan')
    const c = m.ball.carrier
    if (c !== null && m.players[c].team === 0) return this.record(m, true, 'GERED!', 'Knap gestopt')
    if (this.elapsed(m) > KEEPER_SECONDS) return this.record(m, true, 'GESTOPT!', 'De aanvaller kwam er niet door')
  }

  private record(m: Match, saved: boolean, title: string, detail: string): void {
    this.done++
    if (saved) this.saves++
    else m.whistle('goal', 1)
    if (this.done < KEEPER_SHOTS) {
      this.show(m, { title, detail: `${detail} · ${this.saves}/${this.done} gered`, good: saved }, 2, (mm) => this.attempt(mm))
      return
    }
    this.complete(this.saves, `${this.saves}/${KEEPER_SHOTS}`)
    this.show(m, { title: `${this.saves} OP ${KEEPER_SHOTS} GERED`, detail: 'Nieuwe reeks begint zo', good: this.saves >= KEEPER_SHOTS / 2 }, 4.5, (mm) => this.start(mm))
  }

  status(): string {
    return `KEEPER · schot ${Math.min(KEEPER_SHOTS, this.done + 1)}/${KEEPER_SHOTS} · gered ${this.saves}`
  }
}
