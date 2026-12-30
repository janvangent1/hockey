import { shapePoint, type AiSnapshot } from './ai'
import type { Match } from './match'
import { inCircle, PITCH } from './pitch'
import { attacksPositive } from './player'
import type { PlayerLine } from './stats'
import type { Player, Role, TeamId } from './types'
import { t as tr } from '../i18n/i18n'

/*
 * "Mijn speler": how well the user kept to their position, per period (a quarter, or a half on the
 * field). Built on what coaches ask of each position:
 *   - everyone: hold the team's shape (be where the position belongs when the ball is elsewhere)
 *     and don't bunch with team-mates around the ball;
 *   - defenders: stay goal-side, between the ball and the own goal, when the other team has it;
 *     full-backs give width when the team attacks;
 *   - wide midfielders: shuttle up and down their channel: width in attack, back behind the ball
 *     when it is lost;
 *   - the centre midfielder: the link, near enough to the ball to be passed to, and first back to
 *     screen the defence;
 *   - forwards: stay high and available ahead of the ball, wingers wide on their side; the striker
 *     presses the other team's build-up;
 *   - the keeper: on the line between the ball and the middle of the goal, inside the circle.
 * Each of these is a share of the time it applies to (sampled while the ball is in play). Being
 * near the ball never counts against the user: then they are playing it, pressing or helping.
 */

export type CriterionId = 'place' | 'space' | 'goalside' | 'width' | 'recover' | 'link' | 'high' | 'press' | 'gkline' | 'gkcircle'

const LABEL: Record<CriterionId, string> = {
  place: tr('Op je plek'),
  space: tr('Ruimte houden'),
  goalside: tr('Aan de doelkant'),
  width: tr('Breedte'),
  recover: tr('Terugkomen'),
  link: tr('Aanspeelbaar'),
  high: tr('Hoog en aanspeelbaar'),
  press: tr('Druk zetten'),
  gkline: tr('Tussen bal en doel'),
  gkcircle: tr('In je cirkel'),
}

/** What to try when a criterion went badly. */
const FIX: Record<CriterionId, string> = {
  place: tr('Je liep vaak weg van je positie. Is de bal ver weg? Ga terug naar je eigen plek: zo blijft de ploeg goed verdeeld over het veld.'),
  space: tr('Je stond vaak vlak bij een ploegmaat. Met twee op één plek ben je samen maar één keer aanspeelbaar: zoek de vrije ruimte op.'),
  goalside: tr('Blijf tussen de bal en je eigen doel als de tegenstander de bal heeft. Sta je voor de bal, dan speelt één pass je uit.'),
  width: tr('Houd de breedte: blijf bij een aanval aan jouw kant van het veld, richting de zijlijn. Zo trek je de verdediging uit elkaar.'),
  recover: tr('Verliest je ploeg de bal? Sprint meteen terug tot achter de bal, tussen de bal en je eigen doel.'),
  link: tr('Blijf aanspeelbaar: als je ploeg de bal heeft, sta dan niet te ver van de bal, in een vrije ruimte tussen verdediging en aanval.'),
  high: tr('Blijf hoog staan als je ploeg de bal heeft: voor de bal, richting het doel van de tegenstander. Daar ben je gevaarlijk.'),
  press: tr('Bouwt de tegenstander op in hun eigen helft? Ga druk zetten op de speler met de bal: zo maken ze sneller een fout.'),
  gkline: tr('Stap mee met de bal: sta op de lijn tussen de bal en het midden van je doel, dan is je doel het kleinst.'),
  gkcircle: tr('Blijf in je cirkel: alleen daar mag je de bal met je lichaam en je voeten tegenhouden.'),
}

/** Position names, by the short label of the line-up. */
export const POSITION_NAME: Record<string, string> = {
  K: tr('Keeper'),
  LV: tr('Linksachter'),
  CV: tr('Centrale verdediger'),
  LCV: tr('Centrale verdediger links'),
  RCV: tr('Centrale verdediger rechts'),
  RV: tr('Rechtsachter'),
  LM: tr('Linkermiddenveld'),
  CM: tr('Centraal middenveld'),
  RM: tr('Rechtermiddenveld'),
  LS: tr('Linkerspits'),
  SP: tr('Spits'),
  RS: tr('Rechterspits'),
}

