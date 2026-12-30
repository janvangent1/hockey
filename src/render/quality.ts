import { store } from '../game/storage'
import { GFX } from './gfx'
import { t as tr } from '../i18n/i18n'

/**
 * Automatic graphics quality for older computers and tablets.
 *
 * While playing, the time between frames is measured in windows of about two seconds. A slow
 * window (below about 42 frames per second) switches the next level of drawing work off; a few
 * smooth windows in a row switch one level back on. So the game keeps adapting both ways: when the
 * device gets busy it steps down, when it has room again it steps back up.
 *
 *  -1  ultra, only on computers (not tablets or phones) with room to spare: sharper picture
 *      (up to 1.5 times the pixels of level 0, at most a 4K picture) and sharper shadows. It is
 *      only tried when the graphics card's own time per picture (render/gputimer.ts) shows room
 *      for that extra work, and left again when that room is gone; a browser that can't measure
 *      the card stays at level 0. Also depth of field in replays, the line-up and the goal
 *      celebration (WebGPU): it costs a few percent in exactly the moments the controller samples,
 *      so on a card without room it would push level 0 down to 1
 *   0  everything: on WebGPU also bloom on bright lights (at night and in the fluo hall, see
 *      render/post.ts)
 *   1  no bloom; players and umpires far from the camera (about 30 m and more) as the low-poly
 *      version of the realistic model (same kit, colours and moves, a quarter of the triangles)
 *   2  resolution 80%, enlarged and sharpened (render/post-gpu.ts)
 *   3  no real-time shadows (each player's own soft shadow and the stadium's painted ones stay)
 *   4  resolution 64%, still with the realistic crowd, trees and full lighting
 *   5  every player and umpire as the low-poly model; the older, simpler crowd, trees and cars;
 *      face details only close to the camera
 *   6  simpler lighting on the stadium, no crowd; resolution 62%
 *   7  drawing at 30 frames per second (the game itself keeps its speed); resolution 50%
 *
 * That is the ladder on WebGPU (nearly every computer). There a lower resolution is enlarged with a
 * sharpening filter and is hardly seen in the match view, while the simple crowd of boxes is seen
 * at once: the resolution goes first and the crowd late. On a built-in Intel UHD at 1920x1080
 * (Firefox, 2026-12-29) the levels take 23.5, 19.8, 17.3, 15.5, 13.4 and 11.2 ms a picture.
 *
 * WebGL (tablets, phones, old browsers) has no such filter: the browser stretches a smaller picture,
 * which blurs. There the shadows go at 2, the simpler players, crowd, trees and cars come at 3, and
 * the resolution goes to 80% at 4 and 65% at 5; 6 and 7 are the same.
 *
 * Each window ignores its slowest 5% of frames, so a few hitches (a goal celebration, switching
 * tabs) don't count as the device being slow.
 *
 * Smooth is measured against what the screen can show: the game learns the shortest steady frame
 * time (the screen's refresh, or a cap the browser sets, e.g. 44 per second), and a device that
 * keeps up with that rhythm counts as smooth even when it is slower than 60 per second.
 *
 * Stepping up is never done in open play: a switch can cost a hitch (new shaders, a rebuilt
 * stadium), so a better level is only tried at a stoppage (ball out of play, a goal, a break; see
 * `setCalm`), and only after about 16 s without a slow window. Stepping down happens when needed.
 *
 * A better level that turned out too slow is tried once more after a minute. If it is fine then,
 * it stays; when the retry fails too it is not tried again during this visit, so the game doesn't
 * keep stuttering on a level the device can't hold. A failed level is also remembered on the
 * device for a day: the next visit gives it one retry, after three minutes. Ultra likewise.
 *
 * Every step down is checked. The screen shows frames in fixed steps (60, 30, 20 per second), so
 * one step down does not always help visibly; then the next level is tried, and the next. If even
 * the lowest level is not clearly faster, the drawing work was not the problem: the browser holds
 * the frame rate back itself (Energy Saver on battery, a 30 Hz screen, another busy program). The
 * level goes back to where it was and that frame time is remembered as the device's limit, so
 * the game no longer lowers quality for a limit it cannot change.
 * The current level is remembered on the device, so the next visit starts where it ended. A first
 * visit starts at `firstLevel` (main.ts: a safer level on onboard graphics) and climbs from there.
 */
