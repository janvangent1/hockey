import { AGE_ORDER, CATEGORIES, CATEGORY_ORDER, type CategoryId } from '../sim/category'
import type { DifficultyId } from '../sim/difficulty'
import type { DrillId } from '../sim/drills'
import type { Match } from '../sim/match'
import type { OpponentId } from '../sim/teams'
import type { RestartKind, TeamId } from '../sim/types'
import type { WeatherId } from '../sim/weather'

/**
 * The sticker album: a page per category (U10, U12 and the first teams, boys and girls) with a
 * sticker for every player of that squad, earned when they score, and pages with stickers for things done in matches,
 * trainings, the tournament, online and on the racket courts, at any age.
 * Everything is kept on this device (localStorage), nothing goes to the server.
 */

/** A squad page (one per age category) or one of the pages with things to do. */
export type StickerGroup = CategoryId | 'match' | 'training' | 'more'

export interface Sticker {
  id: string
  group: StickerGroup
  /** Shown on the sticker. */
  title: string
  /** How to earn it (shown while it is missing). */
  hint: string
  /** A symbol on the sticker; for squad stickers the shirt number. */
  icon: string
  /** Heren 1 and Dames 1: the player's face (path under public/, from the league's team photos). */
  photo?: string
  /** Squad stickers: what is still missing, in short (under a sticker not earned yet). */
  todo?: string
}

/**
 * A keeper never scores: their sticker comes with this many saves in one match. In the youth
 * anyone can be in goal (the keeper changes every match), so there a squad sticker comes with a
 * goal or with these saves; the first teams have their own keepers.
 */
export const KEEPER_SAVES = 5

export const GROUP_LABEL: Record<StickerGroup, string> = {
  u10: `Ploeg ${CATEGORIES.u10.label}`,
  u10g: `Ploeg ${CATEGORIES.u10g.label}`,
  u12: `Ploeg ${CATEGORIES.u12.label}`,
  u12g: `Ploeg ${CATEGORIES.u12g.label}`,
  senior: 'Heren 1',
  women: 'Dames 1',
  match: 'Wedstrijden',
  training: 'Training',
  more: 'Toernooi & meer',
}

/** Is this a player's sticker (on a squad page)? */
export function isSquad(s: Sticker): boolean {
  return (CATEGORY_ORDER as readonly string[]).includes(s.group)
}

const squadId = (cat: CategoryId, name: string): string => `p:${cat}:${name}`

/** "Heren 1", "de U10 meisjes". */
const teamOf = (cat: CategoryId): string => (cat === 'senior' ? 'Heren 1' : cat === 'women' ? 'Dames 1' : `de ${CATEGORIES[cat].label}`)

const feat = (group: StickerGroup, id: string, icon: string, title: string, hint: string): Sticker => ({ id, group, icon, title, hint })

