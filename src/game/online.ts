import { DIFFICULTIES, VERSUS, type DifficultyId } from '../sim/difficulty'
import { OPPONENTS, type OpponentId } from '../sim/teams'
import { CATEGORIES, type CategoryId } from '../sim/category'
import type { GameMode } from '../sim/pitch'
import type { WeatherId } from '../sim/weather'
import { emptyActions, type Basis, type InputActions } from '../sim/types'
import type { RemoteInput } from '../sim/control'
import type { SimEvent } from '../sim/events'
import type { NetSnapshot } from '../sim/net-snapshot'
import type { RacketSnapshot } from '../racket/sim'
import { againstComputer, lineup, Net, reportEvent, type NetMessage, type RoomView } from '../net/net'
import { Voice } from '../net/voice'
import { GameLinks } from '../net/link'
import { Lobby, teamName, teamShort } from '../net/lobby'
import type { Game } from './context'
import type { RacketMode } from './racket-mode'
import { t, tm } from '../i18n/i18n'

/*
 * Multiplayer. The player who made the room (host) runs the match; 20 times a second it sends
 * the state to the other players (guests), who show it and send back their buttons and stick.
 * Everything goes through the game server's WebSocket; voice goes directly between the players.
 * A room holds two players (against each other or together), or four (2 against 2).
 *
 * A lost connection during a match: the server keeps the place for 30 seconds. The browser
 * connects again by itself and takes it back; meanwhile the match waits for that player.
 */
export interface MpState {
  role: 'host' | 'guest'
  room: RoomView
  playing: boolean
  /** This player's place in the room (0 = host); fixed for the whole match. */
  seat: number
  /** Member ids by seat when the match started (the host's `others` follow seats 1, 2, 3). */
  seats: string[]
  /** Seats whose player left during the match (the computer plays on for them). */
  left: Set<string>
}

/** What online play needs from the rest of the game for the room's settings. */
export interface OnlineHooks {
  /** Field, age, opponent, level and weather of the room (null level: people against each other). */
  useSettings(game: GameMode, difficulty: DifficultyId | null, opponent: OpponentId, cat: CategoryId, weather: WeatherId): void
  /** Back to the player's own choices after online play. */
  restore(): void
  /** Alone: the window lost focus. */
  lookedAway(): void
  /** A replay is playing (alone): looking away doesn't pause then. */
  replaying(): boolean
}

/** Host: each guest's latest input; button presses are kept until a simulation step used them. */
interface RemoteState {
  actions: InputActions
  basis: Basis
  edges: { pass: boolean; passReleased: boolean; shoot: boolean; shootReleased: boolean; tackle: boolean; switchPlayer: boolean }
  /** The player whose ball the guest's last tackle took on their screen, until a step used it; -1 = none. */
  claim: number
  /** The newest input message used, the guest's press counts in it, and their count of tackle hits. */
  seq: number
  counts: number[]
  claims: number
}

interface PeerData {
  v?: unknown
  rtc?: unknown
  s?: NetSnapshot
  n?: unknown
  e?: unknown
  t?: unknown
  aw?: unknown
  pz?: unknown
  i?: Record<string, unknown>
  b?: Record<string, unknown>
  c?: unknown
  tc?: unknown
  pg?: unknown
  po?: unknown
  rs?: RacketSnapshot
  ri?: Record<string, unknown>
}

const EDGES = ['pass', 'passReleased', 'shoot', 'shootReleased', 'tackle', 'switchPlayer'] as const
const emptyEdges = (): RemoteState['edges'] => ({ pass: false, passReleased: false, shoot: false, shootReleased: false, tackle: false, switchPlayer: false })
const num = (v: unknown, lo = -1, hi = 1) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0)

/** How long to keep trying to get back in after the connection was lost (the server waits 30 s). */
const RECONNECT_FOR = 28_000
/** A guest who reloads the page during a match takes their place back (see `resumeAfterReload`). */
const RESUME_KEY = 'fieldhockey.resume'

declare const __BUILD__: string

