import type { Match } from '../sim/match'
import { INTRO } from '../sim/ceremony'
import type { Player } from '../sim/types'

/**
 * The line-up card during the walk-out: both teams' players on the pitch (keeper first, then by
 * shirt number), in a band at the bottom of the screen while the teams stand in line, and a hint
 * that a press skips the walk-out.
 */
const esc = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

export class LineupCard {
  private readonly el: HTMLElement
  private readonly hint: HTMLElement
  /** The match time the card was filled for (a new walk-out fills it again). */
  private filled = false

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div')
    this.el.className = 'lineup'
    this.hint = document.createElement('div')
    this.hint.className = 'introskip'
    parent.append(this.el, this.hint)
  }

  /** Every frame: show the card during the line-up, the skip hint during the whole walk-out. */
  update(match: Match, device: 'keyboard' | 'gamepad' | 'touch', menuOpen: boolean): void {
    const t = menuOpen ? -1 : match.introAt
    const card = t >= INTRO.walkTo - 0.8 && t < INTRO.lineTo
    if (card && !this.filled) this.fill(match)
    if (t < 0) this.filled = false
    this.el.classList.toggle('show', card)
    const hint = t >= 0 && t < INTRO.total - 0.5
    if (hint && !this.hint.classList.contains('show')) {
      this.hint.textContent = device === 'touch' ? 'Tik op GROND om meteen te beginnen' : device === 'gamepad' ? 'Druk op A om meteen te beginnen' : 'Druk op spatie om meteen te beginnen'
    }
    this.hint.classList.toggle('show', hint)
    document.getElementById('app')?.classList.toggle('intro', t >= 0)
  }

  private fill(match: Match): void {
    this.filled = true
    const team = (id: 0 | 1) => {
      const players = match.players
        .filter((p) => p.team === id && !match.isParked(p.index))
        .sort((a, b) => (a.role === 'GK' ? -1 : b.role === 'GK' ? 1 : a.number - b.number))
      const row = (p: Player) => `<li><span class="n">${p.number}</span>${esc(p.name)}${p.role === 'GK' ? ' <em>keeper</em>' : ''}</li>`
      return `<div class="lu ${id === 1 ? 'away' : ''}"><h3>${esc(match.teamName(id))}</h3><ul>${players.map(row).join('')}</ul></div>`
    }
    this.el.innerHTML = `<small>Opstelling</small><div class="lucols">${team(0)}${team(1)}</div>`
  }
}