export const MAX_QUALITY_LEVEL = 7
/** From this level, players far from the camera are drawn as the low-poly realistic model. */
export const FAR_LOD_LEVEL = 1
/** From this level, no real-time shadows. */
export const NO_SHADOW_LEVEL = GFX.webgpu ? 3 : 2
/** From this level, the crowd, trees and cars are the older, simpler ones. */
export const LITE_LEVEL = GFX.webgpu ? 5 : 3
/** From this level, every player and umpire is the low-poly realistic model. */
export const LOD_LEVEL = LITE_LEVEL
/** The drawn resolution at each level, as a share of the screen's (0 to MAX_QUALITY_LEVEL). */
export const PIXEL_SCALE = GFX.webgpu ? [1, 1, 0.8, 0.8, 0.64, 0.64, 0.62, 0.5] : [1, 1, 1, 1, 0.8, 0.65, 0.65, 0.5]
/**
 * From FAR_LOD_LEVEL on, players and umpires further from the camera than this (m) are drawn as the
 * low-poly model, and as the full one again closer than LOD_NEAR (the gap keeps them from switching
 * back and forth). At 32 m a player is about 60 pixels tall on a 1080p screen.
 */
export const LOD_FAR = 32
export const LOD_NEAR = 27
/**
 * The highest levels go by how tall a player stands on the screen (pixels) instead: smaller than
 * FAR_PIXELS the low-poly model gives the same picture, for a tenth of the triangles. In the
 * zoomed-out match view every player is (20 to 28 pixels at 1080p, 28 to 38 at 1440p); from the
 * closer views, in replays and close-ups, they are the full model. Full again from NEAR_PIXELS on.
 * It saves 17% of the drawing time at level 0 on a built-in Intel chip and 20% on a Quadro T2000.
 */
export const FAR_PIXELS = 44
export const NEAR_PIXELS = 50

/**
 * The model a player or umpire is drawn with at this quality level and squared distance from the
 * camera (m²): the realistic one ('full') or its low-poly version ('lod'). `lodNow`: it has the
 * low-poly one now. (The older UBC models are no longer on the ladder: the low-poly realistic model
 * draws faster than they did; they stay for ?ubc.) `tall`: how many pixels tall a player 1 m from
 * the camera would stand on the screen.
 */
export function bodyDetail(level: number, d2: number, lodNow: boolean, tall = Infinity): 'full' | 'lod' {
  if (level < FAR_LOD_LEVEL) {
    const least = lodNow ? NEAR_PIXELS : FAR_PIXELS
    return tall * tall < least * least * d2 ? 'lod' : 'full'
  }
  if (level >= LOD_LEVEL) return 'lod'
  const far = lodNow ? LOD_NEAR : LOD_FAR
  return d2 > far * far ? 'lod' : 'full'
}
/** From this level, simpler lighting on the stadium and no crowd. */
export const LAMBERT_LEVEL = 6
/** Up to this level: bloom (WebGPU, at night and in the fluo hall), see render/post.ts. */
export const BLOOM_LEVEL = 0
/** Up to this level: depth of field (WebGPU) in replays and close-ups, see render/post.ts. */
export const DOF_LEVEL = -1
/** The extra level above "everything" for strong graphics cards. */
export const ULTRA_LEVEL = -1

const STORAGE_KEY = 'fieldhockey.quality'
const CEILING_KEY = 'fieldhockey.qualityCeiling'
/**
 * The level the last start check chose. The next visit opens at that level rather than at the one
 * a match ended on (lower after one heavy moment, e.g. with other programs filling the card): the
 * check measures that one first and, when it still fits, nothing switches while the page loads.
 */
const CHECKED_KEY = 'fieldhockey.qualityChecked3'
/**
 * Where it was kept before the levels were put in another order (29 December 2026; and until the 28th,
 * when Firefox's start check could not time the card and chose the lowest levels): what a device
 * remembers from then means something else now. It is dropped once, and the device starts as on a
 * first visit.
 */