export class Online {
  mp: MpState | null = null
  readonly net = new Net()
  readonly lobby: Lobby
  private voice: Voice | null = null
  private links: GameLinks | null = null
  /** Host: events since the last snapshot. Guest: when the last snapshot arrived and the usual gap. */
  private readonly outEvents: SimEvent[] = []
  private sendClock = 0
  private snapAt = 0
  private snapGap = 50
  private readonly remotes = new Map<string, RemoteState>()
  /** Guest: input gathered since the last send. */
  private pending: InputActions | null = null
  /** Who the match waits for (looked away, or lost the connection). */
  private readonly away = new Set<string>()
  private readonly waitingBox: HTMLElement
  private reloading = false
  /*
   * Messages on the direct connection can get lost or arrive out of order, and are never sent
   * again. So: every picture of the match has a number (an older one than the last shown is
   * dropped), the things that happened (whistle, pass, goal: SimEvent) are repeated in the next
   * pictures for 0.4 s with a number each, and a guest's button presses are sent as running counts
   * (the maker acts on the difference), not as "pressed just now".
   */
  private snapSeq = 0
  private lastSnapSeq = 0
  private eventSeq = 0
  private lastEventSeq = 0
  private readonly recentEvents: { id: number; at: number; e: SimEvent }[] = []
  /** Guest: how often each button was pressed this match, and the tackles that hit on this screen. */
  private readonly pressCounts = [0, 0, 0, 0, 0, 0]
  private claimCount = 0
  private lastClaim = -1
  private inputSeq = 0
  /*
   * Smooth drawing on a guest. The maker's pictures are made 50 ms apart but arrive unevenly (the
   * internet delays some more than others). Drawing each one the moment it arrives makes players
   * stutter. So the guest keeps the last pictures with the maker's time on each, and draws the
   * match a little in the past (`drawDelay`, about 60 ms on a good line), sliding evenly between
   * the two pictures around that moment. The delay grows by itself when arrivals get more uneven,
   * and when a picture is really late the movement is carried on for a moment instead of freezing.
   */
  private readonly drawBuffer: { t: number; p: number[]; b: number[] }[] = []
  /** How much later than the maker's clock each recent picture arrived (ms); the smallest is "no delay". */
  private readonly arrivalOffsets: number[] = []
  private arrivalJitter = 0
  private drawDelay = 70
  /*
   * Network meter (the line under F). Three things are timed:
   *  - the round trip to the game server (Net.serverPings);
   *  - the round trip to each other player, the way every button press and every picture of the
   *    match travels: straight to them, or by the server when there is no direct connection;
   *  - on a guest, how regularly the maker's pictures of the match arrive (20 a second when all is
   *    well). A long gap is a stutter: everything on the field stands still for that long.
   */
  private readonly peerPings = new Map<string, number[]>()
  private readonly snapGaps: { at: number; gap: number }[] = []
  /** Trying to get back in after a lost connection: until when. */
  private reconnectUntil = 0
  private reconnectTimer = 0

  constructor(
    private readonly g: Game,
    private readonly racket: RacketMode,
    private readonly hooks: OnlineHooks,
  ) {
    const net = this.net
    this.lobby = new Lobby(g.app, {
      onConnect: (name) => this.connect(name),
      // The room plays in the age category picked in the main menu.
      onCreate: (settings) => net.send({ t: 'create', ...settings }),
      onJoin: (room) => net.send({ t: 'join', room }),
      onLeave: () => {
        net.send({ t: 'leave' })
        this.leaveRoom()
      },
      onStart: () => net.send({ t: 'start' }),
      onTeam: (id) => net.send(id ? { t: 'team', id } : { t: 'team' }),
      onReady: (on) => net.send({ t: 'ready', on }),
      onChat: (text) => net.send({ t: 'chat', text }),
      onMic: () => void this.toggleMic(),
      onTab: (tab) => {
        this.lobby.hide()
        g.hud.showMenu(g.menuMode ?? 'start', g.settings.difficulty)
        g.hud.setTab(tab)
      },
      onClose: () => {
        this.lobby.hide()
        g.hud.showMenu(g.menuMode ?? 'start', g.settings.difficulty)
      },
    })
    this.waitingBox = document.createElement('div')
    this.waitingBox.className = 'waiting'
    this.waitingBox.style.display = 'none'
    g.app.appendChild(this.waitingBox)
    this.listen()
    document.addEventListener('visibilitychange', () => this.focusChanged())
    window.addEventListener('focus', () => this.focusChanged())
    // A moment's patience: some things (a permission question, going full screen) take the focus for an instant.
    window.addEventListener('blur', () => window.setTimeout(() => this.focusChanged(), 200))
    window.setInterval(() => this.pingPeers(), 2000)
    if (import.meta.env.DEV) (window as unknown as { mpDebug?: () => unknown }).mpDebug = () => ({ mp: this.mp, voice: this.voice, direct: this.mp ? this.mp.seats.filter((id) => this.links?.direct(id)) : [] })
    this.resumeAfterReload()
  }

  get playing(): boolean {
    return this.mp?.playing ?? false
  }

  get role(): 'host' | 'guest' | null {
    return this.mp?.playing ? this.mp.role : null
  }

  /** This browser's id on the server. */
  get id(): string {
    return this.net.id
  }

  /** Who the match waits for: the maker stands still while someone is away. */
  get waiting(): boolean {
    return this.away.size > 0
  }

  private connect(name: string): void {
    this.lobby.setStatus(t('Verbinden…'))
    this.net.connect(name).then(
      () => this.lobby.setConnected(true),
      () => this.lobby.setStatus(t('Geen verbinding met de server. Multiplayer werkt via hockey.jbouquet.be (of de lokale server).')),
    )
  }

  open(): void {
    const g = this.g
    this.racket.end()
    g.hud.hideMenu()
    // What a new room plays is chosen in the lobby; it starts from the menu's choices.
    const s = g.settings
    this.lobby.preset({ game: s.mode, difficulty: s.difficulty, opponent: s.opponent, category: s.category, weather: s.weather }, g.hud.sport)
    this.lobby.show()
    const name = s.name
    if (!this.net.connected && name) this.connect(name)
  }

