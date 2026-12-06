import { MODE, onModeSet, PITCH } from './pitch'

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
 * 6 against 6 without hitting, and a deliberate foul in the circle is a penalty stroke.
 */
export type CategoryId = 'u10' | 'u12' | 'senior'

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
}

export interface Category {
  id: CategoryId
  /** Short label: "U10". */
  label: string
  /** Gantoise's squad for this category (shirt numbers follow this order). U10: 11, U12: 10, Senioren: 16. */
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
}

export const CATEGORIES: Record<CategoryId, Category> = {
  u10: {
    id: 'u10',
    label: 'U10',
    // The U10-B4 of Gantoise, for whom the game was made.
    squad: ['Jeroom', 'Cas', 'Victor', 'Walt', 'Gustave', 'Kasper', 'Raphaël', 'Leo', 'Aster', 'Alexandre', 'Julian'],
    outdoor: U10_OUTDOOR,
    indoor: U10_INDOOR,
  },
  u12: {
    id: 'u12',
    label: 'U12',
    squad: ['Lucas', 'Noah', 'Arthur', 'Louis', 'Jules', 'Mats', 'Finn', 'Lars', 'Vic', 'Emiel'],
    outdoor: { ...U10_OUTDOOR, cornerDefenders: 4 },
    indoor: { ...U10_INDOOR, cornerDefenders: 4 },
  },
  senior: {
    id: 'senior',
    label: 'Senioren',
    // A senior squad of 16: 11 start outdoors, five begin on the bench.
    squad: ['Jan', 'Pieter', 'Thomas', 'Maarten', 'Joris', 'Wouter', 'Stijn', 'Koen', 'Dries', 'Niels', 'Ruben', 'Simon', 'Jonas', 'Hannes', 'Dieter', 'Quinten'],
    outdoor: {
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
    },
    indoor: {
      ...U10_INDOOR,
      // A deliberate foul that stops a goal is a penalty stroke, indoors too.
      penaltyStroke: true,
      keeperBeyondCircle: 10,
      highOnlyAtGoal: false,
    },
  },
}

export const CATEGORY_ORDER: CategoryId[] = ['u10', 'u12', 'senior']

/** The category being played; shared by the whole game, like the field/hall choice in pitch.ts. */
const CURRENT = { category: CATEGORIES.u10 }

/** Copy this category's player count and periods onto the pitch (the field size stays put). */
function applyToPitch(): void {
  const r = rules()
  PITCH.onField = r.onField
  PITCH.periods = r.periods
  PITCH.periodSeconds = r.periodSeconds
}

export function setCategory(id: CategoryId): void {
  CURRENT.category = CATEGORIES[id] ?? CATEGORIES.u10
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