export const STICKERS: readonly Sticker[] = [
  ...CATEGORY_ORDER.flatMap((cat) =>
    CATEGORIES[cat].members.map(
      (m): Sticker => ({
        id: squadId(cat, m.name),
        group: cat,
        icon: String(m.number),
        title: m.name,
        hint:
          m.line === 'GK'
            ? `Hou met ${m.full ?? m.name} in doel ${KEEPER_SAVES} ballen tegen in één wedstrijd met ${teamOf(cat)}.`
            : m.line
              ? `Scoor met ${m.full ?? m.name} in een wedstrijd met ${teamOf(cat)}.`
              : `Scoor met ${m.name} in een wedstrijd met ${teamOf(cat)}, of hou als keeper ${KEEPER_SAVES} ballen tegen.`,
        todo: m.line === 'GK' ? `nog geen ${KEEPER_SAVES} reddingen` : 'nog geen goal',
        ...(CATEGORIES[cat].age === 'senior' ? { photo: `players/${cat}/${m.number}.jpg` } : {}),
      }),
    ),
  ),
  feat('match', 'first-goal', '🏑', 'Eerste goal', 'Scoor een goal voor Gantoise.'),
  feat('match', 'win-easy', '⭐', 'Gewonnen', 'Win een wedstrijd op makkelijk.'),
  feat('match', 'win-normal', '⭐', 'Sterk gespeeld', 'Win een wedstrijd op normaal.'),
  feat('match', 'win-hard', '🌟', 'Topper', 'Win een wedstrijd op moeilijk.'),
  feat('match', 'clean-sheet', '🧤', 'De nul', 'Win zonder een goal te krijgen.'),
  feat('match', 'hattrick', '🎩', 'Hattrick', 'Eén speler scoort 3 keer in dezelfde wedstrijd.'),
  feat('match', 'big-win', '💪', 'Ruime zege', 'Win met 5 goals verschil.'),
  feat('match', 'comeback', '🔄', 'Ommekeer', 'Win een wedstrijd waarin je achterstond.'),
  feat('match', 'corner-goal', '🚩', 'Strafcorner raak', 'Scoor uit een strafcorner.'),
  feat('match', 'stroke-goal', '🎯', 'Strafbal benut', 'Scoor een strafbal.'),
  feat('match', 'shootout-win', '🥅', 'Shoot-out', 'Win een wedstrijd na een shoot-out.'),
  feat('match', 'hall-win', '🏠', 'Zaalkampioen', 'Win een wedstrijd in de zaal.'),
  feat('match', 'rain-win', '🌧️', 'Regenspeler', 'Win een wedstrijd op het veld in de regen.'),
  feat('match', 'night-win', '🌙', 'Onder de lampen', 'Win een wedstrijd op het veld ’s avonds.'),
  feat('match', 'all-opponents', '🦁', 'Iedereen verslagen', 'Versla elk van de vier tegenstanders.'),
  feat('match', 'all-ages', '🎂', 'Elke leeftijd', 'Win een wedstrijd met de U10, de U12 én de senioren.'),
  feat('training', 'gates-lap', '⏱️', 'Poortjes', 'Dribbel een ronde door de poortjes met tijd.'),
  feat('training', 'gates-clean', '✨', 'Foutloos', 'Een ronde poortjes zonder één poortje te missen.'),
  feat('training', 'corner-5', '🚩', 'Cornerspecialist', 'Scoor 5 van de 10 strafcorners in de training.'),
  feat('training', 'passing-15', '🎯', 'Passeur', 'Geef 15 passes in de pass-training.'),
  feat('training', 'keeper-5', '🧱', 'De muur', 'Hou 5 van de 10 ballen tegen in de keeper-training.'),
  feat('training', 'shootout-training', '🥅', 'Koelbloedig', 'Win de shoot-out-training.'),
  feat('more', 'learned', '🎓', 'Klaar om te spelen', 'Doe „Leer spelen” helemaal, tot het einde van de wedstrijd.'),
  feat('more', 'cup', '🏆', 'Toernooiwinnaar', 'Win het toernooi.'),
  feat('more', 'online', '🌐', 'Online', 'Speel een wedstrijd online met anderen.'),
  feat('more', 'tennis-win', '🎾', 'Tennis', 'Win een tennismatch.'),
  feat('more', 'padel-win', '🏓', 'Padel', 'Win een padelmatch.'),
]

const BY_ID = new Map(STICKERS.map((s) => [s.id, s]))

export function sticker(id: string): Sticker | undefined {
  return BY_ID.get(id)
}

/** What a finished match against the computer says, for the album. */
export interface MatchFacts {
  /** Goals of the user's team first. */
  score: readonly [number, number]
  /** The shoot-out after a draw (user's team first), or null. */
  shootout: readonly [number, number] | null
  difficulty: DifficultyId
  indoor: boolean
  weather: WeatherId
  opponent: OpponentId
  /** Goals per scorer of the user's team. */
  scorers: readonly { name: string; goals: number }[]
  /** Saves per keeper of the user's team (missing: none). */
  savers?: readonly { name: string; saves: number }[]
  /** Goals of the user's team that came from a penalty corner or stroke. */
  setPieceGoals: readonly RestartKind[]
  /** The user's team was behind at some point. */
  trailed: boolean
  /** The age category played (its squad page gets the scorers' stickers). */
  category: CategoryId
}

