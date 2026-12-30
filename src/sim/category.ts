import { MODE, onModeSet, PITCH } from './pitch'
import { DAMES_1, HEREN_1, type SquadMember } from './gantoise'
import { t } from '../i18n/i18n'

/**
 * Age categories. U10 and U12 follow the KBHB / ARBH youth rules. Senioren follow the FIH rules
 * of hockey (outdoor and indoor), which Belgian adult hockey uses. Each category sets the rules
 * that differ, separately for the field and the hall. The size of the field and hall stays in
 * pitch.ts; the number of players and the length of a period are copied onto the pitch when the
 * category or the surface changes.
 *
 * Youth sources: KBHB spelregels 8×8 U10–U12 (2019) and the ARBH U10–U12 indoor sheet. Between
 * U10 and U12 they differ only at a penalty corner: 3 defenders + keeper (U10), 4 + keeper (U11/U12).
 * The match clock is shortened the same way for every category (about 12 minutes of play).
 *
 * Senioren (FIH): 11 against 11 outdoors in 4 quarters; a penalty corner has 4 defenders + keeper
 * and the other defenders wait beyond the centre line; a raised ball is allowed unless it is
 * dangerous at an opponent; the keeper is not limited to 5 m outside the circle. Indoors it stays
 * 6 against 6 without hitting, the ball may only be raised for a shot at goal (every age), and a
 * deliberate foul in the circle is a penalty stroke.
 *
 * Every age has a boys' (men's) and a girls' (women's) category with the same rules. The seniors
 * are the real first teams of Gantoise, Heren 1 and Dames 1 (see gantoise.ts).
 */
export type CategoryId = 'u10' | 'u12' | 'senior' | 'u10g' | 'u12g' | 'women'
export type AgeId = 'u10' | 'u12' | 'senior'

/** The rules of one category on one surface (field or hall). */
export interface VenueRules {
  /** Defenders (besides the keeper) behind the back-line at a penalty corner. */
  cornerDefenders: number
  /** Hitting allowed; when false (hall) a full charge is a hard push, the stick stays low. */
  hitting: boolean
  /** A deliberate foul in the circle that stops a probable goal gives a penalty stroke (else a penalty corner). */
  penaltyStroke: boolean
  /**
   * Where an attacking free hit must first roll `PITCH.freeDist` (or be touched by another player)
   * before it may go into the circle: within the attacking 23 m zone, or on the whole attacking half.
   */
  circleRestriction: 'zone23' | 'half'
  /** At a free hit, team-mates (not only the opponents) keep the distance, except the taker. */
  everyoneAwayInAttackingHalf: boolean
  /** Where those team-mates must keep the distance: the whole attacking half, or only the 23 m zone. */
  teammatesAway: 'half' | 'zone23'
  /** How far the keeper may come out beyond the circle, in metres (all around it). */
  keeperBeyondCircle: number
  /** Players per team on the pitch, including the keeper. */
  onField: number
  /** Periods in a match, and how long each one lasts in game seconds. */
  periods: number
  periodSeconds: number
  /** Youth: a raised ball is only allowed as a shot at goal. Senioren: only when it endangers an opponent. */
  highOnlyAtGoal: boolean
  /** Where the defenders who are not on the goal line wait at a penalty corner. */
  cornerRest: 'circle' | 'halfway'
  /**
   * Where the defenders behind the back line stand at a penalty corner: in the goal beside the
   * keeper (KBHB youth outdoor: "3 verdedigers + keeper in de goal"), anywhere behind the back
   * line as teams line up with runners outside the posts (FIH outdoor 13.3g), or beside the goal
   * on the side away from the injector (FIH indoor 13.3f).
   */
  cornerLine: 'goal' | 'runners' | 'farside'
}

export interface Category {
  id: CategoryId
  /** Short label: "U10 jongens", "Dames". */
  label: string
  age: AgeId
  /** Girls or women: skirts, and the opponents are girls too. */
  girls: boolean
  /** Gantoise's squad for this category: U10 11, U12 10, the first teams 21. */
  members: SquadMember[]
  /** The squad's names, in the order of `members`. */
  squad: string[]
  outdoor: VenueRules
  indoor: VenueRules
}

const U10_OUTDOOR: VenueRules = {
  cornerDefenders: 3,
  hitting: true,
  penaltyStroke: true,
  circleRestriction: 'zone23',
  everyoneAwayInAttackingHalf: true,
  teammatesAway: 'half',
  keeperBeyondCircle: 5,
  onField: 8,
  periods: 2,
  periodSeconds: 240,
  highOnlyAtGoal: true,
  cornerRest: 'circle',
  cornerLine: 'goal',
}

const U10_INDOOR: VenueRules = {
  cornerDefenders: 3,
  // Indoor: no hitting, only pushing.
  hitting: false,
  // U10 indoor: no penalty stroke, a penalty corner instead.
  penaltyStroke: false,
  circleRestriction: 'half',
  everyoneAwayInAttackingHalf: false,
  teammatesAway: 'half',
  keeperBeyondCircle: 3,
  onField: 6,
  periods: 4,
  periodSeconds: 120,
  highOnlyAtGoal: true,
  cornerRest: 'circle',
  cornerLine: 'farside',
}

