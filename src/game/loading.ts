/**
 * The loading line under the teams: one percentage from opening the page until the start buttons
 * free up, over three steps (the players, the scenery, the start check), so no step stands still.
 *
 * What can be counted is counted (the files of a download, the graphics programs prepared); a step
 * is split into such parts, each with its share of the step. Between counts the step also creeps on
 * with the time it has taken against the time it is expected to take (fast at first, slower as it
 * runs over), so a step whose work can't be counted (the stadium's shadows on the pitch, or a
 * preparation on WebGL, which reports nothing) still moves. Neither ever brings a step to its end:
 * only its own end does. Each step's expected time, and its share of the whole line, come from the
 * last visit on this device (stored at the end), or from defaults measured on a Quadro T2000.
 *
 * Plain logic with the clock passed in (tested in gametest.ts); startup.ts drives it and shows it.
 */

export interface LoadStep {
  id: string
  /** The line's text while this step runs (the percentage is added). */
  text: string
  /** Expected duration (ms) without a remembered one. */
  expectMs: number
  /** Countable parts and their shares of the step (summing to at most 1); the rest goes by time. */
  parts?: Record<string, number>
}

/** How far the time alone takes a step's uncounted rest: never all of it. */
const TIME_CAP = 0.92
/** A step short of its end stops here, even with every part counted (something may still follow). */
const STEP_MAX = 0.97
/** A remembered duration counts within these bounds (ms): a fluke visit doesn't stretch the line. */
const EXPECT_MIN = 300
const EXPECT_MAX = 30_000

interface StepState {
  spec: LoadStep
  expectMs: number
  share: number
  began: number | null
  ended: number | null
  parts: Map<string, number>
}

export class LoadProgress {
  private readonly steps: StepState[]
  private shown = 0

  /** `remembered`: each step's duration on the last visit (ms), see `durations`. */
  constructor(steps: LoadStep[], remembered: Record<string, number> | null = null) {
    const expect = (s: LoadStep) => {
      const r = remembered?.[s.id]
      return typeof r === 'number' && Number.isFinite(r) ? Math.min(EXPECT_MAX, Math.max(EXPECT_MIN, r)) : s.expectMs
    }
    const total = steps.reduce((sum, s) => sum + expect(s), 0)
    this.steps = steps.map((spec) => ({ spec, expectMs: expect(spec), share: expect(spec) / total, began: null, ended: null, parts: new Map() }))
  }

  private step(id: string): StepState | undefined {
    return this.steps.find((s) => s.spec.id === id)
  }

  /** Step `id` starts (the ones before it are taken as done). */
  begin(id: string, now: number): void {
    const i = this.steps.findIndex((s) => s.spec.id === id)
    if (i < 0) return
    for (let k = 0; k < i; k++) this.end(this.steps[k].spec.id, now)
    if (this.steps[i].began === null) this.steps[i].began = now
  }

  /** A countable part of step `id` is this far (0..1); it never goes back. */
  part(id: string, part: string, fraction: number): void {
    const s = this.step(id)
    if (!s || !s.spec.parts?.[part] || !Number.isFinite(fraction)) return
    s.parts.set(part, Math.max(s.parts.get(part) ?? 0, Math.min(1, Math.max(0, fraction))))
  }

  /** Step `id` is done (one that never began, e.g. a check skipped, is not timed). */
  end(id: string, now: number): void {
    const s = this.step(id)
    if (!s || s.ended !== null) return
    s.ended = now
  }

  /** How far step `s` is (0..1). */
  private stepFraction(s: StepState, now: number): number {
    if (s.ended !== null) return 1
    if (s.began === null) return 0
    let counted = 0
    for (const [part, share] of Object.entries(s.spec.parts ?? {})) counted += share * (s.parts.get(part) ?? 0)
    // The time's share: 1 - e^-t reaches 63% of the rest at the expected time, 86% at twice that.
    const t = Math.max(0, now - s.began) / s.expectMs
    const byTime = TIME_CAP * (1 - Math.exp(-t))
    return Math.min(STEP_MAX, counted + (1 - counted) * byTime)
  }

  /** The whole line now (0..1, never going back) and the text of the step under way. */
  at(now: number): { fraction: number; text: string } {
    let f = 0
    let text = this.steps[0]?.spec.text ?? ''
    for (const s of this.steps) {
      f += s.share * this.stepFraction(s, now)
      if (s.began !== null) text = s.spec.text
    }
    this.shown = Math.max(this.shown, Math.min(1, f))
    return { fraction: this.shown, text }
  }

  /**
   * What to remember for the next visit: each finished step's duration (ms), halfway between this
   * visit's and the one remembered before, so one slow visit (a first one without the browser's
   * caches, a start check that tried several levels) doesn't throw the next line out.
   */
  remember(before: Record<string, number> | null): Record<string, number> {
    const out: Record<string, number> = { ...before }
    for (const [id, ms] of Object.entries(this.durations())) {
      const old = before?.[id]
      out[id] = typeof old === 'number' && Number.isFinite(old) ? Math.round((old + ms) / 2) : ms
    }
    return out
  }

  /** Each finished step's duration (ms). */
  durations(): Record<string, number> {
    const out: Record<string, number> = {}
    for (const s of this.steps) if (s.began !== null && s.ended !== null) out[s.spec.id] = Math.round(s.ended - s.began)
    return out
  }
}
