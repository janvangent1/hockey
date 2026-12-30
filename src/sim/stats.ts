import type { Player, Role, TeamId } from './types'
import { t } from '../i18n/i18n'

/**
 * Match statistics: ball possession, shots, passes, ball wins, corners and saves per team, and per
 * player what they did, for the "player of the match". Players are counted by team and name, not by
 * their place in the line-up: a substitute who comes on takes over a place, not the numbers.
 */
export interface TeamStats {
  /** Seconds with the ball. */
  possession: number
  shots: number
  onTarget: number
  passes: number
  passesDone: number
  steals: number
  corners: number
  saves: number
}

export interface PlayerLine {
  name: string
  number: number
  team: TeamId
  keeper: boolean
  goals: number
  assists: number
  shots: number
  onTarget: number
  passes: number
  passesDone: number
  steals: number
  saves: number
}

/** What the full-time screen shows (also sent to the other players online). */
export interface StatsSummary {
  team: [TeamStats, TeamStats]
  /** The player of the match, with a short reason ("2 goals · 1 assist"). */
  mom: { name: string; number: number; team: TeamId; why: string } | null
  /** Goal scorers per team, e.g. ["Lotte 2", "Mila"]. */
  scorers: [string[], string[]]
}

const emptyTeam = (): TeamStats => ({ possession: 0, shots: 0, onTarget: 0, passes: 0, passesDone: 0, steals: 0, corners: 0, saves: 0 })

/** A pass counts as played on to a team-mate when they get it within this many seconds. */
const PASS_WINDOW = 4
/** The last pass before a goal is an assist when the goal follows within this many seconds. */
const ASSIST_WINDOW = 10

export class MatchStats {
  team: [TeamStats, TeamStats] = [emptyTeam(), emptyTeam()]
  private lines = new Map<string, PlayerLine>()
  private pass: { team: TeamId; key: string; at: number } | null = null
  private shot: { team: TeamId; key: string; at: number } | null = null
  /** Per team: who passed to whom last (for assists). */
  private lastAssist: [{ from: string; to: string; at: number } | null, { from: string; to: string; at: number } | null] = [null, null]

  reset(): void {
    this.team = [emptyTeam(), emptyTeam()]
    this.lines.clear()
    this.pass = null
    this.shot = null
    this.lastAssist = [null, null]
  }

  private line(p: Player): PlayerLine {
    const key = keyOf(p)
    let l = this.lines.get(key)
    if (!l) {
      l = { name: p.name, number: p.number, team: p.team, keeper: p.role === 'GK', goals: 0, assists: 0, shots: 0, onTarget: 0, passes: 0, passesDone: 0, steals: 0, saves: 0 }
      this.lines.set(key, l)
    }
    return l
  }

  onPass(p: Player, time: number): void {
    this.team[p.team].passes++
    this.line(p).passes++
    this.pass = { team: p.team, key: keyOf(p), at: time }
    this.shot = null
  }

  onShot(p: Player, time: number): void {
    this.team[p.team].shots++
    this.line(p).shots++
    this.shot = { team: p.team, key: keyOf(p), at: time }
    this.pass = null
  }

  /** Someone has the ball under control: a pass that reached a team-mate counts as played on. */
  onReceive(p: Player, time: number): void {
    const pass = this.pass
    if (pass && time - pass.at <= PASS_WINDOW && pass.team === p.team && pass.key !== keyOf(p)) {
      this.team[p.team].passesDone++
      const from = this.lines.get(pass.key)
      if (from) from.passesDone++
      this.lastAssist[p.team] = { from: pass.key, to: keyOf(p), at: time }
    }
    if (pass && pass.team !== p.team) this.lastAssist[pass.team] = null
    this.pass = null
    // The other team has it: whatever shot there was came to nothing.
    if (this.shot && this.shot.team !== p.team) this.shot = null
  }

  onSteal(p: Player): void {
    this.team[p.team].steals++
    this.line(p).steals++
    this.lastAssist[p.team === 0 ? 1 : 0] = null
  }