const OLD_CHECKED_KEYS = ['fieldhockey.qualityChecked', 'fieldhockey.qualityChecked2']
/** Levels that turned out too slow on this device, with when: { level: time in ms since 1970 }. */
const FAILS_KEY = 'fieldhockey.qualityFails'
/** How long a failed level is remembered across visits. */
const FAILS_KEEP_MS = 24 * 3600_000
/** A level remembered as failed is retried this long into the next visit. */
const REMEMBERED_RETRY_MS = 180_000
const WINDOW_FRAMES = 120
/** Average frame time above this is too slow (ms). At level 5 frames are 33 ms apart on purpose. */
const SLOW_MS = 24
const SLOW_MS_HALF_RATE = 45
/** Average frame time below this counts as smooth (a 60 Hz screen keeping up). */
const FAST_MS = 17.6
const FAST_MS_HALF_RATE = 34.5
/** Windows in a row without a slow one before trying one level better (about 16 seconds). */
const FAST_WINDOWS = 8
/** Frames of each window left out as hitches (the slowest 5%). */
const HITCHES = Math.round(WINDOW_FRAMES * 0.05)
/** Frame times at or above this can't be told apart from a slow device: no screen limit is assumed. */
const MAX_SCREEN_MS = 23.5
/** A step down must make frames at least this much faster (12%) to count as helping. */
const MUST_IMPROVE = 0.88
/**
 * The card working less than this share of a slow frame is not what holds the game back (Firefox on
 * a busy computer: 5-7 of 24 ms at every level): going all the way down only made the picture poor.
 * The first levels are still tried, as they also take work off the processor (shadows, far players).
 */
const IDLE_CARD = 0.5
const IDLE_CARD_STEPS = 2
const FIRST_RETRY_MS = 60_000
const RETRY_GROWTH = 3
/**
 * A level that turned out too slow this often is not tried again during this visit: the first time
 * it was too slow, then the retry after a minute.
 */
const MAX_FAILS = 2
/** Ultra is not needed to play: after two tries that were too slow it is left alone. */
const MAX_ULTRA_FAILS = 2
/** A better level tried below the screen's full rate is kept unless frames get this much slower (10%). */
const TRIAL_SLOWER = 1.1
/**
 * Ultra is only tried when the card's time at level 0, times what ultra costs extra, stays within
 * this share of a frame (70%): room left for busier moments and for the browser's own drawing.
 */
const ULTRA_ROOM = 0.7
/** At ultra the card may use up to this share of a frame (85%); above it, back to level 0. */
const ULTRA_KEEP = 0.85
/** A window needs the card's time for at least this share of its frames to count (it is read back later). */
const GPU_SAMPLES = 0.5
/**
 * Not on one busy moment: a goal's close-up at ultra (depth of field) took the card 15 of 16.4 ms
 * for one window while every frame still came on time (3440x1440, Quadro T2000), and that alone
 * sent the level back for the rest of the visit. Decisions look at the last windows (2 s each):
 */
const HISTORY = 8
/** Too slow in this many of the last SLOW_OF windows: one level lower. */
const SLOW_WINDOWS = 2
const SLOW_OF = 4
/** One window this much slower than "too slow" (under about 20 frames a second): at once. */
const VERY_SLOW = 2
/**
 * Ultra goes back when frames come late with the card over its share in 3 of the last 6 windows
 * (a goal's celebration at ultra, about 54 frames a second for a few seconds, is not enough)...
 */
const ULTRA_LATE_WINDOWS = 3
const ULTRA_LATE_OF = 6
/** ... or when the card stays over its share in 6 of the last 8, frames on time or not (no room left). */
const ULTRA_OVER_WINDOWS = 6

/**
 * Ultra draws more pixels than the screen's own scale, for a smoother, sharper picture: at most 1.5
 * times the pixels of level 0, and never more than a 4K picture. (Without those limits a big or
 * high-DPI screen got 2 to 2.5 times the drawing work, more than most cards have spare.)
 * `base`: level 0's pixel ratio; `width`, `height`: the window in CSS pixels.
 */