  /*
   * Everyone plays the same version. The server says which build it serves; a browser that still
   * runs an older one (the tab was open during an update) reloads itself in the lobby, before it can
   * join a match. Once per build: if a reload doesn't help, the lobby says so instead of looping.
   */
  private checkVersion(serverBuild: unknown): boolean {
    if (import.meta.env.DEV || typeof serverBuild !== 'string' || !serverBuild || serverBuild === __BUILD__) return true
    // The server sends this more than once: the first time decides.
    if (this.reloading) return false
    let tried = ''
    try {
      tried = sessionStorage.getItem('fieldhockey.reloadedFor') ?? ''
      sessionStorage.setItem('fieldhockey.reloadedFor', serverBuild)
    } catch {
      // no storage: reload anyway
    }
    if (tried === serverBuild) {
      this.lobby.setStatus(t('Er is een nieuwe versie van het spel. Sluit dit tabblad en open het spel opnieuw.'))
      return false
    }
    this.reloading = true
    this.lobby.setStatus(t('Er is een nieuwe versie van het spel: even opnieuw laden…'))
    window.setTimeout(() => location.reload(), 900)
    return false
  }

  private listen(): void {
    const net = this.net
    const g = this.g
    net.on('lobby', (m: NetMessage) => {
      if (!this.checkVersion(m.build)) return
      this.lobby.me = net.id
      this.lobby.setRooms(m.rooms ?? [], m.online ?? 0, m.players ?? [])
    })
    net.on('room', (m) => {
      const room = m.room as RoomView
      const role = m.you as 'host' | 'guest'
      const mp = this.mp
      // During a match the seats stay as they were at the start (someone may have left).
      this.mp = mp?.playing ? { ...mp, room } : { role, room, playing: false, seat: Number(m.seat) || 0, seats: [], left: new Set() }
      this.lobby.setRoom(room, role)
      const together = room.members.length >= 2
      this.lobby.setMicVisible(together)
      if (together && !this.voice) this.voice = new Voice((to, data) => net.relay({ v: data }, to), net.id)
      if (together) this.voice?.setPeers(room.members.map((p) => p.id).filter((id) => id !== net.id))
      else this.closeVoice()
      // The match itself goes straight between the players where it can (see net/link.ts): the maker
      // connects to every guest as soon as they are in the room, so it is ready at the start.
      if (together) {
        this.links ??= new GameLinks((to, data) => net.relay({ rtc: data }, to), (from, data) => this.onPeerData(from, data))
        if (role === 'host') this.links.connect(room.members.slice(1).filter((p) => !p.away).map((p) => p.id))
        else this.links.keep(room.host ? [room.host.id] : [])
      } else this.closeLinks()
    })
    net.on('started', (m) => this.begin(m.room as RoomView, m.you as 'host' | 'guest', Number(m.seat) || 0))
    net.on('peer_left', (m) => this.peerLeft(String(m.id ?? ''), String(m.name ?? '')))
    net.on('closed', (m) => {
      if (this.mp?.playing) {
        this.end()
        this.open()
      }
      this.leaveRoom()
      this.lobby.chat('', tm(String(m.reason ?? t('De kamer is gesloten.'))), true)
    })
    net.on('chat', (m) => {
      this.lobby.chat(String(m.from), String(m.text))
      if (this.mp?.playing) g.hud.chat(String(m.from), String(m.text))
    })
    net.on('error', (m) => this.lobby.chat('', tm(String(m.text)), true))
    net.on('disconnected', () => {
      // In a match: try to get back in; the server keeps the place for a moment.
      if (this.mp?.playing && this.net.token) {
        this.startReconnect()
        return
      }
      this.lostForGood()
    })
    net.on('resumed', (m) => this.resumed(m))
    net.on('resume_failed', () => {
      if (this.reconnectUntil) this.giveUp()
      this.forgetResume()
    })
    net.on('peer_away', (m) => this.peerAway(String(m.id ?? ''), String(m.name ?? t('Iemand'))))
    net.on('peer_back', (m) => this.peerBack(String(m.id ?? ''), String(m.name ?? t('Iemand'))))
    net.on('relay', (m) => {
      const data = m.data as PeerData | null
      const from = String(m.from ?? '')
      if (!data || !this.mp) return
      // Setting up voice and the direct connection always goes through the server.
      if (data.v && this.voice) void this.voice.onSignal(from, data.v as Parameters<Voice['onSignal']>[1])
      if (data.rtc && this.links) void this.links.onSignal(from, data.rtc as Parameters<GameLinks['onSignal']>[1])
      this.onPeerData(from, data)
    })
  }

  /* ------------------------------------------------------------------ lost connections */

  private startReconnect(): void {
    if (this.reconnectUntil) return
    this.reconnectUntil = Date.now() + RECONNECT_FOR
    // The match stands still here (and the others wait for this player meanwhile).
    this.away.add(this.net.id)
    this.showWaiting([], t('Verbinding met de server verbroken — opnieuw verbinden…'))
    const attempt = () => {
      if (!this.reconnectUntil) return
      if (Date.now() > this.reconnectUntil) return this.giveUp()
      this.net.connect(this.g.settings.name || t('Speler'), this.net.token).catch(() => {
        this.reconnectTimer = window.setTimeout(attempt, 2000)
      })
    }
    this.reconnectTimer = window.setTimeout(attempt, 600)
  }