  /** A keeper stopped the ball: the shot was on target. */
  onSave(keeper: Player, time: number): void {
    const shot = this.shot
    if (shot && shot.team !== keeper.team && time - shot.at < 3) {
      this.team[shot.team].onTarget++
      const by = this.lines.get(shot.key)
      if (by) by.onTarget++
      this.team[keeper.team].saves++
      this.line(keeper).saves++
    }
    this.shot = null
  }

  onCorner(team: TeamId): void {
    this.team[team].corners++
  }

  /** A goal for `team`, scored by `scorer` (null: not known, e.g. an own goal). */
  onGoal(team: TeamId, scorer: Player | null, time: number): void {
    const shot = this.shot
    if (shot && shot.team === team) {
      this.team[team].onTarget++
      const by = this.lines.get(shot.key)
      if (by) by.onTarget++
    }
    if (scorer && scorer.team === team) {
      const l = this.line(scorer)
      l.goals++
      const a = this.lastAssist[team]
      if (a && a.to === keyOf(scorer) && time - a.at <= ASSIST_WINDOW) {
        const from = this.lines.get(a.from)
        if (from) from.assists++
      }
    }
    this.shot = null
    this.pass = null
    this.lastAssist = [null, null]
  }

  /** Time on the ball for the team that has it (null: loose ball, nobody's time). */
  tick(dt: number, team: TeamId | null): void {
    if (team !== null) this.team[team].possession += dt
  }

  /** One player's numbers in the match under way (null: they did nothing that counts yet). */
  lineOf(team: TeamId, name: string): PlayerLine | null {
    return this.lines.get(`${team}:${name}`) ?? null
  }

  /** Saves per player of `team` (keepers who stopped a shot), for the sticker album. */
  savesOf(team: TeamId): { name: string; saves: number }[] {
    return [...this.lines.values()].filter((l) => l.team === team && l.saves > 0).map((l) => ({ name: l.name, saves: l.saves }))
  }

  /** Goals per player of `team` (players who scored), e.g. for the sticker album. */
  goalsOf(team: TeamId): { name: string; goals: number }[] {
    return [...this.lines.values()].filter((l) => l.team === team && l.goals > 0).map((l) => ({ name: l.name, goals: l.goals }))
  }

  summary(score: readonly [number, number]): StatsSummary {
    const lines = [...this.lines.values()]
    const scorers: [string[], string[]] = [[], []]
    for (const l of lines) {
      if (l.goals > 0) scorers[l.team].push(l.goals > 1 ? `${l.name} ${l.goals}` : l.name)
    }
    return { team: [{ ...this.team[0] }, { ...this.team[1] }], mom: playerOfTheMatch(lines, score), scorers }
  }
}

function keyOf(p: Player): string {
  return `${p.team}:${p.name}`
}

/** How much a player's match counts towards "player of the match". */
export function rating(l: PlayerLine, score: readonly [number, number]): number {
  const won = score[l.team] > score[l.team === 0 ? 1 : 0]
  return l.goals * 3 + l.assists * 2 + l.onTarget * 0.5 + l.steals * 0.6 + l.passesDone * 0.2 + l.saves * 1.1 + (won ? 0.8 : 0)
}

function playerOfTheMatch(lines: PlayerLine[], score: readonly [number, number]): StatsSummary['mom'] {
  let best: PlayerLine | null = null
  let bestR = 0.5
  for (const l of lines) {
    const r = rating(l, score)
    if (r > bestR) {
      best = l
      bestR = r
    }
  }
  if (!best) return null
  const parts: string[] = []
  const count = (n: number, one: string, more: string) => {
    if (n > 0) parts.push(t(n === 1 ? one : more, { n }))
  }
  count(best.goals, '{n} goal', '{n} goals')
  count(best.assists, '{n} assist', '{n} assists')
  count(best.saves, '{n} redding', '{n} reddingen')
  count(best.steals, '{n} balwinst', '{n} keer balwinst')
  if (parts.length < 2) count(best.passesDone, '{n} geslaagde pass', '{n} geslaagde passes')
  return { name: best.name, number: best.number, team: best.team, why: parts.slice(0, 3).join(' · ') }
}