/** The job of each position, in a sentence or two. */
const TASK: Record<Role, string> = {
  GK: tr('De keeper is de laatste lijn: sta tussen de bal en het midden van je doel, en blijf in je cirkel.'),
  LB: tr('De linksachter houdt de rechtervleugel van de tegenstander in de gaten, blijft aan de doelkant en duwt aanvallers naar de zijlijn. In de aanval mag je mee opschuiven langs de linkerkant.'),
  RB: tr('De rechtsachter houdt de linkervleugel van de tegenstander in de gaten, blijft aan de doelkant en duwt aanvallers naar de zijlijn. In de aanval mag je mee opschuiven langs de rechterkant.'),
  LCB: tr('De centrale verdediger beschermt het gebied voor het doel: onderschep passes naar de cirkel en blijf altijd tussen de bal en je doel.'),
  RCB: tr('De centrale verdediger beschermt het gebied voor het doel: onderschep passes naar de cirkel en blijf altijd tussen de bal en je doel.'),
  LM: tr('Het linkermiddenveld pendelt op en neer langs de linkerkant: help de achterste lijn bij het verdedigen en de spitsen bij het aanvallen, en houd de breedte.'),
  RM: tr('Het rechtermiddenveld pendelt op en neer langs de rechterkant: help de achterste lijn bij het verdedigen en de spitsen bij het aanvallen, en houd de breedte.'),
  CM: tr('Het centrale middenveld is de verbinding: aanspeelbaar tussen verdediging en aanval, en als eerste terug voor de verdediging als de bal verloren is.'),
  ST: tr('De spits blijft hoog en aanspeelbaar, komt naar de bal toe voor een pass, en zet als eerste druk als de tegenstander opbouwt.'),
  LW: tr('De linkerspits blijft breed aan de linkerkant, rekt de verdediging uit en speelt de bal voor het doel of snijdt naar binnen.'),
  RW: tr('De rechterspits blijft breed aan de rechterkant, rekt de verdediging uit en speelt de bal voor het doel of snijdt naar binnen.'),
}

const DEFENDERS: readonly Role[] = ['LB', 'LCB', 'RCB', 'RB']
const MIDFIELD: readonly Role[] = ['LM', 'CM', 'RM']
const FORWARDS: readonly Role[] = ['ST', 'LW', 'RW']

/**
 * Where a position belongs now, roughly: an ellipse with half-axes `rx` (along the field) and `rz`
 * (across), centred on (x, z). The keeper's is a small circle on the line from the ball to the
 * middle of the goal; a field player's sits where the team shape puts them, so it moves up with
 * the ball in possession and drops back when the ball is lost.
 */
export interface Zone {
  x: number
  z: number
  rx: number
  rz: number
}

function fieldZone(p: Player, view: AiSnapshot, attacking: boolean): Zone {
  const spot = shapePoint(p, view, attacking)
  if (attacking && DEFENDERS.includes(p.role)) {
    // The team shape stretches long in possession, which leaves the back line where it stood or
    // even deeper. Coaches want the defence to step up behind the play when the ball is won: the
    // zone is never deeper than without the ball, and a few metres up from there.
    const back = shapePoint(p, view, false)
    const fwd = attacksPositive(p.team, view.team0AttacksPositive) ? 1 : -1
    const up = back.x + fwd * PITCH.halfL * 0.08
    if ((up - spot.x) * fwd > 0) spot.x = Math.max(-PITCH.halfL, Math.min(PITCH.halfL, up))
  }
  return { x: spot.x, z: spot.z, rx: PITCH.halfL * 0.22, rz: PITCH.halfW * 0.4 }
}

/** The keeper's zone: on the line from the ball (bx, bz) to the middle of the goal at goalX. */
function keeperZone(goalX: number, bx: number, bz: number): Zone {
  const dx = bx - goalX
  const len = Math.hypot(dx, bz) || 1
  // A step out from the goal line, further when the ball is further away (up to the 6 m that counts).
  // Drawn a little wider than the 1.3 m the scoring allows, so it shows on the turf.
  const out = Math.min(3.5, Math.max(1.2, len * 0.15))
  return { x: goalX + (dx / len) * out, z: (bz / len) * out, rx: 2.2, rz: 2.2 }
}

