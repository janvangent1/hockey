import type { DrillId } from '../sim/drills'
import type { GameMode } from '../sim/pitch'
import type { CategoryId } from '../sim/category'
import { t } from '../i18n/i18n'

/**
 * The online leaderboard of the trainings (served by deploy/serve.py, /api/scores). One board per
 * training, field or hall, and age category: the gates are timed (lower is better), the others count
 * goals, passes or saves. Only a nickname is sent with a score, nothing else.
 */
export interface ScoreEntry {
  name: string
  score: number
}

/** The trainings with a leaderboard (the shoot-out is a match, not a score). */
export const RANKED: DrillId[] = ['gates', 'corner', 'passing', 'keeper']

export function boardKey(drill: DrillId, mode: GameMode, category: CategoryId): string {
  return `${drill}.${mode}.${category}`
}

/** A score as it is shown: "23.4 s", "7/10", "15 passes". */
export function formatScore(drill: DrillId, score: number): string {
  if (drill === 'gates') return `${score.toFixed(1)} s`
  if (drill === 'passing') return t(score === 1 ? '{n} pass' : '{n} passes', { n: score })
  return `${score}/10`
}

/** The top of a board, or null when the server can't be reached (e.g. developing without it). */
export async function fetchBoard(key: string): Promise<ScoreEntry[] | null> {
  try {
    const r = await fetch(`/api/scores?board=${encodeURIComponent(key)}`)
    if (!r.ok) return null
    const data = (await r.json()) as { entries?: ScoreEntry[] }
    return Array.isArray(data.entries) ? data.entries.filter((e) => typeof e.name === 'string' && typeof e.score === 'number') : null
  } catch {
    return null
  }
}

/** Send a score; the server keeps each name's best. */
export async function submitScore(key: string, name: string, score: number): Promise<boolean> {
  try {
    const r = await fetch('/api/scores', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ board: key, name, score }) })
    return r.ok
  } catch {
    return false
  }
}
