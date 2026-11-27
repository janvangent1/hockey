/**
 * Difficulty only changes the opponent (Harbour, team 1).
 * 'hard' reproduces the original game exactly; the other two soften the opponent AI.
 */
export type DifficultyId = 'easy' | 'normal' | 'hard'

export interface Difficulty {
  id: DifficultyId
  label: string
  blurb: string
  /** Multiplier on opponent running speed. */
  speed: number
  /** Stick-to-ball distance at which an opponent can win the ball. */
  tackleReach: number
  /** Chance an opponent tackle attempt succeeds (rolled once per attempt). */
  tackleChance: number
  /** After a failed tackle the opponent waits this long before trying again. */
  tackleCooldown: number
  /** Pause after an opponent passes or shoots before it decides again. */
  decisionDelay: number
  /** Pause before an opponent carrier re-checks for a pass when nothing was on. */
  recheckDelay: number
  /** Sideways aim error in metres on opponent shots (goal is 3.66 m wide). */
  shotError: number
  /** Opponent shot power, 0..1. */
  shotPower: number
  /** Angle error (radians) on opponent passes. */
  passError: number
  /** Multiplier on the opponent goalkeeper's save reach. */
  keeperReach: number
  /** Seconds of visible backswing before an AI shot. */
  shotWindup: number
}

export const DIFFICULTIES: Record<DifficultyId, Difficulty> = {
  easy: {
    id: 'easy',
    label: 'Makkelijk',
    blurb: 'Tragere tegenstanders, zwakke tackles, slordige schoten',
    speed: 0.84,
    tackleReach: 0.82,
    tackleChance: 0.18,
    tackleCooldown: 0.9,
    decisionDelay: 1.25,
    recheckDelay: 0.5,
    shotError: 2.4,
    shotPower: 0.6,
    passError: 0.22,
    keeperReach: 0.65,
    shotWindup: 0.4,
  },
  normal: {
    id: 'normal',
    label: 'Normaal',
    blurb: 'Een eerlijke wedstrijd',
    speed: 0.93,
    tackleReach: 0.92,
    tackleChance: 0.4,
    tackleCooldown: 0.55,
    decisionDelay: 0.95,
    recheckDelay: 0.34,
    shotError: 1.3,
    shotPower: 0.72,
    passError: 0.1,
    keeperReach: 0.85,
    shotWindup: 0.3,
  },
  hard: {
    id: 'hard',
    label: 'Moeilijk',
    blurb: 'Snelle, slimme tegenstanders — geen genade',
    speed: 1,
    tackleReach: 1.02,
    tackleChance: 1,
    tackleCooldown: 0,
    decisionDelay: 0.7,
    recheckDelay: 0.22,
    shotError: 0.5,
    shotPower: 0.82,
    passError: 0,
    keeperReach: 1,
    shotWindup: 0.2,
  },
}

export const DIFFICULTY_ORDER: DifficultyId[] = ['easy', 'normal', 'hard']

/** The settings that apply to a player: teammates of the user always play at full strength. */
export function settingsFor(team: number, d: Difficulty): Difficulty {
  return team === 1 ? d : DIFFICULTIES.hard
}
