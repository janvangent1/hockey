/** FIH pitch, 1 unit = 1 metre. Length runs along X, width along Z. */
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

export function goalXOf(goalPositive: boolean): number {
  return goalPositive ? PITCH.halfL : -PITCH.halfL
}

export function intoField(goalPositive: boolean): number {
  return goalPositive ? -1 : 1
}
