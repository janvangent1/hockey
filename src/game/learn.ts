import type { DrillId } from '../sim/drills'
import type { Match } from '../sim/match'
import { t } from '../i18n/i18n'

/**
 * "Leer spelen": a first lesson for new players, made of the trainings that exist. First dribble
 * through the gates and score, then pass for a minute, then a match on easy. The tips (tips.ts)
 * show all along, also the ones already learned. Each step starts by itself once the previous one
 * is done; choosing something else in the menu ends the lesson.
 */

export interface LearnStep {
  /** A training, or null for the match at the end. */
  drill: DrillId | null
  label: string
}

export const LEARN_STEPS: readonly LearnStep[] = [
  { drill: 'gates', label: t('dribbelen en scoren') },
  { drill: 'passing', label: t('passen') },
  { drill: null, label: t('een wedstrijd op makkelijk') },
]

/** Seconds to enjoy a finished step (its result is on screen) before the next one starts. */
const NEXT_AFTER = 3.5

export class Learn {
  /** The step under way, or -1 when there is no lesson. */
  step = -1
  /** True while the lesson itself starts a step (so starting it does not end the lesson). */
  starting = false
  private wait = 0
  private goalsBefore = 0

  constructor(
    private readonly hooks: {
      /** Start a training, or (null) the match on easy. */
      begin(drill: DrillId | null): void
      /** The whole lesson is done. */
      finished(): void
    },
  ) {}

  get active(): boolean {
    return this.step >= 0
  }

  start(m: Match): void {
    this.step = 0
    this.begin(m)
  }

  /** "Opnieuw beginnen" in the pause menu: the same step again. */
  again(m: Match): void {
    this.wait = 0
    this.begin(m)
  }

  stop(): void {
    this.step = -1
    this.wait = 0
  }

  /** "Leer spelen · 1/3 · dribbelen en scoren", or '' without a lesson. */
  label(): string {
    const s = LEARN_STEPS[this.step]
    return s ? t('Leer spelen · {step} · {what}', { step: `${this.step + 1}/${LEARN_STEPS.length}`, what: s.label }) : ''
  }

  /** Every frame: is the step done, and is it time for the next one? */
  frame(dt: number, m: Match): void {
    if (!this.active) return
    if (this.wait > 0) {
      this.wait -= dt
      if (this.wait <= 0) {
        this.step++
        this.begin(m)
      }
      return
    }
    const s = LEARN_STEPS[this.step]
    if (!s.drill) {
      if (m.phase === 'full') {
        this.stop()
        this.hooks.finished()
      }
      return
    }
    const done = s.drill === 'gates' ? m.trainingGoals > this.goalsBefore : (m.session?.finishedCount ?? 0) > 0
    if (done) this.wait = NEXT_AFTER
  }

  private begin(m: Match): void {
    const s = LEARN_STEPS[this.step]
    this.starting = true
    try {
      this.hooks.begin(s.drill)
    } finally {
      this.starting = false
    }
    this.goalsBefore = m.trainingGoals
  }
}
