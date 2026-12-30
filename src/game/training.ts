import { store } from './storage'
import { t } from '../i18n/i18n'
import { DRILLS, type DrillId } from '../sim/drills'
import { stickersForTraining } from './album'
import { CATEGORIES } from '../sim/category'
import type { Match } from '../sim/match'
import { boardKey, fetchBoard, RANKED, submitScore, type ScoreEntry } from '../net/scores'
import { TrainingView } from '../ui/training-view'
import type { Game } from './context'

/**
 * The trainings: which one is chosen, the best score on this device, and the online leaderboard.
 * A finished attempt (a lap through the gates, a series of corners, ...) that beats this device's
 * best is stored and, with a nickname, sent to the leaderboard.
 */
export class Training {
  private readonly view: TrainingView
  private board: ScoreEntry[] | null | 'off' = null
  private boardFor = ''
  /** The session (or lap) last seen finished, so each result counts once. */
  private seenSession: unknown = null
  private seenCount = 0
  private seenLap: number | null = null

  constructor(
    private readonly g: Game,
    private readonly start: () => void,
  ) {
    this.view = new TrainingView(g.hud.slot('training'), {
      onDrill: (id) => {
        g.settings.drill = id
        g.settings.save()
        this.render()
      },
      onStart: () => this.start(),
      onName: (name) => {
        g.settings.name = name
        this.render()
      },
    })
  }

  private key(drill: DrillId = this.g.settings.drill): string {
    return boardKey(drill, this.g.settings.mode, this.g.settings.category)
  }

  /** This device's best. The gates keep their old per-field record (before the age mattered). */
  best(drill: DrillId = this.g.settings.drill): number | null {
    const s = this.g.settings
    const key = drill === 'gates' ? (s.mode === 'indoor' ? 'fieldhockey.bestLap.indoor' : 'fieldhockey.bestLap') : `fieldhockey.best.${this.key(drill)}`
    const v = Number(store.getItem(key))
    return Number.isFinite(v) && v > 0 ? v : drill !== 'gates' && store.getItem(key) === '0' ? 0 : null
  }

  private setBest(drill: DrillId, score: number): void {
    const s = this.g.settings
    const key = drill === 'gates' ? (s.mode === 'indoor' ? 'fieldhockey.bestLap.indoor' : 'fieldhockey.bestLap') : `fieldhockey.best.${this.key(drill)}`
    store.setItem(key, String(score))
  }

  /** Draw the sheet; fetch the leaderboard when it is for another training, field or age. */
  render(): void {
    const s = this.g.settings
    const key = this.key()
    if (key !== this.boardFor && RANKED.includes(s.drill)) {
      this.boardFor = key
      this.board = null
      void fetchBoard(key).then((entries) => {
        if (this.boardFor !== key) return
        this.board = entries ?? 'off'
        this.draw()
      })
    }
    this.draw()
  }

  private draw(): void {
    const s = this.g.settings
    this.view.render({
      drill: s.drill,
      best: this.best(),
      board: this.board,
      where: `${s.mode === 'indoor' ? t('zaal') : t('veld')} · ${CATEGORIES[s.category].label}`,
      name: s.name,
      loading: this.g.hud.loading,
    })
  }

  /** Every frame during a training: a finished result is kept, and sent when it is a new best. */
  watch(match: Match): void {
    if (!match.training) return
    const drill = match.drill
    if (drill === 'gates') {
      const lap = match.lastLap
      if (lap !== null && lap !== this.seenLap) {
        this.seenLap = lap
        this.record('gates', Math.round(lap * 10) / 10)
        // The gates keep their colours until the next attempt starts.
        this.g.earn(stickersForTraining('gates', lap, { clean: match.cones.every((c) => c.state === 'done') }))
      }
      return
    }
    const session = match.session
    if (!session) return
    if (session !== this.seenSession) {
      this.seenSession = session
      this.seenCount = session.finishedCount
    }
    if (session.finishedCount !== this.seenCount && session.finished) {
      this.seenCount = session.finishedCount
      if (RANKED.includes(drill)) this.record(drill, session.finished.score)
      // The shoot-out's text is the score, the user's team first ("4–3").
      const [mine, theirs] = session.finished.text.split('–').map(Number)
      this.g.earn(stickersForTraining(drill, session.finished.score, { won: mine > theirs }))
    }
  }

  private record(drill: DrillId, score: number): void {
    const best = this.best(drill)
    const better = best === null || (DRILLS[drill].lowerIsBetter ? score < best : score > best)
    if (!better) return
    this.setBest(drill, score)
    const name = this.g.settings.name
    if (!name || import.meta.env.DEV) return
    const key = this.key(drill)
    void submitScore(key, name, score).then(() => {
      // The board is fetched again the next time the sheet opens.
      if (this.boardFor === key) this.boardFor = ''
    })
  }
}
