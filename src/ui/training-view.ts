import { DRILL_ORDER, DRILLS, type DrillId } from '../sim/drills'
import { formatScore, RANKED, type ScoreEntry } from '../net/scores'

/**
 * The training sheet in the menu: pick one of the five trainings, read what to do, see your best
 * and the online leaderboard for it, and start.
 */
export interface TrainingState {
  drill: DrillId
  /** This device's best for the chosen training (same field/hall and age), or null. */
  best: number | null
  /** The leaderboard: entries, null while loading, 'off' when the server can't be reached. */
  board: ScoreEntry[] | null | 'off'
  /** What the board is for, e.g. "Veld · U10". */
  where: string
  /** The nickname for the leaderboard ('' = none yet). */
  name: string
  /** The player model is still loading: starting waits. */
  loading: boolean
}

const esc = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

export class TrainingView {
  constructor(
    private readonly el: HTMLElement,
    private readonly handlers: { onDrill(id: DrillId): void; onStart(): void; onName(name: string): void },
  ) {
    el.addEventListener('click', (e) => {
      const t = e.target as HTMLElement
      const drill = t.closest('[data-drill]') as HTMLElement | null
      if (drill) this.handlers.onDrill(drill.dataset.drill as DrillId)
      if (t.closest('[data-trainstart]')) this.handlers.onStart()
    })
    el.addEventListener('dblclick', (e) => {
      if ((e.target as HTMLElement).closest('[data-drill]')) this.handlers.onStart()
    })
    el.addEventListener('change', (e) => {
      const input = (e.target as HTMLElement).closest('[data-bname]') as HTMLInputElement | null
      if (input) this.handlers.onName(input.value.trim().slice(0, 16))
    })
    // Typing a name must not steer the menu behind it.
    el.addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement).closest('input')) e.stopPropagation()
    })
  }

  render(s: TrainingState): void {
    const d = DRILLS[s.drill]
    const ranked = RANKED.includes(s.drill)
    const best = s.best !== null && ranked ? `Jouw beste hier: <b>${esc(formatScore(s.drill, s.best))}</b>` : ranked ? 'Nog geen score op dit toestel.' : 'Shoot-out tegen de gekozen tegenstander.'
    let list = ''
    if (s.board === 'off') list = '<div class="empty">Ranglijst niet bereikbaar (alleen online).</div>'
    else if (s.board === null) list = '<div class="empty">Laden…</div>'
    else if (!s.board.length) list = '<div class="empty">Nog niemand: wees de eerste!</div>'
    else {
      list = `<ol>${s.board
        .map((e) => `<li class="${s.name && e.name.toLowerCase() === s.name.toLowerCase() ? 'me' : ''}">${esc(e.name)} — ${esc(formatScore(s.drill, e.score))}</li>`)
        .join('')}</ol>`
    }
    const board = ranked
      ? `<div class="board"><h3><span>Ranglijst · ${esc(s.where)}</span><span>top 10</span></h3>${list}
          <label class="bname">Jouw naam <input data-bname maxlength="16" value="${esc(s.name)}" placeholder="voor de ranglijst" autocomplete="off"></label></div>`
      : ''
    this.el.innerHTML = `
      <h2>Training</h2>
      <div class="drills">${DRILL_ORDER.map((id) => `<button data-drill="${id}" class="${id === s.drill ? 'on' : ''}">${DRILLS[id].label}<small>${DRILLS[id].small}</small></button>`).join('')}</div>
      <p class="drillhelp">${d.help}</p>
      <div class="drillbest">${best}</div>
      ${board}
      <div class="actions"><button class="primary" data-trainstart data-waitload ${s.loading ? 'disabled' : ''}>Start training</button></div>`
  }
}