export const ALL_OPPONENTS: readonly OpponentId[] = ['leeuwen', 'draken', 'panters', 'zeemeeuwen']

/**
 * The stickers a finished match earns. `beaten`: the opponents beaten before; `ages`: the age
 * categories won with before (this match counts too when won).
 */
export function stickersForMatch(f: MatchFacts, beaten: readonly OpponentId[], ages: readonly CategoryId[] = []): string[] {
  const out = stickersForGoals(f)
  const [mine, theirs] = f.score
  const won = mine > theirs || (mine === theirs && !!f.shootout && f.shootout[0] > f.shootout[1])
  if (won) {
    out.push(`win-${f.difficulty}`)
    if (theirs === 0 && mine > 0) out.push('clean-sheet')
    if (mine - theirs >= 5) out.push('big-win')
    if (f.trailed) out.push('comeback')
    if (f.shootout && mine === theirs) out.push('shootout-win')
    if (f.indoor) out.push('hall-win')
    else {
      if (f.weather === 'rain' || f.weather === 'nightrain') out.push('rain-win')
      if (f.weather === 'night' || f.weather === 'nightrain') out.push('night-win')
    }
    if (ALL_OPPONENTS.every((o) => o === f.opponent || beaten.includes(o))) out.push('all-opponents')
    // Every age, with the boys or the girls.
    const played = [f.category, ...ages].map((c) => CATEGORIES[c]?.age)
    if (AGE_ORDER.every((age) => played.includes(age))) out.push('all-ages')
  }
  return out
}

/**
 * The stickers the goals so far earn: they don't wait for the final whistle, so they are given
 * the moment the goal is scored (and shown again on the full-time screen).
 */
export function stickersForGoals(f: Pick<MatchFacts, 'score' | 'category' | 'scorers' | 'setPieceGoals' | 'savers'>): string[] {
  const out: string[] = []
  if (f.score[0] > 0) out.push('first-goal')
  const squad = CATEGORIES[f.category].squad
  for (const s of f.scorers) if (s.goals > 0 && squad.includes(s.name)) out.push(squadId(f.category, s.name))
  // The keeper's sticker: enough saves in this match.
  for (const s of f.savers ?? []) if (s.saves >= KEEPER_SAVES && squad.includes(s.name)) out.push(squadId(f.category, s.name))
  if (f.scorers.some((s) => s.goals >= 3)) out.push('hattrick')
  if (f.setPieceGoals.includes('corner')) out.push('corner-goal')
  if (f.setPieceGoals.includes('stroke')) out.push('stroke-goal')
  return out
}

/** The stickers a finished training earns. `clean`: gates only, no gate missed. `won`: shoot-out only. */
export function stickersForTraining(drill: DrillId, score: number, extra: { clean?: boolean; won?: boolean } = {}): string[] {
  switch (drill) {
    case 'gates':
      return extra.clean ? ['gates-lap', 'gates-clean'] : ['gates-lap']
    case 'corner':
      return score >= 5 ? ['corner-5'] : []
    case 'passing':
      return score >= 15 ? ['passing-15'] : []
    case 'keeper':
      return score >= 5 ? ['keeper-5'] : []
    case 'shootout':
      return extra.won ? ['shootout-training'] : []
  }
}

/** Where the album keeps its pages (localStorage, or a stand-in for tests). */
export interface AlbumStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const KEY = 'fieldhockey.album'

interface AlbumData {
  /** Sticker id → the day it was earned (YYYY-MM-DD). */
  got: Record<string, string>
  /** Opponents beaten at least once. */
  beaten: OpponentId[]
  /** Age categories with at least one win. */
  ages: CategoryId[]
}

