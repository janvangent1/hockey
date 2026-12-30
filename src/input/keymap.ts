import { t } from '../i18n/i18n'

/**
 * Which keys do what on the keyboard. Keys are stored by physical position (event.code), so a
 * choice works the same on AZERTY and QWERTY. Each action has a main key and sometimes a second
 * one (the arrows next to the letters). The player can change them in the menu (Toetsen), or pick
 * the left-handed set: running on the arrows, the ball on the letters at the left.
 * Kept on this device (localStorage).
 */
export type KeyAction = 'up' | 'down' | 'left' | 'right' | 'sprint' | 'pass' | 'lift' | 'tackle' | 'switch' | 'camera'

export type Bindings = Record<KeyAction, string[]>

export const KEY_ACTIONS: { id: KeyAction; label: string }[] = [
  { id: 'up', label: t('Vooruit') },
  { id: 'down', label: t('Achteruit') },
  { id: 'left', label: t('Links') },
  { id: 'right', label: t('Rechts') },
  { id: 'sprint', label: t('Sprinten') },
  { id: 'pass', label: t('Over de grond (pass / schot)') },
  { id: 'lift', label: t('Door de lucht') },
  { id: 'tackle', label: t('Tackelen') },
  { id: 'switch', label: t('Andere speler') },
  { id: 'camera', label: t('Camera') },
]

export const DEFAULT_BINDINGS: Bindings = {
  up: ['KeyW', 'ArrowUp'],
  down: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  pass: ['Space', 'KeyK'],
  lift: ['KeyJ'],
  tackle: ['KeyL'],
  switch: ['KeyQ', 'Tab'],
  camera: ['KeyC'],
}

/** Left-handed: the right hand runs on the arrows (or the number pad), the left hand plays the ball. */
export const LEFT_HANDED: Bindings = {
  up: ['ArrowUp', 'Numpad8'],
  down: ['ArrowDown', 'Numpad5'],
  left: ['ArrowLeft', 'Numpad4'],
  right: ['ArrowRight', 'Numpad6'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  pass: ['Space', 'KeyS'],
  lift: ['KeyD'],
  tackle: ['KeyA'],
  switch: ['KeyW', 'Tab'],
  camera: ['KeyC'],
}

/**
 * Two players on one keyboard (see local-play.ts). Player 1 on the left half: running on W A S D
 * (Z Q S D on AZERTY), the ball under the right hand on V, B and C. Player 2 on the right half:
 * running on the arrows, the ball under the left hand on K, L and J, or on the number pad.
 */
export const KEYS_LEFT: Bindings = {
  up: ['KeyW'],
  down: ['KeyS'],
  left: ['KeyA'],
  right: ['KeyD'],
  sprint: ['ShiftLeft'],
  pass: ['KeyV', 'Space'],
  lift: ['KeyB'],
  tackle: ['KeyC'],
  switch: ['KeyQ', 'Tab'],
  camera: [],
}

export const KEYS_RIGHT: Bindings = {
  up: ['ArrowUp'],
  down: ['ArrowDown'],
  left: ['ArrowLeft'],
  right: ['ArrowRight'],
  sprint: ['ShiftRight', 'Numpad0'],
  pass: ['KeyK', 'Numpad1'],
  lift: ['KeyL', 'Numpad2'],
  tackle: ['KeyJ', 'Numpad3'],
  switch: ['KeyI', 'NumpadDecimal'],
  camera: [],
}

/** Keys the game needs for itself: menu, chat, sound, zoom, the performance line. */
const RESERVED = new Set(['Escape', 'Enter', 'NumpadEnter', 'KeyM', 'KeyF', 'Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract', 'F5', 'F11', 'F12', 'MetaLeft', 'MetaRight'])

export function isReserved(code: string): boolean {
  return RESERVED.has(code)
}

const copy = (b: Bindings): Bindings => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, [...v]])) as Bindings

/** Give an action a new main key. The key is taken away from any other action first. */
export function rebind(b: Bindings, action: KeyAction, code: string): Bindings {
  if (isReserved(code)) return copy(b)
  const out = copy(b)
  for (const k of Object.keys(out) as KeyAction[]) out[k] = out[k].filter((c) => c !== code)
  out[action] = [code, ...b[action].slice(1).filter((c) => c !== code)]
  return out
}

/** Stored bindings, checked; anything missing or odd comes from the defaults. */
export function cleanBindings(text: string | null): Bindings {
  const out = copy(DEFAULT_BINDINGS)
  if (!text) return out
  try {
    const raw = JSON.parse(text) as Record<string, unknown>
    for (const { id } of KEY_ACTIONS) {
      const list = raw?.[id]
      if (Array.isArray(list) && list.length && list.every((c) => typeof c === 'string' && c.length < 24 && !isReserved(c))) out[id] = list.slice(0, 3) as string[]
    }
  } catch {
    // keep the defaults
  }
  return out
}

const NAMES: Record<string, string> = {
  Space: t('Spatie'),
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  ShiftLeft: t('Shift'),
  ShiftRight: t('Shift rechts'),
  ControlLeft: 'Ctrl',
  ControlRight: t('Ctrl rechts'),
  AltLeft: 'Alt',
  AltRight: 'Alt Gr',
  Tab: 'Tab',
  Backspace: '⌫',
  CapsLock: 'Caps Lock',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Slash: '/',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Backquote: '`',
}

/**
 * How a key is written on screen. `letter` gives the letter on that key for the keyboard in use
 * (AZERTY or QWERTY, see hud.ts); without it the QWERTY letter is shown.
 */
export function bindingLabel(code: string, letter?: (code: string) => string | undefined): string {
  if (NAMES[code]) return NAMES[code]
  const l = letter?.(code)
  if (l) return l
  if (code.startsWith('Key')) return code.slice(3)
  if (code.startsWith('Digit')) return code.slice(5)
  if (code.startsWith('Numpad')) return `num ${code.slice(6)}`
  return code
}

export const KEYS_STORAGE = 'fieldhockey.keys'
