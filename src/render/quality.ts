/**
 * Automatic graphics quality for older computers and tablets.
 *
 * While playing, the time between frames is measured in windows of about two seconds. A slow
 * window (below about 42 frames per second) switches the next level of drawing work off; a few
 * smooth windows in a row switch one level back on. So the game keeps adapting both ways: when the
 * device gets busy it steps down, when it has room again it steps back up.
 *
 *  -1  ultra, only on computers (not tablets or phones) with room to spare: sharper picture
 *      (more pixels than the screen's own scale) and shadows at twice the resolution
 *   0  everything
 *   1  no real-time shadows (the soft blob shadows under players and ball stay)
 *   2  a little lower resolution (80%)
 *   3  no crowd; players far from the camera drawn simpler
 *   4  simpler lighting on the stadium; resolution 65%
 *   5  drawing at 30 frames per second (the game itself keeps its speed); resolution 50%
 *
 * Each window ignores its slowest 5% of frames, so a few hitches (a goal celebration, switching
 * tabs) don't count as the device being slow.
 *
 * Smooth is measured against what the screen can show: the game learns the shortest steady frame
 * time (the screen's refresh, or a cap the browser sets, e.g. 44 per second), and a device that
 * keeps up with that rhythm counts as smooth even when it is slower than 60 per second.
 *
 * A better level that turned out too slow is tried again after a while (20 s, then 1 min). If it
 * is fine then, it stays; when both retries fail it is not tried again during this visit, so the
 * game doesn't keep stuttering on a level the device can't hold. Ultra gets two tries in all.
 *
 * Every step down is checked. The screen shows frames in fixed steps (60, 30, 20 per second), so
 * one step down does not always help visibly; then the next level is tried, and the next. If even
 * the lowest level is not clearly faster, the drawing work was not the problem: the browser holds
 * the frame rate back itself (Energy Saver on battery, a 30 Hz screen, another busy program). The
 * level goes back to where it was and that frame time is remembered as the device's limit, so
 * the game no longer lowers quality for a limit it cannot change.
 * The current level is remembered on the device, so the next visit starts where it ended.
 */
export const MAX_QUALITY_LEVEL = 5
/** The extra level above "everything" for strong graphics cards. */
export const ULTRA_LEVEL = -1

const STORAGE_KEY = 'fieldhockey.quality'
const CEILING_KEY = 'fieldhockey.qualityCeiling'
const WINDOW_FRAMES = 120
/** Average frame time above this is too slow (ms). At level 5 frames are 33 ms apart on purpose. */
const SLOW_MS = 24
const SLOW_MS_HALF_RATE = 45
/** Average frame time below this counts as smooth (a 60 Hz screen keeping up). */
const FAST_MS = 17.6
const FAST_MS_HALF_RATE = 34.5
/** Smooth windows in a row before trying one level better (about 6 seconds). */
const FAST_WINDOWS = 3
/** Frames of each window left out as hitches (the slowest 5%). */
const HITCHES = Math.round(WINDOW_FRAMES * 0.05)
/** Frame times at or above this can't be told apart from a slow device: no screen limit is assumed. */
const MAX_SCREEN_MS = 23.5
/** A step down must make frames at least this much faster (12%) to count as helping. */
const MUST_IMPROVE = 0.88
const FIRST_RETRY_MS = 20_000
const RETRY_GROWTH = 3
/**
 * A level that turned out too slow this often is not tried again during this visit: the first time
 * it was too slow, then the retries after 20 s and after 1 min.
 */
const MAX_FAILS = 3
/** Ultra is not needed to play: after two tries that were too slow it is left alone. */
const MAX_ULTRA_FAILS = 2
/** A better level tried below the screen's full rate is kept unless frames get this much slower (10%). */
const TRIAL_SLOWER = 1.1

export interface QualityHooks {
  /** Apply a level (0 = full quality). */
  apply(level: number): void
  /** Tell the player something changed (short message). */
  notify(text: string): void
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
  /** Shortest steady frame time seen (the screen's rhythm), from the fastest tenth of each window. */
  private screenMs = Infinity
  /** Frame time steadily reached at the 30-per-second level (every 2nd or 3rd refresh). */
  private halfRateMs = Infinity
  /** Level fixed through the address (?kwaliteit=... or ?fps=...): no automatic changes. */
  readonly locked: boolean
  /** Shortest time between two drawn frames from ?fps=... (0 = no cap), for tests that should stay light. */
  private readonly capMs: number
  /** Why the level last changed, for the diagnostics line. */
  reason = 'start'

  /** The screen's refresh rate as measured (0 = not known yet). */
  get screenHz(): number {
    return Number.isFinite(this.screenMs) ? 1000 / this.screenMs : 0
  }
  /** Trying one level better from `from`, where frames took `avg` ms (not at the screen's full rate). */
  private trial: { from: number; avg: number } | null = null
  /** Stepping down from level `from`, where frames took `avg` ms: has a lower level helped yet? */
  private probe: { from: number; avg: number } | null = null
  /** Frame time the device can't get below whatever we draw (0 = none seen). */
  private ceiling = Number(localStorage.getItem(CEILING_KEY)) || 0

  /** Best level this device may use: ultra on computers, "everything" on tablets and phones. */
  private readonly best: number

