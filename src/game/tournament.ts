import { OPPONENT_ORDER, OPPONENTS, type OpponentId } from '../sim/teams'
import type { CategoryId } from '../sim/category'
import type { DifficultyId } from '../sim/difficulty'
import type { GameMode } from '../sim/pitch'

/**
 * A small tournament: Gantoise and three other teams in one group. Everyone plays everyone once
 * (three match days), the top two play the final. The user plays Gantoise's matches; the other
 * match of each day is drawn by chance. A final that ends level goes to a shoot-out.
 * The tournament is kept on this device (localStorage), so it can be finished another day.
 */
export type TeamKey = 'gantoise' | OpponentId

export interface TMatch {
  home: TeamKey
  away: TeamKey
  /** Goals, or null when not played yet. */
  score: [number, number] | null
  /** Shoot-out goals when a final ended level. */
  shootout?: [number, number]
}

export interface TournamentSettings {
  category: CategoryId
  mode: GameMode
  difficulty: DifficultyId
}

export interface Tournament {
  version: 1
  teams: TeamKey[]
  /** Three match days of two matches each. */
  rounds: TMatch[][]
  final: TMatch | null
  stage: 'group' | 'final' | 'done'
  champion: TeamKey | null
  settings: TournamentSettings
}

export interface Standing {
  team: TeamKey
  played: number
  won: number
  drawn: number
  lost: number
  goalsFor: number
  goalsAgainst: number
  points: number
}

export type Rng = () => number

export function teamLabel(team: TeamKey): string {
  return team === 'gantoise' ? 'Gantoise' : OPPONENTS[team].name
}

export function newTournament(settings: TournamentSettings, rng: Rng = Math.random): Tournament {
  const pool = [...OPPONENT_ORDER]
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  const teams: TeamKey[] = ['gantoise', ...pool.slice(0, 3)]
  const [a, b, c, d] = teams
  const m = (home: TeamKey, away: TeamKey): TMatch => ({ home, away, score: null })
  return {
    version: 1,
    teams,
    rounds: [
      [m(a, b), m(c, d)],
      [m(a, c), m(b, d)],
      [m(a, d), m(b, c)],
    ],
    final: null,
    stage: 'group',
    champion: null,
    settings,
  }
}

/** Gantoise's next match (always at home), or null when Gantoise has nothing left to play. */
export function nextMatch(t: Tournament): TMatch | null {
  if (t.stage === 'group') {
    for (const round of t.rounds) {
      const own = round.find((x) => x.home === 'gantoise' && !x.score)
      if (own) return own
    }
    return null
  }
  if (t.stage === 'final' && t.final && !t.final.score && t.final.home === 'gantoise') return t.final
  return null
}

/** Which match day is on (1..3), or 4 for the final. */
export function matchDay(t: Tournament): number {
  const i = t.rounds.findIndex((r) => r.some((x) => !x.score))
  return i < 0 ? 4 : i + 1
}

/** A goal count drawn around `mean` (Poisson). */
function goals(mean: number, rng: Rng): number {
  const l = Math.exp(-mean)
  let k = 0
  let p = 1
  do {
    k++
    p *= rng()
  } while (p > l && k < 12)
  return k - 1
}

/** A match between two computer teams. A final can't end level: a shoot-out decides it. */
export function simulate(x: TMatch, final: boolean, rng: Rng = Math.random): void {
  x.score = [goals(1.6, rng), goals(1.6, rng)]
  if (final && x.score[0] === x.score[1]) {
    const home = 3 + Math.floor(rng() * 3)
    const away = rng() < 0.5 ? home - 1 - Math.floor(rng() * 2) : home + 1
    x.shootout = [home, Math.max(0, away)]
  }
}

/**
 * Gantoise's match is over: put in the score, draw the other match of that day, and move on to the
 * final (or the end) when the group is done.
 */
export function recordResult(t: Tournament, score: [number, number], shootout: [number, number] | null, rng: Rng = Math.random): void {
  const own = nextMatch(t)
  if (!own) return
  own.score = [score[0], score[1]]
  if (shootout) own.shootout = [shootout[0], shootout[1]]
  if (t.stage === 'group') {
    const round = t.rounds.find((r) => r.includes(own))
    for (const x of round ?? []) if (!x.score) simulate(x, false, rng)
    if (t.rounds.every((r) => r.every((x) => x.score))) {
      const [first, second] = standings(t)
      // Gantoise always plays at home, also when second in the group.
      const through = first.team === 'gantoise' || second.team === 'gantoise'
      t.final = through
        ? { home: 'gantoise', away: first.team === 'gantoise' ? second.team : first.team, score: null }
        : { home: first.team, away: second.team, score: null }
      t.stage = 'final'
      // Gantoise did not make it: the final is played without them.
      if (t.final.home !== 'gantoise') finishFinal(t, rng)
    }
    return
  }
  if (t.stage === 'final') finishFinal(t, rng)
}

function finishFinal(t: Tournament, rng: Rng): void {
  const f = t.final
  if (!f) return
  if (!f.score) simulate(f, true, rng)
  t.champion = winnerOf(f)
  t.stage = 'done'
}

/** The winner of a played match (shoot-out included), or null for a draw. */
export function winnerOf(x: TMatch): TeamKey | null {
  if (!x.score) return null
  const [a, b] = x.score
  if (a !== b) return a > b ? x.home : x.away
  if (x.shootout && x.shootout[0] !== x.shootout[1]) return x.shootout[0] > x.shootout[1] ? x.home : x.away
  return null
}

/** The group table: 3 points for a win, 1 for a draw; then goal difference, goals scored. */
export function standings(t: Tournament): Standing[] {
  const rows = new Map<TeamKey, Standing>(t.teams.map((team) => [team, { team, played: 0, won: 0, drawn: 0, lost: 0, goalsFor: 0, goalsAgainst: 0, points: 0 }]))
  for (const round of t.rounds) {
    for (const x of round) {
      if (!x.score) continue
      const h = rows.get(x.home)
      const a = rows.get(x.away)
      if (!h || !a) continue
      const [gh, ga] = x.score
      h.played++
      a.played++
      h.goalsFor += gh
      h.goalsAgainst += ga
      a.goalsFor += ga
      a.goalsAgainst += gh
      if (gh > ga) {
        h.won++
        a.lost++
        h.points += 3
      } else if (gh < ga) {
        a.won++
        h.lost++
        a.points += 3
      } else {
        h.drawn++
        a.drawn++
        h.points++
        a.points++
      }
    }
  }
  return [...rows.values()].sort(
    (x, y) =>
      y.points - x.points ||
      y.goalsFor - y.goalsAgainst - (x.goalsFor - x.goalsAgainst) ||
      y.goalsFor - x.goalsFor ||
      // Level on everything: the order of the draw (Gantoise first).
      t.teams.indexOf(x.team) - t.teams.indexOf(y.team),
  )
}

/** Read a stored tournament; anything that doesn't look right gives null. */
export function parseTournament(text: string | null): Tournament | null {
  if (!text) return null
  try {
    const t = JSON.parse(text) as Tournament
    if (t?.version !== 1 || !Array.isArray(t.teams) || t.teams.length !== 4 || !Array.isArray(t.rounds) || t.rounds.length !== 3) return null
    if (!t.teams.every((k) => k === 'gantoise' || k in OPPONENTS)) return null
    return t
  } catch {
    return null
  }
}
