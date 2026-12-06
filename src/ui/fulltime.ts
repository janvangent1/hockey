import type { Match } from '../sim/match'
import { possessionPct, type PlayerReport, type StatsSummary, type TeamStats } from '../sim/stats'
import { sticker } from '../game/album'
import { stickerHtml } from './album-view'

/**
 * The full-time screen: the score, who scored, the match statistics side by side and the player of
 * the match. Buttons: play again (or on to the next tournament match) and back to the menu.
 */
export interface FullTimeOptions {
  /** Short line under the statistics, e.g. the tournament news. */
  extra?: string
  /** The main button's label, or null for none (online guests: the maker decides). */
  again: string | null
  /** A second button (tournament), or null. */
  next: string | null
  /** Album stickers earned with this match. */
  stickers?: readonly string[]
  /** "Mijn speler": the mark for the user's player. */
  report?: PlayerReport | null
  /** "Mijn speler" on a fixed position: the positional-play mark for the whole match. */
  position?: { name: string; mark: number } | null
}

const esc = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

export class FullTime {
  private shown = false

  constructor(
    private readonly el: HTMLElement,
    private readonly handlers: { onAgain(): void; onNext(): void; onMenu(): void },
  ) {
    el.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest('[data-ft]') as HTMLElement | null
      if (!act) return
      e.stopPropagation()
      if (act.dataset.ft === 'again') this.handlers.onAgain()
      else if (act.dataset.ft === 'next') this.handlers.onNext()
      else this.handlers.onMenu()
    })
    // Clicking the panel must not also pass or shoot.
    el.addEventListener('mousedown', (e) => e.stopPropagation())
  }

  get visible(): boolean {
    return this.shown
  }

  show(match: Match, opts: FullTimeOptions): void {
    const s: StatsSummary = match.fullTimeStats()
    const home = match.teamName(0)
    const away = match.teamName(1)
    const so = match.shootoutScore
    const sub = so ? `Shoot-out ${so[0]}–${so[1]} · ${so[0] > so[1] ? home : away} wint` : ''
    const [p0, p1] = possessionPct(s.team)
    const row = (label: string, a: number | string, b: number | string, bar?: [number, number]) =>
      `<div class="ftrow"><span class="v">${a}</span><span class="lbl">${label}${bar ? `<span class="ftbar"><i style="width:${bar[0]}%"></i><i style="width:${bar[1]}%"></i></span>` : ''}</span><span class="v r">${b}</span></div>`
    const passes = (t: TeamStats) => `${t.passesDone}/${t.passes}`
    const [a, b] = s.team
    const mom = s.mom
      ? `<div class="ftmom"><div class="num ${s.mom.team === 1 ? 'away' : ''}">${s.mom.number}</div><div><small>Speler van de wedstrijd</small><b>${esc(s.mom.name)}</b><span>${esc(s.mom.team === 0 ? home : away)}${s.mom.why ? ` · ${esc(s.mom.why)}` : ''}</span></div></div>`
      : ''
    const buttons = [
      opts.next ? `<button class="primary" data-ft="next">${esc(opts.next)}</button>` : '',
      opts.again ? `<button class="${opts.next ? 'secondary' : 'primary'}" data-ft="again">${esc(opts.again)}</button>` : '',
      `<button class="secondary" data-ft="menu">Menu</button>`,
    ].join('')
    this.el.innerHTML = `
      <h2>Einde wedstrijd</h2>
      <div class="ftscore"><span class="t a">${esc(home)}</span><span class="n">${match.score[0]} – ${match.score[1]}</span><span class="t">${esc(away)}</span></div>
      <div class="ftsub">${esc(sub)}</div>
      <div class="ftscorers"><div>${s.scorers[0].map(esc).join(', ')}</div><div>${s.scorers[1].map(esc).join(', ')}</div></div>
      ${row('Balbezit', `${p0}%`, `${p1}%`, [p0, p1])}
      ${row('Schoten', a.shots, b.shots)}
      ${row('Op doel', a.onTarget, b.onTarget)}
      ${row('Passes aangekomen', passes(a), passes(b))}
      ${row('Balwinst', a.steals, b.steals)}
      ${row('Strafcorners', a.corners, b.corners)}
      ${row('Reddingen', a.saves, b.saves)}
      ${mom}
      ${opts.report ? this.report(opts.report, opts.position ?? null) : ''}
      ${opts.extra ? `<div class="ftextra">${esc(opts.extra)}</div>` : ''}
      ${this.stickers(opts.stickers ?? [])}
      <div class="actions">${buttons}</div>
      <div class="fthint">${opts.next ? 'Enter: verder' : opts.again ? 'Enter: opnieuw spelen' : ''}</div>`
    this.el.classList.add('show')
    this.shown = true
  }

  private report(r: PlayerReport, position: { name: string; mark: number } | null): string {
    const mark = String(r.grade).replace('.', ',')
    const pos = position ? `<span class="pos">Positiespel als ${esc(position.name.toLowerCase())}: ${String(position.mark).replace('.', ',')}/10</span>` : ''
    return `<div class="ftreport"><div class="grade">${mark}<small>/10</small></div><div><small>Jouw wedstrijd · ${esc(r.name)}</small><b>${r.notes.map(esc).join(' · ')}</b>${pos}<span>${esc(r.advice)}</span></div></div>`
  }

  private stickers(ids: readonly string[]): string {
    const list = ids.flatMap((id) => sticker(id) ?? [])
    if (!list.length) return ''
    return `<div class="ftstickers"><small>${list.length === 1 ? 'Nieuwe sticker!' : `${list.length} nieuwe stickers!`}</small><div class="stks">${list.map((s) => stickerHtml(s, true)).join('')}</div></div>`
  }

  hide(): void {
    if (!this.shown) return
    this.el.classList.remove('show')
    this.shown = false
  }
}
