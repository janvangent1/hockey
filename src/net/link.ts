/**
 * Direct connections between the players of a room for the match itself: the maker's pictures of
 * the match and the guests' buttons go straight from browser to browser (a WebRTC data channel),
 * not round by the game server and Cloudflare. That takes tens of milliseconds off every message,
 * and one late message no longer holds up the ones behind it.
 *
 * The maker connects to each guest (guests need no connection to each other). The game server
 * only passes the set-up messages along, as it does for voice. The channel is "unreliable": a
 * lost message is not sent again, because a newer one is already on its way; main.ts makes the
 * messages safe for that (numbered pictures, counted button presses).
 *
 * When a direct connection can't be made (some school or company networks; there is no TURN
 * server), `send` returns false and the caller uses the game server as before.
 */
interface Peer {
  pc: RTCPeerConnection
  channel: RTCDataChannel | null
  /** Set-up candidates that arrived before the other side's description. */
  waiting: RTCIceCandidateInit[]
  described: boolean
}

type Signal = { sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit }

export class GameLinks {
  private readonly peers = new Map<string, Peer>()

  constructor(
    private readonly signal: (to: string, data: Signal) => void,
    private readonly onMessage: (from: string, data: unknown) => void,
  ) {}

  /** The maker: have a connection to each of these guests (and none to anyone else). */
  connect(ids: string[]): void {
    this.keep(ids)
    for (const id of ids) {
      if (this.peers.has(id)) continue
      const peer = this.make(id)
      if (!peer) continue
      this.adopt(id, peer, peer.pc.createDataChannel('game', { ordered: false, maxRetransmits: 0 }))
      peer.pc.onnegotiationneeded = async () => {
        try {
          await peer.pc.setLocalDescription()
          if (peer.pc.localDescription) this.signal(id, { sdp: peer.pc.localDescription.toJSON() })
        } catch (err) {
          console.warn('Direct connection: could not start', err)
        }
      }
    }
  }

  /** Drop the connections to players who are not in this list any more. */
  keep(ids: string[]): void {
    for (const [id, peer] of this.peers) {
      if (ids.includes(id)) continue
      peer.pc.close()
      this.peers.delete(id)
    }
  }

  /** Null when this browser has no WebRTC (switched off, or blocked): the server is used then. */
  private make(id: string): Peer | null {
    let pc: RTCPeerConnection
    try {
      pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] })
    } catch {
      return null
    }
    const peer: Peer = { pc, channel: null, waiting: [], described: false }
    pc.onicecandidate = (e) => {
      if (e.candidate) this.signal(id, { ice: e.candidate.toJSON() })
    }
    pc.ondatachannel = (e) => this.adopt(id, peer, e.channel)
    this.peers.set(id, peer)
    return peer
  }

  private adopt(id: string, peer: Peer, channel: RTCDataChannel): void {
    peer.channel = channel
    channel.onmessage = (e) => {
      if (typeof e.data !== 'string') return
      let data: unknown
      try {
        data = JSON.parse(e.data)
      } catch {
        return
      }
      this.onMessage(id, data)
    }
  }

  /** A set-up message from another player (passed along by the game server). */
  async onSignal(from: string, data: Signal): Promise<void> {
    if (!from) return
    try {
      if (data.sdp) {
        // An offer comes from the maker: the guest makes its side then. A new offer for a connection
        // that was already set up means the maker starts again (after a lost connection): replace it.
        if (data.sdp.type === 'offer' && this.peers.get(from)?.described) this.drop(from)
        const peer = this.peers.get(from) ?? (data.sdp.type === 'offer' ? this.make(from) : null)
        if (!peer) return
        await peer.pc.setRemoteDescription(data.sdp)
        peer.described = true
        for (const c of peer.waiting.splice(0)) await peer.pc.addIceCandidate(c).catch(() => {})
        if (data.sdp.type === 'offer') {
          await peer.pc.setLocalDescription()
          if (peer.pc.localDescription) this.signal(from, { sdp: peer.pc.localDescription.toJSON() })
        }
      } else if (data.ice) {
        const peer = this.peers.get(from)
        if (!peer) return
        if (peer.described) await peer.pc.addIceCandidate(data.ice).catch(() => {})
        else peer.waiting.push(data.ice)
      }
    } catch (err) {
      console.warn('Direct connection: set-up failed', err)
    }
  }

  /** Forget the connection to one player (it is set up again with `connect`). */
  drop(id: string): void {
    this.peers.get(id)?.pc.close()
    this.peers.delete(id)
  }

  /** Is there a working direct connection to this player? */
  direct(id: string): boolean {
    return this.peers.get(id)?.channel?.readyState === 'open'
  }

  /** Send text straight to a player. False when there is no direct connection (use the server). */
  send(id: string, text: string): boolean {
    const channel = this.peers.get(id)?.channel
    if (!channel || channel.readyState !== 'open') return false
    try {
      channel.send(text)
      return true
    } catch {
      return false
    }
  }

  close(): void {
    this.keep([])
  }
}
