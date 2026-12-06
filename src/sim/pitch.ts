/**
 * The field in use, 1 unit = 1 metre. Length runs along X, width along Z.
 * The object is shared by the whole game and switched in place between outdoor and indoor.
 */
export const PITCH = {
  length: 91.4,
  width: 55,
  halfL: 45.7,
  halfW: 27.5,
  goalWidth: 3.66,
  goalHeight: 2.14,
  goalDepth: 1.2,
  post: 1.83,
  circleR: 14.63,
  area23: 23,
  penaltySpot: 6.4,
  five: 5,
  fifteen: 15,
  cornerMark: 10,
  /** Distance opponents keep at a free hit (outdoor 5 m, indoor 3 m). */
  freeDist: 5,
  /** Players per team on the field (U10: 8 outdoor, 6 indoor). */
  onField: 8,
  /** Periods and their length in game seconds (U10: 2 halves outdoor, 4 quarters indoor). */
  periods: 2,
  periodSeconds: 240,
}

const OUTDOOR = { ...PITCH }

/**
 * Indoor (zaalhockey) hall: smaller field, smaller goals and circle, no 23 m lines.
 * U10 indoor (ARBH): 6 against 6 (5 + keeper), 4 x 10 minutes, free hits at 3 m.
 */
const INDOOR = {
  length: 50,
  width: 26,
  halfL: 25,
  halfW: 13,
  goalWidth: 3,
  goalHeight: 2,
  goalDepth: 1,
  post: 1.5,
  circleR: 9,
  area23: 12,
  penaltySpot: 7,
  five: 5,
  fifteen: 9,
  cornerMark: 6,
  freeDist: 3,
  onField: 6,
  periods: 4,
  periodSeconds: 120,
}

export type GameMode = 'outdoor' | 'indoor'

/** Indoor: side-boards keep the ball in, and the ball runs faster on the smooth floor. */
export const MODE = { indoor: false }

/** Category.ts fills this in, so a mode switch also applies that category's player count and periods. */
let afterMode: () => void = () => {}

export function onModeSet(fn: () => void): void {
  afterMode = fn
}

export function setGameMode(mode: GameMode): void {
  MODE.indoor = mode === 'indoor'
  Object.assign(PITCH, MODE.indoor ? INDOOR : OUTDOOR)
  afterMode()
}

export function inCircle(x: number, z: number, goalPositive: boolean): boolean {
  const goalX = goalPositive ? PITCH.halfL : -PITCH.halfL
  const side = goalPositive ? goalX - x : x - goalX
  if (side < -0.05 || side > PITCH.circleR + 0.02) return false
  const distLeft = Math.hypot(x - goalX, z + PITCH.post)
  const distRight = Math.hypot(x - goalX, z - PITCH.post)
  if (distLeft <= PITCH.circleR + 0.02 || distRight <= PITCH.circleR + 0.02) return true
  return Math.abs(z) <= PITCH.post && side <= PITCH.circleR + 0.02
}

/** The 23 m area in front of the goal at the given end, inside the pitch width. */
export function inDefensive23(x: number, z: number, goalPositive: boolean): boolean {
  if (Math.abs(z) > PITCH.halfW) return false
  const goalX = goalPositive ? PITCH.halfL : -PITCH.halfL
  const side = goalPositive ? goalX - x : x - goalX
  return side >= -0.05 && side <= PITCH.area23
}

export function inPitch(x: number, z: number, margin = 0): boolean {
  return Math.abs(x) <= PITCH.halfL - margin && Math.abs(z) <= PITCH.halfW - margin
}

/** Is this point in the half that `team` attacks? */
export function inAttackingHalf(x: number, attacksPositive: boolean): boolean {
  return attacksPositive ? x > 0 : x < 0
}

export function goalXOf(goalPositive: boolean): number {
  return goalPositive ? PITCH.halfL : -PITCH.halfL
}

export function intoField(goalPositive: boolean): number {
  return goalPositive ? -1 : 1
}
