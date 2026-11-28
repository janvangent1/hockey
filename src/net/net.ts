/**
 * Connection to the game server's WebSocket (/ws): lobby, rooms, chat, and a relay to the other
 * player of the room. Messages are small JSON objects with a type field `t`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type NetMessage = { t: string; [key: string]: any }

export interface RoomView {
  id: string
  mode: 'versus' | 'coop'
  game: 'outdoor' | 'indoor'
  difficulty: 'easy' | 'normal' | 'hard'
  opponent: 'leeuwen' | 'draken' | 'panters' | 'zeemeeuwen'
  started: boolean
  host: { id: string; name: string } | null
  guest: { id: string; name: string } | null
}

export class Net {
  private ws: WebSocket | null = null
  private readonly handlers = new Map<string, ((m: NetMessage) => void)[]>()
  connected = false
  id = ''

  on(type: string, fn: (m: NetMessage) => void): void {
    const list = this.handlers.get(type) ?? []
    list.push(fn)
    this.handlers.set(type, list)
  }

  connect(name: string): Promise<void> {
    if (this.ws && this.connected) {
      this.send({ t: 'hello', name })
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`
      const ws = new WebSocket(url)
      this.ws = ws
      let opened = false
      ws.onopen = () => {
        opened = true
        this.connected = true
        this.send({ t: 'hello', name })
        resolve()
      }
      ws.onmessage = (e) => {
        let msg: NetMessage
        try {
          msg = JSON.parse(e.data)
        } catch {
          return
        }
        if (msg.t === 'welcome') this.id = msg.id
        for (const fn of this.handlers.get(msg.t) ?? []) fn(msg)
      }
      ws.onclose = () => {
        this.connected = false
        this.ws = null
        for (const fn of this.handlers.get('disconnected') ?? []) fn({ t: 'disconnected' })
        if (!opened) reject(new Error('Geen verbinding met de server'))
      }
      ws.onerror = () => {
        if (!opened) reject(new Error('Geen verbinding met de server'))
      }
    })
  }

  send(msg: NetMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg))
  }

  /** Send something to the other player of the room. */
  relay(data: unknown): void {
    this.send({ t: 'relay', data })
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