function browserStore(): AlbumStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export class Album {
  private data: AlbumData = { got: {}, beaten: [], ages: [] }

  constructor(private readonly store: AlbumStore | null = browserStore()) {
    try {
      const raw = JSON.parse(store?.getItem(KEY) ?? 'null') as Partial<AlbumData> | null
      if (raw && typeof raw === 'object') {
        for (const [stored, day] of Object.entries(raw.got ?? {})) {
          // The first album only had the U10 squad, as "p:<name>".
          const id = /^p:[^:]+$/.test(stored) ? `p:u10:${stored.slice(2)}` : stored
          if (BY_ID.has(id) && typeof day === 'string') this.data.got[id] = day
        }
        this.data.beaten = (raw.beaten ?? []).filter((o): o is OpponentId => ALL_OPPONENTS.includes(o))
        this.data.ages = (raw.ages ?? []).filter((c): c is CategoryId => CATEGORY_ORDER.includes(c))
      }
    } catch {
      // A broken album starts empty.
    }
  }

  has(id: string): boolean {
    return id in this.data.got
  }

  /** The day a sticker was earned, or null. */
  earnedOn(id: string): string | null {
    return this.data.got[id] ?? null
  }

  get count(): number {
    return Object.keys(this.data.got).length
  }

  /** Stick these in; returns the ones that are new. */
  award(ids: readonly string[]): string[] {
    const day = new Date().toISOString().slice(0, 10)
    const fresh = [...new Set(ids)].filter((id) => BY_ID.has(id) && !this.has(id))
    for (const id of fresh) this.data.got[id] = day
    if (fresh.length) this.save()
    return fresh
  }

  /** A finished match against the computer: the stickers it earns, and the opponent beaten. Returns the new stickers. */
  recordMatch(f: MatchFacts): string[] {
    const won = f.score[0] > f.score[1] || (!!f.shootout && f.score[0] === f.score[1] && f.shootout[0] > f.shootout[1])
    const ids = stickersForMatch(f, this.data.beaten, this.data.ages)
    if (won && (!this.data.beaten.includes(f.opponent) || !this.data.ages.includes(f.category))) {
      if (!this.data.beaten.includes(f.opponent)) this.data.beaten.push(f.opponent)
      if (!this.data.ages.includes(f.category)) this.data.ages.push(f.category)
      this.save()
    }
    return this.award(ids)
  }

  private save(): void {
    try {
      this.store?.setItem(KEY, JSON.stringify(this.data))
    } catch {
      // Private mode or a full store: the album only lasts this visit.
    }
  }
}

/**
 * Follows a match frame by frame for what the score alone does not tell: goals from a penalty
 * corner or stroke, and whether the user's team was behind.
 */
export class MatchWatch {
  setPieceGoals: RestartKind[] = []
  trailed = false
  private lastRestart: { kind: RestartKind; team: TeamId; at: number } | null = null
  private lastPhase = ''

  reset(): void {
    this.setPieceGoals = []
    this.trailed = false
    this.lastRestart = null
  }

  frame(m: Match): void {
    // "Play again" from full time starts a new match inside the simulation.
    if (this.lastPhase === 'full' && m.phase !== 'full') this.reset()
    this.lastPhase = m.phase
    const me = m.userTeam
    const kind = m.restartKind()
    if (kind && m.restart) this.lastRestart = { kind, team: m.restart.team, at: m.time }
    for (const e of m.events) {
      if (e.kind !== 'whistle' || e.signal !== 'goal') continue
      const r = this.lastRestart
      if (e.team === me && r && r.team === me && (r.kind === 'corner' || r.kind === 'stroke') && m.time - r.at < 20) this.setPieceGoals.push(r.kind)
      this.lastRestart = null
    }
    if (m.score[me] < m.score[me === 0 ? 1 : 0]) this.trailed = true
  }
}