  private stopReconnect(): void {
    window.clearTimeout(this.reconnectTimer)
    this.reconnectUntil = 0
  }

  private giveUp(): void {
    this.stopReconnect()
    this.lostForGood()
  }

  private lostForGood(): void {
    if (this.mp?.playing) {
      this.end()
      this.open()
    }
    this.leaveRoom()
    this.lobby.setConnected(false)
    this.lobby.setStatus(t('De verbinding met de server is verbroken. Probeer opnieuw te verbinden.'))
  }

  /** Back in after a lost connection, in the same place. */
  private resumed(m: NetMessage): void {
    this.stopReconnect()
    const room = m.room as RoomView
    const role = m.you as 'host' | 'guest'
    const seat = Number(m.seat) || 0
    this.lobby.setConnected(true)
    if (!m.started) {
      this.forgetResume()
      return
    }
    if (!this.mp?.playing) {
      // A guest who reloaded the page: join the match under way (the maker's pictures fill it in).
      if (role === 'guest') this.begin(room, role, seat)
      return
    }
    this.mp = { ...this.mp, room }
    this.away.delete(this.net.id)
    const others = this.mp.seats.filter((id) => id !== this.net.id && !this.mp?.left.has(id))
    // The direct connections and the voice are made again.
    for (const id of others) this.links?.drop(id)
    if (role === 'host') {
      this.links?.connect(others)
      this.setAway(this.net.id, false)
    } else this.showWaiting([])
    this.restartVoice(others)
    this.g.hud.chat('', t('Weer verbonden.'))
  }

  private peerAway(id: string, name: string): void {
    const mp = this.mp
    if (!mp?.playing) return
    this.g.hud.chat('', t('{name} is de verbinding kwijt — even wachten…', { name }))
    if (mp.role === 'host') this.setAway(id, true)
    else if (id === mp.seats[0]) this.showWaiting([], t('Wachten op {name} (verbinding kwijt)…', { name }))
  }

  private peerBack(id: string, name: string): void {
    const mp = this.mp
    if (!mp?.playing) return
    this.g.hud.chat('', t('{name} is terug.', { name }))
    this.links?.drop(id)
    if (mp.role === 'host') {
      this.links?.connect([id])
      this.setAway(id, false)
    } else if (id === mp.seats[0]) this.showWaiting([])
    this.restartVoice([id])
  }

  private restartVoice(ids: string[]): void {
    const room = this.mp?.room
    if (!this.voice || !room) return
    const all = room.members.map((p) => p.id).filter((x) => x !== this.net.id)
    this.voice.setPeers(all.filter((x) => !ids.includes(x)))
    this.voice.setPeers(all)
  }

  /** Remember how to get back in when this (guest) page is reloaded during a match. */
  private rememberResume(): void {
    const mp = this.mp
    if (!mp?.playing || mp.role !== 'guest' || !this.net.token) return
    try {
      sessionStorage.setItem(RESUME_KEY, JSON.stringify({ token: this.net.token, at: Date.now() }))
    } catch {
      // no storage: no resuming after a reload
    }
  }

  private forgetResume(): void {
    try {
      sessionStorage.removeItem(RESUME_KEY)
    } catch {
      // nothing stored
    }
  }

  /**
   * A guest's page was reloaded during a match (a moment ago): connect and take the place back.
   * The maker's page holds the match itself, so a maker who reloads starts over.
   */
  private resumeAfterReload(): void {
    let saved: { token?: string; at?: number } = {}
    try {
      saved = JSON.parse(sessionStorage.getItem(RESUME_KEY) ?? '{}') as typeof saved
    } catch {
      return
    }
    if (!saved.token || !saved.at || Date.now() - saved.at > 25_000) return
    const name = this.g.settings.name
    if (!name) return
    this.net.token = saved.token
    this.lobby.setStatus(t('Terug naar de wedstrijd…'))
    this.net.connect(name, saved.token).catch(() => this.forgetResume())
  }

  /* ------------------------------------------------------------------ looking away */

  private showWaiting(names: string[], text = ''): void {
    const line = text || (names.length ? t(names.length === 1 ? 'Pauze — {names} is even weg' : 'Pauze — {names} zijn even weg', { names: names.reduce((a, b) => t('{a} en {b}', { a, b })) }) : '')
    this.waitingBox.style.display = line ? 'block' : 'none'
    this.waitingBox.textContent = line
  }

  /** Maker: a player looked away, lost the connection, or came back. */
  private setAway(id: string, on: boolean): void {
    const mp = this.mp
    if (!mp?.playing || mp.role !== 'host') return
    if (on && mp.seats.includes(id) && !mp.left.has(id)) this.away.add(id)
    else this.away.delete(id)
    const names = [...this.away].map((a) => mp.room.members.find((p) => p.id === a)?.name ?? t('Iemand'))
    this.showWaiting(names)
    // By the server, not the direct connection: this message must not get lost.
    this.net.relay({ pz: names })
  }

