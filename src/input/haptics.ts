/**
 * Vibration feedback: the phone's vibration motor (Android browsers; iPhones do not allow it)
 * or the rumble motors of a game controller (Chrome and Edge).
 *
 * Only the device the player is using right now vibrates: a controller when they play with the
 * controller, the phone when they play with the touch buttons. Keyboard play has no vibration.
 */
import type { Match, SimEvent } from '../sim/match'
import type { Device } from '../sim/types'

/** One pulse: how long (ms) and how strong (0..1). A pattern alternates pulse and pause. */
type Pulse = { ms: number; strength: number }
type Pattern = (Pulse | number)[]

interface RumbleActuator {
  playEffect(type: 'dual-rumble', params: { startDelay?: number; duration: number; strongMagnitude: number; weakMagnitude: number }): Promise<unknown>
}

export class Haptics {
  private timers: number[] = []

  /** React to what happened in the match this frame. */
  onEvent(e: SimEvent, match: Match, device: Device): void {
    if (device === 'keyboard') return
    const me = match.controlled
    const myTeam = match.players[me]?.team ?? 0
    switch (e.kind) {
      case 'whistle':
        if (e.signal === 'goal') {
          // Scoring: a happy triple buzz. Conceding: one dull thud.
          if (e.team === myTeam) this.play([{ ms: 90, strength: 1 }, 70, { ms: 90, strength: 1 }, 70, { ms: 260, strength: 1 }], device)
          else this.play([{ ms: 220, strength: 0.45 }], device)
        } else if (e.signal === 'end') this.play([{ ms: 140, strength: 0.6 }, 120, { ms: 140, strength: 0.6 }, 120, { ms: 400, strength: 0.8 }], device)
        break
      case 'shot':
        if (e.player === me) this.play([{ ms: 30 + 40 * e.power, strength: 0.35 + 0.55 * e.power }], device)
        break
      case 'steal':
        // Losing the ball is felt a bit more than winning it.
        if (e.victim === me) this.play([{ ms: 110, strength: 0.7 }], device)
        else if (e.player === me) this.play([{ ms: 45, strength: 0.5 }], device)
        break
      case 'save':
        if (match.players[e.player]?.team !== myTeam) this.play([{ ms: 70, strength: 0.5 }], device)
        break
      default:
        break
    }
  }

  private play(pattern: Pattern, device: Device): void {
    if (device === 'gamepad') this.rumble(pattern)
    else if (device === 'touch') this.vibrate(pattern)
  }

  private vibrate(pattern: Pattern): void {
    if (typeof navigator.vibrate !== 'function') return
    // The phone motor has no strength setting: weak pulses are simply made shorter.
    const times = pattern.map((step) => (typeof step === 'number' ? step : Math.round(step.ms * (0.5 + 0.5 * step.strength))))
    try {
      navigator.vibrate(times)
    } catch {
      // Not allowed (e.g. before the first touch): ignore.
    }
  }

  private rumble(pattern: Pattern): void {
    const pad = activePad()
    const actuator = (pad as unknown as { vibrationActuator?: RumbleActuator } | null)?.vibrationActuator
    if (!actuator?.playEffect) return
    for (const id of this.timers) clearTimeout(id)
    this.timers = []
    let at = 0
    for (const step of pattern) {
      if (typeof step === 'number') {
        at += step
        continue
      }
      const { ms, strength } = step
      const fire = () => {
        // The heavy motor carries the strong pulses, the light one gives every pulse some buzz.
        actuator.playEffect('dual-rumble', { duration: ms, strongMagnitude: strength * strength, weakMagnitude: Math.min(1, 0.3 + strength * 0.7) }).catch(() => undefined)
      }
      if (at === 0) fire()
      else this.timers.push(window.setTimeout(fire, at))
      at += ms
    }
  }
}

function activePad(): Gamepad | null {
  // The same choice as the controls: the first pad with the standard (Xbox) layout.
  const pads = (navigator.getGamepads?.() ?? []).filter((pad): pad is Gamepad => pad !== null)
  return pads.find((pad) => pad.mapping === 'standard') ?? pads[0] ?? null
}
