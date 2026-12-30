/**
 * Connection to the game server's WebSocket (/ws): lobby, rooms, chat, and a relay between the
 * players of the room. Messages are small JSON objects with a type field `t`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type NetMessage = { t: string; [key: string]: any }

import type { CategoryId } from '../sim/category'
import type { WeatherId } from '../sim/weather'
import { t } from '../i18n/i18n'

/**
 * Against each other (1 against 1), together against the computer (2 to 4 players), or teams of
 * up to two (2 against 1 or 2 against 2).
 */
export type RoomMode = 'versus' | 'coop' | 'duo'

export interface RoomMember {
  id: string
  name: string
  /** 0 = Gantoise (the host's team), 1 = the other team. */
  team: 0 | 1
  /** Lost the connection; the place is kept for a moment (see Net.resume). */
  away?: boolean
  /** Pressed "Klaar" (the host always is). Older servers don't send it: ready. */
  ready?: boolean
}

export interface RoomView {
  id: string
  mode: RoomMode
  /** Hockey on the field or in the hall, or tennis or padel. */
  game: 'outdoor' | 'indoor' | 'tennis' | 'padel'
  difficulty: 'easy' | 'normal' | 'hard'
  opponent: 'leeuwen' | 'draken' | 'panters' | 'zeemeeuwen'
  /** Age category (its rules and squad), chosen by the maker of the room. */
  category: CategoryId
  /** Weather on the field (older servers don't send it: sunny). */
  weather?: WeatherId
  started: boolean
  /** How many players the room holds: 2 for 1 against 1, 4 for teams or together. */
  size: number
  host: RoomMember | null
  /** Everyone in the room in join order; the first is the host, who runs the match. */
  members: RoomMember[]
}

/** Someone who is online: in the lobby (''), waiting in a room, or playing a match. */
export interface OnlinePlayer {
  id: string
  name: string
  state: '' | 'room' | 'playing'
}

/**
 * Can the host start? 1 against 1: both there. Teams and together: at least two. Every guest has
 * pressed "Klaar". In a teams room the players may all pick Gantoise: then they play together
 * against the computer.
 */
export function canStart(room: RoomView): boolean {
  if (!allReady(room)) return false
  if (room.mode === 'duo' || room.mode === 'coop') return room.members.length >= 2
  return room.members.length === room.size
}

/**
 * Everyone plays with Gantoise against a computer team: "together", or a teams room where nobody
 * took the other team. The room's level and opponent count then.
 */
/** Every guest has pressed "Klaar". */
export function allReady(room: Pick<RoomView, 'members'>): boolean {
  return room.members.every((m) => m.ready !== false)
}

export function againstComputer(room: Pick<RoomView, 'mode' | 'members'>): boolean {
  return room.mode === 'coop' || (room.mode === 'duo' && !room.members.some((m) => m.team === 1))
}

/** The line-up as it stands, e.g. "2 tegen 1" (teams), "2 tegen de computer" or "met 3" (together). */
export function lineup(room: RoomView): string {
  const n0 = room.members.filter((m) => m.team === 0).length
  const n1 = room.members.filter((m) => m.team === 1).length
  if (room.mode === 'coop') return t('met {n}', { n: room.members.length })
  return n1 === 0 ? t('{n} tegen de computer', { n: n0 }) : t('{a} tegen {b}', { a: n0, b: n1 })
}

export class Net {
  private ws: WebSocket | null = null
  private readonly handlers = new Map<string, ((m: NetMessage) => void)[]>()
  connected = false
  id = ''
  /**
   * Given by the server on connecting: with it, a new connection takes back this browser's place
   * in a match after the connection was lost (same id, room and seat).
   */
  token = ''
  /** Round trips to the game server in ms (the last ten), measured every two seconds. */
  readonly serverPings: number[] = []
  /** The Cloudflare data centre this browser reaches the server through, e.g. "BRU" ('' = not known). */
  edge = ''
  private pingTimer = 0

  on(type: string, fn: (m: NetMessage) => void): void {
    const list = this.handlers.get(type) ?? []
    list.push(fn)
    this.handlers.set(type, list)
  }

  /**
   * `resume`: the token of a lost connection; the server puts this browser back in its match
   * ('resumed') or says it is too late ('resume_failed').
   */
  connect(name: string, resume = ''): Promise<void> {
    if (this.ws && this.connected) {
      this.send(resume ? { t: 'resume', token: resume, name } : { t: 'hello', name })
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`
      const ws = new WebSocket(url)
      this.ws = ws
      let opened = false
      let fresh = { id: '', token: '' }
      ws.onopen = () => {
        opened = true
        this.connected = true
        this.send(resume ? { t: 'resume', token: resume, name } : { t: 'hello', name })
        window.clearInterval(this.pingTimer)
        this.pingTimer = window.setInterval(() => this.send({ t: 'ping', n: performance.now() }), 2000)
        this.send({ t: 'ping', n: performance.now() })
        // Which Cloudflare data centre the connection goes through (not there when run locally).
        fetch('/cdn-cgi/trace')
          .then((r) => (r.ok ? r.text() : ''))
          .then((text) => (this.edge = /^colo=(\w+)/m.exec(text)?.[1] ?? ''))
          .catch(() => {})
        resolve()
      }
      ws.onmessage = (e) => {
        let msg: NetMessage
        try {
          msg = JSON.parse(e.data)
        } catch {
          return
        }
        if (msg.t === 'welcome') {
          fresh = { id: String(msg.id ?? ''), token: String(msg.token ?? '') }
          // While taking a place back, the id comes with 'resumed' instead (the token stays).
          if (!resume) ({ id: this.id, token: this.token } = fresh)
        }
        if (msg.t === 'resumed' && typeof msg.id === 'string') this.id = msg.id
        // Too late to take the place back: this is a new connection like any other.
        if (msg.t === 'resume_failed') ({ id: this.id, token: this.token } = fresh)
        if (msg.t === 'pong' && typeof msg.n === 'number') {
          this.serverPings.push(performance.now() - msg.n)
          if (this.serverPings.length > 10) this.serverPings.shift()
        }
        for (const fn of this.handlers.get(msg.t) ?? []) fn(msg)
      }
      ws.onclose = () => {
        this.connected = false
        this.ws = null
        window.clearInterval(this.pingTimer)
        this.serverPings.length = 0
        for (const fn of this.handlers.get('disconnected') ?? []) fn({ t: 'disconnected' })
        if (!opened) reject(new Error(t('Geen verbinding met de server')))
      }
      ws.onerror = () => {
        if (!opened) reject(new Error(t('Geen verbinding met de server')))
      }
    })
  }

  send(msg: NetMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg))
  }

  /**
   * Send something to the room: from the host to every guest, from a guest to the host, or with
   * `to` to that one member only.
   */
  relay(data: unknown, to?: string): void {
    this.send(to ? { t: 'relay', data, to } : { t: 'relay', data })
  }

  close(): void {
    this.ws?.close()
  }
}

/** Report what is played, for the admin statistics (ignored when there is no server). */
export function reportEvent(payload: Record<string, string>): void {
  // The dev server has no statistics server behind it: sending would only fill its log with
  // proxy errors (and test games don't belong in the statistics anyway).
  if (import.meta.env.DEV) return
  try {
    void fetch('/api/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), keepalive: true }).catch(() => {})
  } catch {
    // no server (development): fine
  }
}