export function ultraPixelRatio(base: number, devicePixelRatio: number, width: number, height: number): number {
  const area = Math.max(1, width * height)
  const ratio = Math.min(2, devicePixelRatio * 1.25, base * Math.sqrt(ULTRA_MORE_PIXELS), Math.sqrt(ULTRA_MAX_PIXELS / area))
  return Math.max(base, ratio)
}
const ULTRA_MORE_PIXELS = 1.5
const ULTRA_MAX_PIXELS = 3840 * 2160

/**
 * How much more the card has to do at ultra than at level 0, as far as can be told beforehand: the
 * extra pixels, plus about 0.3 of level 0's work for the sharper shadows and the traffic at the
 * club (measured on a Quadro T2000: 1.5 times the pixels took 1.8 times the card's time).
 */
export function ultraCost(base: number, ultra: number): number {
  return (ultra / base) ** 2 + 0.3
}

export interface QualityHooks {
  /** Apply a level (0 = full quality). */
  apply(level: number): void
  /** Tell the player something changed (short message). */
  notify(text: string): void
  /** How many times the card's work at level 0 ultra is expected to take (e.g. 1.5). */
  ultraCost(): number
}

/** Where the level is kept and the address it reads its test settings from (other ones in the checks). */
export interface QualityEnv {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  search: string
  /** The clock's time at the start (performance.now()). */
  now: number
  /** Level for a first visit (nothing saved yet); 0 when not given. */
  firstLevel?: number
}

export class AutoQuality {
  level = 0
  private frames = 0
  private settleUntil = 0
  private fastWindows = 0
  private lastDraw = 0
  /** Lowest quality reached this session: the message is only shown when it gets lower still. */
  private worstShown = 0
  /** Per level: not retried before this time (after it turned out too slow). */
  private readonly blockedUntil = new Map<number, number>()
  /** Per level: how long the next wait will be if it fails again. */
  private readonly retryWait = new Map<number, number>()
  /** Per level: how often it turned out too slow during this visit. */
  private readonly fails = new Map<number, number>()
  /** Frame times of the current window, and a scratch copy for sorting. */
  private readonly times = new Float32Array(WINDOW_FRAMES)
  private readonly sorted = new Float32Array(WINDOW_FRAMES)
  /** The card's own time per picture in the current window: sum and count of the known ones. */
  private gpuSum = 0
  private gpuCount = 0
  /** Shortest steady frame time seen (the screen's rhythm), from the fastest tenth of each window. */
  private screenMs = Infinity
  /** Frame time steadily reached at the 30-per-second level (every 2nd or 3rd refresh). */
  private halfRateMs = Infinity
  /** Level fixed through the address (?kwaliteit=... or ?fps=...): no automatic changes. */
  readonly locked: boolean
  /** Shortest time between two drawn frames from ?fps=... (0 = no cap), for tests that should stay light. */
  private readonly capMs: number
  /** Level chosen by hand on the test site (O/P, see `step`): no automatic changes then. */
  manual = false
  /** Why the level last changed, for the diagnostics line. */
  reason = 'start'
  /**
   * At level 0 on a computer: why ultra was not tried at the last stoppage ('' when it was, or not
   * looked at yet), for the diagnostics line (F).
   */
  ultraNote = ''
  /** Play is stopped (or not running): a better level may be tried now (see `setCalm`). */
  private calm = true
  /** The last windows at this level, newest last (see HISTORY). */
  private history: Array<{ slow: boolean; late: boolean; over: boolean }> = []

  /** The screen's refresh rate as measured (0 = not known yet). */
  get screenHz(): number {
    return Number.isFinite(this.screenMs) ? 1000 / this.screenMs : 0
  }
  /** Trying one level better from `from`, where frames took `avg` ms (not at the screen's full rate). */
  private trial: { from: number; avg: number } | null = null
  /** Stepping down from level `from`, where frames took `avg` ms: has a lower level helped yet? */
  private probe: { from: number; avg: number } | null = null
  /** Frame time the device can't get below whatever we draw (0 = none seen). */
  private ceiling: number
  private readonly storage: QualityEnv['storage']

  /** Best level this device may use: ultra on computers, "everything" on tablets and phones. */
  private readonly best: number

