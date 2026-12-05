import type { Ball } from './ball'
import type { Player } from './types'

/** Room for this many players (11 against 11 is 22). */
const MAX_PLAYERS = 32

/**
 * Render interpolation. The simulation runs at a fixed 60 steps per second; screens often run
 * faster (120/144 Hz). Before each step the previous state is kept, and while drawing a frame
 * the players and ball are placed between the last two steps, so motion stays smooth. After
 * drawing, `end` puts back the real simulation state.
 */
export class RenderInterpolation {
  private readonly prevX = new Float32Array(MAX_PLAYERS)
  private readonly prevZ = new Float32Array(MAX_PLAYERS)
  private readonly prevF = new Float32Array(MAX_PLAYERS)
  private readonly prevBall = new Float32Array(3)
  private readonly saved = new Float32Array(MAX_PLAYERS * 3 + 3)
  private rendering = false

  /** Keep the state before a simulation step. */
  savePrevious(players: readonly Player[], ball: Ball): void {
    players.forEach((p, i) => {
      this.prevX[i] = p.x
      this.prevZ[i] = p.z
      this.prevF[i] = p.facing
    })
    this.prevBall[0] = ball.x
    this.prevBall[1] = ball.y
    this.prevBall[2] = ball.z
  }

  /** Put players and ball at their in-between positions for drawing (alpha 0..1). */
  begin(players: readonly Player[], ball: Ball, alpha: number): void {
    if (this.rendering) return
    this.rendering = true
    const a = Math.max(0, Math.min(1, alpha))
    players.forEach((p, i) => {
      this.save(i, p)
      const jump = Math.abs(p.x - this.prevX[i]) + Math.abs(p.z - this.prevZ[i]) > 3
      if (jump) return // teleported (restart): no smearing across the pitch
      p.x = this.prevX[i] + (p.x - this.prevX[i]) * a
      p.z = this.prevZ[i] + (p.z - this.prevZ[i]) * a
      p.facing = this.prevF[i] + wrap(p.facing - this.prevF[i]) * a
    })
    this.saveBall(ball)
    if (Math.abs(ball.x - this.prevBall[0]) + Math.abs(ball.z - this.prevBall[2]) < 3) {
      ball.x = this.prevBall[0] + (ball.x - this.prevBall[0]) * a
      ball.y = this.prevBall[1] + (ball.y - this.prevBall[1]) * a
      ball.z = this.prevBall[2] + (ball.z - this.prevBall[2]) * a
    }
  }

  /**
   * Guest: put players and ball between two of the maker's pictures for drawing (`pa`/`pb` are
   * the `p` lists of two snapshots, `ba`/`bb` their balls). Alpha above 1 carries the movement
   * on a little past the newest picture, for when the next one is late.
   */
  beginBetween(players: readonly Player[], ball: Ball, pa: number[], ba: number[], pb: number[], bb: number[], alpha: number): void {
    if (this.rendering) return
    this.rendering = true
    const a = Math.max(0, Math.min(1.6, alpha))
    players.forEach((p, i) => {
      this.save(i, p)
      const o = i * 9
      if (pb[o] === undefined || pa[o] === undefined) return
      // Teleported (a restart): show the new place at once, no smearing across the pitch.
      const jump = Math.abs(pb[o] - pa[o]) + Math.abs(pb[o + 1] - pa[o + 1]) > 3
      const k = jump ? 1 : a
      p.x = pa[o] + (pb[o] - pa[o]) * k
      p.z = pa[o + 1] + (pb[o + 1] - pa[o + 1]) * k
      p.facing = pa[o + 2] + wrap(pb[o + 2] - pa[o + 2]) * Math.min(1, k)
    })
    this.saveBall(ball)
    const k = Math.abs(bb[0] - ba[0]) + Math.abs(bb[2] - ba[2]) > 3 ? 1 : a
    ball.x = ba[0] + (bb[0] - ba[0]) * k
    ball.y = Math.max(0, ba[1] + (bb[1] - ba[1]) * k)
    ball.z = ba[2] + (bb[2] - ba[2]) * k
  }

  /** Restore the real simulation state after drawing. */
  end(players: readonly Player[], ball: Ball): void {
    if (!this.rendering) return
    this.rendering = false
    players.forEach((p, i) => {
      p.x = this.saved[i * 3]
      p.z = this.saved[i * 3 + 1]
      p.facing = this.saved[i * 3 + 2]
    })
    const o = MAX_PLAYERS * 3
    ball.x = this.saved[o]
    ball.y = this.saved[o + 1]
    ball.z = this.saved[o + 2]
  }

  private save(i: number, p: Player): void {
    this.saved[i * 3] = p.x
    this.saved[i * 3 + 1] = p.z
    this.saved[i * 3 + 2] = p.facing
  }

  private saveBall(ball: Ball): void {
    const o = MAX_PLAYERS * 3
    this.saved[o] = ball.x
    this.saved[o + 1] = ball.y
    this.saved[o + 2] = ball.z
  }
}

/** An angle difference brought into -π..π. */
function wrap(d: number): number {
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}