  /*
   * Looking away pauses the game. When the tab goes to the background or the window loses focus:
   *  - playing alone: the pause menu opens;
   *  - online: the match stands still for everyone until that player is back, with a line on screen
   *    saying who it waits for. Each guest tells the maker (who runs the match); the maker tells all.
   */
  focusChanged(): void {
    const here = !document.hidden && document.hasFocus()
    const g = this.g
    if (this.mp?.playing) {
      if (this.mp.role === 'host') this.setAway(this.net.id, !here)
      else this.net.relay({ aw: here ? 0 : 1 })
    } else if (!here && g.menuMode === null && !this.lobby.visible && !this.hooks.replaying()) this.hooks.lookedAway()
  }

  /* ------------------------------------------------------------------ the match */

  private peerLeft(id: string, name: string): void {
    const g = this.g
    this.lobby.chat('', t('{name} heeft de kamer verlaten.', { name }), true)
    const mp = this.mp
    if (!mp?.playing) return
    // With three or four (teams, or together): the others play on and the computer takes over that
    // player. 1 against 1, or when nobody else is left: the match is over.
    mp.left.add(id)
    this.setAway(id, false)
    // Tennis or padel: the computer takes over that player, as long as someone is left to play with.
    if (this.racket.current?.online && mp.seats.slice(1).some((s) => !mp.left.has(s))) {
      this.racket.dropPlayer(id)
      g.hud.chat('', t('{name} is weg — de computer neemt die speler over.', { name }))
      return
    }
    const guestsLeft = mp.seats.slice(1).filter((s) => !mp.left.has(s)).length
    if (mp.room.mode !== 'versus' && guestsLeft > 0 && mp.seats.includes(id)) {
      const k = mp.seats.indexOf(id) - 1
      if (mp.role === 'host' && g.match.others[k]) g.match.others[k].controlled = -1
      this.remotes.delete(id)
      g.hud.chat('', t('{name} is weg — de computer neemt die speler over.', { name }))
      return
    }
    this.end()
    this.open()
  }

  private leaveRoom(): void {
    this.mp = null
    this.away.clear()
    this.showWaiting([])
    this.closeVoice()
    this.closeLinks()
    this.forgetResume()
    this.lobby.setRoom(null, null)
  }

  private closeLinks(): void {
    this.links?.close()
    this.links = null
  }

  private closeVoice(): void {
    this.voice?.close()
    this.voice = null
    this.lobby.setMic(false)
    this.g.hud.setMic(false)
  }

  async toggleMic(): Promise<void> {
    if (!this.voice) return
    const on = await this.voice.toggleMic()
    // No permission or no microphone: say so on the button.
    const available = on || this.voice.micOn || this.voice.hasMic
    this.lobby.setMic(on, available)
    this.g.hud.setMic(on, available)
  }

  chat(text: string): void {
    this.net.send({ t: 'chat', text })
  }

  /** Send match data to one player: straight to them when there is a direct connection, else by the server. */
  sendTo(id: string, data: unknown): void {
    if (!this.links?.send(id, JSON.stringify(data))) this.net.relay(data, id)
  }

  /** Match data from another player, by the direct connection or by the server. */
  private onPeerData(from: string, raw: unknown): void {
    const data = raw as PeerData | null
    const mp = this.mp
    if (!data || typeof data !== 'object' || !mp) return
    // Timing the whole way to another player and back (see the network line under F).
    if (typeof data.pg === 'number') this.sendTo(from, { po: data.pg })
    if (typeof data.po === 'number') {
      const list = this.peerPings.get(from) ?? []
      list.push(performance.now() - data.po)
      if (list.length > 10) list.shift()
      this.peerPings.set(from, list)
    }
    // Someone looked away from the game (to the maker), and who the match waits for (from the maker).
    if (typeof data.aw === 'number' && mp.playing && mp.role === 'host') this.setAway(from, data.aw === 1)
    if (Array.isArray(data.pz) && mp.playing && mp.role === 'guest' && from === mp.seats[0]) this.showWaiting(data.pz.map(String))
    if (data.s && mp.playing && mp.role === 'guest' && from === mp.seats[0]) this.receiveSnapshot(data.s, Number(data.n) || 0, data.e, Number(data.t) || 0)
    if (data.i && mp.playing && mp.role === 'host') this.receiveInput(from, data.i, data.b, Number(data.n) || 0, data.c, data.tc)
    // Tennis and padel: the maker's picture of the game, and a guest's controls.
    if (data.rs && mp.playing && this.racket.current?.online?.role === 'guest' && from === mp.seats[0]) this.racket.incoming = data.rs
    if (data.ri && mp.playing && this.racket.current?.online?.role === 'host') this.racket.input(from, data.ri)
  }

