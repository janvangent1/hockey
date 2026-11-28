/**
 * Voice chat between the two players of a room: a direct (peer-to-peer) WebRTC audio
 * connection; the server only passes the set-up messages along. The microphone is off until
 * the player presses the mic button, and can be muted again any time.
 */
export class Voice {
  private pc: RTCPeerConnection | null = null
  private mic: MediaStream | null = null
  private makingOffer = false
  private readonly audio = new Audio()
  micOn = false
  /** False once the browser refused the microphone (or there is none). */
  hasMic = true

  /** `polite`: the guest gives way when both sides start negotiating at once. */
  constructor(
    private readonly signal: (data: unknown) => void,
    private readonly polite: boolean,
  ) {
    this.audio.autoplay = true
  }

  private ensure(): RTCPeerConnection {
    if (this.pc) return this.pc
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] })
    pc.onicecandidate = (e) => {
      if (e.candidate) this.signal({ ice: e.candidate.toJSON() })
    }
    pc.ontrack = (e) => {
      this.audio.srcObject = e.streams[0] ?? new MediaStream([e.track])
      void this.audio.play().catch(() => {})
    }
    pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true
        await pc.setLocalDescription()
        this.signal({ sdp: pc.localDescription?.toJSON() })
      } catch (err) {
        console.warn('Voice: negotiation failed', err)
      } finally {
        this.makingOffer = false
      }
    }
    this.pc = pc
    return pc
  }

  /** Handle a set-up message from the other player. */
  async onSignal(data: { sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit }): Promise<void> {
    const pc = this.ensure()
    try {
      if (data.sdp) {
        const collision = data.sdp.type === 'offer' && (this.makingOffer || pc.signalingState !== 'stable')
        if (collision && !this.polite) return
        await pc.setRemoteDescription(data.sdp)
        if (data.sdp.type === 'offer') {
          await pc.setLocalDescription()
          this.signal({ sdp: pc.localDescription?.toJSON() })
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
      const pc = this.ensure()
      for (const track of this.mic.getAudioTracks()) pc.addTrack(track, this.mic)
      this.micOn = true
      return true
    }
    this.micOn = !this.micOn
    for (const track of this.mic.getAudioTracks()) track.enabled = this.micOn
    return this.micOn
  }

  close(): void {
    this.mic?.getTracks().forEach((t) => t.stop())
    this.pc?.close()
    this.pc = null
    this.mic = null
    this.micOn = false
    this.audio.srcObject = null
  }
}
