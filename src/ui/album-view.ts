import { GROUP_LABEL, isSquad, sticker, STICKERS, type Album, type Sticker, type StickerGroup } from '../game/album'
import { CATEGORY_ORDER } from '../sim/category'

/**
 * The sticker album, a panel over the menu: the squad page and the pages with things to do, the
 * earned stickers in colour, the missing ones grey with how to earn them. Stickers earned since the
 * album was last opened say "nieuw".
 */

const esc = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)


/** One sticker as HTML (also used on the full-time screen). */
export function stickerHtml(s: Sticker, got: boolean, fresh = false): string {
  const squad = isSquad(s)
  const cls = `stk ${squad ? 'squad' : 'feat'}${s.photo ? ' photo' : ''}${got ? ' got' : ''}${fresh ? ' fresh' : ''}`
  // Heren 1 and Dames 1: the player's face with the shirt number (grey until earned).
  const face = s.photo ? `<img src="${import.meta.env.BASE_URL}${esc(s.photo)}" alt="" loading="lazy" /><span>${esc(s.icon)}</span>` : got || squad ? esc(s.icon) : '?'
  return `<div class="${cls}" title="${esc(s.hint)}"><i>${face}</i><b>${esc(s.title)}</b>${got ? '' : `<small>${esc(s.todo ?? s.hint)}</small>`}${fresh ? '<em>nieuw</em>' : ''}</div>`
}

export class AlbumView {
  /** Stickers earned since the album was last looked at. */
  private readonly fresh = new Set<string>()

  constructor(
    private readonly el: HTMLElement,
    private readonly card: HTMLElement,
    private readonly album: Album,
    private readonly button: HTMLElement,
  ) {
    el.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('[data-albumclose]')) this.close()
    })
    // A click next to the panel closes it too.
    card.querySelector('.mscrim')?.addEventListener('click', () => this.close())
    this.badge()
  }

  get open(): boolean {
    return this.card.classList.contains('album')
  }

  show(): void {
    this.card.classList.remove('help', 'keys')
    this.render()
    this.card.classList.add('album')
  }

  close(): void {
    if (!this.open) return
    this.card.classList.remove('album')
    // Seen: they are no longer new.
    this.fresh.clear()
    this.badge()
  }

  /** New stickers came in (they are marked until the album has been opened). */
  added(ids: readonly string[]): void {
    for (const id of ids) this.fresh.add(id)
    this.badge()
    if (this.open) this.render()
  }

  private badge(): void {
    const n = this.fresh.size
    this.button.innerHTML = `Album <small>${this.album.count}/${STICKERS.length}</small>${n ? `<span class="abadge">${n}</span>` : ''}`
  }

  private render(): void {
    // The squad pages together (U10, U12, senioren), then the pages with things to do.
    const groups: StickerGroup[] = [...CATEGORY_ORDER, 'match', 'training', 'more']
    const pages = groups.map((g) => {
      const list = STICKERS.filter((s) => s.group === g)
      const got = list.filter((s) => this.album.has(s.id)).length
      const items = list.map((s) => stickerHtml(s, this.album.has(s.id), this.fresh.has(s.id))).join('')
      return `<section><h3>${GROUP_LABEL[g]} <span>${got}/${list.length}</span></h3><div class="stks ${isSquad(list[0]) ? 'squad' : g}">${items}</div></section>`
    }).join('')
    this.el.innerHTML = `
      <h2>Stickeralbum <span><span class="acount">${this.album.count} van ${STICKERS.length}</span> <button class="secondary" data-albumclose>Sluiten</button></span></h2>
      <p class="help">Elke leeftijd (U10, U12, senioren) heeft een eigen ploegpagina: scoor met een speler en de sticker van die speler komt erop. De andere stickers verdien je bij elke leeftijd, in wedstrijden, trainingen, het toernooi, online en op de tennis- en padelbaan. Ga met de muis op een lege plek staan om te zien wat je moet doen.</p>
      ${pages}`
  }
}

/** "Nieuwe sticker!" at the bottom of the screen, one after the other. */
export class StickerToast {
  private queue: Sticker[] = []
  private timer = 0

  constructor(private readonly el: HTMLElement) {}

  push(ids: readonly string[]): void {
    for (const id of ids) {
      const s = sticker(id)
      if (s) this.queue.push(s)
    }
    if (!this.timer) this.next()
  }

  private next(): void {
    const s = this.queue.shift()
    if (!s) {
      this.el.classList.remove('show')
      this.timer = 0
      return
    }
    this.el.innerHTML = `${stickerHtml(s, true)}<div><small>Nieuwe sticker!</small><b>${esc(s.title)}</b></div>`
    this.el.classList.add('show')
    this.timer = window.setTimeout(() => this.next(), 3200)
  }
}