  private pingPeers(): void {
    const mp = this.mp
    if (!mp?.playing) return
    const targets = mp.role === 'host' ? mp.seats.slice(1).filter((id) => !mp.left.has(id)) : [mp.seats[0]]
    for (const id of targets) this.sendTo(id, { pg: performance.now() })
    // A guest keeps note, so a reload can take the place back.
    this.rememberResume()
  }

  networkLine(): string {
    if (!this.net.connected) return ''
    const mp = this.mp
    const ms = (list: number[]) => (list.length ? `${Math.round(list.reduce((a, b) => a + b, 0) / list.length)} ms (hoogste ${Math.round(Math.max(...list))})` : 'meten…')
    const parts = [`server ${ms(this.net.serverPings)}${this.net.edge ? ` via Cloudflare ${this.net.edge}` : ''}`]
    if (mp?.playing) {
      for (const [id, list] of this.peerPings) {
        const who = mp.room.members.find((p) => p.id === id)?.name ?? 'speler'
        if (mp.seats.includes(id) && !mp.left.has(id)) parts.push(`${id === mp.seats[0] ? 'maker ' : ''}${who} ${ms(list)} ${this.links?.direct(id) ? 'rechtstreeks' : 'via de server'}`)
      }
      if (mp.role === 'guest' && this.snapGaps.length) {
        const gaps = this.snapGaps.map((g) => g.gap)
        const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length
        const stutters = gaps.filter((g) => g > 120).length
        parts.push(`beeld om de ${Math.round(avg)} ms (langste ${Math.round(Math.max(...gaps))} ms, ${stutters} ${stutters === 1 ? 'hapering' : 'haperingen'} in 5 s) · vloeiend gemaakt met ${Math.round(this.drawDelay)} ms buffer`)
      }
    }
    return `\nnetwerk: ${parts.join(' · ')}`
  }

  private begin(room: RoomView, role: 'host' | 'guest', seat: number): void {
    const g = this.g
    const match = g.match
    this.mp = { role, room, playing: true, seat, seats: room.members.map((m) => m.id), left: new Set() }
    g.hud.lockSettings(true)
    if (room.game === 'tennis' || room.game === 'padel') {
      // Tennis or padel together: its own match; the lobby and chat work as for hockey.
      this.peerPings.clear()
      this.lobby.hide()
      g.hud.setMultiplayer(true)
      g.hud.setMic(this.voice?.micOn ?? false)
      this.racket.beginOnline(room, role)
      const peers = room.members.filter((m) => m.id !== this.net.id).map((m) => m.name)
      g.hud.chat('', t('{sport} met {names} — Enter om te chatten', { sport: room.game === 'tennis' ? t('Tennis') : t('Padel'), names: peers.length ? peers.join(', ') : t('je medespeler') }))
      if (role === 'host') reportEvent({ type: 'mp_start', multiplayer: room.mode })
      return
    }
    const people = !againstComputer(room)
    // Against each other (1 against 1 or 2 against 2): no computer opponent and no difficulty.
    // (A teams room where everyone picked Gantoise plays together against the computer.)
    // Each team is named after its players, and the computer team-mates play at 'normal'.
    this.hooks.useSettings(room.game, people ? null : room.difficulty, people ? 'leeuwen' : room.opponent, room.category in CATEGORIES ? room.category : 'senior', room.game === 'outdoor' ? (room.weather ?? 'sun') : 'sun')
    if (people) {
      match.homeName = teamName(room.members, 0)
      g.hud.setHomeName(teamShort(room.members, 0))
      match.setOpponent({ ...OPPONENTS.leeuwen, name: teamName(room.members, 1), short: teamShort(room.members, 1) })
      g.hud.setAwayName(teamShort(room.members, 1))
      g.hud.levelText = room.mode === 'duo' ? lineup(room).toUpperCase() : t('TEGEN ELKAAR')
      g.rebuildWorld(match.opponent)
    }
    match.difficulty = people ? VERSUS : DIFFICULTIES[room.difficulty]
    // The other humans. The host steers them by seat; a guest learns them from the snapshots.
    match.others = role === 'host' ? room.members.slice(1).map((m) => ({ controlled: 0, team: m.team, charging: false, shotPower: 0, passCharging: false, passPower: 0, lift: 0 })) : []
    match.shootoutOnDraw = false
    match.restartOnPress = true
    // The teams walk out first (the maker runs it; a guest's match follows the maker's snapshots).
    match.startMatch(role === 'host')
    g.actors.fit(match)
    this.remotes.clear()
    this.peerPings.clear()
    this.snapGaps.length = 0
    this.snapSeq = this.lastSnapSeq = this.eventSeq = this.lastEventSeq = this.inputSeq = this.claimCount = 0
    this.lastClaim = -1
    this.pressCounts.fill(0)
    this.recentEvents.length = 0
    this.drawBuffer.length = 0
    this.arrivalOffsets.length = 0
    this.arrivalJitter = 0
    this.drawDelay = 70
    this.away.clear()
    this.showWaiting([])
    // Someone who is already looking elsewhere when the match starts.
    window.setTimeout(() => this.focusChanged(), 300)
    this.pending = null
    this.outEvents.length = 0
    this.snapAt = performance.now()
    this.lobby.hide()
    g.hud.setMultiplayer(true)
    g.hud.setMic(this.voice?.micOn ?? false)
    g.closeMenu()
    this.rememberResume()
    const peers = room.members.filter((m) => m.id !== this.net.id).map((m) => m.name)
    g.hud.chat('', t('Wedstrijd met {names} — Enter om te chatten', { names: peers.length ? peers.join(', ') : t('je medespeler') }))
    if (role === 'host') reportEvent({ type: 'mp_start', mode: room.game, category: room.category, difficulty: room.difficulty, opponent: room.opponent, multiplayer: room.mode })
  }

