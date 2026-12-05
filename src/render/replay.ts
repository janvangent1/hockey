/**
 * Short replay after a goal or a foul, close up and in slow motion at the decisive moment.
 *
 * While playing, the match state is recorded about 30 times a second (the same compact snapshot
 * the multiplayer host sends), keeping the last few seconds. After the whistle, once the umpire
 * has shown the decision, the match is frozen and the recording is played back on a separate
 * copy of the match, so the real match state is never touched. Any button skips it.
 */
import { Match } from '../sim/match'
import { CELEBRATE_SECONDS } from '../sim/ceremony'
import type { SimEvent, UmpireSignal } from '../sim/events'
import type { NetSnapshot } from '../sim/net-snapshot'

/** Recording rate (match seconds between snapshots). */
const RECORD_EVERY = 1 / 30
/** How much is kept (match seconds). */
const KEEP = 7

/** Signals for a foul (ball over a line is not replayed). */
const FOUL_SIGNALS = new Set<UmpireSignal>(['free', 'foot', 'obstruction', 'dangerous', 'corner', 'stroke'])

interface Plan {
  /** Match time of the whistle. */
  at: number
  /** Seconds before and after the whistle to show. */
  before: number
  after: number
  /** Match time when the replay starts (the umpire has shown the decision by then). */
  startAt: number
  /** Where the foul happened (the camera keeps it in view), or null for a goal. */
  spot: { x: number; z: number } | null
}

export class Replay {
  /** The copy of the match the replay is drawn from. */
  readonly view = new Match()
  playing = false
  /** Match time being shown. */
  clock = 0
  /** Playback speed right now (slow motion near the moment). */
  speed = 1
  private frames: { t: number; s: NetSnapshot }[] = []
  private pendingEvents: SimEvent[] = []
  private lastRecord = -Infinity
  private plan: Plan | null = null
  private show: { t: number; s: NetSnapshot }[] = []
  private cur = 0
  /** Match time of the whistle in the replay being shown. */
  private planAt = 0
  /** Where the foul happened during the replay being shown (null for a goal). */
  spot: { x: number; z: number } | null = null

  /** Forget everything (new match, training, multiplayer). */
  reset(): void {
    this.frames = []
    this.pendingEvents = []
    this.lastRecord = -Infinity
    this.plan = null
    this.playing = false
  }

  /** Call every frame the match ran, before the events are cleared. */
  record(match: Match): void {
    // A new match started (its clock begins again): the old recording is no use.
    if (match.time < this.lastRecord) this.reset()
    // The walk-out is no part of a replay.
    if (match.intro) {
      this.frames = []
      return
    }
    for (const e of match.events) {
      this.pendingEvents.push(e)
      if (e.kind === 'whistle' && !this.plan) this.consider(e, match)
    }
    if (match.time - this.lastRecord < RECORD_EVERY) return
    this.lastRecord = match.time
    this.frames.push({ t: match.time, s: match.makeSnapshot(this.pendingEvents) })
    this.pendingEvents = []
    while (this.frames.length && this.frames[0].t < match.time - KEEP) this.frames.shift()
  }

  /** True when a replay is due now: a goal's once the celebration is over (or was skipped). */
  due(match: Match): boolean {
    if (!this.plan) return false
    if (this.plan.spot === null && match.phase === 'goal' && !match.celebrating) return true
    return match.time >= this.plan.startAt
  }

  private consider(e: SimEvent, match: Match): void {
    if (e.signal === 'goal') {
      this.plan = { at: match.time, before: 4.5, after: 0.6, startAt: match.time + CELEBRATE_SECONDS + 0.1, spot: null }
    } else if (e.signal && FOUL_SIGNALS.has(e.signal)) {
      this.plan = { at: match.time, before: 3, after: 0.3, startAt: match.time + 2, spot: { x: e.x ?? match.ball.x, z: e.z ?? match.ball.z } }
    }
  }

  /** Start playing the planned replay. Returns false when there is too little recorded. */
  start(match: Match): boolean {
    const plan = this.plan
    this.plan = null
    if (!plan) return false
    this.show = this.frames.filter((f) => f.t >= plan.at - plan.before && f.t <= plan.at + plan.after)
    if (this.show.length < 30) return false
    this.view.opponent = match.opponent
    this.view.syncShape()
    this.spot = plan.spot
    this.planAt = plan.at
    this.apply(0)
    this.view.savePrevious()
    this.cur = 1
    this.apply(1)
    this.clock = this.show[0].t
    this.playing = true
    return true
  }

  /** Advance the replay by `dt` real seconds. Returns false when it has finished; then call `stop`. */
  update(dt: number): boolean {
    if (!this.playing) return false
    // Full speed in the run-up, slow motion for the last second and a half before the whistle.
    const toMoment = this.planAt - this.clock
    this.speed = toMoment > 1.5 ? 1 : toMoment > -0.2 ? 0.4 : 0.7
    this.clock += dt * this.speed
    const last = this.show.length - 1
    while (this.cur < last && this.show[this.cur].t <= this.clock) {
      this.view.savePrevious()
      this.cur++
      this.apply(this.cur)
    }
    // Finished: the caller stops it (and takes the overlay away).
    if (this.clock >= this.show[last].t) return false
    return true
  }

  /** 0..1 between the previous and the current recorded frame, for smooth drawing. */
  alpha(): number {
    const a = this.show[this.cur - 1].t
    const b = this.show[this.cur].t
    return b > a ? (this.clock - a) / (b - a) : 1
  }

  stop(): void {
    this.playing = false
    this.show = []
    this.view.events.length = 0
  }

  private apply(i: number): void {
    const s = this.show[i].s
    this.view.applySnapshot(s)
    // The player the user steered then (snapshots name it for the guest's benefit otherwise).
    if (s.h[0]?.length) this.view.controlled = s.h[0][0]
    // No whistles in the replay: the umpires should not signal the decision a second time.
    const ev = this.view.events
    for (let k = ev.length - 1; k >= 0; k--) if (ev[k].kind === 'whistle') ev.splice(k, 1)
  }
}
