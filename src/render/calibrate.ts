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
 *  - too slow: a level lower, measured again, until one fits (levels whose expected cost is still
 *    too high are passed over: each one tried takes seconds of loading on a built-in chip);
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
  fit: 0.87,
  /** At most this many levels are measured. */
  maxSteps: 5,
}

/**
 * How many times the next better level costs, roughly (an Intel HD 620 at 1280x720 and 1920x1080,
 * match view, 2026-12-27): to 6 from 7 (more pixels), to 5 from 6 (the full lighting and the
 * crowd), to 4 and to 3 (more pixels), to 2 (the realistic crowd, trees and full bodies close by),
 * to 1 (shadows), to 0 (full bodies far away; on
 * WebGPU only where they stand taller than FAR_PIXELS, quality.ts). Ultra has its own (`ultraCost`, quality.ts). Only
 * used to skip a better level that clearly can't fit; the measurement decides. WebGPU's levels are in
 * another order (quality.ts): measured on an Intel UHD at 1920x1080, 2026-12-29.
 */
export const STEP_UP_COST: Record<number, number> = GFX.webgpu ? { 6: 1.2, 5: 1.35, 4: 1.2, 3: 1.13, 2: 1.12, 1: 1.15, 0: 1.05 } : { 6: 1.2, 5: 1.35, 4: 1.3, 3: 1.35, 2: 1.25, 1: 1.15, 0: 1.15 }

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
    // Too slow: a level lower, unless that one was measured already (and fitted) or there is none.
    let next = last + 1
    if (next > b.worst || results.has(next)) return null
    let expected = ms / b.stepUpCost(last)
    while (next < b.worst && !results.has(next + 1) && expected > fitMs(next)) expected /= b.stepUpCost(next++)
    return next
  }
  // Fits: one level better, if it may be tried and its expected cost still fits.
  const next = last - 1
  if (next < b.best || results.has(next) || !b.allowed(next)) return null
  return ms * b.stepUpCost(next) <= fitMs(next) ? next : null
}

/** Two levels lower should cost clearly less than this share (0 to 2 is about 0.7 on a built-in chip). */
const NO_HELP = 0.92
/**
 * The best level measured when a level two or more lower took about as long, else null: then it is not the
 * drawing that takes the time (or the browser can't time it, as Firefox before cardDone in startcheck.ts
 * read back a pixel), and going on down would only make the picture poor for nothing. The automatic
 * quality still steps down in the match if play really is slow.
 */
export function lowerDoesNotHelp(results: Map<number, number>): number | null {
  for (const [level, ms] of results) {
    // (The lowest level aside: it draws half the pictures.)
    if (ms <= fitMs(level)) continue
    for (const [low, lower] of results) if (low >= level + 2 && lower > fitMs(low) && lower > ms * NO_HELP) return level
  }
  return null
}

/**
 * What `level` should take, from the better level measured closest to it (or null): the ratios
 * between the levels are known (STEP_UP_COST).
 */
export function expectedMs(results: Map<number, number>, level: number, b: Bounds): number | null {
  const better = Math.max(...[...results.keys()].filter((l) => l < level))
  if (better === -Infinity) return null
  let ms = results.get(better)!
  for (let l = better; l < level; l++) ms /= b.stepUpCost(l)
  return ms
}

/**
 * Is `ms` at `level` too slow, and over what it should take after the better levels measured?
 * A built-in chip draws at about half its speed for a while (1 to 15 s) after a lot of new programs
 * were made, as a change of level does: an Intel UHD at 1920x1080 read 25 ms at level 0, then 23 at
 * level 4, where it takes 14 once it has calmed down. The check went on down to 7 because of that, or
 * took it that lower levels don't help and began the match at level 0 with 40 pictures a second.
 */
export function unlikely(results: Map<number, number>, level: number, ms: number, b: Bounds): boolean {
  const expected = expectedMs(results, level, b)
  if (expected === null || ms <= fitMs(level)) return false
  // Where the level should fit, a little over is enough to doubt it: at the very edge (1080p on a
  // built-in chip) the same laptop got the realistic crowd on one visit and the simple one on the next.
  return ms > expected * (expected <= fitMs(level) ? 1.05 : 1.15)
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
  /** The last measurement's time was mostly the card's, not the game's own work on the processor. */
  cardBound(): boolean
  /** Still on the start menu: false ends the check (a match was started). */
  active(): boolean
  /** Resolves on the next frame. */
  nextFrame(): Promise<unknown>
}

/**
 * Wait this long at most for a level to load and be prepared (ms). A built-in chip in Firefox takes up
 * to 15 s after a change of level, and measured before that it read up to four times too much: then the
 * known ratio to the level measured before decides, and the preparing goes on behind the menu.
 */
const SETTLE_MAX_MS = 8000
/** An unlikely reading is taken again at most this often, after a pause (ms). */
const RETRIES = 2
const RETRY_PAUSE_MS = 700
/**
 * Only just too slow at the first level: taken again more often. Nothing tells yet what it should take,
 * the chip is slowest right after loading, and going a level down takes longer than this wait.
 */
const CLOSE = 1.12
const CLOSE_RETRIES = 6
/**
 * Still this little over after that: it fits. The chip can stay slow for 15 s after loading, and this is
 * still 60 pictures a second; the automatic quality steps down in the match if it doesn't hold.
 */
const NEARLY = 1.06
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
    if (calm < SETTLE_FRAMES && h.cardBound()) {
      const expected = expectedMs(results, level, h)
      if (expected !== null) {
        results.set(level, expected)
        level = nextLevel(results, level, h)
        continue
      }
    }
    // (A round that took too long to finish is an unlikely one too, once there is something to go by.)
    const measure = () => h.measure().catch((err) => (results.size ? Infinity : Promise.reject(err)))
    let ms = await measure()
    // (The first level right after loading is no different: too slow, and it is taken again too.)
    const again = (l: number) => (results.size ? unlikely(results, l, ms, h) : ms > fitMs(l))
    for (let k = 0; k < (results.size || ms > fitMs(level) * CLOSE ? RETRIES : CLOSE_RETRIES) && h.active() && again(level); k++) {
      const resume = performance.now() + RETRY_PAUSE_MS
      while (performance.now() < resume && h.active()) await h.nextFrame()
      if (h.active()) ms = Math.min(ms, await measure())
    }
    if (!results.size && ms > fitMs(level) && ms <= fitMs(level) * NEARLY && h.cardBound()) ms = fitMs(level)
    // Still slow, and it is the card that takes the time: go by the known ratio. (When the processor
    // takes it, the ratios say nothing.) The automatic quality corrects it in the match if need be.
    results.set(level, unlikely(results, level, ms, h) && h.cardBound() ? expectedMs(results, level, h)! : ms)
    if (!h.active()) break
    level = nextLevel(results, level, h)
  }
  return results.size ? { level: chosenLevel(results, h), results } : null
}

/** What was measured, for the diagnostics line (F): "3: 9.1 ms, 2: 12.4 ms". */
export function describe(results: Map<number, number>): string {
  return [...results].map(([level, ms]) => `${level < 0 ? 'ultra' : level}: ${ms.toFixed(1)} ms`).join(', ')
}
