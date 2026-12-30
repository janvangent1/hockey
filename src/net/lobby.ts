import { store } from '../game/storage'
import { esc } from '../ui/escape'
import { DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyId } from '../sim/difficulty'
import { OPPONENTS, OPPONENT_ORDER, type OpponentId } from '../sim/teams'
import type { GameMode } from '../sim/pitch'
import { CATEGORIES, CATEGORY_ORDER } from '../sim/category'
import { againstComputer, allReady, canStart, lineup, type OnlinePlayer, type RoomMember, type RoomMode, type RoomView } from './net'
import type { CategoryId } from '../sim/category'
import { WEATHER_LABEL, WEATHER_ORDER, type WeatherId } from '../sim/weather'
import { t } from '../i18n/i18n'

export interface LobbyHandlers {
  onConnect(name: string): void
  onCreate(settings: RoomSettings): void
  onJoin(room: string): void
  onLeave(): void
  onStart(): void
  /** A teams room: move to the other team (a guest), or move guest `id` there (the host). */
  onTeam(id?: string): void
  /** A guest: ready to play, or not after all. */
  onReady(on: boolean): void
  onChat(text: string): void
  onMic(): void
  onClose(): void
  /** One of the menu's other sheets was picked in the lobby's header. */
  onTab(tab: 'match' | 'training'): void
}

/** What a new room plays: chosen here in the lobby, starting from the main menu's choices. */
/** What a room plays: hockey on the field or in the hall, tennis or padel. */
export type RoomGame = GameMode | 'tennis' | 'padel'

export interface RoomSettings {
  mode: RoomMode
  game: RoomGame
  difficulty: DifficultyId
  opponent: OpponentId
  category: CategoryId
  /** Weather and time of day on the field (the hall is always dry). */
  weather: WeatherId
}

const MODE_LABEL: Record<RoomMode, string> = { versus: t('Tegen elkaar'), coop: t('Samen'), duo: t('Ploegen') }
const MODE_SHORT: Record<RoomMode, string> = { versus: t('1 tegen 1'), duo: t('2 tegen 1 of 2 tegen 2'), coop: t('2 tot en met 4 tegen de computer') }
const MODE_HELP: Record<RoomMode, string> = {
  versus: t('1 tegen 1: jij speelt met Gantoise, de tweede speler met de andere ploeg.'),
  duo: t('Met drie (2 tegen 1) of vier (2 tegen 2); iedereen kiest een ploeg in de kamer. De computer vult de rest. Kiezen jullie allemaal Gantoise, dan spelen jullie samen tegen de computer (niveau en tegenstander hieronder).'),
  coop: t('Met 2 tot en met 4 bij Gantoise, samen tegen de computer.'),
}
const MODE_ORDER: RoomMode[] = ['versus', 'duo', 'coop']
const SAVED_KEY = 'fieldhockey.roomsettings'
const STATE_LABEL = { '': '', room: t('in een kamer'), playing: t('speelt') }

/** The name a team plays under against other people: "Team Lotte", or "Team Lotte & Jan". */
export function teamName(members: RoomMember[], team: 0 | 1): string {
  const names = members.filter((m) => m.team === team).map((m) => m.name)
  return names.length ? `Team ${names.join(' & ')}` : t('Computer')
}

/** Three letters for the scoreboard: "LOT", or the initials of two players, "L&J". */
export function teamShort(members: RoomMember[], team: 0 | 1): string {
  const names = members.filter((m) => m.team === team).map((m) => m.name.trim() || '?')
  if (names.length >= 2) return `${names[0][0]}&${names[1][0]}`.toUpperCase()
  return (names[0] ?? 'CPU').slice(0, 3).toUpperCase()
}
const GAME_LABEL: Record<RoomGame, string> = { outdoor: t('Veldhockey'), indoor: t('Zaalhockey'), tennis: t('Tennis'), padel: t('Padel') }
const RACKET_GAMES: RoomGame[] = ['tennis', 'padel']
/** Padel's own explanation of the three ways to play (tennis is always one against one). */
const PADEL_HELP: Record<RoomMode, string> = {
  versus: t('1 tegen 1 op het padelveld: elk met een computerpartner.'),
  duo: t('Met drie (2 tegen 1) of vier (2 tegen 2); iedereen kiest een ploeg in de kamer. De computer vult aan. Kiezen jullie allebei Gantoise, dan spelen jullie samen tegen de computer.'),
  coop: t('Met z\'n tweeën samen bij Gantoise, tegen twee computerspelers.'),
}


