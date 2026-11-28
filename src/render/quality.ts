/**
 * Automatic graphics quality for older computers and tablets.
 *
 * While playing, the time between frames is measured in windows of about two seconds. A slow
 * window (below about 42 frames per second) switches the next level of drawing work off; a few
 * smooth windows in a row switch one level back on. So the game keeps adapting both ways: when the
 * device gets busy it steps down, when it has room again it steps back up.
 *
 *   0  everything
 *   1  no real-time shadows (the soft blob shadows under players and ball stay)
 *   2  a little lower resolution (80%)
 *   3  no crowd; players far from the camera drawn simpler
 *   4  simpler lighting on the stadium; resolution 65%
 *   5  drawing at 30 frames per second (the game itself keeps its speed); resolution 50%
 *
 * To avoid switching back and forth, a level that just proved too slow is only retried after a
 * wait, and that wait doubles each time the level fails again (15 s, 30 s, 1 min, ... up to 4 min).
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
/** A step down must make frames at least this much faster (12%) to count as helping. */
const MUST_IMPROVE = 0.88
const FIRST_RETRY_MS = 15_000
const MAX_RETRY_MS = 240_000

export interface QualityHooks {
  /** Apply a level (0 = full quality). */
  apply(level: number): void
  /** Tell the player something changed (short message). */
  notify(text: string): void
}

export class AutoQuality {
  level = 0
  private frames = 0
  private total = 0
  private settleUntil = 0
  private fastWindows = 0
  private lastDraw = 0
  /** Lowest quality reached this session: the message is only shown when it gets lower still. */
  private worstShown = 0
  /** Per level: not retried before this time (after it turned out too slow). */
  private readonly blockedUntil = new Map<number, number>()
  /** Per level: how long the next wait will be if it fails again. */
  private readonly retryWait = new Map<number, number>()
  /** Stepping down from level `from`, where frames took `avg` ms: has a lower level helped yet? */
  private probe: { from: number; avg: number } | null = null
  /** Frame time the device can't get below whatever we draw (0 = none seen). */
  private ceiling = Number(localStorage.getItem(CEILING_KEY)) || 0

  constructor(private readonly hooks: QualityHooks) {
    const forced = new URLSearchParams(location.search).get('kwaliteit')
    const saved = forced ?? localStorage.getItem(STORAGE_KEY)
    const n = Number(saved)
    this.level = Number.isFinite(n) ? Math.max(0, Math.min(MAX_QUALITY_LEVEL, Math.round(n))) : 0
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
   * 25-29 fps, which then never counted as smooth.
   */
  shouldDraw(now: number): boolean {
    if (this.level < 5) return true
    if (now - this.lastDraw < 25) return false
    this.lastDraw = now
    return true
  }

  /** Call once per drawn frame while a match is being played. */
  sample(now: number, frameMs: number): void {
    if (now < this.settleUntil) return
    this.frames++
    this.total += Math.min(frameMs, 100)
    if (this.frames < WINDOW_FRAMES) return
    const avg = this.total / this.frames
    this.frames = 0
    this.total = 0
    const halfRate = this.level === MAX_QUALITY_LEVEL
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
        this.fastWindows = 0
        this.set(from, now)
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
    const slowMs = Math.max(halfRate ? SLOW_MS_HALF_RATE : SLOW_MS, this.ceiling * 1.25)
    const fastMs = Math.max(halfRate ? FAST_MS_HALF_RATE : FAST_MS, this.ceiling * 1.06)
    if (avg > slowMs) {
      this.fastWindows = 0
      if (this.level >= MAX_QUALITY_LEVEL) return
      // This level is too heavy right now: block it for a while, longer each time it fails.
      const wait = this.retryWait.get(this.level) ?? FIRST_RETRY_MS
      this.blockedUntil.set(this.level, now + wait)
      this.retryWait.set(this.level, Math.min(MAX_RETRY_MS, wait * 2))
      this.probe = { from: this.level, avg }
      this.set(this.level + 1, now, false)
      console.info(`Quality lowered automatically to level ${this.level} (average ${avg.toFixed(0)} ms per frame)`)
      return
    }
    const fast = avg < fastMs
    this.fastWindows = fast ? this.fastWindows + 1 : 0
    if (this.fastWindows < FAST_WINDOWS || this.level === 0) return
    const better = this.level - 1
    if (now < (this.blockedUntil.get(better) ?? 0)) return
    this.fastWindows = 0
    this.set(better, now)
    console.info(`Quality raised to level ${this.level}`)
  }

  /** `remember`: false while still trying levels, so leaving mid-try doesn't start the next visit low. */
  private set(level: number, now: number, remember = true): void {
    this.level = level
    // Switching can cause a hitch (e.g. rebuilding the stadium): don't measure that.
    this.settleUntil = now + 3000
    this.frames = 0
    this.total = 0
    if (remember) localStorage.setItem(STORAGE_KEY, String(level))
    this.hooks.apply(level)
  }

  private setCeiling(ms: number): void {
    this.ceiling = ms
    if (ms > 0) localStorage.setItem(CEILING_KEY, ms.toFixed(1))
    else localStorage.removeItem(CEILING_KEY)
  }
}