/** The user's position zone in this match (null without a fixed position). */
export function positionZone(m: Match): Zone | null {
  if (!m.locked) return null
  const me = m.players[m.mySlot]
  if (!me) return null
  if (me.role === 'GK') return keeperZone(attacksPositive(me.team, m.team0AttacksPositive) ? -PITCH.halfL : PITCH.halfL, m.ball.x, m.ball.z)
  const view = m.snapshot()
  return fieldZone(me, view, view.possession === me.team)
}

/** One player's zone in a made-up moment, for the explanation before the match. */
export interface ShapeZone {
  index: number
  role: Role
  label: string
  zone: Zone
}

/**
 * The zones of the whole of `team` (players on the field) for a moment of the game: the ball at
 * (ballX, ballZ), with `team` in possession or not. Drawn before the match so the user sees where
 * their position plays, with the ball and without it.
 */
export function teamZones(m: Match, team: TeamId, owned: boolean, ballX: number, ballZ: number): ShapeZone[] {
  const view: AiSnapshot = { ...m.snapshot(), ballX, ballZ, ballVx: 0, ballVz: 0, carrier: null, possession: owned ? team : team === 0 ? 1 : 0 }
  const goalX = attacksPositive(team, m.team0AttacksPositive) ? -PITCH.halfL : PITCH.halfL
  return m.players
    .filter((p) => p.team === team && !m.parked.has(p.index))
    .map((p) => ({ index: p.index, role: p.role, label: p.label, zone: p.role === 'GK' ? keeperZone(goalX, ballX, ballZ) : fieldZone(p, view, owned) }))
}

/** How much each criterion counts for a position (a missing one does not count). */
function weights(p: Player): Partial<Record<CriterionId, number>> {
  if (p.role === 'GK') return { gkline: 2, gkcircle: 1 }
  const wide = Math.abs(p.lane) > 0.3
  if (DEFENDERS.includes(p.role)) return wide ? { place: 2, goalside: 2, width: 1, space: 1 } : { place: 2, goalside: 3, space: 1 }
  if (MIDFIELD.includes(p.role)) return wide ? { place: 2, recover: 1.5, width: 1, space: 1 } : { place: 2, recover: 2, link: 0.5, space: 2.5 }
  return wide ? { place: 1.5, high: 1.5, width: 2, space: 1 } : { place: 1.5, high: 2, press: 1, space: 1 }
}

/** A criterion counts once it applied for this many seconds in the period. */
const MIN_SECONDS = 4

export interface CriterionResult {
  id: CriterionId
  label: string
  /** Share of the time it was done right, 0..1. */
  score: number
}

export interface PositionReport {
  /** The period that ended (1-based), and how many there are. */
  period: number
  periods: number
  name: string
  number: number
  position: string
  /** Out of 10, in halves; null when there was too little play to judge. */
  mark: number | null
  criteria: CriterionResult[]
  /** The job of the position. */
  task: string
  /** What to work on (or praise). */
  tip: string
  /** What the player did with the ball in this period. */
  notes: string[]
}

interface Tally {
  ok: number
  total: number
}

/** What the player did with the ball, counted from the match statistics. */
type BallCounts = Pick<PlayerLine, 'goals' | 'assists' | 'passes' | 'passesDone' | 'steals' | 'shots' | 'saves'>

const empty = (): BallCounts => ({ goals: 0, assists: 0, passes: 0, passesDone: 0, steals: 0, shots: 0, saves: 0 })

export class PositionCoach {
  private period = new Map<CriterionId, Tally>()
  private match = new Map<CriterionId, Tally>()
  /** The player's numbers when the period began. */
  private before = empty()

  /** A new match. */
  reset(): void {
    this.period.clear()
    this.match.clear()
    this.before = empty()
  }