/** Possession as whole percentages for the two teams (50/50 before anyone had the ball). */
export function possessionPct(team: readonly [TeamStats, TeamStats]): [number, number] {
  const total = team[0].possession + team[1].possession
  if (total <= 0) return [50, 50]
  const home = Math.round((team[0].possession / total) * 100)
  return [home, 100 - home]
}

/** "Mijn speler": a mark out of 10 for the user's player, with what went well and one tip. */
export interface PlayerReport {
  name: string
  number: number
  /** Out of 10, in halves. */
  grade: number
  /** What the player did, e.g. "2 goals", "7 van 9 passes aangekomen". */
  notes: string[]
  /** One thing to try next time. */
  advice: string
}

const ATTACKERS: readonly Role[] = ['LM', 'RM', 'LW', 'ST', 'RW']
const DEFENDERS: readonly Role[] = ['LB', 'LCB', 'RCB', 'RB', 'CM']

export function playerReport(line: PlayerLine | null, who: { name: string; number: number; team: TeamId; role: Role }, score: readonly [number, number]): PlayerReport {
  const l: PlayerLine = line ?? { name: who.name, number: who.number, team: who.team, keeper: who.role === 'GK', goals: 0, assists: 0, shots: 0, onTarget: 0, passes: 0, passesDone: 0, steals: 0, saves: 0 }
  const mine = score[who.team]
  const theirs = score[who.team === 0 ? 1 : 0]
  const keeper = who.role === 'GK'
  let g = 6 + l.goals + l.assists * 0.7 + l.onTarget * 0.2 + l.steals * 0.3 + l.passesDone * 0.06 - Math.max(0, l.passes - l.passesDone) * 0.12 + l.saves * 0.35
  g += mine > theirs ? 0.5 : mine < theirs ? -0.4 : 0
  if (keeper) g -= theirs * 0.3
  const grade = Math.round(Math.min(10, Math.max(3, g)) * 2) / 2
  const notes: string[] = []
  const count = (n: number, one: string, more: string) => {
    if (n > 0) notes.push(t(n === 1 ? one : more, { n }))
  }
  count(l.goals, '{n} goal', '{n} goals')
  count(l.assists, '{n} assist', '{n} assists')
  if (keeper) count(l.saves, '{n} redding', '{n} reddingen')
  if (l.passes > 0) notes.push(t('{n} van {m} passes aangekomen', { n: l.passesDone, m: l.passes }))
  if (l.shots > 0) notes.push(t('{shots}, {n} op doel', { shots: t(l.shots === 1 ? '{n} schot' : '{n} schoten', { n: l.shots }), n: l.onTarget }))
  count(l.steals, '{n} keer de bal afgepakt', '{n} keer de bal afgepakt')
  if (!notes.length) notes.push(t('weinig aan de bal'))
  let advice: string
  if (keeper && theirs >= 3) advice = t('Blijf tussen de bal en het midden van je doel, en kom pas uit als de bal dichtbij is.')
  else if (l.passes >= 4 && l.passesDone / l.passes < 0.6) advice = t('Kijk eerst op voor je passt: veel passes kwamen niet aan. De gouden ring toont wie vrij staat.')
  else if (l.passes + l.shots === 0 && !keeper) advice = t('Vraag de bal: tik op pass als een ploegmaat de bal heeft, en loop je vrij.')
  else if (ATTACKERS.includes(who.role) && l.shots === 0) advice = t('Kom je in de cirkel? Durf te schieten: hou de knop in en laat los.')
  else if (DEFENDERS.includes(who.role) && l.steals === 0) advice = t('Ga vaker naar de bal toe en tackel als een tegenstander dichtbij is.')
  else if (grade >= 8) advice = t('Topwedstrijd! Hou dat vast.')
  else advice = t('Goed bezig. Volgende keer nog een assist?')
  return { name: who.name, number: who.number, grade, notes, advice }
}
