import type { PositionReport } from '../sim/position-coach'
import type { Device } from '../sim/types'

/**
 * "Mijn speler": after each quarter (or half) a panel with how well the user kept to their
 * position: a mark out of 10, a bar per thing the position asks for, the job of the position and
 * one tip. The match waits until the panel is closed.
 */

const esc = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

/** "Einde 1e helft", "Einde kwart 3", "Einde wedstrijd". */
export function periodTitle(r: PositionReport): string {
  if (r.period >= r.periods) return 'Einde wedstrijd'
  return r.periods === 2 ? `Einde ${r.period}e helft` : `Einde kwart ${r.period}`
}

/** A mark as the panel shows it: "7,5". */
export const markText = (mark: number): string => String(mark).replace('.', ',')

export class PeriodView {
  private shown = false

  constructor(
    private readonly el: HTMLElement,
    private readonly onClose: () => void,
  ) {
    el.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('[data-pvclose]')) this.onClose()
    })
    // Clicking the panel must not also pass or shoot.
    el.addEventListener('mousedown', (e) => e.stopPropagation())
  }

  get visible(): boolean {
    return this.shown
  }

  show(r: PositionReport, device: Device): void {
    const crit = r.criteria
      .map((c) => {
        const pct = Math.round(c.score * 100)
        const tone = c.score >= 0.75 ? 'good' : c.score >= 0.5 ? 'mid' : 'low'
        return `<div class="pvrow ${tone}"><span>${esc(c.label)}</span><i><b style="width:${pct}%"></b></i><em>${pct}%</em></div>`
      })
      .join('')
    const mark = r.mark === null ? '–' : markText(r.mark)
    const last = r.period >= r.periods
    // A touch screen shows no keys (until a pad is used).
    const touch = device === 'touch' || (device !== 'gamepad' && document.body.classList.contains('touch'))
    const hint = touch ? '' : device === 'gamepad' ? 'A: verder' : 'Enter: verder'
    this.el.innerHTML = `
      <h2>${esc(periodTitle(r))}</h2>
      <div class="pvhead">
        <div class="grade">${mark}<small>/10</small></div>
        <div><small>Positiespel</small><b>${esc(r.position)}</b><span>#${r.number} ${esc(r.name)}${r.notes.length ? ` · ${r.notes.map(esc).join(' · ')}` : ''}</span></div>
      </div>
      ${crit ? `<div class="pvcrit">${crit}</div>` : ''}
      <p class="pvtip"><b>Tip</b>${esc(r.tip)}</p>
      <p class="pvtask"><b>Je taak</b>${esc(r.task)}</p>
      <div class="actions"><button class="primary" data-pvclose>${last ? 'Naar de uitslag' : 'Verder spelen'}</button></div>
      ${hint ? `<div class="fthint">${hint}</div>` : ''}`
    this.el.classList.add('show')
    this.shown = true
  }

  hide(): void {
    if (!this.shown) return
    this.el.classList.remove('show')
    this.shown = false
  }
}
