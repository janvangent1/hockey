import { DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyId } from '../sim/difficulty'
import { OPPONENTS, OPPONENT_ORDER, type OpponentId } from '../sim/teams'
import type { GameMode } from '../sim/pitch'
import type { RoomView } from './net'

export interface LobbyHandlers {
  onConnect(name: string): void
  onCreate(settings: { mode: 'versus' | 'coop'; game: GameMode; difficulty: DifficultyId; opponent: OpponentId }): void
  onJoin(room: string): void
  onLeave(): void
  onStart(): void
  onChat(text: string): void
  onMic(): void
  onClose(): void
}

const MODE_LABEL = { versus: 'Tegen elkaar', coop: 'Samen' }
const GAME_LABEL = { outdoor: 'Veldhockey', indoor: 'Zaalhockey' }

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)
}

/** What a room is: "Tegen elkaar · Veldhockey · Normaal · Rode Leeuwen". */
export function roomSummary(r: Pick<RoomView, 'mode' | 'game' | 'difficulty' | 'opponent'>): string {
  // Against each other there is no computer opponent to pick, and no difficulty.
  if (r.mode === 'versus') return [MODE_LABEL[r.mode], GAME_LABEL[r.game]].join(' · ')
  return [MODE_LABEL[r.mode], GAME_LABEL[r.game], DIFFICULTIES[r.difficulty]?.label ?? r.difficulty, 'tegen ' + (OPPONENTS[r.opponent]?.name ?? r.opponent)].join(' · ')
}

/**
 * The online lobby: pick a name, see who's online, make a room or join one, chat, and the
 * microphone button. Shown over the game instead of the main menu.
 */
export class Lobby {
  private readonly el: HTMLElement
  private readonly q: (s: string) => HTMLElement
  private youAre: 'host' | 'guest' | null = null
  private roomFull = false
  readonly chatBox: HTMLElement

