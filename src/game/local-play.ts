import { muteEdges, type InputSource } from '../input/controls'
import type { Match } from '../sim/match'
import type { Basis, InputActions } from '../sim/types'
import type { RemoteInput } from '../sim/control'
import { t } from '../i18n/i18n'

/*
 * Two players on the same computer: together in Gantoise against the computer, or against each
 * other (player 2 plays the opponent). Each plays from their own source: a half of the keyboard,
 * the whole keyboard or a controller (see InputSource). The match treats player 2 like a second
 * human online (Match.others), only the input comes from this computer instead of the network.
 */

export type LocalMode = 'solo' | 'coop' | 'versus'

export const SOURCE_LABEL: Record<InputSource, string> = {
  keys: t('Toetsenbord (je eigen toetsen)'),
  'keys-left': t('Toetsenbord links'),
  'keys-right': t('Toetsenbord rechts'),
  pad1: t('Controller 1'),
  pad2: t('Controller 2'),
  touch: t('Aanraakscherm'),
}

export const SOURCE_ORDER: InputSource[] = ['keys-left', 'keys-right', 'keys', 'pad1', 'pad2', 'touch']

/** The choices in the menu: the touch screen only on a tablet or phone, and then first. */
export function sourceChoices(touch: boolean): InputSource[] {
  return touch ? ['touch', ...SOURCE_ORDER.filter((s) => s !== 'touch')] : SOURCE_ORDER.filter((s) => s !== 'touch')
}

/** How each source is played, for the menu. */
export const SOURCE_HELP: Record<InputSource, string> = {
  'keys-left': t('lopen Z Q S D (W A S D), sprinten Shift links, over de grond V of spatie, door de lucht B, tackelen C, andere speler A (Q) of Tab'),
  'keys-right': t('lopen met de pijltjes, sprinten Shift rechts, over de grond K, door de lucht L, tackelen J, andere speler I (of het numeriek klavier: 1, 2, 3, 0 en de punt)'),
  keys: t('je eigen toetsen (zie Toetsen in het menu)'),
  pad1: t('linker stick lopen, RT sprinten, A over de grond, B door de lucht, X tackelen, LB andere speler'),
  pad2: t('linker stick lopen, RT sprinten, A over de grond, B door de lucht, X tackelen, LB andere speler'),
  touch: t('speelt met de stick en de knoppen op het scherm'),
}

/**
 * A good start: two controllers, one controller and the keyboard, or both on the keyboard. On a
 * tablet or phone (`touch`, no keyboard): one on the screen and one with a controller.
 */
export function defaultSources(pads: number, touch = false): [InputSource, InputSource] {
  if (pads >= 2) return ['pad1', 'pad2']
  if (touch) return ['touch', 'pad1']
  if (pads === 1) return ['keys', 'pad1']
  return ['keys-left', 'keys-right']
}

/**
 * Player `seat` picked `source`: the other player moves off it when they clash (the same
 * controller, the same half, or the whole keyboard together with a half of it).
 */
export function fixSources(sources: readonly InputSource[], seat: number, source: InputSource): [InputSource, InputSource] {
  const out: [InputSource, InputSource] = [sources[0], sources[1]]
  out[seat] = source
  const other = 1 - seat
  const keys = (s: InputSource) => s.startsWith('keys')
  const clash = out[other] === source || (keys(source) && keys(out[other]) && (source === 'keys' || out[other] === 'keys'))
  if (clash) {
    if (source === 'keys-left') out[other] = 'keys-right'
    else if (source === 'keys-right') out[other] = 'keys-left'
    else if (source === 'keys') out[other] = 'pad1'
    else out[other] = source === 'pad1' ? 'pad2' : 'pad1'
  }
  return out
}

export class LocalPlay {
  /** The two-player game chosen on the Multiplayer sheet (a match from "Wedstrijd" is always solo). */
  mode: LocalMode = 'coop'
  sources: [InputSource, InputSource]
  /** Player 2's button presses in a frame that ran no simulation step (they count in the next). */
  private carry: InputActions | null = null

  constructor(sources: [InputSource, InputSource] | null, pads: number, touch = false) {
    this.sources = sources ?? defaultSources(pads, touch)
  }

  get versus(): boolean {
    return this.mode === 'versus'
  }

  /** Is a second player on this computer in the match under way? */
  playing(match: Match): boolean {
    return this.mode !== 'solo' && match.others.length > 0
  }

  /**
   * A new match: player 2 joins Gantoise (together) or takes the opponent (against each other).
   * `allowed`: not in the tournament or "Leer spelen", which are for one player.
   */
  setup(match: Match, allowed: boolean): void {
    this.carry = null
    match.others =
      allowed && this.mode !== 'solo'
        ? [{ controlled: 0, team: this.versus ? 1 : 0, charging: false, shotPower: 0, passCharging: false, passPower: 0, lift: 0 }]
        : []
  }

  /** Player 2's input for the steps of this frame (with presses carried over from the last frame). */
  remote(second: InputActions, basis: Basis): RemoteInput {
    const c = this.carry
    const actions = c
      ? {
          ...second,
          pass: second.pass || c.pass,
          passReleased: second.passReleased || c.passReleased,
          shoot: second.shoot || c.shoot,
          shootReleased: second.shootReleased || c.shootReleased,
          tackle: second.tackle || c.tackle,
          switchPlayer: second.switchPlayer || c.switchPlayer,
        }
      : second
    return { actions, basis }
  }

  /** After a step: a press counts once. */
  stepped(input: RemoteInput): RemoteInput {
    return { ...input, actions: muteEdges(input.actions) }
  }

  /** End of the frame: keep player 2's presses when no step ran (`steps` 0). */
  frameDone(input: RemoteInput | null, steps: number): void {
    this.carry = input && steps === 0 ? input.actions : null
  }
}
