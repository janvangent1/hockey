import { store } from '../game/storage'
import type { SimEvent } from '../sim/events'
import { rules } from '../sim/category'

/**
 * Crowd recordings in public/sounds/ (CC0, from BigSoundBank; see README):
 * - cheer-teens-1/2: a group shouting "yeah" and clapping (4 and 5.5 s),
 * - cheer-bar: a small audience cheering and whooping (6.5 s, peak at 1.5-3 s),
 * - applause-150: 150 people applauding (25 s, steady from 2 to 20 s),
 * - applause-40: about 40 people applauding (15 s, clapping from 1.6 to 10 s).
 */
const CLIPS = ['cheer-teens-1', 'cheer-teens-2', 'cheer-bar', 'applause-150', 'applause-40'] as const

/**
 * Game sounds, mostly synthesised live with the Web Audio API:
 * - stick on ball: the short, dry "tok" of a hard hockey ball off a carbon stick,
 * - the umpire's pea whistle (with its trill), short for a decision, long for a goal,
 *   three blasts at the end of a period,
 * - the crowd after a goal and at the walk-out: real recordings (CLIPS), synthesised until they
 *   have loaded.
 * Browsers only allow audio after a key press or click, so `unlock()` is called on input.
 */
export class Sound {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private noise: AudioBuffer | null = null
  muted = store.getItem('fieldhockey.muted') === '1'