  /** `dt` seconds of play went by: note where the user's player stood. */
  sample(m: Match, dt: number): void {
    if (!m.locked || m.phase !== 'play' || dt <= 0) return
    const me = m.players[m.mySlot]
    const view = m.snapshot()
    const attacking = view.possession === me.team
    const ball = m.ball
    const w = PITCH.halfW
    const l = PITCH.halfL
    const ownGoalPositive = !attacksPositive(me.team, m.team0AttacksPositive)
    /** +1 when the own goal is towards +x. */
    const toOwn = ownGoalPositive ? 1 : -1
    const goalX = l * toOwn
    const add = (id: CriterionId, ok: boolean) => {
      for (const map of [this.period, this.match]) {
        const t = map.get(id) ?? { ok: 0, total: 0 }
        t.total += dt
        if (ok) t.ok += dt
        map.set(id, t)
      }
    }
    if (me.role === 'GK') {
      add('gkcircle', inCircle(me.x, me.z, ownGoalPositive))
      // The ball coming near: on the line from the ball to the middle of the goal, a step off the
      // goal line, which makes the goal smallest for the shooter.
      if (Math.hypot(ball.x - goalX, ball.z) < Math.min(25, l * 0.55)) add('gkline', onGoalLine(me.x, me.z, ball.x, ball.z, goalX))
      return
    }
    const mates = m.players.filter((p) => p.team === me.team && p !== me && p.role !== 'GK' && !m.parked.has(p.index))
    const dBall = Math.hypot(me.x - ball.x, me.z - ball.z)
    const mine = ball.carrier === me.index
    // The one going for the ball or playing it: that is not the moment to judge the position.
    const first = dBall < Math.max(5, w * 0.25) && mates.every((p) => Math.hypot(p.x - ball.x, p.z - ball.z) > dBall)
    if (mine || first) return
    const zone = fieldZone(me, view, attacking)
    const dx = (me.x - zone.x) / zone.rx
    const dz = (me.z - zone.z) / zone.rz
    // Marking an opponent, goal-side and close, is a good place too when the other team has the ball.
    const marking = !attacking && m.players.some((o) => o.team !== me.team && o.role !== 'GK' && !m.parked.has(o.index) && Math.hypot(o.x - me.x, o.z - me.z) < Math.max(3, w * 0.15) && (me.x - o.x) * toOwn > -0.5)
    add('place', dx * dx + dz * dz <= 1 || marking)
    add('space', !mates.some((p) => Math.hypot(p.x - me.x, p.z - me.z) < Math.max(3, w * 0.15)))
    /** How far the player is behind the ball, towards the own goal (metres; negative: ahead of it). */
    const behind = (me.x - ball.x) * toOwn
    const wide = Math.abs(me.lane) > 0.3
    if (!attacking) {
      if (DEFENDERS.includes(me.role)) add('goalside', behind > -1.5)
      // In the own half the midfield must be back: behind the ball or marking an opponent goal-side.
      // Further up it may press.
      else if (MIDFIELD.includes(me.role) && ball.x * toOwn > 0) add('recover', behind > -2 || marking)
      else if (me.role === 'ST' && ball.x * toOwn < 0) add('press', dBall < w * 0.45)
      return
    }
    if (wide) {
      // Their own side of the field (the lane's side, as the shape puts it), towards the sideline.
      const side = Math.sign(me.lane * (ownGoalPositive ? -1 : 1))
      add('width', me.z * side > w * (MIDFIELD.includes(me.role) ? 0.15 : 0.3))
    }
    if (me.role === 'CM') add('link', dBall < w * 0.55)
    if (FORWARDS.includes(me.role)) add('high', behind < 1 || me.x * toOwn < 0)
  }

  /** The period that just ended: the report, and a fresh count for the next one. */
  endPeriod(m: Match): PositionReport | null {
    if (m.mySlot < 0) return null
    const me = m.players[m.mySlot]
    const line = m.stats.lineOf(me.team, me.name)
    const now = empty()
    const d = empty()
    for (const k of Object.keys(now) as (keyof BallCounts)[]) {
      now[k] = line ? line[k] : 0
      d[k] = now[k] - this.before[k]
    }
    this.before = now
    const report = buildReport(me, this.period, d, m.quarter, PITCH.periods)
    this.period.clear()
    return report
  }

  /** The whole match so far, as one mark (null: too little play). */
  matchMark(m: Match): number | null {
    if (m.mySlot < 0) return null
    return markOf(m.players[m.mySlot], this.match).mark
  }
}