/** What a room is: "Tegen elkaar · Veldhockey U10 · Normaal · Rode Leeuwen". */
export function roomSummary(r: Pick<RoomView, 'mode' | 'game' | 'difficulty' | 'opponent' | 'category' | 'weather'>): string {
  const weather = r.game === 'outdoor' && r.weather && r.weather !== 'sun' ? ` (${WEATHER_LABEL[r.weather]?.toLowerCase() ?? ''})` : ''
  const field = RACKET_GAMES.includes(r.game) ? GAME_LABEL[r.game] : `${GAME_LABEL[r.game] ?? r.game} ${CATEGORIES[r.category]?.label ?? 'U10'}${weather}`
  // Against each other there is no computer opponent to pick, and no difficulty.
  if (r.mode !== 'coop') return [MODE_LABEL[r.mode], field].join(' · ')
  return [MODE_LABEL[r.mode], field, DIFFICULTIES[r.difficulty]?.label ?? r.difficulty, t('tegen {team}', { team: OPPONENTS[r.opponent]?.name ?? r.opponent })].join(' · ')
}

/**
 * The online lobby: pick a name, see who's online, make a room or join one, chat, and the
 * microphone button. Shown over the game instead of the main menu.
 */
export class Lobby {
  private readonly el: HTMLElement
  private readonly q: (s: string) => HTMLElement
  private youAre: 'host' | 'guest' | null = null
  /** This guest has pressed Klaar. */
  private meReady = false
  private settings: RoomSettings = { mode: 'versus', game: 'outdoor', difficulty: 'normal', opponent: 'leeuwen', category: 'senior', weather: 'sun' }
  /** This browser's id on the server, to mark "jij" in the list of who is online. */
  me = ''
  readonly chatBox: HTMLElement