  /** Back to playing alone, with the player's own settings. */
  end(): void {
    const g = this.g
    if (this.mp) this.mp.playing = false
    this.stopReconnect()
    this.forgetResume()
    this.racket.end()
    g.match.others = []
    this.remotes.clear()
    g.hud.setMultiplayer(false)
    g.hud.lockSettings(false)
    g.hud.levelText = null
    this.hooks.restore()
    g.showStart()
  }

  leave(): void {
    this.net.send({ t: 'leave' })
    this.end()
    this.leaveRoom()
    this.open()
  }

  private beginGuestRenderAt(now: number): void {
    const match = this.g.match
    const buf = this.drawBuffer
    const n = buf.length
    if (n < 2 || !this.arrivalOffsets.length) {
      match.beginRender(1)
      return
    }
    // The moment (on the maker's clock) to draw.
    const at = now - Math.min(...this.arrivalOffsets) - this.drawDelay
    let k = n - 2
    while (k > 0 && buf[k].t > at) k--
    const a = buf[k]
    const b = buf[k + 1]
    match.beginRenderBetween(a.p, a.b, b.p, b.b, (at - a.t) / Math.max(1, b.t - a.t))
  }

  /** Guest: draw the match a little in the past, sliding between the maker's pictures. */
  beginGuestRender(): void {
    this.beginGuestRenderAt(performance.now())
  }

  private receiveSnapshot(s: NetSnapshot, seq: number, events: unknown, madeAt: number): void {
    const g = this.g
    // An older picture than the one on screen: too late, drop it.
    if (seq <= this.lastSnapSeq) return
    this.lastSnapSeq = seq
    s.ev = []
    if (Array.isArray(events)) {
      for (const item of events as [number, SimEvent][]) {
        if (!Array.isArray(item) || typeof item[0] !== 'number' || item[0] <= this.lastEventSeq) continue
        this.lastEventSeq = item[0]
        s.ev.push(item[1])
      }
    }
    const now = performance.now()
    this.snapGaps.push({ at: now, gap: now - this.snapAt })
    while (this.snapGaps.length && now - this.snapGaps[0].at > 5000) this.snapGaps.shift()
    this.snapGap += (Math.min(200, now - this.snapAt) - this.snapGap) * 0.2
    this.snapAt = now
    // Keep the picture for smooth drawing, and learn how unevenly they arrive.
    const last = this.drawBuffer[this.drawBuffer.length - 1]
    if (madeAt && (!last || madeAt > last.t)) {
      this.drawBuffer.push({ t: madeAt, p: s.p, b: s.b })
      if (this.drawBuffer.length > 12) this.drawBuffer.shift()
      const offset = now - madeAt
      if (this.arrivalOffsets.length) this.arrivalJitter += (offset - Math.min(...this.arrivalOffsets) - this.arrivalJitter) * 0.1
      this.arrivalOffsets.push(offset)
      if (this.arrivalOffsets.length > 100) this.arrivalOffsets.shift()
      const wanted = Math.max(60, Math.min(180, 58 + this.arrivalJitter * 2.5))
      // Change slowly: a sudden change would show as everyone speeding up or slowing down.
      this.drawDelay += (wanted - this.drawDelay) * 0.03
    }
    g.match.savePrevious()
    const changed = g.match.applySnapshot(s, this.mp?.seat ?? 1)
    for (const i of changed) g.actors.rebuild(i, g.match)
  }