  /**
   * `allowUltra`: computers only. Ultra is only reached when the game already runs at the screen's
   * full rate and the card shows room for it; it stays while both hold.
   */
  constructor(
    private readonly hooks: QualityHooks,
    allowUltra: boolean,
    env: QualityEnv = { storage: store, search: location.search, now: performance.now() },
  ) {
    this.storage = env.storage
    if (OLD_CHECKED_KEYS.some((key) => this.storage.getItem(key) !== null)) for (const key of [...OLD_CHECKED_KEYS, STORAGE_KEY, CEILING_KEY, FAILS_KEY]) this.storage.removeItem(key)
    this.ceiling = Number(this.storage.getItem(CEILING_KEY)) || 0
    this.best = allowUltra ? ULTRA_LEVEL : 0
    // ?kwaliteit=0 (to 5) fixes the level for testing: no automatic changes then.
    const params = new URLSearchParams(env.search)
    const forced = params.get('kwaliteit')
    // ?fps=30 caps the drawn frames (20 to 240), mainly for automated tests. Below 20 the match
    // itself would slow down (a step is at most 50 ms). Like the level, the rate is a test setting,
    // so the capped frames must not count as "too slow": no automatic changes then either. The
    // limit is 3/4 of a frame, for the same reason as at the lowest level (see shouldDraw).
    const fps = Number(params.get('fps'))
    this.capMs = fps > 0 ? 750 / Math.max(20, Math.min(240, fps)) : 0
    this.locked = (forced !== null && forced !== '') || this.capMs > 0
    const saved = forced ?? this.storage.getItem(CHECKED_KEY) ?? this.storage.getItem(STORAGE_KEY) ?? (env.firstLevel ? String(env.firstLevel) : null)
    const n = saved === 'ultra' ? ULTRA_LEVEL : Number(saved)
    this.level = Number.isFinite(n) ? Math.max(this.best, Math.min(MAX_QUALITY_LEVEL, Math.round(n))) : 0
    this.worstShown = this.level
    this.settleUntil = env.now + 6000
    // Levels that were too slow on an earlier visit (within a day): one retry, not too soon.
    for (const [lv, t] of Object.entries(this.savedFails())) {
      if (Date.now() - t > FAILS_KEEP_MS) continue
      const level = Number(lv)
      this.fails.set(level, (level === ULTRA_LEVEL ? MAX_ULTRA_FAILS : MAX_FAILS) - 1)
      this.blockedUntil.set(level, env.now + REMEMBERED_RETRY_MS)
    }
  }

  /**
   * Whether play is stopped right now (ball out of play, a goal, a break, a menu). Better levels
   * are only tried then, so a switch's hitch doesn't land in the middle of an attack.
   */
  setCalm(calm: boolean): void {
    this.calm = calm
  }

  private savedFails(): Record<string, number> {
    try {
      const v = JSON.parse(this.storage.getItem(FAILS_KEY) ?? '{}') as unknown
      return v && typeof v === 'object' ? (v as Record<string, number>) : {}
    } catch {
      return {}
    }
  }

  private rememberFail(level: number, failed: boolean): void {
    const all = this.savedFails()
    if (failed) all[level] = Date.now()
    else delete all[level]
    if (Object.keys(all).length) this.storage.setItem(FAILS_KEY, JSON.stringify(all))
    else this.storage.removeItem(FAILS_KEY)
  }

  start(): void {
    this.hooks.apply(this.level)
  }

  /**
   * At the lowest level about 30 frames per second are drawn. The limit sits below 33 ms so that
   * every screen keeps a steady rhythm: 60 Hz draws every 2nd refresh, 75 Hz every 2nd (37 fps),
   * 144 Hz every 4th (36 fps). A limit of exactly 30 ms made 75 and 144 Hz screens drop to
   * 25-29 fps, which then never counted as smooth. A cap from ?fps=... works the same way.
   */
  shouldDraw(now: number): boolean {
    const gap = Math.max(this.level < MAX_QUALITY_LEVEL ? 0 : 25, this.capMs)
    if (gap === 0) return true
    if (now - this.lastDraw < gap) return false
    this.lastDraw = now
    return true
  }