  constructor(parent: HTMLElement, h: LobbyHandlers) {
    const options = <T extends string>(ids: T[], label: (id: T) => string) => ids.map((id) => `<option value="${id}">${esc(label(id))}</option>`).join('')
    const el = document.createElement('div')
    el.id = 'lobby'
    el.innerHTML = `
      <div class="card lobbycard">
        <header class="lhead">
          <h1>GANTOISE HOCKEY</h1>
          <div class="ltabs">
            <button data-ltab="match">${t('Wedstrijd')}<small>${t('tegen de computer')}</small></button>
            <button data-ltab="training">${t('Training')}<small>${t('5 oefeningen')}</small></button>
            <button class="on">${t('Multiplayer')}<small>${t('online, 2 tot en met 4 spelers')}</small></button>
          </div>
          <button class="lclose" data-lclose title="${t('Terug naar het menu')}">✕</button>
        </header>
        <div class="lbody">
        <div class="lstatus" data-lstatus></div>
        <div class="lname" data-lnamebox>
          <label>${t('Jouw naam')} <input data-lname maxlength="16" placeholder="${t('bv. Jeroom')}" autocomplete="off"></label>
          <button class="primary" data-lconnect>${t('Verbinden')}</button>
        </div>
        <div class="lmain" data-lmain>
          <div class="lcol">
            <div data-lroomsbox>
              <div class="pick">${t('Wie is online')}</div>
              <div class="lonline" data-lonline></div>
              <div class="pick">${t('Open kamers')}</div>
              <div class="lrooms" data-lrooms></div>
              <div class="pick">${t('Nieuwe kamer maken')}</div>
              <div class="lmodes">${MODE_ORDER.map((m) => `<button data-lmode="${m}"><b>${MODE_LABEL[m]}</b><span>${MODE_SHORT[m]}</span></button>`).join('')}</div>
              <div class="lcreate">
                <select data-lcat title="${t('Leeftijd')}">${options(CATEGORY_ORDER, (c) => CATEGORIES[c].label)}</select>
                <select data-lgame title="${t('Wat er gespeeld wordt')}">${options(['outdoor', 'indoor', 'tennis', 'padel'] as RoomGame[], (g) => GAME_LABEL[g])}</select>
                <select data-ldiff title="${t('Niveau van de computer')}">${options(DIFFICULTY_ORDER, (d) => DIFFICULTIES[d].label)}</select>
                <select data-lopp title="${t('Tegenstander')}">${options(OPPONENT_ORDER, (o) => t('Tegen {team}', { team: OPPONENTS[o].name }))}</select>
                <select data-lweather title="${t('Weer')}">${options(WEATHER_ORDER, (w) => WEATHER_LABEL[w])}</select>
                <button class="primary" data-lmake>${t('Kamer maken')}</button>
              </div>
              <p class="help" data-lnewhelp></p>
            </div>
            <div class="lroom" data-lroom>
              <div class="pick">${t('Jouw kamer')}</div>
              <div class="lroominfo" data-lroominfo></div>
              <div class="actions">
                <button class="primary" data-lstart>${t('Start wedstrijd')}</button>
                <button class="primary" data-lready>${t('Klaar')}</button>
                <button class="secondary" data-lteam>${t('Wissel van ploeg')}</button>
                <button class="secondary" data-lleave>${t('Kamer verlaten')}</button>
              </div>
            </div>
          </div>
          <div class="lcol lchat">
            <div class="pick" data-lchattitle>${t('Chat')}</div>
            <div class="lmsgs" data-lmsgs></div>
            <form class="lsay" data-lsay><input data-ltext maxlength="200" placeholder="${t('Typ een bericht…')}" autocomplete="off"><button class="secondary">${t('Stuur')}</button></form>
            <button class="mic" data-lmic title="${t('Spraak: microfoon aan of uit')}"><span class="micdot"></span><span data-lmiclabel>${t('Microfoon uit')}</span></button>
          </div>
        </div>
        </div>
      </div>`
    parent.appendChild(el)
    this.el = el
    this.q = (s: string) => el.querySelector(s) as HTMLElement
    this.chatBox = this.q('[data-lmsgs]')
    const name = this.q('[data-lname]') as HTMLInputElement
    name.value = store.getItem('fieldhockey.name') ?? ''
    const connect = () => {
      const n = name.value.trim()
      if (!n) {
        name.focus()
        return
      }
      store.setItem('fieldhockey.name', n)
      h.onConnect(n)
    }
    this.q('[data-lconnect]').addEventListener('click', connect)
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') connect()
    })
    this.q('[data-lmake]').addEventListener('click', () => h.onCreate(this.settings))
    for (const btn of Array.from(el.querySelectorAll('[data-lmode]')) as HTMLElement[]) {
      btn.addEventListener('click', () => this.choose({ mode: btn.dataset.lmode as RoomMode }))
    }
    const pick = (sel: string, key: 'category' | 'game' | 'difficulty' | 'opponent' | 'weather') =>
      this.q(sel).addEventListener('change', () => this.choose({ [key]: (this.q(sel) as HTMLSelectElement).value } as Partial<RoomSettings>))
    pick('[data-lcat]', 'category')
    pick('[data-lgame]', 'game')
    pick('[data-ldiff]', 'difficulty')
    pick('[data-lopp]', 'opponent')
    pick('[data-lweather]', 'weather')
    this.q('[data-lstart]').addEventListener('click', () => h.onStart())
    this.q('[data-lteam]').addEventListener('click', () => h.onTeam())
    this.q('[data-lready]').addEventListener('click', () => h.onReady(!this.meReady))
    // The host moves a guest to the other team (the buttons are made with the room view).
    this.q('[data-lroominfo]').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('[data-lmove]') as HTMLElement | null
      if (btn?.dataset.lmove) h.onTeam(btn.dataset.lmove)
    })
    this.q('[data-lleave]').addEventListener('click', () => h.onLeave())
    this.q('[data-lclose]').addEventListener('click', () => h.onClose())
    for (const btn of Array.from(el.querySelectorAll('[data-ltab]')) as HTMLElement[]) {
      btn.addEventListener('click', () => h.onTab(btn.dataset.ltab as 'match' | 'training'))
    }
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

  /**
   * Opening the lobby: a new room starts from what was chosen here last time, or else from the
   * main menu's choices.
   */
  preset(fromMenu: Omit<RoomSettings, 'mode'>, sport: 'hockey' | 'tennis' | 'padel' = 'hockey'): void {
    let saved: Partial<RoomSettings> = {}
    try {
      saved = JSON.parse(store.getItem(SAVED_KEY) ?? '{}') as Partial<RoomSettings>
    } catch {
      // nothing saved (or unreadable): the menu's choices
    }
    const s: RoomSettings = { mode: 'versus', ...fromMenu, ...saved }
    // Anything saved that no longer exists falls back to the menu's choice.
    if (!MODE_ORDER.includes(s.mode)) s.mode = 'versus'
    if (!CATEGORIES[s.category]) s.category = fromMenu.category
    // The sport chosen at the top of the menu decides; hockey keeps the field or hall saved here.
    if (sport !== 'hockey') s.game = sport
    else if (s.game !== 'outdoor' && s.game !== 'indoor') s.game = fromMenu.game
    if (!DIFFICULTIES[s.difficulty]) s.difficulty = fromMenu.difficulty
    if (!OPPONENTS[s.opponent]) s.opponent = fromMenu.opponent
    if (!WEATHER_ORDER.includes(s.weather)) s.weather = fromMenu.weather
    this.settings = s
    this.showSettings()
  }

  private choose(change: Partial<RoomSettings>): void {
    this.settings = { ...this.settings, ...change }
    store.setItem(SAVED_KEY, JSON.stringify(this.settings))
    this.showSettings()
  }

  private showSettings(): void {
    const s = this.settings
    for (const btn of Array.from(this.el.querySelectorAll('[data-lmode]')) as HTMLElement[]) btn.classList.toggle('on', btn.dataset.lmode === s.mode)
    ;(this.q('[data-lcat]') as HTMLSelectElement).value = s.category
    ;(this.q('[data-lgame]') as HTMLSelectElement).value = s.game
    ;(this.q('[data-ldiff]') as HTMLSelectElement).value = s.difficulty
    ;(this.q('[data-lopp]') as HTMLSelectElement).value = s.opponent
    ;(this.q('[data-lweather]') as HTMLSelectElement).value = s.weather
    const racket = RACKET_GAMES.includes(s.game)
    // Tennis is always one against one; age categories are for hockey.
    if (s.game === 'tennis' && s.mode !== 'versus') {
      s.mode = 'versus'
      for (const btn of Array.from(this.el.querySelectorAll('[data-lmode]')) as HTMLElement[]) btn.classList.toggle('on', btn.dataset.lmode === s.mode)
    }
    for (const btn of Array.from(this.el.querySelectorAll('[data-lmode]')) as HTMLElement[]) btn.style.display = s.game === 'tennis' && btn.dataset.lmode !== 'versus' ? 'none' : ''
    this.q('[data-lcat]').style.display = racket ? 'none' : ''
    // Weather only plays outside on the field.
    this.q('[data-lweather]').style.display = s.game === 'outdoor' ? '' : 'none'
    // Level and opponent only matter when playing together against the computer: always so, or
    // in a teams room when everyone picks Gantoise.
    this.q('[data-ldiff]').style.display = s.mode !== 'versus' ? '' : 'none'
    this.q('[data-lopp]').style.display = s.mode !== 'versus' ? '' : 'none'
    this.q('[data-lnewhelp]').textContent = s.game === 'tennis' ? t('1 tegen 1 op het gravel: jij met Gantoise, de tweede speler aan de overkant.') : s.game === 'padel' ? PADEL_HELP[s.mode] : MODE_HELP[s.mode]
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
    if (!on) this.setStatus(t('Kies een naam en maak verbinding. Je ziet dan wie er online is.'))
  }

  setRooms(rooms: RoomView[], online: number, players: OnlinePlayer[] = []): void {
    this.setStatus(t(online === 1 ? '{n} speler online' : '{n} spelers online', { n: online }))
    // Yourself first, then the others by name.
    const list = [...players].sort((a, b) => Number(b.id === this.me) - Number(a.id === this.me) || a.name.localeCompare(b.name))
    this.q('[data-lonline]').innerHTML = list.length
      ? list.map((p) => `<span class="lwho${p.id === this.me ? ' me' : ''}"><i></i>${esc(p.name)}${p.id === this.me ? ` ${t('(jij)')}` : STATE_LABEL[p.state] ? ` · ${STATE_LABEL[p.state]}` : ''}</span>`).join('')
      : `<div class="lempty">${t('Nog niemand.')}</div>`
    const open = rooms.filter((r) => r.host)
    this.q('[data-lrooms]').innerHTML = open.length
      ? open
          .map((r) => {
            const full = r.members.length >= r.size || r.started
            const count = r.size > 2 ? ` · ${r.members.length}/${r.size}` : ''
            return `<div class="lroomrow"><div><b>${esc(r.host?.name ?? '?')}</b><span>${esc(roomSummary(r) + count)}</span></div>${full ? `<em>${r.started ? t('bezig') : t('vol')}</em>` : `<button class="secondary" data-join="${esc(r.id)}">${t('Meedoen')}</button>`}</div>`
          })
          .join('')
      : `<div class="lempty">${t('Nog geen kamers. Maak er zelf een!')}</div>`
  }

  /** In a room (or not, with null). */
  setRoom(room: RoomView | null, you: 'host' | 'guest' | null): void {
    this.youAre = you
    this.meReady = room?.members.find((m) => m.id === this.me)?.ready !== false
    this.q('[data-lroomsbox]').style.display = room ? 'none' : 'block'
    this.q('[data-lroom]').style.display = room ? 'block' : 'none'
    const together = (room?.members.length ?? 0) >= 2
    this.q('[data-lchattitle]').textContent = !together ? t('Chat met iedereen in de lobby') : room && room.members.length > 2 ? t('Chat met je medespelers') : t('Chat met je medespeler')
    ;(this.q('[data-lteam]') as HTMLButtonElement).style.display = 'none'
    ;(this.q('[data-lready]') as HTMLButtonElement).style.display = 'none'
    if (!room) return
    this.setStatus('')
    const host = room.host?.name ?? '?'
    // A guest who has not pressed Klaar yet is marked; the host moves guests in a teams room.
    const mover = you === 'host' && room.mode === 'duo' && !room.started
    const member = (m: RoomMember) => {
      const isHost = m.id === room.host?.id
      const mark = isHost ? ` ${t('(maker)')}` : room.started ? '' : m.ready === false ? ` <span class="lnotready">${t('nog niet klaar')}</span>` : ` <span class="lready">${t('✓ klaar')}</span>`
      const move = mover && !isHost ? ` <button type="button" class="lmove" data-lmove="${esc(m.id)}" title="${t('Naar de andere ploeg')}">${t('⇄ andere ploeg')}</button>` : ''
      return `<b>${esc(m.name)}</b>${mark}${move}`
    }
    let players: string
    if (room.mode === 'duo') {
      // Two teams of up to two: Gantoise colours against the other team's.
      const side = (team: 0 | 1) => {
        const list = room.members.filter((m) => m.team === team)
        const open = 2 - list.length
        return `<div class="lplayer"><i>${esc(teamName(room.members, team))}</i>${team === 0 ? ` ${t('(Gantoise-kleuren)')}` : ''}: ${[...list.map(member), ...Array.from({ length: open }, () => `<span class="lwait">${t('vrij')}</span>`)].join(', ')}</div>`
      }
      players = side(0) + side(1)
      if (canStart(room)) {
        players += againstComputer(room)
          ? `<div class="lsummary">${t('Nu: samen tegen {team} (computer, {level})', { team: esc(OPPONENTS[room.opponent]?.name ?? t('de computer')), level: esc(DIFFICULTIES[room.difficulty]?.label.toLowerCase() ?? room.difficulty) })}</div>`
          : `<div class="lsummary">${t('Nu: {lineup}', { lineup: esc(lineup(room)) })}</div>`
      }
      if (room.members.length < room.size) players += `<div class="lwait">${t('Er kan nog iemand bij ({count}). Starten kan vanaf twee spelers; een lege plek speelt de computer. Staat iedereen bij Gantoise, dan spelen jullie samen tegen de computer.', { count: `${room.members.length}/${room.size}` })}</div>`
    } else if (room.mode === 'coop') {
      players = `<div class="lplayer">${t('{names} spelen met <i>Gantoise</i>', { names: room.members.map(member).join(', ') })}</div>
      <div class="lplayer">${t('Samen tegen <i>{team}</i> (computer)', { team: esc(OPPONENTS[room.opponent]?.name ?? '') })}</div>`
      if (room.members.length < room.size) players += `<div class="lwait">${t('Er kan nog iemand bij ({count}). Starten kan vanaf twee spelers.', { count: `${room.members.length}/${room.size}` })}</div>`
    } else {
      const [first, second] = room.members
      const team = (m: RoomMember) => teamName(room.members, m.team)
      players = `
      <div class="lplayer">${first ? t('{name} speelt met <i>{team}</i>', { name: member(first), team: esc(team(first)) }) : ''}</div>
      <div class="lplayer">${second ? t('{name} speelt met <i>{team}</i>', { name: member(second), team: esc(team(second)) }) : `<span class="lwait">${t('Wachten op een tweede speler…')}</span>`}</div>`
    }
    this.q('[data-lroominfo]').innerHTML = `<div class="lsummary">${esc(roomSummary(room))}</div>${players}`
    const start = this.q('[data-lstart]') as HTMLButtonElement
    start.style.display = you === 'host' ? 'inline-block' : 'none'
    start.disabled = !canStart(room)
    // A teams room: a guest picks their team before the start (the maker stays with Gantoise,
    // and can move a guest).
    ;(this.q('[data-lteam]') as HTMLButtonElement).style.display = room.mode === 'duo' && you === 'guest' && !room.started ? 'inline-block' : 'none'
    const ready = this.q('[data-lready]') as HTMLButtonElement
    ready.style.display = you === 'guest' && !room.started ? 'inline-block' : 'none'
    ready.textContent = this.meReady ? t('Niet klaar') : t('Klaar')
    ready.className = this.meReady ? 'secondary' : 'primary'
    const info = this.q('[data-lroominfo]')
    if (you === 'guest') {
      info.insertAdjacentHTML('beforeend', `<div class="lwait">${this.meReady ? t('Je bent klaar. {name} start de wedstrijd.', { name: esc(host) }) : t('Kies je ploeg en druk op <b>Klaar</b>.')}</div>`)
    } else if (room.members.length >= 2 && !allReady(room)) {
      info.insertAdjacentHTML('beforeend', `<div class="lwait">${t('Wachten tot iedereen op Klaar drukt…')}</div>`)
    }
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
    this.q('[data-lmiclabel]').textContent = !available ? t('Geen microfoon') : on ? t('Microfoon aan') : t('Microfoon uit')
  }

  /** The mic button only makes sense with a medespeler in the room. */
  setMicVisible(on: boolean): void {
    this.q('[data-lmic]').style.display = on ? 'flex' : 'none'
  }
}