  constructor(parent: HTMLElement, h: LobbyHandlers) {
    const options = <T extends string>(ids: T[], label: (id: T) => string) => ids.map((id) => `<option value="${id}">${esc(label(id))}</option>`).join('')
    const el = document.createElement('div')
    el.id = 'lobby'
    el.innerHTML = `
      <div class="card lobbycard">
        <button class="lclose" data-lclose title="Terug naar het menu">✕</button>
        <div class="kicker">ONLINE · met z'n tweeën</div>
        <h1>MULTIPLAYER</h1>
        <div class="lstatus" data-lstatus></div>
        <div class="lname" data-lnamebox>
          <label>Jouw naam <input data-lname maxlength="16" placeholder="bv. Jeroom" autocomplete="off"></label>
          <button class="primary" data-lconnect>Verbinden</button>
        </div>
        <div class="lmain" data-lmain>
          <div class="lcol">
            <div data-lroomsbox>
              <div class="pick">Open kamers</div>
              <div class="lrooms" data-lrooms></div>
              <div class="pick">Nieuwe kamer maken</div>
              <div class="lcreate">
                <select data-lmode>${options<'versus' | 'coop'>(['versus', 'coop'], (m) => MODE_LABEL[m])}</select>
                <select data-lgame>${options(['outdoor', 'indoor'] as GameMode[], (g) => GAME_LABEL[g])}</select>
                <select data-ldiff>${options(DIFFICULTY_ORDER, (d) => DIFFICULTIES[d].label)}</select>
                <select data-lopp>${options(OPPONENT_ORDER, (o) => OPPONENTS[o].name)}</select>
                <button class="primary" data-lmake>Kamer maken</button>
              </div>
              <p class="help"><b>Tegen elkaar</b>: de maker speelt met Gantoise, de tweede speler met zijn eigen ploeg. <b>Samen</b>: allebei bij Gantoise, tegen een computerploeg (kies moeilijkheid en tegenstander).</p>
            </div>
            <div class="lroom" data-lroom>
              <div class="pick">Jouw kamer</div>
              <div class="lroominfo" data-lroominfo></div>
              <div class="actions">
                <button class="primary" data-lstart>Start wedstrijd</button>
                <button class="secondary" data-lleave>Kamer verlaten</button>
              </div>
            </div>
          </div>
          <div class="lcol lchat">
            <div class="pick" data-lchattitle>Chat</div>
            <div class="lmsgs" data-lmsgs></div>
            <form class="lsay" data-lsay><input data-ltext maxlength="200" placeholder="Typ een bericht…" autocomplete="off"><button class="secondary">Stuur</button></form>
            <button class="mic" data-lmic title="Spraak: microfoon aan of uit"><span class="micdot"></span><span data-lmiclabel>Microfoon uit</span></button>
          </div>
        </div>
      </div>`
    parent.appendChild(el)
    this.el = el
    this.q = (s: string) => el.querySelector(s) as HTMLElement
    this.chatBox = this.q('[data-lmsgs]')
    const name = this.q('[data-lname]') as HTMLInputElement
    name.value = localStorage.getItem('fieldhockey.name') ?? ''
    const connect = () => {
      const n = name.value.trim()
      if (!n) {
        name.focus()
        return
      }
      localStorage.setItem('fieldhockey.name', n)
      h.onConnect(n)
    }
    this.q('[data-lconnect]').addEventListener('click', connect)
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') connect()
    })
    this.q('[data-lmake]').addEventListener('click', () =>
      h.onCreate({
        mode: (this.q('[data-lmode]') as HTMLSelectElement).value as 'versus' | 'coop',
        game: (this.q('[data-lgame]') as HTMLSelectElement).value as GameMode,
        difficulty: (this.q('[data-ldiff]') as HTMLSelectElement).value as DifficultyId,
        opponent: (this.q('[data-lopp]') as HTMLSelectElement).value as OpponentId,
      }),
    )
    // Difficulty and opponent only matter when playing together against the computer.
    const modeSel = this.q('[data-lmode]') as HTMLSelectElement
    const syncMode = () => {
      const coop = modeSel.value === 'coop'
      this.q('[data-ldiff]').style.display = coop ? '' : 'none'
      this.q('[data-lopp]').style.display = coop ? '' : 'none'
    }
    modeSel.addEventListener('change', syncMode)
    syncMode()
    this.q('[data-lstart]').addEventListener('click', () => h.onStart())
    this.q('[data-lleave]').addEventListener('click', () => h.onLeave())
    this.q('[data-lclose]').addEventListener('click', () => h.onClose())
    this.q('[data-lmic]').addEventListener('click', () => h.onMic())
    this.q('[data-lsay]').addEventListener('submit', (e) => {
      e.preventDefault()
      const input = this.q('[data-ltext]') as HTMLInputElement
      const text = input.value.trim()
      if (text) h.onChat(text)
      input.value = ''
    })
    // Typing in the lobby must not steer a player or open menus.
    el.addEventListener('keydown', (e) => e.stopPropagation())
    el.addEventListener('keyup', (e) => e.stopPropagation())
    this.q('[data-lrooms]').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('[data-join]') as HTMLElement | null
      if (btn) h.onJoin(btn.dataset.join ?? '')
    })
    this.setConnected(false)
    this.setRoom(null, null)
  }

  /** Preselect the room settings from the main menu's choices. */
  preset(game: GameMode, difficulty: DifficultyId, opponent: OpponentId): void {
    ;(this.q('[data-lgame]') as HTMLSelectElement).value = game
    ;(this.q('[data-ldiff]') as HTMLSelectElement).value = difficulty
    ;(this.q('[data-lopp]') as HTMLSelectElement).value = opponent
  }

  get visible(): boolean {
    return this.el.style.display === 'flex'
  }

  show(): void {
    this.el.style.display = 'flex'
  }

  hide(): void {
    this.el.style.display = 'none'
  }

  setStatus(text: string): void {
    this.q('[data-lstatus]').textContent = text
  }

  setConnected(on: boolean): void {
    this.q('[data-lnamebox]').style.display = on ? 'none' : 'flex'
    this.q('[data-lmain]').style.display = on ? 'grid' : 'none'
    if (!on) this.setStatus('Kies een naam en maak verbinding. Je ziet dan wie er online is.')
  }

  setRooms(rooms: RoomView[], online: number): void {
    this.setStatus(`${online} ${online === 1 ? 'speler' : 'spelers'} online`)
    const open = rooms.filter((r) => r.host)
    this.q('[data-lrooms]').innerHTML = open.length
      ? open
          .map((r) => {
            const full = r.guest !== null || r.started
            return `<div class="lroomrow"><div><b>${esc(r.host?.name ?? '?')}</b><span>${esc(roomSummary(r))}</span></div>${full ? '<em>vol</em>' : `<button class="secondary" data-join="${esc(r.id)}">Meedoen</button>`}</div>`
          })
          .join('')
      : '<div class="lempty">Nog geen kamers. Maak er zelf een!</div>'
  }

  /** In a room (or not, with null). */
  setRoom(room: RoomView | null, you: 'host' | 'guest' | null): void {
    this.youAre = you
    this.q('[data-lroomsbox]').style.display = room ? 'none' : 'block'
    this.q('[data-lroom]').style.display = room ? 'block' : 'none'
    this.q('[data-lchattitle]').textContent = room?.guest ? 'Chat met je medespeler' : 'Chat met iedereen in de lobby'
    if (!room) return
    this.setStatus('')
    this.roomFull = room.guest !== null
    const versus = room.mode === 'versus'
    const host = room.host?.name ?? '?'
    const guest = room.guest?.name
    const team = (isHost: boolean) => (versus ? (isHost ? 'Gantoise' : `Team ${guest ?? ''}`) : 'Gantoise')
    this.q('[data-lroominfo]').innerHTML = `
      <div class="lsummary">${esc(roomSummary(room))}</div>
      <div class="lplayer"><b>${esc(host)}</b> (maker) speelt met <i>${esc(team(true))}</i></div>
      <div class="lplayer">${guest ? `<b>${esc(guest)}</b> speelt met <i>${esc(team(false))}</i>` : '<span class="lwait">Wachten op een tweede speler…</span>'}</div>
      ${versus ? '' : `<div class="lplayer">Samen tegen <i>${esc(OPPONENTS[room.opponent]?.name ?? '')}</i> (computer)</div>`}`
    const start = this.q('[data-lstart]') as HTMLButtonElement
    start.style.display = you === 'host' ? 'inline-block' : 'none'
    start.disabled = !this.roomFull
    if (you === 'guest') this.q('[data-lroominfo]').insertAdjacentHTML('beforeend', `<div class="lwait">${esc(host)} start de wedstrijd.</div>`)
  }

  get role(): 'host' | 'guest' | null {
    return this.youAre
  }

  chat(from: string, text: string, system = false): void {
    const line = document.createElement('div')
    line.className = system ? 'lsys' : ''
    line.innerHTML = system ? esc(text) : `<b>${esc(from)}</b> ${esc(text)}`
    this.chatBox.appendChild(line)
    while (this.chatBox.childElementCount > 80) this.chatBox.firstElementChild?.remove()
    this.chatBox.scrollTop = this.chatBox.scrollHeight
  }

  setMic(on: boolean, available = true): void {
    const btn = this.q('[data-lmic]')
    btn.classList.toggle('on', on)
    this.q('[data-lmiclabel]').textContent = !available ? 'Geen microfoon' : on ? 'Microfoon aan' : 'Microfoon uit'
  }

  /** The mic button only makes sense with a medespeler in the room. */
  setMicVisible(on: boolean): void {
    this.q('[data-lmic]').style.display = on ? 'flex' : 'none'
  }
}