  unlock(): void {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctx) return
      this.ctx = new Ctx()
      this.master = this.ctx.createGain()
      this.master.gain.value = this.muted ? 0 : 0.8
      this.master.connect(this.ctx.destination)
      const len = Math.floor(this.ctx.sampleRate * 1.2)
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate)
      const data = this.noise.getChannelData(0)
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1
      this.loadClips(this.ctx)
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume()
  }

  toggleMute(): boolean {
    this.muted = !this.muted
    store.setItem('fieldhockey.muted', this.muted ? '1' : '0')
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.8
    return this.muted
  }

  private rain: { src: AudioBufferSourceNode; gain: GainNode } | null = null

  /**
   * A soft, steady patter of rain on the ground (looped, filtered noise). Called every frame with
   * whether it should be heard; it fades in and out.
   */
  setRain(on: boolean): void {
    const ctx = this.ctx
    const out = this.master
    if (!ctx || !out || !this.noise) return
    if (on && !this.rain) {
      const src = ctx.createBufferSource()
      src.buffer = this.noise
      src.loop = true
      const low = ctx.createBiquadFilter()
      low.type = 'lowpass'
      low.frequency.value = 2600
      const high = ctx.createBiquadFilter()
      high.type = 'highpass'
      high.frequency.value = 500
      const gain = ctx.createGain()
      gain.gain.value = 0
      gain.gain.setTargetAtTime(0.06, ctx.currentTime, 0.8)
      src.connect(low).connect(high).connect(gain).connect(out)
      src.start()
      this.rain = { src, gain }
    } else if (!on && this.rain) {
      const r = this.rain
      this.rain = null
      r.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.4)
      r.src.stop(ctx.currentTime + 2)
    }
  }

  /** React to what happened in the match this frame. */
  onEvent(e: SimEvent): void {
    if (!this.ctx) return
    switch (e.kind) {
      case 'shot':
        // Without hitting (the hall) a shot is a push: it sounds like the hardest pass, not a crack.
        if (!rules().hitting) this.hit(0.65, false)
        else this.hit(0.55 + 0.45 * e.power, true)
        break
      case 'pass':
        this.hit(0.25 + 0.4 * e.power, false)
        break
      case 'trap':
      case 'steal':
        this.hit(0.18, false, 0.8)
        break
      case 'save':
        this.hit(0.5, false, 0.6)
        break
      case 'board':
        // Ball against the indoor side-board: a lower, woodier knock.
        this.hit(0.15 + 0.4 * e.power, false, 0.45)
        break
      case 'whistle':
        if (e.signal === 'end') this.whistle([0.22, 0.22, 0.9])
        else if (e.signal === 'goal') {
          this.whistle([0.85])
          // The home crowd erupts for Gantoise; the visitors' fans clap politely for their goal.
          this.cheer(e.team === 0 ? 1 : 0.4)
        }
        else this.whistle([0.38])
        break
      default:
        break
    }
  }

  /** Applause from the stand (the teams walking out). `intensity` 0..1. */
  applause(intensity: number): void {
    if (!this.ctx) return
    const big = this.clips.get('applause-150')
    if (!big) {
      this.cheer(intensity)
      return
    }
    // A stretch from the steady middle of the 150-people recording, swelling in and dying away.
    this.play(big, { offset: 1.5 + Math.random() * 6, duration: 7, gain: 1.6 * intensity, fadeIn: 0.8, fadeOut: 2.4 })
  }

  /** Decoded crowd recordings by name (see CLIPS); empty until they have loaded. */
  private readonly clips = new Map<string, AudioBuffer>()
  private clipsRequested = false

  /** Fetch and decode the crowd recordings once; until then (or if it fails) the crowd is synthesised. */
  private loadClips(ctx: AudioContext): void {
    if (this.clipsRequested) return
    this.clipsRequested = true
    for (const name of CLIPS) {
      fetch(`${import.meta.env.BASE_URL}sounds/${name}.mp3`)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${r.status}`))))
        .then((data) => ctx.decodeAudioData(data))
        .then((buffer) => this.clips.set(name, buffer))
        .catch((err: unknown) => console.warn(`sound ${name} not loaded, using the synthesised crowd:`, err))
    }
  }

  /**
   * Play part of a recording: from `offset` for `duration` seconds, faded in and out, a little
   * left or right (`pan` -1..1), `delay` seconds from now, slightly faster or slower (`rate`).
   */
  private play(buffer: AudioBuffer, o: { offset?: number; duration?: number; gain: number; fadeIn?: number; fadeOut?: number; pan?: number; delay?: number; rate?: number; out?: AudioNode }): void {
    const ctx = this.ctx
    const out = o.out ?? this.master
    if (!ctx || !out) return
    const rate = o.rate ?? 0.97 + Math.random() * 0.06
    const offset = Math.min(o.offset ?? 0, buffer.duration - 0.1)
    const duration = Math.min(o.duration ?? buffer.duration, (buffer.duration - offset) / rate)
    const t0 = ctx.currentTime + 0.02 + (o.delay ?? 0)
    const fadeIn = Math.min(o.fadeIn ?? 0.01, duration / 2)
    const fadeOut = Math.min(o.fadeOut ?? 0.3, duration - fadeIn)
    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.playbackRate.value = rate
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, t0)
    g.gain.linearRampToValueAtTime(o.gain, t0 + fadeIn)
    g.gain.setValueAtTime(o.gain, t0 + duration - fadeOut)
    g.gain.linearRampToValueAtTime(0, t0 + duration)
    let node: AudioNode = src.connect(g)
    if (o.pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner()
      p.pan.value = o.pan
      node = node.connect(p)
    }
    node.connect(out)
    src.start(t0, offset)
    src.stop(t0 + duration + 0.05)
  }

  /** The volume stage of the crowd after the last goal (see `goalBus`), until it has gone quiet. */
  private crowdBus: GainNode | null = null

  /**
   * A volume stage for the crowd after a goal: full for `holdFor` seconds, then dying away by
   * `endAt`. When the announcer starts speaking sooner, `duckCrowd` brings it down at once.
   */
  private goalBus(holdFor: number, endAt: number): GainNode | null {
    const ctx = this.ctx
    const out = this.master
    if (!ctx || !out) return null
    const t = ctx.currentTime
    const bus = ctx.createGain()
    bus.gain.setValueAtTime(1, t)
    bus.gain.setValueAtTime(1, t + holdFor)
    bus.gain.linearRampToValueAtTime(0, t + endAt)
    bus.connect(out)
    this.crowdBus = bus
    // Let go of the stage once it has gone quiet (a duck only makes it end sooner).
    setTimeout(() => {
      bus.disconnect()
      if (this.crowdBus === bus) this.crowdBus = null
    }, (endAt + 1) * 1000)
    return bus
  }

  /** The announcer starts speaking: the crowd after a goal drops quickly and dies away under him. */
  duckCrowd(): void {
    const ctx = this.ctx
    const bus = this.crowdBus
    if (!ctx || !bus) return
    this.crowdBus = null
    const t = ctx.currentTime
    const g = bus.gain
    g.cancelScheduledValues(t)
    g.setValueAtTime(g.value, t)
    g.linearRampToValueAtTime(Math.min(g.value, 0.25), t + 0.4)
    g.linearRampToValueAtTime(0, t + 3)
  }

  /**
   * The crowd after a goal, from recordings (CC0, see README): for Gantoise two groups shouting
   * "yeah" and clapping on either side, cheering with whoops under them and the whole stand
   * applauding on; for the visitors only the polite clapping of a small group. False when the
   * recordings aren't there (yet).
   */
  private cheerRecorded(intensity: number): boolean {
    const teens1 = this.clips.get('cheer-teens-1')
    const teens2 = this.clips.get('cheer-teens-2')
    const bar = this.clips.get('cheer-bar')
    const big = this.clips.get('applause-150')
    const small = this.clips.get('applause-40')
    if (intensity >= 0.7) {
      if (!teens1 || !teens2 || !bar || !big) return false
      // Loud for the goal itself; down as soon as the announcer speaks (duckCrowd).
      const out = this.goalBus(3.5, 7)
      if (!out) return false
      const flip = Math.random() < 0.5 ? 1 : -1
      this.play(teens1, { gain: 1.0 * intensity, pan: -0.45 * flip, fadeOut: 0.8, out })
      this.play(teens2, { gain: 1.25 * intensity, pan: 0.45 * flip, delay: 0.1 + Math.random() * 0.15, fadeOut: 1, out })
      this.play(bar, { offset: 0.4, gain: 0.7 * intensity, delay: 0.05, fadeOut: 1.5, out })
      this.play(big, { offset: 3 + Math.random() * 8, duration: 7, gain: 1.1 * intensity, delay: 0.2, fadeIn: 0.6, fadeOut: 2.5, out })
      return true
    }
    if (!small) return false
    // The visitors' goal: the announcer speaks almost at once, so the clapping drops quickly.
    const out = this.goalBus(1.5, 4.5)
    if (!out) return false
    // The steady clapping of the 40-people recording starts about 1.6 s in.
    this.play(small, { offset: 1.6 + Math.random(), duration: 4, gain: 4 * intensity, fadeIn: 0.15, fadeOut: 1.5, out })
    return true
  }

  /** Stick strikes ball. `strength` 0..1; `pitch` lowers the click for soft touches. */
  /** The audio graph for other sound makers (tennis and padel), once the browser allows sound. */
  get graph(): { ctx: AudioContext; out: GainNode; noise: AudioBuffer } | null {
    return this.ctx && this.master && this.noise ? { ctx: this.ctx, out: this.master, noise: this.noise } : null
  }

  private hit(strength: number, shot: boolean, pitch = 1): void {
    const ctx = this.ctx
    const out = this.master
    if (!ctx || !out || !this.noise) return
    const t = ctx.currentTime
    const vol = 0.25 + 0.75 * strength

    // The click: a very short burst of band-passed noise.
    const n = ctx.createBufferSource()
    n.buffer = this.noise
    n.playbackRate.value = 0.9 + Math.random() * 0.2
    const bp = ctx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.frequency.value = 2600 * pitch
    bp.Q.value = 1.4
    const ng = ctx.createGain()
    ng.gain.setValueAtTime(0, t)
    ng.gain.linearRampToValueAtTime(0.9 * vol, t + 0.001)
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.035 + 0.02 * strength)
    n.connect(bp).connect(ng).connect(out)
    n.start(t, Math.random() * 0.5)
    n.stop(t + 0.08)

    // The hollow "tok" of the hard ball: a short pitched knock that drops quickly.
    const o = ctx.createOscillator()
    o.type = 'triangle'
    const f = (1250 + Math.random() * 150) * pitch
    o.frequency.setValueAtTime(f, t)
    o.frequency.exponentialRampToValueAtTime(f * 0.55, t + 0.05)
    const og = ctx.createGain()
    og.gain.setValueAtTime(0, t)
    og.gain.linearRampToValueAtTime(0.45 * vol, t + 0.002)
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.07)
    o.connect(og).connect(out)
    o.start(t)
    o.stop(t + 0.09)

    // A hard hit also has some low body.
    if (shot) {
      const b = ctx.createOscillator()
      b.type = 'sine'
      b.frequency.setValueAtTime(190, t)
      b.frequency.exponentialRampToValueAtTime(80, t + 0.09)
      const bg = ctx.createGain()
      bg.gain.setValueAtTime(0, t)
      bg.gain.linearRampToValueAtTime(0.5 * vol, t + 0.003)
      bg.gain.exponentialRampToValueAtTime(0.001, t + 0.11)
      b.connect(bg).connect(out)
      b.start(t)
      b.stop(t + 0.13)
    }
  }

  /**
   * Crowd cheering after a goal: a swelling roar, a handful of shouting voices and applause.
   * `intensity` 0..1 (1 = the whole home crowd).
   */
  private cheer(intensity: number): void {
    const ctx = this.ctx
    const out = this.master
    if (!ctx || !out || !this.noise) return
    if (this.cheerRecorded(intensity)) return
    const t0 = ctx.currentTime + 0.05
    const length = 3.4

    // 1. The roar: broadband noise shaped like many voices together, swelling and fading.
    const roar = ctx.createBufferSource()
    roar.buffer = this.noise
    roar.loop = true
    const band = ctx.createBiquadFilter()
    band.type = 'bandpass'
    band.frequency.value = 850
    band.Q.value = 0.6
    const soft = ctx.createBiquadFilter()
    soft.type = 'lowpass'
    soft.frequency.value = 2800
    const roarGain = ctx.createGain()
    const peak = 0.42 * intensity
    roarGain.gain.setValueAtTime(0.0001, t0)
    roarGain.gain.exponentialRampToValueAtTime(peak, t0 + 0.4)
    roarGain.gain.setValueAtTime(peak, t0 + 1.5)
    roarGain.gain.exponentialRampToValueAtTime(0.0001, t0 + length)
    // Slow waves in the volume, as a real crowd surges.
    const wave = ctx.createOscillator()
    wave.frequency.value = 2.5 + Math.random() * 2
    const waveDepth = ctx.createGain()
    waveDepth.gain.value = peak * 0.25
    wave.connect(waveDepth).connect(roarGain.gain)
    roar.connect(band).connect(soft).connect(roarGain).connect(out)
    roar.start(t0)
    wave.start(t0)
    roar.stop(t0 + length + 0.1)
    wave.stop(t0 + length + 0.1)

    // 2. Individual shouts ("jeej!"): narrow vocal formants that rise and fall.
    const voices = Math.round(4 + 8 * intensity)
    for (let v = 0; v < voices; v++) {
      const start = t0 + Math.random() * 0.5
      const dur = 0.6 + Math.random() * 0.9
      const src = ctx.createBufferSource()
      src.buffer = this.noise
      src.loop = true
      const f1 = ctx.createBiquadFilter()
      f1.type = 'bandpass'
      const base = 380 + Math.random() * 520
      f1.frequency.setValueAtTime(base, start)
      f1.frequency.linearRampToValueAtTime(base * (1.25 + Math.random() * 0.3), start + dur * 0.4)
      f1.frequency.linearRampToValueAtTime(base * 0.9, start + dur)
      f1.Q.value = 9
      const g = ctx.createGain()
      const vol = (0.18 + Math.random() * 0.12) * intensity
      g.gain.setValueAtTime(0.0001, start)
      g.gain.exponentialRampToValueAtTime(vol, start + 0.12)
      g.gain.exponentialRampToValueAtTime(0.0001, start + dur)
      src.connect(f1).connect(g).connect(out)
      src.start(start, Math.random())
      src.stop(start + dur + 0.05)
    }

    // 3. Applause: many short claps, thick at first and thinning out.
    const claps = Math.round(60 + 180 * intensity)
    for (let c = 0; c < claps; c++) {
      const u = Math.random()
      const at = t0 + 0.15 + u * u * (length - 0.3)
      const src = ctx.createBufferSource()
      src.buffer = this.noise
      const f = ctx.createBiquadFilter()
      f.type = 'bandpass'
      f.frequency.value = 1300 + Math.random() * 1500
      f.Q.value = 1.2
      const g = ctx.createGain()
      const vol = (0.05 + Math.random() * 0.1) * (0.4 + 0.6 * intensity) * (1 - u * 0.6)
      g.gain.setValueAtTime(vol, at)
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.018 + Math.random() * 0.012)
      src.connect(f).connect(g).connect(out)
      src.start(at, Math.random())
      src.stop(at + 0.04)
    }
  }

  /** Umpire's whistle: one blast per duration (seconds), with the pea's trill. */
  private whistle(blasts: number[]): void {
    const ctx = this.ctx
    const out = this.master
    if (!ctx || !out || !this.noise) return
    let t = ctx.currentTime + 0.02
    for (const dur of blasts) {
      const g = ctx.createGain()
      g.gain.setValueAtTime(0, t)
      g.gain.linearRampToValueAtTime(0.32, t + 0.025)
      g.gain.setValueAtTime(0.32, t + dur - 0.05)
      g.gain.linearRampToValueAtTime(0, t + dur)
      g.connect(out)
      // Two close tones give the whistle its shrill edge.
      for (const base of [2900, 3080]) {
        const o = ctx.createOscillator()
        o.type = 'sine'
        o.frequency.value = base
        // The pea rattling inside: fast frequency wobble.
        const trill = ctx.createOscillator()
        trill.frequency.value = 26 + Math.random() * 4
        const depth = ctx.createGain()
        depth.gain.value = 110
        trill.connect(depth).connect(o.frequency)
        const og = ctx.createGain()
        og.gain.value = 0.5
        o.connect(og).connect(g)
        o.start(t)
        trill.start(t)
        o.stop(t + dur + 0.02)
        trill.stop(t + dur + 0.02)
      }
      // Breath noise.
      const n = ctx.createBufferSource()
      n.buffer = this.noise
      const hp = ctx.createBiquadFilter()
      hp.type = 'bandpass'
      hp.frequency.value = 3000
      hp.Q.value = 2
      const ng = ctx.createGain()
      ng.gain.value = 0.25
      n.connect(hp).connect(ng).connect(g)
      n.start(t)
      n.stop(t + dur + 0.02)
      t += dur + 0.12
    }
  }
}