function markOf(p: Player, tallies: Map<CriterionId, Tally>): { mark: number | null; criteria: CriterionResult[] } {
  const weight = weights(p)
  const criteria: CriterionResult[] = []
  let sum = 0
  let total = 0
  for (const [id, wgt] of Object.entries(weight) as [CriterionId, number][]) {
    const t = tallies.get(id)
    if (!t || t.total < MIN_SECONDS) continue
    const score = t.ok / t.total
    criteria.push({ id, label: LABEL[id], score })
    sum += score * wgt
    total += wgt
  }
  if (!total) return { mark: null, criteria }
  // Half the time right is a 5.5, nine tenths a 9; never below 1.
  const mark = Math.round(Math.min(10, Math.max(1, 1 + 9 * (sum / total))) * 2) / 2
  return { mark, criteria }
}

function buildReport(p: Player, tallies: Map<CriterionId, Tally>, d: BallCounts, period: number, periods: number): PositionReport {
  const { mark, criteria } = markOf(p, tallies)
  const weight = weights(p)
  // The weakest criterion that matters most decides the tip.
  const weakest = [...criteria].sort((a, b) => (a.score - b.score) * 3 + ((weight[b.id] ?? 0) - (weight[a.id] ?? 0)) * 0.05)[0]
  let tip: string
  if (!weakest) tip = tr('Er was te weinig spel om je positie te beoordelen. Speel de volgende periode volop mee!')
  else if (weakest.score < 0.75) tip = FIX[weakest.id]
  // A quiet period for the keeper: the ball never came near the goal.
  else if (p.role === 'GK' && !criteria.some((c) => c.id === 'gkline')) tip = tr('De bal kwam weinig bij je doel. Blijf toch scherp: schuif mee met de bal, dan sta je altijd goed als hij komt.')
  else tip = tr('Sterk positiespel! Blijf zo spelen. {praise}', { praise: PRAISE[p.role] })
  const notes: string[] = []
  const count = (n: number, one: string, more: string) => {
    if (n > 0) notes.push(tr(n === 1 ? one : more, { n }))
  }
  count(d.goals, '{n} goal', '{n} goals')
  count(d.assists, '{n} assist', '{n} assists')
  if (p.role === 'GK') count(d.saves, '{n} redding', '{n} reddingen')
  if (d.passes > 0) notes.push(tr('{n} van {m} passes aangekomen', { n: d.passesDone, m: d.passes }))
  count(d.shots, '{n} schot', '{n} schoten')
  count(d.steals, '{n} keer de bal afgepakt', '{n} keer de bal afgepakt')
  return {
    period,
    periods,
    name: p.name,
    number: p.number,
    position: POSITION_NAME[p.label] ?? tr(p.label),
    mark,
    criteria,
    task: TASK[p.role],
    tip,
    notes,
  }
}

/** A next step for a player who already keeps their position well. */
const PRAISE: Record<Role, string> = {
  GK: tr('Roep je verdedigers: jij ziet het hele veld.'),
  LB: tr('Probeer eens mee op te schuiven langs de zijlijn als je ploeg aanvalt.'),
  RB: tr('Probeer eens mee op te schuiven langs de zijlijn als je ploeg aanvalt.'),
  LCB: tr('Probeer na het onderscheppen meteen een lange pass naar de andere kant.'),
  RCB: tr('Probeer na het onderscheppen meteen een lange pass naar de andere kant.'),
  LM: tr('Loop eens diep voorbij je spits als die de bal heeft.'),
  RM: tr('Loop eens diep voorbij je spits als die de bal heeft.'),
  CM: tr('Kijk voor je de bal krijgt al waar je hem naartoe speelt.'),
  ST: tr('Kom kort naar de bal toe en draai dan weg van je verdediger.'),
  LW: tr('Ga eens 1 tegen 1 langs je verdediger aan de zijlijn.'),
  RW: tr('Ga eens 1 tegen 1 langs je verdediger aan de zijlijn.'),
}

/**
 * The keeper at (px, pz) stands between the ball (bx, bz) and the middle of the goal at (gx, 0): at
 * most 1.3 m off that line, a little out from the goal line and not further than 6 m.
 */
function onGoalLine(px: number, pz: number, bx: number, bz: number, gx: number): boolean {
  const dx = bx - gx
  const dz = bz
  const len = Math.hypot(dx, dz) || 1
  const ux = dx / len
  const uz = dz / len
  const along = (px - gx) * ux + pz * uz
  const off = Math.abs((px - gx) * uz - pz * ux)
  return off < 1.3 && along > 0.3 && along < Math.min(6, len)
}
