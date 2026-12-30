import { t } from '../i18n/i18n'

/**
 * A small notice in the bottom-left corner when someone is waiting online for a game, shown on
 * every screen: the menu, a match alone, a training, tennis or padel. In a menu it is a button that
 * opens the online lobby; during play it only informs (it must not catch clicks or touches meant
 * for the game, e.g. the joystick on phones).
 *
 * The page asks the server (/api/lobby) every 5 s while it is visible. That is a tiny request (about
 * 2-3 ms of work for the Pi), and nobody is kept connected for it: the WebSocket is only opened by
 * going online. A hidden tab doesn't ask at all.
 */

interface Available {
  /** Players waiting: in the lobby, or in a room that is not full and has not started. */
  count: number
  /** Up to three of their names. */
  names: string[]
  /** Rooms that can still be joined. */
  rooms: number
}

export interface LobbyNoticeHooks {
  /** This browser's id on the game server ('' when not connected), so it doesn't count itself. */
  myId(): string
  /** True while the notice has no use: the lobby is open, or this browser is in a room or online game. */
  hidden(): boolean
  /** True while a menu is open: then the notice is a button. */
  menuOpen(): boolean
  /** Open the online lobby. */
  open(): void
}

const POLL_MS = 5_000
const RETRY_MS = 60_000

export class LobbyNotice {
  private readonly el: HTMLButtonElement
  private readonly text: HTMLElement
  private last: Available | null = null
  private timer = 0
  private stopped = false

  constructor(parent: HTMLElement, private readonly hooks: LobbyNoticeHooks) {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = 'lobbynote'
    el.hidden = true
    el.innerHTML = `<span class="dot"></span><span class="txt"></span><span class="go">${t('Speel mee ›')}</span>`
    el.addEventListener('click', () => {
      if (this.hooks.menuOpen()) this.hooks.open()
    })
    parent.appendChild(el)
    this.el = el
    this.text = el.querySelector('.txt') as HTMLElement
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.poll(0)
      else window.clearTimeout(this.timer)
    })
    // Menus open and close often; looking once a second is plenty and costs nothing.
    window.setInterval(() => this.render(), 1000)
    this.poll(1500)
  }

  private poll(delay: number): void {
    window.clearTimeout(this.timer)
    if (this.stopped) return
    this.timer = window.setTimeout(() => void this.fetch(), delay)
  }

  private async fetch(): Promise<void> {
    if (document.visibilityState !== 'visible') return
    let next = POLL_MS
    try {
      const me = this.hooks.myId()
      const r = await fetch(`/api/lobby${me ? `?me=${encodeURIComponent(me)}` : ''}`, { cache: 'no-store' })
      if (!r.ok) throw new Error(String(r.status))
      const data = (await r.json()) as Partial<Available>
      this.last = {
        count: Number(data.count) || 0,
        names: Array.isArray(data.names) ? data.names.map(String) : [],
        rooms: Number(data.rooms) || 0,
      }
    } catch {
      this.last = null
      // The dev server without serve.py behind it: every try would only add a proxy error to its log.
      if (import.meta.env.DEV) this.stopped = true
      next = RETRY_MS
    }
    this.render()
    this.poll(next)
  }

  private render(): void {
    const a = this.last
    const show = a !== null && a.count > 0 && !this.hooks.hidden()
    if (this.el.hidden === !show && !show) return
    this.el.hidden = !show
    if (!show || !a) return
    const words = a.count === 1 && a.names[0] ? t('{name} wacht online', { name: a.names[0] }) : t('{n} spelers wachten online', { n: a.count })
    if (this.text.textContent !== words) this.text.textContent = words
    const menu = this.hooks.menuOpen()
    this.el.classList.toggle('menu', menu)
    this.el.tabIndex = menu ? 0 : -1
    this.el.title = menu ? t('Open de online lobby en speel mee') : t('Open het menu (Esc) en kies Online om mee te spelen')
  }
}