  /**
   * Call once per drawn frame while a match is being played. `gpuMs`: the card's own time for the
   * latest measured picture (NaN when unknown).
   */
  sample(now: number, frameMs: number, gpuMs = NaN): void {
    if (this.locked || this.manual || now < this.settleUntil) return
    if (gpuMs > 0) {
      this.gpuSum += gpuMs
      this.gpuCount++
    }
    this.times[this.frames++] = Math.min(frameMs, 100)
    if (this.frames < WINDOW_FRAMES) return
    this.frames = 0
    const gpu = this.gpuCount >= WINDOW_FRAMES * GPU_SAMPLES ? this.gpuSum / this.gpuCount : NaN
    this.gpuSum = 0
    this.gpuCount = 0
    // Average without the slowest frames (hitches), and the fastest tenth (the screen's rhythm).
    this.sorted.set(this.times)
    this.sorted.sort()
    let sum = 0
    for (let k = 0; k < WINDOW_FRAMES - HITCHES; k++) sum += this.sorted[k]
    const avg = sum / (WINDOW_FRAMES - HITCHES)
    const halfRate = this.level === MAX_QUALITY_LEVEL
    const steady = this.sorted[Math.floor(WINDOW_FRAMES / 10)]
    if (!halfRate) this.screenMs = Math.min(this.screenMs, steady)
    else this.halfRateMs = Math.min(this.halfRateMs, steady)
    if (this.trial) {
      // Just went one level better: keep it unless frames clearly got slower.
      const { from, avg: before } = this.trial
      this.trial = null
      // (Too slow on its own counts below, like at any level.)
      if (avg > before * TRIAL_SLOWER) {
        this.failed(this.level, now)
        this.set(from, now)
        this.reason = `hogere stand niet vlot genoeg (${before.toFixed(0)} -> ${avg.toFixed(0)} ms)`
        console.info(`Quality back to level ${from}: level ${from - 1} was slower (${before.toFixed(0)} -> ${avg.toFixed(0)} ms)`)
        return
      }
      this.storage.setItem(STORAGE_KEY, String(this.level))
      this.rememberFail(this.level, false)
      this.reason = `hogere stand even vlot (${before.toFixed(0)} -> ${avg.toFixed(0)} ms)`
      console.info(`Quality kept at level ${this.level}: as smooth as level ${from}`)
    }
    // One frame at the screen's rhythm (60 per second when not known yet).
    const budget = this.screenMs < MAX_SCREEN_MS ? this.screenMs : 1000 / 60
    const screen = halfRate ? (this.halfRateMs <= 50 ? this.halfRateMs : 0) : this.screenMs < MAX_SCREEN_MS ? this.screenMs : 0
    const slowMs = Math.max(halfRate ? SLOW_MS_HALF_RATE : SLOW_MS, screen * 1.25, this.ceiling * 1.25)
    // (Unknown card time counts as over.)
    this.history.push({ slow: avg > slowMs, late: avg >= Math.max(FAST_MS, screen * 1.08), over: !(gpu <= budget * ULTRA_KEEP) })
    if (this.history.length > HISTORY) this.history.shift()
    const count = (of: number, test: (w: { slow: boolean; late: boolean; over: boolean }) => boolean) => this.history.slice(-of).filter(test).length
    // Ultra only while the card keeps room to spare: a card working at its limit stutters at the
    // first busy moment. But not on one such moment (see HISTORY): only when frames come late
    // with it, or when the card stays at its limit most of the time.
    if (this.level === ULTRA_LEVEL && (count(ULTRA_LATE_OF, (w) => w.late && w.over) >= ULTRA_LATE_WINDOWS || count(HISTORY, (w) => w.over) >= ULTRA_OVER_WINDOWS)) {
      this.failed(ULTRA_LEVEL, now)
      this.fastWindows = 0
      this.set(0, now)
      this.reason = Number.isNaN(gpu) ? 'ultra: kaart niet meetbaar' : `ultra te zwaar voor de kaart (${gpu.toFixed(1)} van ${budget.toFixed(0)} ms)`
      console.info(`Quality back to level 0: at ultra the graphics card took ${gpu.toFixed(1)} of ${budget.toFixed(1)} ms per frame`)
      return
    }
    if (this.probe) {
      const { from, avg: before } = this.probe
      if (avg > before * MUST_IMPROVE) {
        // Not clearly faster yet: try one level lower still. But when the card is idle most of each
        // frame, two levels are enough to know that drawing less won't help.
        const pointless = this.level >= from + IDLE_CARD_STEPS && gpu < avg * IDLE_CARD
        if (this.level < MAX_QUALITY_LEVEL && !pointless) {
          this.set(this.level + 1, now, false)
          return
        }
        // Lowering didn't help: go back and accept this frame time as the limit.
        this.probe = null
        this.setCeiling(Math.max(this.ceiling, Math.min(avg, before)))
        this.blockedUntil.delete(from)
        this.retryWait.delete(from)
        this.fails.delete(from)
        this.fastWindows = 0
        this.set(from, now)
        this.reason = `grens van het toestel (~${(1000 / this.ceiling).toFixed(0)} fps)`
        console.info(`Quality back to level ${from}: lowering did not help (${before.toFixed(0)} -> ${avg.toFixed(0)} ms), the device limits frames to about ${this.ceiling.toFixed(0)} ms`)
        return
      }
      this.probe = null
      this.storage.setItem(STORAGE_KEY, String(this.level))
      if (this.level > this.worstShown) {
        this.worstShown = this.level
        this.hooks.notify(tr('Grafische details verlaagd voor een vlotter spel'))
      }
    }
    // The device got faster than its old limit (e.g. plugged in again): forget the limit.
    if (!halfRate && this.ceiling > 0 && avg < this.ceiling * 0.8) this.setCeiling(0)
    // A screen (or browser) that shows fewer than 60 frames a second: keeping up with it is smooth.
    // At the 30-per-second level the same holds for its own rhythm (e.g. 24 per second on a 48 Hz
    // screen), as long as that is at least 20 frames a second.
    const fastMs = Math.max(halfRate ? FAST_MS_HALF_RATE : FAST_MS, screen * 1.08, this.ceiling * 1.06)
    if (avg > slowMs) {
      this.fastWindows = 0
      if (this.level >= MAX_QUALITY_LEVEL) return
      // One slow window may be a busy moment: lower only when it comes back soon, or is very slow.
      if (avg <= slowMs * VERY_SLOW && count(SLOW_OF, (w) => w.slow) < SLOW_WINDOWS) return
      this.failed(this.level, now)
      this.probe = { from: this.level, avg }
      this.set(this.level + 1, now, false)
      this.reason = `te traag (${avg.toFixed(0)} ms per beeld)`
      console.info(`Quality lowered automatically to level ${this.level} (average ${avg.toFixed(0)} ms per frame)`)
      return
    }
    // Not too slow: after a few such windows, try one level better, and keep it when it runs about
    // as fast (checked on the next window). Below the screen's full rate the drawing may not be
    // what holds it back (another program, the browser), so better levels are tried there too.
    const fast = avg < fastMs
    this.fastWindows++
    if (this.fastWindows < FAST_WINDOWS || this.level <= this.best) return
    // Only at a stoppage: the switch may cost a hitch. Smooth windows keep counting meanwhile.
    if (!this.calm) return
    const better = this.level - 1
    // Ultra costs extra drawing for a nicer picture: only when frames come at the screen's full rate.
    // Not measured against the device's limit: a browser holding frames to 30 a second (Energy
    // Saver on battery) or a slow processor would otherwise count as smooth enough for ultra.
    const fullRate = avg < Math.max(FAST_MS, screen * 1.08)
    const fullMs = Math.max(FAST_MS, screen * 1.08)
    if (better === ULTRA_LEVEL && !fullRate) {
      this.ultraNote = `ultra: beelden niet op tijd (${avg.toFixed(1)} ms, nodig < ${fullMs.toFixed(1)} ms)`
      return
    }
    // ... and only when the card's time shows room for ultra's extra work (unknown: no room).
    const ultraCost = this.hooks.ultraCost()
    if (better === ULTRA_LEVEL && !(gpu * ultraCost <= budget * ULTRA_ROOM)) {
      this.ultraNote = Number.isNaN(gpu)
        ? 'ultra: kaart niet meetbaar'
        : `ultra: te weinig ruimte op de kaart (${gpu.toFixed(1)} ms x ${ultraCost.toFixed(1)}, ruimte ${(budget * ULTRA_ROOM).toFixed(1)} ms)`
      return
    }
    if (now < (this.blockedUntil.get(better) ?? 0)) {
      if (better === ULTRA_LEVEL) this.ultraNote = 'ultra: was te zwaar, straks opnieuw'
      return
    }
    if ((this.fails.get(better) ?? 0) >= (better === ULTRA_LEVEL ? MAX_ULTRA_FAILS : MAX_FAILS)) {
      if (better === ULTRA_LEVEL) this.ultraNote = 'ultra: was te zwaar, niet meer bij dit bezoek'
      return
    }
    if (better === ULTRA_LEVEL) this.ultraNote = ''
    this.fastWindows = 0
    this.trial = { from: this.level, avg }
    this.set(better, now, false)
    this.reason = fast ? `vlot (${avg.toFixed(0)} ms per beeld)` : `hogere stand proberen (${avg.toFixed(0)} ms per beeld)`
    console.info(`Quality ${fast ? 'raised' : 'trying'} level ${this.level}`)
  }