  /** Host: a guest's latest buttons and stick (`from` is their id). */
  private receiveInput(from: string, i: Record<string, unknown>, b: Record<string, unknown> | undefined, seq: number, counts: unknown, tackle: unknown): void {
    const mp = this.mp
    if (!mp || !mp.seats.includes(from) || mp.left.has(from)) return
    const flag = (k: string) => i[k] === true || i[k] === 1
    const state = this.remotes.get(from) ?? { actions: emptyActions(), basis: { fwdX: 1, fwdZ: 0, rightX: 0, rightZ: 1 }, edges: emptyEdges(), claim: -1, seq: 0, counts: [0, 0, 0, 0, 0, 0], claims: 0 }
    this.remotes.set(from, state)
    // An older message than the last one used: its stick position is out of date.
    if (seq <= state.seq) return
    state.seq = seq
    // Button presses: act on every press counted since the last message that arrived.
    if (Array.isArray(counts)) {
      EDGES.forEach((k, n) => {
        const c = Number(counts[n]) || 0
        if (c > state.counts[n]) state.edges[k] = true
        state.counts[n] = Math.max(state.counts[n], c)
      })
    }
    // A tackle that hit on the guest's screen: the player it took the ball from.
    if (Array.isArray(tackle)) {
      const [who, count] = tackle as number[]
      if (Number.isInteger(who) && who >= 0 && who < this.g.match.players.length && count > state.claims) state.claim = who
      state.claims = Math.max(state.claims, Number(count) || 0)
    }
    state.actions = {
      moveX: num(i.moveX),
      moveY: num(i.moveY),
      aimX: num(i.aimX),
      aimY: num(i.aimY),
      aimActive: flag('aimActive'),
      sprint: flag('sprint'),
      pass: false,
      passHeld: flag('passHeld'),
      passReleased: false,
      shoot: false,
      shootHeld: flag('shootHeld'),
      shootReleased: false,
      lift: num(i.lift, 0, 1),
      tackle: false,
      switchPlayer: false,
      toggleCamera: false,
      menu: false,
      device: i.device === 'gamepad' || i.device === 'touch' ? i.device : 'keyboard',
    }
    if (b) state.basis = { fwdX: num(b.fwdX), fwdZ: num(b.fwdZ), rightX: num(b.rightX), rightZ: num(b.rightZ) }
  }

  /**
   * Host: every guest's input for one simulation step, in seat order (each button press is used
   * once). A guest who sent nothing yet stands still; one who left gets null.
   */
  takeRemotes(): (RemoteInput | null)[] {
    const mp = this.mp
    if (!mp) return []
    return mp.seats.slice(1).map((id) => {
      if (mp.left.has(id)) return null
      const state = this.remotes.get(id)
      if (!state) return { actions: emptyActions(), basis: { fwdX: 1, fwdZ: 0, rightX: 0, rightZ: 1 } }
      const actions = { ...state.actions, ...state.edges }
      const tackleClaim = state.claim
      state.edges = emptyEdges()
      state.claim = -1
      return { actions, basis: state.basis, tackleClaim }
    })
  }

  /** Guest, every frame: gather this frame's input and send it 30 times a second. */
  guestFrame(dt: number, a: InputActions): void {
    const match = this.g.match
    // A tackle is judged on this screen, as the guest sees the match (the host is ahead of it).
    if (a.tackle) {
      const hit = match.tackleTarget(match.controlled)
      if (hit >= 0) {
        this.lastClaim = hit
        this.claimCount++
      }
    }
    EDGES.forEach((k, n) => {
      if (a[k]) this.pressCounts[n]++
    })
    const p = this.pending
    this.pending = p
      ? { ...a, pass: a.pass || p.pass, passReleased: a.passReleased || p.passReleased, shoot: a.shoot || p.shoot, shootReleased: a.shootReleased || p.shootReleased, tackle: a.tackle || p.tackle, switchPlayer: a.switchPlayer || p.switchPlayer }
      : a
    this.sendClock += dt
    if (this.sendClock >= 1 / 30) {
      this.sendClock = 0
      this.sendInput()
    }
  }

  private sendInput(): void {
    const mp = this.mp
    const a = this.pending
    if (!a || !mp) return
    const r = (v: number) => Math.round(v * 100) / 100
    const b = this.g.camera.basis
    // What is held and where the stick points, plus the running counts of presses and tackle hits.
    this.sendTo(mp.seats[0], {
      i: { moveX: r(a.moveX), moveY: r(a.moveY), aimX: r(a.aimX), aimY: r(a.aimY), aimActive: a.aimActive, sprint: a.sprint, passHeld: a.passHeld, shootHeld: a.shootHeld, lift: r(a.lift), device: a.device },
      b: { fwdX: r(b.fwdX), fwdZ: r(b.fwdZ), rightX: r(b.rightX), rightZ: r(b.rightZ) },
      c: this.pressCounts,
      tc: [this.lastClaim, this.claimCount],
      n: ++this.inputSeq,
    })
    this.pending = null
  }

  /** Host, every frame: about 20 pictures of the match a second to the guests. */
  hostFrame(dt: number): void {
    const mp = this.mp
    const match = this.g.match
    for (const e of match.events) this.outEvents.push(e)
    this.sendClock += dt
    if (this.sendClock < 0.05) return
    this.sendClock = 0
    const nowMs = performance.now()
    for (const e of this.outEvents) this.recentEvents.push({ id: ++this.eventSeq, at: nowMs, e })
    this.outEvents.length = 0
    while (this.recentEvents.length && nowMs - this.recentEvents[0].at > 400) this.recentEvents.shift()
    // `t`: the maker's clock at this picture, so a guest can draw them evenly spaced however unevenly they arrive.
    const picture = { s: match.makeSnapshot([]), n: ++this.snapSeq, e: this.recentEvents.map((x) => [x.id, x.e]), t: Math.round(nowMs) }
    const text = JSON.stringify(picture)
    for (const id of mp?.seats.slice(1) ?? []) {
      if (mp?.left.has(id)) continue
      if (!this.links?.send(id, text)) this.net.relay(picture, id)
    }
  }
}
