import { stickersForGoals, MatchWatch, type Album, type MatchFacts } from './album'
import type { Game } from './context'
import type { Cup } from './cup'
import type { LocalPlay } from './local-play'
import type { Online } from './online'
import type { RacketMode } from './racket-mode'
import type { Replay } from '../render/replay'
import { category } from '../sim/category'
import type { Match } from '../sim/match'
import { MODE } from '../sim/pitch'
import { POSITION_NAME, PositionCoach } from '../sim/position-coach'
import { playerReport, type PlayerReport } from '../sim/stats'
import { WEATHER } from '../sim/weather'
import type { AlbumView } from '../ui/album-view'
import { FullTime } from '../ui/fulltime'
import { PeriodView } from '../ui/period-view'
import { ZoneIntro } from '../ui/zone-intro'
import { t } from '../i18n/i18n'

/*
 * What a match leaves behind: the statistics screen at full time, the review of the positional play
 * after a period, and the album stickers earned. Also the explanation of the position before it.
 */

export interface MatchEndParts {
  online: Online
  cup: Cup
  racket: RacketMode
  local: LocalPlay
  replay: Replay
  album: Album
  albumView: AlbumView
}

export class MatchEnd {
  readonly fullTime: FullTime
  /** "Mijn speler" on a fixed position: a mark and a tip for the positional play after each period. */
  readonly coach = new PositionCoach()
  private readonly periodView: PeriodView
  /** Before the match on a fixed position: where the position plays, with and without the ball. */
  readonly zoneIntro: ZoneIntro
  readonly albumWatch = new MatchWatch()
  private readonly match: Match

  constructor(
    private readonly g: Game,
    private readonly p: MatchEndParts,
    /** The buttons of the full-time screen. */
    buttons: ConstructorParameters<typeof FullTime>[1],
  ) {
    this.match = g.match
    this.fullTime = new FullTime(g.hud.slot('fulltime'), buttons)
    this.periodView = new PeriodView(g.hud.slot('period'), () => this.closePanel())
    this.zoneIntro = new ZoneIntro(g.hud.slot('zoneintro'), () => this.closePanel())
  }

  /** A panel over the match that makes it wait (the zone explanation, or the review after a period). */
  get panelOpen(): boolean {
    return this.periodView.visible || this.zoneIntro.visible
  }

  hidePanels(): void {
    this.periodView.hide()
    this.zoneIntro.hide()
  }

  closePanel(): void {
    this.hidePanels()
    // The press that closed the panel must not also pass or shoot.
    this.g.swallowNow()
  }

  /** A new match: nothing earned or marked yet. */
  reset(): void {
    this.cupNews = ''
    this.fullTimeStickers = []
    this.matchStickers = []
    this.albumWatch.reset()
    this.coach.reset()
    this.hidePanels()
  }

  /** The tournament news shown at full time of a tournament match ('' otherwise). */
  cupNews = ''
  /** Album stickers earned with the match that just ended. */
  private fullTimeStickers: string[] = []
  /** Stickers earned by goals in the match under way (shown at once, and again at full time). */
  private matchStickers: string[] = []

  /**
   * A goal for the user's team, or a save by its keeper: their stickers (scorer, first goal,
   * hattrick, the keeper's sticker, ...) come in right away.
   */
  goalStickers(): void {
    if (!this.stickersCount()) return
    const me = this.match.userTeam
    const scored = this.match.events.some((e) => (e.kind === 'whistle' && e.signal === 'goal' && e.team === me) || (e.kind === 'save' && this.match.players[e.player]?.team === me))
    if (scored) this.matchStickers.push(...this.g.earn(stickersForGoals(this.matchFacts())))
  }

  /** Does this match earn stickers? Against the computer, alone or together (not against each other). */
  private stickersCount(): boolean {
    return this.p.online.role === null && !this.match.training && !(this.p.local.versus && this.p.local.playing(this.match))
  }

  /** "Mijn speler": the mark for the user's player in the match that just ended. */
  private fullTimeReport: PlayerReport | null = null
  /** "Mijn speler" on a fixed position: the positional-play mark for the match that just ended. */
  private fullTimePosition: { name: string; mark: number } | null = null
  private wasFull = false

  /** The finished match as the album sees it, from the user's side. */
  private matchFacts(): MatchFacts {
    const me = this.match.userTeam
    const them = me === 0 ? 1 : 0
    const so = this.match.shootoutScore
    return {
      score: [this.match.score[me], this.match.score[them]],
      shootout: so ? [so[me], so[them]] : null,
      difficulty: this.match.difficulty.id,
      indoor: MODE.indoor,
      weather: WEATHER.id,
      opponent: this.match.opponent.id,
      scorers: this.match.stats.goalsOf(me),
      savers: this.match.stats.savesOf(me),
      setPieceGoals: this.albumWatch.setPieceGoals,
      trailed: this.albumWatch.trailed,
      category: category().id,
    }
  }

  /** Full time: the statistics screen; in the tournament the result goes in first. */
  frame(): void {
    const full = this.match.phase === 'full' && !this.match.training
    if (full && !this.wasFull) {
      const inCup = this.p.cup.playing
      this.cupNews = inCup ? this.p.cup.finish(this.match) : ''
      // Alone against the computer: the stickers this match earned (shown on the full-time screen).
      this.fullTimeStickers = []
      this.fullTimeReport = null
      this.fullTimePosition = null
      if (this.p.online.role === null && this.match.mySlot >= 0) {
        const p = this.match.players[this.match.mySlot]
        this.fullTimeReport = playerReport(this.match.stats.lineOf(p.team, p.name), p, this.match.score)
        const mark = this.coach.matchMark(this.match)
        if (mark !== null) this.fullTimePosition = { name: POSITION_NAME[p.label] ?? p.label, mark }
      }
      if (this.stickersCount()) {
        // The ones earned by goals during the match first, then the ones the result earns.
        const fresh = this.p.album.recordMatch(this.matchFacts())
        if (inCup && this.p.cup.won) fresh.push(...this.p.album.award(['cup']))
        this.p.albumView.added(fresh)
        this.fullTimeStickers = [...this.matchStickers, ...fresh]
      }
      this.matchStickers = []
    }
    this.wasFull = full
    // The last period's positional play comes first.
    const wanted = full && this.g.menuMode === null && !this.p.replay.playing && !this.p.racket.active && !this.periodView.visible
    if (wanted && !this.fullTime.visible) {
      const guest = this.p.online.role === 'guest'
      this.fullTime.show(this.match, {
        extra: this.cupNews || undefined,
        again: this.cupNews ? null : guest ? null : t('Opnieuw spelen'),
        next: this.cupNews ? t('Verder in het toernooi') : null,
        stickers: this.fullTimeStickers,
        report: this.fullTimeReport,
        position: this.fullTimePosition,
      })
    } else if (!wanted && this.fullTime.visible) this.fullTime.hide()
  }

  /** The end of a quarter or half with "Mijn speler" on a fixed position: how the positional play went. */
  periodFrame(): void {
    if (this.p.online.role !== null || !this.match.locked) return
    if (!this.match.events.some((e) => e.kind === 'whistle' && e.signal === 'end')) return
    const r = this.coach.endPeriod(this.match)
    if (r) this.periodView.show(r, this.g.controls.lastDevice)
  }
}