  /**
   * Test site only: one level better (`delta` -1) or worse (+1) by hand, within what this device may
   * use. From then on the level stays put (no automatic changes) until the page is loaded again;
   * it is not saved, so the next visit starts from the automatic level. Returns whether it changed.
   */
  step(delta: number, now: number): boolean {
    if (this.locked) return false
    const level = Math.max(this.best, Math.min(MAX_QUALITY_LEVEL, this.level + Math.sign(delta)))
    this.manual = true
    this.reason = 'handmatig'
    this.trial = null
    this.probe = null
    if (level === this.level) return false
    this.set(level, now, false)
    return true
  }

  /** Best level this device may use (ultra on computers, else 0). */
  get bestLevel(): number {
    return this.best
  }

  /** Whether `level` turned out too slow in a match lately (this visit, or remembered for a day). */
  failedLately(level: number): boolean {
    return (this.fails.get(level) ?? 0) > 0
  }

  /** The start check (render/calibrate.ts) tries `level`: switched to, not remembered. */
  preview(level: number, now: number): void {
    this.trial = null
    this.probe = null
    if (level !== this.level) this.set(level, now, false)
  }

  /**
   * The start check chose `level` (`note`: what it measured, for the diagnostics line). It measured
   * the card as it is now: a level it found fitting, and every cheaper one, is no longer held
   * against this device for having been too slow in an earlier match (e.g. with other programs
   * filling the card then), which had kept the next visits low for a day.
   */
  calibrated(level: number, now: number, note: string): void {
    this.trial = null
    this.probe = null
    this.fastWindows = 0
    this.reason = note
    for (const lv of [...this.fails.keys()]) {
      if (lv < level) continue
      this.fails.delete(lv)
      this.blockedUntil.delete(lv)
      this.retryWait.delete(lv)
      this.rememberFail(lv, false)
    }
    this.storage.setItem(CHECKED_KEY, String(level))
    if (level !== this.level) this.set(level, now)
    else this.storage.setItem(STORAGE_KEY, String(level))
  }

  /** Level `level` turned out too slow: retry it after a minute, then not again this visit. */
  private failed(level: number, now: number): void {
    this.rememberFail(level, true)
    const wait = this.retryWait.get(level) ?? FIRST_RETRY_MS
    this.blockedUntil.set(level, now + wait)
    this.retryWait.set(level, wait * RETRY_GROWTH)
    this.fails.set(level, (this.fails.get(level) ?? 0) + 1)
  }

  /** `remember`: false while still trying levels, so leaving mid-try doesn't start the next visit low. */
  private set(level: number, now: number, remember = true): void {
    this.level = level
    this.history = []
    // Switching can cause a hitch (e.g. rebuilding the stadium): don't measure that.
    this.settleUntil = now + 3000
    this.frames = 0
    this.gpuSum = 0
    this.gpuCount = 0
    if (remember) this.storage.setItem(STORAGE_KEY, String(level))
    this.hooks.apply(level)
  }

  private setCeiling(ms: number): void {
    this.ceiling = ms
    if (ms > 0) this.storage.setItem(CEILING_KEY, ms.toFixed(1))
    else this.storage.removeItem(CEILING_KEY)
  }
}
