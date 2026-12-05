import { nextMatch, newTournament, parseTournament, recordResult, standings, teamLabel, type Tournament, type TournamentSettings } from './tournament'
import { TournamentView } from '../ui/tournament-view'
import { CATEGORIES } from '../sim/category'
import { DIFFICULTIES } from '../sim/difficulty'
import type { OpponentId } from '../sim/teams'
import type { Match } from '../sim/match'
import type { Game } from './context'

const STORE = 'fieldhockey.tournament'

/**
 * The tournament in the menu and around its matches: starting one, playing Gantoise's next match,
 * and putting in the result at full time. Kept on this device.
 */
export class Cup {
  private t: Tournament | null
  private readonly view: TournamentView
  /** A tournament match is under way. */
  playing = false

  constructor(
    private readonly g: Game,
    private readonly hooks: { play(settings: TournamentSettings, opponent: OpponentId, final: boolean): void },
  ) {
    this.t = parseTournament(localStorage.getItem(STORE))
    this.view = new TournamentView(g.hud.slot('tournament'), {
      onNew: () => {
        const s = g.settings
        this.t = newTournament({ category: s.category, mode: s.mode, difficulty: s.difficulty })
        this.save()
        this.render()
      },
      onPlay: () => this.play(),
      onStop: () => {
        if (!window.confirm('Het toernooi stoppen? De stand gaat verloren.')) return
        this.t = null
        this.save()
        this.render()
      },
    })
  }

  private save(): void {
    if (this.t) localStorage.setItem(STORE, JSON.stringify(this.t))
    else localStorage.removeItem(STORE)
  }

  render(): void {
    const s = this.g.settings
    this.view.render(this.t, `${CATEGORIES[s.category].label} · ${s.mode === 'indoor' ? 'zaal' : 'veld'} · ${DIFFICULTIES[s.difficulty].label}`, this.g.hud.loading)
  }

  /** Play Gantoise's next match (Enter on the sheet, or the button). */
  play(): void {
    const t = this.t
    const next = t ? nextMatch(t) : null
    if (!t || !next || next.away === 'gantoise') {
      if (!t || t.stage === 'done') this.view.render(null, '', false)
      return
    }
    this.playing = true
    this.hooks.play(t.settings, next.away, t.stage === 'final')
  }

  /** The tournament is over and Gantoise won it. */
  get won(): boolean {
    return this.t?.stage === 'done' && this.t.champion === 'gantoise'
  }

  /** Full time of a tournament match: put in the result. Returns the news for the end screen. */
  finish(match: Match): string {
    this.playing = false
    const t = this.t
    if (!t) return ''
    const wasFinal = t.stage === 'final'
    recordResult(t, [match.score[0], match.score[1]], match.shootoutScore)
    this.save()
    if (t.stage === 'done') {
      if (t.champion === 'gantoise') return '🏆 Gantoise wint het toernooi!'
      return wasFinal ? `${teamLabel(t.champion ?? 'gantoise')} wint de finale. Net niet!` : `Gantoise haalt de finale niet. ${teamLabel(t.champion ?? 'gantoise')} wint het toernooi.`
    }
    if (t.stage === 'final') {
      const opp = t.final?.away
      return opp ? `Naar de finale, tegen ${teamLabel(opp)}!` : 'Naar de finale!'
    }
    const table = standings(t)
    const pos = table.findIndex((r) => r.team === 'gantoise') + 1
    const pts = table[pos - 1]?.points ?? 0
    return `Gantoise staat ${pos}e in de groep met ${pts} ${pts === 1 ? 'punt' : 'punten'}.`
  }
}
