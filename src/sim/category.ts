import { MODE, PITCH } from './pitch'

/**
 * Age categories (KBHB / ARBH). Each one sets the rules that differ by age, separately for the
 * field and the hall; the size of the field and hall comes from pitch.ts.
 *
 * Sources: KBHB spelregels 8×8 U10–U12 (2019) and the ARBH U10–U12 indoor sheet. Between U10 and
 * U12 they differ only at a penalty corner: 3 defenders + keeper (U10), 4 + keeper (U11/U12).
 */
export type CategoryId = 'u10' | 'u12'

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
  /** At a free hit in the opponents' half everyone (team-mates too) keeps the distance, except the taker. */
  everyoneAwayInAttackingHalf: boolean
  /** How far the keeper may come out beyond the circle, in metres (all around it). */
  keeperBeyondCircle: number
}

export interface Category {
  id: CategoryId
  /** Short label: "U10". */
  label: string
  /** Gantoise's squad of 10 for this age (shirt numbers follow this order). */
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
  keeperBeyondCircle: 5,
}

const U10_INDOOR: VenueRules = {
  cornerDefenders: 3,
  // Indoor: no hitting, only pushing.
  hitting: false,
  // U10 indoor: no penalty stroke, a penalty corner instead.
  penaltyStroke: false,
  circleRestriction: 'half',
  everyoneAwayInAttackingHalf: false,
  keeperBeyondCircle: 3,
}

export const CATEGORIES: Record<CategoryId, Category> = {
  u10: {
    id: 'u10',
    label: 'U10',
    // The U10-B4 of Gantoise, for whom the game was made.
    squad: ['Jeroom', 'Cas', 'Victor', 'Walt', 'Gustave', 'Kasper', 'Raphaël', 'Leo', 'Aster', 'Alexandre'],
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
}

export const CATEGORY_ORDER: CategoryId[] = ['u10', 'u12']

/** The category being played; shared by the whole game, like the field/hall choice in pitch.ts. */
const CURRENT = { category: CATEGORIES.u10 }

export function setCategory(id: CategoryId): void {
  CURRENT.category = CATEGORIES[id] ?? CATEGORIES.u10
}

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
