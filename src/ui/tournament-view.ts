import { esc } from './escape'
import { css, OPPONENTS } from '../sim/teams'
import { CATEGORIES } from '../sim/category'
import { DIFFICULTIES } from '../sim/difficulty'
import { matchDay, nextMatch, standings, teamLabel, winnerOf, type TeamKey, type TMatch, type Tournament } from '../game/tournament'
import { t as tr } from '../i18n/i18n'

/**
 * The tournament sheet: start one, follow the group table and the match days, play the next
 * match, and the cup at the end.
 */

function kit(team: TeamKey): string {
  if (team === 'gantoise') return '<span class="kit" style="background:#6cc0f0;border-color:#ffffff"></span>'
  const o = OPPONENTS[team]
  return `<span class="kit" style="background:${css(o.shirt)};border-color:${css(o.trim)}"></span>`
}

function result(x: TMatch): string {
  const name = (t: TeamKey) => esc(teamLabel(t).split(' ').pop() ?? '')
  if (!x.score) return `${name(x.home)} – ${name(x.away)}`
  const so = x.shootout ? ` (so ${x.shootout[0]}–${x.shootout[1]})` : ''
  return `${name(x.home)} ${x.score[0]}–${x.score[1]} ${name(x.away)}${so}`
}

export class TournamentView {
  constructor(
    private readonly el: HTMLElement,
    private readonly handlers: { onNew(): void; onPlay(): void; onStop(): void },
  ) {
    el.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest('[data-tour]') as HTMLElement | null
      if (!t) return
      if (t.dataset.tour === 'new') this.handlers.onNew()
      else if (t.dataset.tour === 'play') this.handlers.onPlay()
      else if (t.dataset.tour === 'stop') this.handlers.onStop()
    })
  }

  /** `t` null: no tournament under way. `settings` describes what a new one would be. */
  render(t: Tournament | null, settings: string, loading: boolean): void {
    const dis = loading ? 'disabled' : ''
    if (!t) {
      this.el.innerHTML = `
        <h2>${tr('Toernooi')}</h2>
        <div class="tcup">🏆</div>
        <p>${tr('Gantoise en drie andere ploegen in één groep: iedereen speelt één keer tegen iedereen. De <b>twee besten</b> spelen de <b>finale</b>; is het daar gelijk, dan beslist een <b>shoot-out</b>.')}</p>
        <p>${tr('Speelt met: <b>{what}</b>. Kies links de leeftijd, de spelvorm en het niveau voor je begint.', { what: esc(settings) })}</p>
        <div class="actions"><button class="primary" data-tour="new" data-waitload ${dis}>${tr('Start toernooi')}</button></div>`
      return
    }
    const table = standings(t)
    const rows = table
      .map(
        (r, i) =>
          `<tr class="${r.team === 'gantoise' ? 'home' : ''} ${i < 2 && t.stage !== 'group' ? 'through' : ''}"><td>${i + 1}</td><td class="tn">${kit(r.team)}${esc(teamLabel(r.team))}</td><td>${r.played}</td><td>${r.won}</td><td>${r.drawn}</td><td>${r.lost}</td><td>${r.goalsFor}–${r.goalsAgainst}</td><td><b>${r.points}</b></td></tr>`,
      )
      .join('')
    const days = t.rounds.map((round, i) => `<div><b>${tr('Speeldag {n}', { n: i + 1 })}</b>${round.map((x) => `<span>${result(x)}</span>`).join('')}</div>`).join('')
    const final = `<div><b>${tr('Finale')}</b><span>${t.final ? result(t.final) : tr('nr. 1 – nr. 2')}</span></div>`
    const s = t.settings
    const where = `${CATEGORIES[s.category]?.label ?? ''} · ${s.mode === 'indoor' ? tr('zaal') : tr('veld')} · ${DIFFICULTIES[s.difficulty]?.label ?? ''}`
    const next = nextMatch(t)
    let line = ''
    let action = ''
    if (t.stage === 'done') {
      const champ = t.champion ?? (t.final ? winnerOf(t.final) : null)
      const won = champ === 'gantoise'
      line = won ? `<div class="tcup">🏆</div><div class="tnext"><b>${tr('Gantoise wint het toernooi!')}</b></div>` : `<div class="tnext">${champ ? tr('<b>{team}</b> wint het toernooi.', { team: esc(teamLabel(champ)) }) : tr('Het toernooi is voorbij.')}${t.final?.home === 'gantoise' || t.final?.away === 'gantoise' ? ` ${tr('Net niet!')}` : ` ${tr('Gantoise haalde de finale niet.')}`}</div>`
      action = `<button class="primary" data-tour="new" data-waitload ${dis}>${tr('Nieuw toernooi')}</button>`
    } else if (next) {
      const label = t.stage === 'final' ? tr('Finale') : tr('Speeldag {n}', { n: matchDay(t) })
      line = `<div class="tnext">${label}: <b>Gantoise – ${esc(teamLabel(next.away))}</b></div>`
      action = `<button class="primary" data-tour="play" data-waitload ${dis}>${tr(t.stage === 'final' ? 'Speel de finale' : 'Speel de wedstrijd')}</button><button class="secondary" data-tour="stop">${tr('Stoppen')}</button>`
    }
    this.el.innerHTML = `
      <h2>${tr('Toernooi')} <small style="font-size:12px;letter-spacing:0.04em;color:#93a4c4">${esc(where)}</small></h2>
      <table class="ttable"><thead><tr><th></th><th style="text-align:left">${tr('Ploeg')}</th>${['G', 'W', 'GL', 'V', tr('Doel'), tr('Pt')].map((h) => `<th>${tr(h)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>
      <div class="tdays">${days}${final}</div>
      ${line}
      <div class="actions">${action}</div>`
  }
}