/** A youth squad: shirt numbers follow the order of the names. */
const youth = (names: string[]): SquadMember[] => names.map((name, i) => ({ name, number: i + 1 }))

const U12_OUTDOOR: VenueRules = { ...U10_OUTDOOR, cornerDefenders: 4 }
const U12_INDOOR: VenueRules = { ...U10_INDOOR, cornerDefenders: 4 }

const SENIOR_OUTDOOR: VenueRules = {
  ...U10_OUTDOOR,
  cornerDefenders: 4,
  teammatesAway: 'zone23',
  // FIH does not keep the keeper inside the 5 m line. Kicking stays a circle privilege; the
  // game only limits where the keeper may run, out to just past the 23 m line.
  keeperBeyondCircle: 12,
  onField: 11,
  periods: 4,
  periodSeconds: 120,
  highOnlyAtGoal: false,
  cornerRest: 'halfway',
  cornerLine: 'runners',
}

const SENIOR_INDOOR: VenueRules = {
  ...U10_INDOOR,
  // A deliberate foul that stops a goal is a penalty stroke, indoors too.
  penaltyStroke: true,
  keeperBeyondCircle: 10,
  // FIH indoor 9.9: the ball may only be raised for a shot at goal (as for the youth).
  highOnlyAtGoal: true,
}

function make(id: CategoryId, label: string, age: AgeId, girls: boolean, members: SquadMember[], outdoor: VenueRules, indoor: VenueRules): Category {
  return { id, label, age, girls, members, squad: members.map((m) => m.name), outdoor, indoor }
}

export const CATEGORIES: Record<CategoryId, Category> = {
  // The U10-B4 of Gantoise, for whom the game was made.
  u10: make('u10', t('U10 jongens'), 'u10', false, youth(['Jeroom', 'Cas', 'Victor', 'Walt', 'Gustave', 'Kasper', 'Raphaël', 'Leo', 'Aster', 'Alexandre', 'Julian']), U10_OUTDOOR, U10_INDOOR),
  u10g: make('u10g', t('U10 meisjes'), 'u10', true, youth(['Lotte', 'Fien', 'Noor', 'Lina', 'Marie', 'Elena', 'Juliette', 'Olivia', 'Mila', 'Nore', 'Ines']), U10_OUTDOOR, U10_INDOOR),
  u12: make('u12', t('U12 jongens'), 'u12', false, youth(['Lucas', 'Noah', 'Arthur', 'Louis', 'Jules', 'Mats', 'Finn', 'Lars', 'Vic', 'Emiel']), U12_OUTDOOR, U12_INDOOR),
  u12g: make('u12g', t('U12 meisjes'), 'u12', true, youth(['Hanne', 'Febe', 'Ella', 'Lisa', 'Amber', 'Zoë', 'Lien', 'Sara', 'Camille', 'Margaux']), U12_OUTDOOR, U12_INDOOR),
  // The real first teams: 21 players each, 16 of them on the match sheet (11 start, 5 on the bench).
  senior: make('senior', t('Heren'), 'senior', false, HEREN_1, SENIOR_OUTDOOR, SENIOR_INDOOR),
  women: make('women', t('Dames'), 'senior', true, DAMES_1, SENIOR_OUTDOOR, SENIOR_INDOOR),
}

export const CATEGORY_ORDER: CategoryId[] = ['u10', 'u10g', 'u12', 'u12g', 'senior', 'women']

/** The ages, youngest first (each has a boys' and a girls' category). */
export const AGE_ORDER: AgeId[] = ['u10', 'u12', 'senior']

/** The category of this age for boys (men) or girls (women). */
export function categoryOf(age: AgeId, girls: boolean): CategoryId {
  const id = CATEGORY_ORDER.find((c) => CATEGORIES[c].age === age && CATEGORIES[c].girls === girls)
  return id ?? 'senior'
}

/** The category being played; shared by the whole game, like the field/hall choice in pitch.ts. */
const CURRENT = { category: CATEGORIES.senior }

/** Copy this category's player count and periods onto the pitch (the field size stays put). */
function applyToPitch(): void {
  const r = rules()
  PITCH.onField = r.onField
  PITCH.periods = r.periods
  PITCH.periodSeconds = r.periodSeconds
}

export function setCategory(id: CategoryId): void {
  CURRENT.category = CATEGORIES[id] ?? CATEGORIES.senior
  applyToPitch()
}

onModeSet(applyToPitch)

export function category(): Category {
  return CURRENT.category
}

/** The rules in force: the current category, on the field or in the hall. */
export function rules(): VenueRules {
  return MODE.indoor ? CURRENT.category.indoor : CURRENT.category.outdoor
}

/** How far from the goal mouth the keeper may go: the circle plus the margin the rules allow. */
export function keeperReach(): number {
  return PITCH.circleR + rules().keeperBeyondCircle
}

/** A Gantoise player's first name and surname (the first teams); anyone else as they are called. */
export function fullName(name: string, team: 0 | 1): string {
  return (team === 0 && CURRENT.category.members.find((m) => m.name === name)?.full) || name
}
