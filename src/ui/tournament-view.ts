import { css, OPPONENTS } from '../sim/teams'
import { CATEGORIES } from '../sim/category'
import { DIFFICULTIES } from '../sim/difficulty'
import { matchDay, nextMatch, standings, teamLabel, winnerOf, type TeamKey, type TMatch, type Tournament } from '../game/tournament'

/**
 * The tournament sheet: start one, follow the group table and the match days, play the next
 * match, and the cup at the end.
 */
const esc = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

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
        <h2>Toernooi</h2>
        <div class="tcup">🏆</div>
        <p>Gantoise en drie andere ploegen in één groep: iedereen speelt één keer tegen iedereen. De <b>twee besten</b> spelen de <b>finale</b>; is het daar gelijk, dan beslist een <b>shoot-out</b>.</p>
        <p>Speelt met: <b>${esc(settings)}</b>. Kies links de leeftijd, de spelvorm en het niveau voor je begint.</p>
        <div class="actions"><button class="primary" data-tour="new" data-waitload ${dis}>Start toernooi</button></div>`
      return
    }
    const table = standings(t)
    const rows = table
      .map(
        (r, i) =>
          `<tr class="${r.team === 'gantoise' ? 'home' : ''} ${i < 2 && t.stage !== 'group' ? 'through' : ''}"><td>${i + 1}</td><td class="tn">${kit(r.team)}${esc(teamLabel(r.team))}</td><td>${r.played}</td><td>${r.won}</td><td>${r.drawn}</td><td>${r.lost}</td><td>${r.goalsFor}–${r.goalsAgainst}</td><td><b>${r.points}</b></td></tr>`,
      )
      .join('')
    const days = t.rounds.map((round, i) => `<div><b>Speeldag ${i + 1}</b>${round.map((x) => `<span>${result(x)}</span>`).join('')}</div>`).join('')
    const final = `<div><b>Finale</b><span>${t.final ? result(t.final) : 'nr. 1 – nr. 2'}</span></div>`
    const s = t.settings
    const where = `${CATEGORIES[s.category]?.label ?? ''} · ${s.mode === 'indoor' ? 'zaal' : 'veld'} · ${DIFFICULTIES[s.difficulty]?.label ?? ''}`
    const next = nextMatch(t)
    let line = ''
    let action = ''
    if (t.stage === 'done') {
      const champ = t.champion ?? (t.final ? winnerOf(t.final) : null)
      const won = champ === 'gantoise'
      line = won ? '<div class="tcup">🏆</div><div class="tnext"><b>Gantoise wint het toernooi!</b></div>' : `<div class="tnext">${champ ? `<b>${esc(teamLabel(champ))}</b> wint het toernooi.` : 'Het toernooi is voorbij.'}${t.final?.home === 'gantoise' || t.final?.away === 'gantoise' ? ' Net niet!' : ' Gantoise haalde de finale niet.'}</div>`
      action = `<button class="primary" data-tour="new" data-waitload ${dis}>Nieuw toernooi</button>`
    } else if (next) {
      const label = t.stage === 'final' ? 'Finale' : `Speeldag ${matchDay(t)}`
      line = `<div class="tnext">${label}: <b>Gantoise – ${esc(teamLabel(next.away))}</b></div>`
      action = `<button class="primary" data-tour="play" data-waitload ${dis}>Speel ${t.stage === 'final' ? 'de finale' : 'de wedstrijd'}</button><button class="secondary" data-tour="stop">Stoppen</button>`
    }
    this.el.innerHTML = `
      <h2>Toernooi <small style="font-size:12px;letter-spacing:0.04em;color:#93a4c4">${esc(where)}</small></h2>
      <table class="ttable"><thead><tr><th></th><th style="text-align:left">Ploeg</th><th>G</th><th>W</th><th>GL</th><th>V</th><th>Doel</th><th>Pt</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="tdays">${days}${final}</div>
      ${line}
      <div class="actions">${action}</div>`
  }
}