  /**
   * `allowUltra`: computers only. Ultra is only reached when the game already runs at the screen's
   * full rate; it stays when it keeps that up.
   */
  constructor(private readonly hooks: QualityHooks, allowUltra: boolean) {
    this.best = allowUltra ? ULTRA_LEVEL : 0
    // ?kwaliteit=0 (to 5) fixes the level for testing: no automatic changes then.
    const params = new URLSearchParams(location.search)
    const forced = params.get('kwaliteit')
    // ?fps=30 caps the drawn frames (20 to 240), mainly for automated tests. Below 20 the match
    // itself would slow down (a step is at most 50 ms). Like the level, the rate is a test setting,
    // so the capped frames must not count as "too slow": no automatic changes then either. The
    // limit is 3/4 of a frame, for the same reason as at the lowest level (see shouldDraw).
    const fps = Number(params.get('fps'))
    this.capMs = fps > 0 ? 750 / Math.max(20, Math.min(240, fps)) : 0
    this.locked = (forced !== null && forced !== '') || this.capMs > 0
    const saved = forced ?? localStorage.getItem(STORAGE_KEY)
    const n = saved === 'ultra' ? ULTRA_LEVEL : Number(saved)
    this.level = Number.isFinite(n) ? Math.max(this.best, Math.min(MAX_QUALITY_LEVEL, Math.round(n))) : 0
    this.worstShown = this.level
    this.settleUntil = performance.now() + 6000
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
    const gap = Math.max(this.level < 5 ? 0 : 25, this.capMs)
    if (gap === 0) return true
    if (now - this.lastDraw < gap) return false
    this.lastDraw = now
    return true
  }

  /** Call once per drawn frame while a match is being played. */
  sample(now: number, frameMs: number): void {
    if (this.locked || now < this.settleUntil) return
    this.times[this.frames++] = Math.min(frameMs, 100)
    if (this.frames < WINDOW_FRAMES) return
    this.frames = 0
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
      localStorage.setItem(STORAGE_KEY, String(this.level))
      this.reason = `hogere stand even vlot (${before.toFixed(0)} -> ${avg.toFixed(0)} ms)`
      console.info(`Quality kept at level ${this.level}: as smooth as level ${from}`)
    }
    if (this.probe) {
      const { from, avg: before } = this.probe
      if (avg > before * MUST_IMPROVE) {
        // Not clearly faster yet: try one level lower still.
        if (this.level < MAX_QUALITY_LEVEL) {
          this.set(this.level + 1, now, false)
          return
        }
        // Even the lowest level didn't help: go back and accept this frame time as the limit.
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
      localStorage.setItem(STORAGE_KEY, String(this.level))
      if (this.level > this.worstShown) {
        this.worstShown = this.level
        this.hooks.notify('Grafische details verlaagd voor een vlotter spel')
      }
    }
    // The device got faster than its old limit (e.g. plugged in again): forget the limit.
    if (!halfRate && this.ceiling > 0 && avg < this.ceiling * 0.8) this.setCeiling(0)
    // A screen (or browser) that shows fewer than 60 frames a second: keeping up with it is smooth.
    // At the 30-per-second level the same holds for its own rhythm (e.g. 24 per second on a 48 Hz
    // screen), as long as that is at least 20 frames a second.
    const screen = halfRate ? (this.halfRateMs <= 50 ? this.halfRateMs : 0) : this.screenMs < MAX_SCREEN_MS ? this.screenMs : 0
    const slowMs = Math.max(halfRate ? SLOW_MS_HALF_RATE : SLOW_MS, screen * 1.25, this.ceiling * 1.25)
    const fastMs = Math.max(halfRate ? FAST_MS_HALF_RATE : FAST_MS, screen * 1.08, this.ceiling * 1.06)
    if (avg > slowMs) {
      this.fastWindows = 0
      if (this.level >= MAX_QUALITY_LEVEL) return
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
    const better = this.level - 1
    // Ultra costs extra drawing for a nicer picture: only when frames come at the screen's full rate.
    if (better === ULTRA_LEVEL && !fast) return
    if (now < (this.blockedUntil.get(better) ?? 0)) return
    if ((this.fails.get(better) ?? 0) >= (better === ULTRA_LEVEL ? MAX_ULTRA_FAILS : MAX_FAILS)) return
    this.fastWindows = 0
    this.trial = { from: this.level, avg }
    this.set(better, now, false)
    this.reason = fast ? `vlot (${avg.toFixed(0)} ms per beeld)` : `hogere stand proberen (${avg.toFixed(0)} ms per beeld)`
    console.info(`Quality ${fast ? 'raised' : 'trying'} level ${this.level}`)
  }

  /** Level `level` turned out too slow: retry it after 20 s, then after 1 min, then not again. */
  private failed(level: number, now: number): void {
    const wait = this.retryWait.get(level) ?? FIRST_RETRY_MS
    this.blockedUntil.set(level, now + wait)
    this.retryWait.set(level, wait * RETRY_GROWTH)
    this.fails.set(level, (this.fails.get(level) ?? 0) + 1)
  }

  /** `remember`: false while still trying levels, so leaving mid-try doesn't start the next visit low. */
  private set(level: number, now: number, remember = true): void {
    this.level = level
    // Switching can cause a hitch (e.g. rebuilding the stadium): don't measure that.
    this.settleUntil = now + 3000
    this.frames = 0
    if (remember) localStorage.setItem(STORAGE_KEY, String(level))
    this.hooks.apply(level)
  }

  private setCeiling(ms: number): void {
    this.ceiling = ms
    if (ms > 0) localStorage.setItem(CEILING_KEY, ms.toFixed(1))
    else localStorage.removeItem(CEILING_KEY)
  }
}
