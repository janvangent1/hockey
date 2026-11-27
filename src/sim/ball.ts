export class Ball {
  x = 0
  y = 0.12
  z = 0
  vx = 0
  vy = 0
  vz = 0
  /** Player index, or null when the ball is loose. */
  carrier: number | null = null
  readonly radius = 0.12
}
