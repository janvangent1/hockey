/**
 * Voice chat between the players of a room: a direct (peer-to-peer) WebRTC audio connection to
 * each other player (one in a room of two, three in 2 against 2); the server only passes the
 * set-up messages along. The microphone is off until the player presses the mic button, and can
 * be muted again any time. One microphone feeds every connection.
 */
interface Peer {
  pc: RTCPeerConnection
  audio: HTMLAudioElement
  makingOffer: boolean
  /** Gives way when both sides start negotiating at once (decided by id, the same on both ends). */
  polite: boolean
}

export class Voice {
  private readonly peers = new Map<string, Peer>()
  /** The other players in the room, by id. */
  private others: string[] = []
  private mic: MediaStream | null = null
  micOn = false
  /** False once the browser refused the microphone (or there is none). */
  hasMic = true

  constructor(
    private readonly signal: (to: string, data: unknown) => void,
    private readonly myId: string,
  ) {}

  /** The other players in the room: connections to players who left are closed. */
  setPeers(ids: string[]): void {
    this.others = ids
    for (const [id, peer] of this.peers) {
      if (!ids.includes(id)) this.drop(id, peer)
    }
    // With the microphone on, newcomers hear it too.
    if (this.mic) for (const id of ids) this.ensure(id)
  }

  private ensure(id: string): Peer {
    const existing = this.peers.get(id)
    if (existing) return existing
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] })
    const audio = new Audio()
    audio.autoplay = true
    const peer: Peer = { pc, audio, makingOffer: false, polite: this.myId > id }
    pc.onicecandidate = (e) => {
      if (e.candidate) this.signal(id, { ice: e.candidate.toJSON() })
    }
    pc.ontrack = (e) => {
      audio.srcObject = e.streams[0] ?? new MediaStream([e.track])
      void audio.play().catch(() => {})
    }
    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true
        await pc.setLocalDescription()
        this.signal(id, { sdp: pc.localDescription?.toJSON() })
      } catch (err) {
        console.warn('Voice: negotiation failed', err)
      } finally {
        peer.makingOffer = false
      }
    }
    this.peers.set(id, peer)
    if (this.mic) for (const track of this.mic.getAudioTracks()) pc.addTrack(track, this.mic)
    return peer
  }

  private drop(id: string, peer: Peer): void {
    peer.pc.close()
    peer.audio.srcObject = null
    this.peers.delete(id)
  }

  /** Handle a set-up message from another player. */
  async onSignal(from: string, data: { sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit }): Promise<void> {
    if (!from) return
    const peer = this.ensure(from)
    const pc = peer.pc
    try {
      if (data.sdp) {
        const collision = data.sdp.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable')
        if (collision && !peer.polite) return
        await pc.setRemoteDescription(data.sdp)
        if (data.sdp.type === 'offer') {
          await pc.setLocalDescription()
          this.signal(from, { sdp: pc.localDescription?.toJSON() })
        }
      } else if (data.ice) {
        await pc.addIceCandidate(data.ice).catch(() => {})
      }
    } catch (err) {
      console.warn('Voice: connection error', err)
    }
  }

  /** Microphone on/off. The first time, the browser asks permission. */
  async toggleMic(): Promise<boolean> {
    if (!this.mic) {
      try {
        this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      } catch {
        this.hasMic = false
        return false
      }
      for (const id of new Set([...this.others, ...this.peers.keys()])) {
        const peer = this.peers.get(id)
        if (peer) for (const track of this.mic.getAudioTracks()) peer.pc.addTrack(track, this.mic)
        else this.ensure(id)
      }
      this.micOn = true
      return true
    }
    this.micOn = !this.micOn
    for (const track of this.mic.getAudioTracks()) track.enabled = this.micOn
    return this.micOn
  }

  close(): void {
    this.mic?.getTracks().forEach((t) => t.stop())
    for (const [id, peer] of this.peers) this.drop(id, peer)
    this.mic = null
    this.micOn = false
    this.others = []
  }
}
