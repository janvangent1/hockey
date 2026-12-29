import { GFX } from './gfx'
import { MAX_QUALITY_LEVEL } from './quality'

/**
 * A quick check of what the device can draw, while the start menu is on screen.
 *
 * The automatic quality (quality.ts) learns from the frames of a match, but that takes a minute of
 * play, with stutters on the way down. The time between frames also can't show how much room is
 * left: a device that draws in 5 ms and one that needs 16 ms both show 60 frames a second. So once
 * everything has loaded, the match view (the camera the player will play with) is drawn a few times
 * in a row behind the menu, straight after each other, and then the game waits until the graphics
 * card has finished them all. The time per picture is the card's real cost at this level, without
 * the screen's rhythm in it (and the same on WebGPU and WebGL, in every browser: no timers needed).
 *
 * Starting from the level the device would start at anyway (the one remembered from the last visit,
 * or the first guess from render/gpu.ts):
 *  - too slow: one level lower, measured again, until one fits;
 *  - fits with room to spare for the next level's extra work: one level better, measured again,
 *    as long as that one fits too.
 * Usually that is one or two measurements, a few seconds in all. A level fits when its pictures take
 * at most `fit` of a frame at 60 per second: about 60 frames a second is the aim, with a little room
 * for the game itself and the browser. (On an Intel HD 620 the time measured here matched the frame
 * rate in a real window: a built-in chip is held back by its drawing, the processor's part of each
 * frame runs alongside.) Busier moments up close may dip a little below 60; the automatic quality
 * then decides, and it also tries a better level again later when play runs smoothly.
 *
 * The match then starts at that level, and the automatic quality carries on from there as before.
 * Starting a match before the check is done ends it, with what it measured so far.
 */
export const CALIBRATE = {
  /** One frame at 60 per second (ms). */
  frameMs: 1000 / 60,
  /** A level fits when its pictures take at most this share of a frame. */
  fit: 0.85,
  /** At most this many levels are measured. */
  maxSteps: 5,
}

/**
 * How many times the next better level costs, roughly (an Intel HD 620 at 1280x720 and 1920x1080,
 * match view, 2026-12-27): to 6 from 7 (more pixels), to 5 from 6 (the full lighting and the
 * crowd), to 4 and to 3 (more pixels), to 2 (the realistic crowd, trees and full bodies close by),
 * to 1 (shadows), to 0 (full bodies far away). Ultra has its own (`ultraCost`, quality.ts). Only
 * used to skip a better level that clearly can't fit; the measurement decides. WebGPU's levels are in
 * another order (quality.ts): measured on an Intel UHD at 1920x1080, 2026-12-29.
 */
export const STEP_UP_COST: Record<number, number> = GFX.webgpu ? { 6: 1.2, 5: 1.35, 4: 1.2, 3: 1.13, 2: 1.12, 1: 1.15, 0: 1.19 } : { 6: 1.2, 5: 1.35, 4: 1.3, 3: 1.35, 2: 1.25, 1: 1.15, 0: 1.15 }

export interface Bounds {
  /** Best level this device may use (ultra on computers that can measure the card, else 0). */
  best: number
  /** Lowest level. */
  worst: number
  /** False for levels that were too slow in a real match lately: they are not tried. */
  allowed(level: number): boolean
  /** Expected cost of `level` compared with the level just below it (one worse). */
  stepUpCost(level: number): number
}

/** The most a level's pictures may take (ms). The lowest level draws every other refresh. */
export function fitMs(level: number): number {
  return CALIBRATE.frameMs * CALIBRATE.fit * (level >= MAX_QUALITY_LEVEL ? 2 : 1)
}

/**
 * The next level to measure after measuring `last` (ms per picture in `results`), or null when the
 * choice is made (see `chosenLevel`).
 */
export function nextLevel(results: Map<number, number>, last: number, b: Bounds): number | null {
  const ms = results.get(last)
  if (ms === undefined || results.size >= CALIBRATE.maxSteps) return null
  if (ms > fitMs(last)) {
    if (lowerDoesNotHelp(results) !== null) return null
    // Too slow: one level lower, unless that one was measured already (and fitted) or there is none.
    const next = last + 1
    return next > b.worst || results.has(next) ? null : next
  }
  // Fits: one level better, if it may be tried and its expected cost still fits.
  const next = last - 1
  if (next < b.best || results.has(next) || !b.allowed(next)) return null
  return ms * b.stepUpCost(next) <= fitMs(next) ? next : null
}

/** Two levels lower should cost clearly less than this share (0 to 2 is about 0.7 on a built-in chip). */
const NO_HELP = 0.92
/**
 * The best level measured when two levels lower took about as long, else null: then it is not the
 * drawing that takes the time (or the browser can't time it, as Firefox before cardDone in main.ts
 * read back a pixel), and going on down would only make the picture poor for nothing. The automatic
 * quality still steps down in the match if play really is slow.
 */
export function lowerDoesNotHelp(results: Map<number, number>): number | null {
  for (const [level, ms] of results) {
    const lower = results.get(level + 2)
    // (The lowest level aside: it draws half the pictures.)
    if (lower !== undefined && ms > fitMs(level) && lower > fitMs(level + 2) && lower > ms * NO_HELP) return level
  }
  return null
}

/** The level to play at: the best measured one that fits; when none fit, one below the lowest measured. */
export function chosenLevel(results: Map<number, number>, b: Bounds): number {
  let best = Infinity
  let worstMeasured = -Infinity
  for (const [level, ms] of results) {
    worstMeasured = Math.max(worstMeasured, level)
    if (ms <= fitMs(level)) best = Math.min(best, level)
  }
  if (best !== Infinity) return best
  const flat = lowerDoesNotHelp(results)
  if (flat !== null) return flat
  return Math.min(b.worst, worstMeasured + 1)
}

export interface CalibrateHooks extends Bounds {
  /** The level the device starts at now. */
  start: number
  /** Switch to `level` for measuring (not remembered). */
  apply(level: number): void
  /** Everything for the current level has loaded and been prepared: ready to measure. */
  settled(): boolean
  /** The match view's time per picture at the current level (ms). */
  measure(): Promise<number>
  /** Still on the start menu: false ends the check (a match was started). */
  active(): boolean
  /** Resolves on the next frame. */
  nextFrame(): Promise<unknown>
}

/** Wait this long at most for a level to load and be prepared (ms). */
const SETTLE_MAX_MS = 8000
/** Frames in a row it must stay settled before measuring (new bodies arrive a few per frame). */
const SETTLE_FRAMES = 10

/**
 * Run the check (see the top of this file). Resolves with the chosen level and what was measured,
 * or null when it ended before anything was measured.
 */
export async function calibrate(h: CalibrateHooks): Promise<{ level: number; results: Map<number, number> } | null> {
  const results = new Map<number, number>()
  let level: number | null = h.start
  while (level !== null) {
    h.apply(level)
    const until = performance.now() + SETTLE_MAX_MS
    let calm = 0
    while (calm < SETTLE_FRAMES && performance.now() < until && h.active()) {
      await h.nextFrame()
      calm = h.settled() ? calm + 1 : 0
    }
    if (!h.active()) break
    results.set(level, await h.measure())
    if (!h.active()) break
    level = nextLevel(results, level, h)
  }
  return results.size ? { level: chosenLevel(results, h), results } : null
}

/** What was measured, for the diagnostics line (F): "3: 9.1 ms, 2: 12.4 ms". */
export function describe(results: Map<number, number>): string {
  return [...results].map(([level, ms]) => `${level < 0 ? 'ultra' : level}: ${ms.toFixed(1)} ms`).join(', ')
}
