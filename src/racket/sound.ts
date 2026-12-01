/**
 * Tennis and padel sounds, made live like the hockey sounds (no sound files):
 * - tennis: the "pok" of the ball on the strings, a soft bounce on the clay, polite applause, and
 *   an umpire calling "Out", "Fault", the score ("Fifteen love", "Deuce") and "Game";
 * - padel: the duller "tok" of the solid racket, a bounce on the turf, the boom of the ball
 *   against the glass and the rattle of the mesh.
 * The umpire speaks through the browser's speech (English calls, as at a real tournament).
 */
import type { Sound } from '../render/audio'
import type { RacketEvent, RacketGame } from './sim'

export class RacketSound {
  private callAt = 0

  constructor(private readonly sound: Sound) {}

  /** React to what happened in the game this step. */
  onEvents(events: readonly RacketEvent[], game: RacketGame): void {
    const tennis = game.sport === 'tennis'
    // Applause for the side of the player on this screen.
    const local = game.me.team
    for (const e of events) {
      switch (e.kind) {
        case 'hit':
          if (tennis) this.strings(e.power ?? 0.6)
          else this.paddle(e.power ?? 0.6)
          break
        case 'bounce':
          this.bounce(e.power ?? 0.5, tennis)
          break
        case 'wall':
          if (e.glass) this.glass()
          else this.mesh()
          break
        case 'net':
          this.netCord()
          break
        case 'fault':
          if (tennis) this.say(game.message?.text === 'DUBBELE FOUT' ? 'Double fault' : 'Fault')
          break
        case 'point': {
          const msg = game.message?.text ?? ''
          if (e.team === local) this.clap(tennis ? 0.45 : 0.35)
          if (!tennis) break
          if (msg === 'UIT') this.say('Out')
          else if (msg === 'NET') this.say('Net')
          // The score (unless the point ended the game: then "Game" follows).
          if (!events.some((x) => x.kind === 'game')) this.say(scoreCall(game), msg === 'UIT' || msg === 'NET' ? 0.9 : 0.4)
          break
        }
        case 'game':
          if (e.team === local) this.clap(0.8)
          if (tennis && !events.some((x) => x.kind === 'match')) this.say('Game', 0.4)
          break
        case 'match':
          this.clap(e.team === local ? 1 : 0.5)
          if (tennis) this.say('Game, set and match', 0.4)
          break
      }
    }
  }

  /* ------------------------------------------------------------ sounds */

  /** Tennis: the ball on tight strings, a bright "pok" with a little ring. */
  private strings(power: number): void {
    const g = this.sound.graph
    if (!g) return
    const t = g.ctx.currentTime
    const vol = 0.35 + 0.6 * power
    this.burst(t, 1900 + 400 * power, 1.6, 0.6 * vol, 0.03)
    this.tone(t, 'sine', 330 + 60 * power, 170, 0.55 * vol, 0.09)
    this.tone(t, 'triangle', 620, 560, 0.12 * vol, 0.12)
  }

  /** Padel: the solid racket, a duller and lower "tok". */
  private paddle(power: number): void {
    const g = this.sound.graph
    if (!g) return
    const t = g.ctx.currentTime
    const vol = 0.35 + 0.6 * power
    this.burst(t, 1100 + 300 * power, 1.2, 0.5 * vol, 0.035)
    this.tone(t, 'triangle', 820 + 120 * power, 420, 0.45 * vol, 0.07)
    this.tone(t, 'sine', 210, 120, 0.4 * vol, 0.08)
  }

  /** The bounce: a soft thud on clay (tennis), a little brighter on the padel turf. */
  private bounce(power: number, clay: boolean): void {
    const g = this.sound.graph
    if (!g) return
    const t = g.ctx.currentTime
    const vol = 0.12 + 0.3 * power
    this.burst(t, clay ? 600 : 900, 0.9, 0.6 * vol, clay ? 0.05 : 0.04, 'lowpass')
    this.tone(t, 'sine', clay ? 150 : 190, 90, 0.55 * vol, 0.06)
  }

  /** The ball against the glass: a low boom with a faint ring of the pane. */
  private glass(): void {
    const g = this.sound.graph
    if (!g) return
    const t = g.ctx.currentTime
    this.tone(t, 'sine', 110, 60, 0.55, 0.16)
    this.burst(t, 420, 1, 0.35, 0.08)
    this.tone(t, 'sine', 1150, 1100, 0.06, 0.35)
  }

