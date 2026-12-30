import { store } from './storage'
import { nextMatch, newTournament, parseTournament, recordResult, standings, teamLabel, type Tournament, type TournamentSettings } from './tournament'
import { TournamentView } from '../ui/tournament-view'
import { CATEGORIES } from '../sim/category'
import { DIFFICULTIES } from '../sim/difficulty'
import type { OpponentId } from '../sim/teams'
import type { Match } from '../sim/match'
import type { Game } from './context'
import { t as tr } from '../i18n/i18n'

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
    this.t = parseTournament(store.getItem(STORE))
    this.view = new TournamentView(g.hud.slot('tournament'), {
      onNew: () => {
        const s = g.settings
        this.t = newTournament({ category: s.category, mode: s.mode, difficulty: s.difficulty })
        this.save()
        this.render()
      },
      onPlay: () => this.play(),
      onStop: () => {
        if (!window.confirm(tr('Het toernooi stoppen? De stand gaat verloren.'))) return
        this.t = null
        this.save()
        this.render()
      },
    })
  }

  private save(): void {
    if (this.t) store.setItem(STORE, JSON.stringify(this.t))
    else store.removeItem(STORE)
  }

  render(): void {
    const s = this.g.settings
    this.view.render(this.t, `${CATEGORIES[s.category].label} · ${s.mode === 'indoor' ? tr('zaal') : tr('veld')} · ${DIFFICULTIES[s.difficulty].label}`, this.g.hud.loading)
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
      if (t.champion === 'gantoise') return tr('🏆 Gantoise wint het toernooi!')
      return wasFinal ? tr('{team} wint de finale. Net niet!', { team: teamLabel(t.champion ?? 'gantoise') }) : tr('Gantoise haalt de finale niet. {team} wint het toernooi.', { team: teamLabel(t.champion ?? 'gantoise') })
    }
    if (t.stage === 'final') {
      const opp = t.final?.away
      return opp ? tr('Naar de finale, tegen {team}!', { team: teamLabel(opp) }) : tr('Naar de finale!')
    }
    const table = standings(t)
    const pos = table.findIndex((r) => r.team === 'gantoise') + 1
    const pts = table[pos - 1]?.points ?? 0
    return tr(pts === 1 ? 'Gantoise staat {pos}e in de groep met {n} punt.' : 'Gantoise staat {pos}e in de groep met {n} punten.', { pos, n: pts })
  }
}