  /** The ball in the mesh: a short metallic rattle. */
  private mesh(): void {
    const g = this.sound.graph
    if (!g) return
    const t = g.ctx.currentTime
    for (let i = 0; i < 5; i++) this.burst(t + i * 0.035 + Math.random() * 0.01, 3200 + Math.random() * 800, 4, 0.22 * (1 - i * 0.15), 0.025)
    this.tone(t, 'sine', 140, 80, 0.2, 0.07)
  }

  /** The ball clipping the net: a dull touch and a little rattle of the cord. */
  private netCord(): void {
    const g = this.sound.graph
    if (!g) return
    const t = g.ctx.currentTime
    this.burst(t, 700, 1, 0.3, 0.05, 'lowpass')
    this.burst(t + 0.03, 2400, 3, 0.1, 0.04)
  }

  /** Applause: many short claps over a second or two (intensity 0..1). */
  private clap(intensity: number): void {
    const g = this.sound.graph
    if (!g) return
    const t0 = g.ctx.currentTime + 0.15
    const claps = Math.round(14 + 50 * intensity)
    const length = 1 + 1.6 * intensity
    for (let i = 0; i < claps; i++) {
      // More claps at the start, thinning out.
      const at = t0 + length * Math.pow(Math.random(), 1.6)
      this.burst(at, 1500 + Math.random() * 1500, 1.1, (0.05 + 0.07 * Math.random()) * (0.6 + 0.4 * intensity), 0.02, 'bandpass')
    }
  }

  /** A short burst of filtered noise. */
  private burst(at: number, freq: number, q: number, vol: number, length: number, type: BiquadFilterType = 'bandpass'): void {
    const g = this.sound.graph
    if (!g) return
    const { ctx, out, noise } = g
    const n = ctx.createBufferSource()
    n.buffer = noise
    n.playbackRate.value = 0.9 + Math.random() * 0.2
    const f = ctx.createBiquadFilter()
    f.type = type
    f.frequency.value = freq
    f.Q.value = q
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(vol, at + 0.002)
    gain.gain.exponentialRampToValueAtTime(0.001, at + length)
    n.connect(f).connect(gain).connect(out)
    n.start(at, Math.random() * 0.8)
    n.stop(at + length + 0.02)
  }

  /** A short tone sliding from one pitch to another. */
  private tone(at: number, type: OscillatorType, from: number, to: number, vol: number, length: number): void {
    const g = this.sound.graph
    if (!g) return
    const { ctx, out } = g
    const o = ctx.createOscillator()
    o.type = type
    o.frequency.setValueAtTime(from, at)
    o.frequency.exponentialRampToValueAtTime(to, at + length)
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(vol, at + 0.003)
    gain.gain.exponentialRampToValueAtTime(0.001, at + length)
    o.connect(gain).connect(out)
    o.start(at)
    o.stop(at + length + 0.02)
  }

  /* ------------------------------------------------------------ umpire */

  /** The umpire's call, `delay` seconds from now (calls don't talk over each other). */
  private say(text: string, delay = 0): void {
    if (this.sound.muted || typeof speechSynthesis === 'undefined' || !this.sound.graph) return
    const now = performance.now() / 1000
    const at = Math.max(now + delay, this.callAt)
    this.callAt = at + 0.9
    window.setTimeout(() => {
      if (this.sound.muted) return
      const u = new SpeechSynthesisUtterance(text)
      u.lang = 'en-GB'
      const voice = speechSynthesis.getVoices().find((v) => v.lang === 'en-GB') ?? speechSynthesis.getVoices().find((v) => v.lang.startsWith('en'))
      if (voice) u.voice = voice
      u.rate = 1.05
      u.pitch = 0.95
      u.volume = 0.8
      speechSynthesis.speak(u)
    }, (at - now) * 1000)
  }

  /** Stop any calls still waiting (leaving the game). */
  stop(): void {
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel()
    this.callAt = 0
  }
}

/** The score as an umpire calls it, the server's score first: "Fifteen love", "Deuce", "Advantage". */
function scoreCall(game: RacketGame): string {
  const s = game.serveTeam
  const r = s === 0 ? 1 : 0
  const a = game.points[s]
  const b = game.points[r]
  if (a >= 3 && b >= 3) return a === b ? 'Deuce' : a > b ? 'Advantage server' : 'Advantage receiver'
  const word = ['love', 'fifteen', 'thirty', 'forty']
  if (a === b) return `${cap(word[a])} all`
  return `${cap(word[a])} ${word[b]}`
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
