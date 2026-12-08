import type { Device, InputActions } from '../sim/types'
import { emptyActions } from '../sim/types'
import type { TouchControls, TouchState } from './touch'

const DEADZONE = 0.18

export function applyDeadzone(v: number, dead = DEADZONE): number {
  const a = Math.abs(v)
  if (a < dead) return 0
  return Math.sign(v) * ((a - dead) / (1 - dead))
}

export interface PadReading {
  pass: boolean
  passHeld: boolean
  passReleased: boolean
  shoot: boolean
  shootHeld: boolean
  shootReleased: boolean
  lift: number
  tackle: boolean
  switchPlayer: boolean
  toggleCamera: boolean
  menu: boolean
  sprint: boolean
  /** D-pad up/down: camera zoom in (+1) or out (-1) while held. */
  zoom: number
  moveX: number
  moveY: number
  aimX: number
  aimY: number
  aimActive: boolean
  active: boolean
}

/** Standard mapping: Xbox A/B/X/Y, LB/RB, RT, left and right sticks. */
export function readStandardPad(
  buttons: readonly number[],
  axes: readonly number[],
  prevDown: readonly boolean[],
): { reading: PadReading; nextDown: boolean[] } {
  const down = buttons.map((v) => v > 0.45)
  const edge = (index: number) => down[index] === true && prevDown[index] !== true
  const moveX = applyDeadzone(axes[0] ?? 0)
  const moveY = -applyDeadzone(axes[1] ?? 0)
  const aimX = applyDeadzone(axes[2] ?? 0)
  const aimY = -applyDeadzone(axes[3] ?? 0)
  const aimMag = Math.hypot(aimX, aimY)
  const stickActive = Math.hypot(moveX, moveY) > 0.01 || aimMag > 0.01
  const buttonActive = down.some(Boolean)
  const reading: PadReading = {
    pass: edge(0),
    passHeld: down[0] === true,
    passReleased: prevDown[0] === true && down[0] !== true,
    // A = along the ground, B = lifted, X = tackle.
    shoot: edge(1),
    shootHeld: down[1] === true,
    shootReleased: prevDown[1] === true && down[1] !== true,
    tackle: edge(2),
    switchPlayer: edge(4),
    toggleCamera: edge(5),
    menu: edge(9),
    sprint: (buttons[7] ?? 0) > 0.55,
    zoom: (down[12] ? 1 : 0) - (down[13] ? 1 : 0),
    lift: 0,
    moveX,
    moveY,
    aimX,
    aimY,
    aimActive: aimMag > 0.01,
    active: stickActive || buttonActive,
  }
  return { reading, nextDown: down }
}

import { DEFAULT_BINDINGS, KEYS_LEFT, KEYS_RIGHT, type Bindings, type KeyAction } from './keymap'

/**
 * Where one of two players on the same computer plays from (see local-play.ts): the whole keyboard
 * (with the player's own keys), its left or right half, or the first or second controller.
 */
export type InputSource = 'keys' | 'keys-left' | 'keys-right' | 'pad1' | 'pad2' | 'touch'

/**
 * Keyboard and Xbox-style pad share one action map.
 * The device that last sent an input owns the player until the other one does.
 */
export class Controls {
  readonly actions: InputActions = emptyActions()
  lastDevice: Device = 'keyboard'
  padConnected = false

  /** Which keys do what (see keymap.ts); changed from the menu. */
  bindings: Bindings = DEFAULT_BINDINGS
  /**
   * Mouse movements counted while running with the keys and while not, for the touchpad tip:
   * many laptops ignore the touchpad while keys are held (against touching it with the palm while
   * typing), so aiming with it doesn't work while running. See `touchpadBlocked`.
   */
  readonly mouseMoves = { idle: 0, running: 0, runningSeconds: 0 }
  private keys = new Set<string>()
  private mousePass = false
  private mouseShoot = false
  private prevMousePass = false
  private prevMouseShoot = false
  private prevPad: boolean[] = []
  private keyEdge = new Set<string>()
  private touch: TouchControls | null = null
  private prevTouch: Partial<TouchState> = {}
  /** Camera zoom asked for since the last `takeZoom` (positive = closer). */
  private zoomAsk = 0
  private padZoom = 0

  /** Use the on-screen touch controls as a third input device. */
  attachTouch(touch: TouchControls): void {
    this.touch = touch
  }

  private touchActive(): boolean {
    const t = this.touch?.state
    if (!t) return false
    return t.moveX !== 0 || t.moveY !== 0 || t.pass || t.shoot || t.tackle || t.switchPlayer || t.sprint || t.camera
  }

  constructor(target: Window = window) {
    target.addEventListener('keydown', (event) => {
      if (event.repeat) return
      if (event.code === 'Tab' || event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault()
      this.keys.add(event.code)
      this.keyEdge.add(event.code)
    })
    // Zoom: + and - (main keys or keypad), whatever the keyboard layout.
    target.addEventListener('keydown', (event) => {
      if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') this.zoomAsk += 0.25
      else if (event.key === '-' || event.code === 'NumpadSubtract') this.zoomAsk -= 0.25
    })
    target.addEventListener(
      'wheel',
      (event) => {
        // Trackpads send many small steps, a mouse wheel ~100 per notch: both feel the same.
        const lines = event.deltaMode === 0 ? event.deltaY / 100 : event.deltaMode === 1 ? event.deltaY / 3 : event.deltaY
        this.zoomAsk -= Math.max(-1, Math.min(1, lines)) * 0.15
      },
      { passive: true },
    )
    target.addEventListener('keyup', (event) => {
      this.keys.delete(event.code)
    })
    target.addEventListener('blur', () => {
      this.keys.clear()
      this.mousePass = false
      this.mouseShoot = false
    })
    target.addEventListener('mousedown', (event) => {
      if (event.button === 0) this.mousePass = true
      if (event.button === 2) this.mouseShoot = true
      this.pointerAt = performance.now()
    })
    // Where the mouse points (for aiming with the mouse) and when it last moved.
    target.addEventListener('mousemove', (event) => {
      this.pointerX = event.clientX
      this.pointerY = event.clientY
      this.pointerAt = performance.now()
      if (this.moveKeyDown()) this.mouseMoves.running++
      else this.mouseMoves.idle++
    })
    target.addEventListener('mouseup', (event) => {
      if (event.button === 0) this.mousePass = false
      if (event.button === 2) this.mouseShoot = false
    })
    target.addEventListener('contextmenu', (event) => event.preventDefault())
    target.addEventListener('gamepadconnected', () => {
      this.padConnected = true
    })
    target.addEventListener('gamepaddisconnected', () => {
      this.padConnected = this.livePads().length > 0
    })
  }

  /** Extra camera zoom wanted since the last call (positive = closer). `dt` drives the D-pad. */
  takeZoom(dt: number): number {
    const z = this.zoomAsk + this.padZoom * dt * 0.9
    this.zoomAsk = 0
    return z
  }

  /** Add zoom from elsewhere (pinching on the touch screen). */
  addZoom(amount: number): void {
    this.zoomAsk += amount
  }

  sample(): InputActions {
    const pad = this.samplePad()
    this.padZoom = pad?.zoom ?? 0
    const keyActive = this.keyboardActive()
    const touchActive = this.touchActive()
    if (touchActive) this.lastDevice = 'touch'
    else if (pad?.active) this.lastDevice = 'gamepad'
    else if (keyActive) this.lastDevice = 'keyboard'

    const usePad = this.lastDevice === 'gamepad' && pad
    const actions = emptyActions()
    actions.device = this.lastDevice

    if (this.lastDevice === 'touch' && this.touch) this.touchActions(actions)
    else if (usePad && pad) {
      actions.moveX = pad.moveX
      actions.moveY = pad.moveY
      actions.aimX = pad.aimX
      actions.aimY = pad.aimY
      actions.aimActive = pad.aimActive
      actions.sprint = pad.sprint
      actions.pass = pad.pass
      actions.passHeld = pad.passHeld
      actions.passReleased = pad.passReleased
      actions.shoot = pad.shoot
      actions.shootHeld = pad.shootHeld
      actions.shootReleased = pad.shootReleased
      actions.lift = pad.lift
      actions.tackle = pad.tackle
      actions.switchPlayer = pad.switchPlayer
      actions.toggleCamera = pad.toggleCamera
      actions.menu = pad.menu
    } else this.keyActions(actions, this.bindings, this.keyMemo, true)

    this.keyMemo.pass = this.down('pass') || this.mousePass
    this.keyMemo.shoot = this.down('lift') || this.mouseShoot
    this.prevMousePass = this.mousePass
    this.prevMouseShoot = this.mouseShoot
    this.keyEdge.clear()
    return actions
  }

  /** The on-screen buttons and joystick (presses count once: compared with the last frame). */
  private touchActions(actions: InputActions): void {
    if (!this.touch) return
    const t = this.touch.state
    const p = this.prevTouch
    actions.moveX = t.moveX
    actions.moveY = t.moveY
    actions.sprint = t.sprint
    actions.pass = t.pass && !p.pass
    actions.passHeld = t.pass
    actions.passReleased = !t.pass && p.pass === true
    actions.shoot = t.shoot && !p.shoot
    actions.shootHeld = t.shoot
    actions.shootReleased = !t.shoot && p.shoot === true
    actions.tackle = t.tackle && !p.tackle
    actions.switchPlayer = t.switchPlayer && !p.switchPlayer
    actions.toggleCamera = t.camera && !p.camera
    this.prevTouch = { ...t }
  }

  /**
   * Two players on this computer: each one's input from their own source (see InputSource). The
   * menu button of either one, or Escape, opens the menu (it comes with the first player's input).
   */
  sampleLocal(sources: readonly InputSource[]): InputActions[] {
    const pads = this.livePads()
    this.padConnected = pads.length > 0
    const out = sources.map((source, seat) => {
      const actions = emptyActions()
      if (source === 'pad1' || source === 'pad2') {
        actions.device = 'gamepad'
        const pad = pads[source === 'pad1' ? 0 : 1]
        if (pad) Object.assign(actions, this.readPad(pad))
        actions.device = 'gamepad'
        return actions
      }
      if (source === 'touch') {
        // A tablet or phone: one player on the screen, the other with a controller.
        actions.device = 'touch'
        this.touchActions(actions)
        return actions
      }
      actions.device = 'keyboard'
      const memo = (this.seatMemo[seat] ??= { pass: false, shoot: false })
      const b = source === 'keys' ? this.bindings : source === 'keys-left' ? KEYS_LEFT : KEYS_RIGHT
      this.keyActions(actions, b, memo, false)
      memo.pass = this.downIn(b, 'pass')
      memo.shoot = this.downIn(b, 'lift')
      return actions
    })
    if (out[0]) {
      out[0].menu = out.some((a) => a.menu) || this.keyEdge.has('Escape')
      this.lastDevice = out[0].device
    }
    this.keyEdge.clear()
    return out
  }

  /**
   * The keyboard's part: keys are read by physical position (event.code), so on AZERTY the Z Q S D
   * keys sit where W A S D are on QWERTY and both layouts work. `mouse`: the mouse buttons pass and
   * shoot as well (one player alone). `memo`: which buttons were down last time (for releases).
   */
  private keyActions(actions: InputActions, b: Bindings, memo: { pass: boolean; shoot: boolean }, mouse: boolean): void {
    const up = this.downIn(b, 'up')
    const down = this.downIn(b, 'down')
    const left = this.downIn(b, 'left')
    const right = this.downIn(b, 'right')
    actions.moveX = (right ? 1 : 0) - (left ? 1 : 0)
    actions.moveY = (up ? 1 : 0) - (down ? 1 : 0)
    const moveMag = Math.hypot(actions.moveX, actions.moveY)
    if (moveMag > 1) {
      actions.moveX /= moveMag
      actions.moveY /= moveMag
    }
    // No separate aiming on the keyboard: the ball goes where the player faces.
    actions.aimActive = false
    actions.sprint = this.downIn(b, 'sprint')
    const mPass = mouse && this.mousePass
    const mShoot = mouse && this.mouseShoot
    // Ground pass (tap) or shot (hold): the space bar, or K.
    actions.pass = this.pressedIn(b, 'pass') || (mPass && !this.prevMousePass)
    const passDown = this.downIn(b, 'pass') || mPass
    actions.passHeld = passDown
    actions.passReleased = memo.pass && !passDown
    const shootDown = this.downIn(b, 'lift') || mShoot
    actions.shoot = this.pressedIn(b, 'lift') || (mShoot && !this.prevMouseShoot)
    actions.shootHeld = shootDown
    actions.shootReleased = memo.shoot && !shootDown
    actions.tackle = this.pressedIn(b, 'tackle')
    actions.switchPlayer = this.pressedIn(b, 'switch')
    actions.toggleCamera = this.pressedIn(b, 'camera')
    actions.menu = this.keyEdge.has('Escape')
  }

  /** One controller, by itself (two players on this computer): its own button memory. */
  private readPad(pad: Gamepad): PadReading {
    const prev = this.padPrev.get(pad.index) ?? []
    const { reading, nextDown } = readStandardPad(
      pad.buttons.map((button) => button.value),
      pad.axes,
      prev,
    )
    this.padPrev.set(pad.index, nextDown)
    reading.shootReleased = prev[1] === true && !reading.shootHeld
    reading.passReleased = prev[0] === true && !reading.passHeld
    return reading
  }

  /** Which ball buttons were down last time: alone, and per seat with two players. */
  private keyMemo = { pass: false, shoot: false }
  private seatMemo: { pass: boolean; shoot: boolean }[] = []
  private padPrev = new Map<number, boolean[]>()
  private pointerX = 0
  private pointerY = 0
  private pointerAt = -Infinity

  /**
   * The mouse pointer (window coordinates) when the mouse is in use for aiming: it moved in the
   * last 3 seconds, or a mouse button is down. Null otherwise, so keyboard-only play stays as it was.
   */
  aimPointer(): { x: number; y: number } | null {
    if (this.lastDevice !== 'keyboard') return null
    const recent = performance.now() - this.pointerAt < 3000
    return recent || this.mousePass || this.mouseShoot ? { x: this.pointerX, y: this.pointerY } : null
  }

  /** Is a key of this action held? */
  private down(action: KeyAction): boolean {
    return this.downIn(this.bindings, action)
  }

  private downIn(b: Bindings, action: KeyAction): boolean {
    return b[action].some((c) => this.keys.has(c))
  }

  /** Was a key of this action pressed since the last sample? */
  private pressedIn(b: Bindings, action: KeyAction): boolean {
    return b[action].some((c) => this.keyEdge.has(c))
  }

  private moveKeyDown(): boolean {
    return this.down('up') || this.down('down') || this.down('left') || this.down('right')
  }

  /** Count how long the keys are used for running (called every frame while playing). */
  noteRunning(dt: number): void {
    if (this.lastDevice === 'keyboard' && this.moveKeyDown()) this.mouseMoves.runningSeconds += dt
  }

  /**
   * Looks like a touchpad that switches off while keys are held: the mouse clearly moves when no
   * key is down, but in a good while of running with the keys not a single movement came in.
   */
  touchpadBlocked(): boolean {
    const m = this.mouseMoves
    return m.idle >= 60 && m.running === 0 && m.runningSeconds >= 25
  }

  /**
   * Forget a key that is down: the menu used it (space starts the match), so the match should
   * not see it as a pass. It counts again from the next press.
   */
  swallow(code: string): void {
    this.keys.delete(code)
    this.keyEdge.delete(code)
  }

  private keyboardActive(): boolean {
    for (const list of Object.values(this.bindings)) if (list.some((c) => this.keys.has(c))) return true
    return this.keyEdge.size > 0 || this.mousePass || this.mouseShoot
  }

  private livePads(): Gamepad[] {
    const list = navigator.getGamepads?.() ?? []
    const pads: Gamepad[] = []
    for (const pad of list) if (pad) pads.push(pad)
    return pads
  }

  private samplePad(): PadReading | null {
    const pads = this.livePads()
    this.padConnected = pads.length > 0
    if (!pads.length) return null
    const pad = pads.find((item) => item.mapping === 'standard') ?? pads[0]
    const buttons = pad.buttons.map((button) => button.value)
    const wasShoot = this.prevPad[1] === true
    const wasPass = this.prevPad[0] === true
    const { reading, nextDown } = readStandardPad(buttons, pad.axes, this.prevPad)
    this.prevPad = nextDown
    reading.shootReleased = wasShoot && !reading.shootHeld
    reading.passReleased = wasPass && !reading.passHeld
    return reading
  }
}

export function muteEdges(actions: InputActions): InputActions {
  return {
    ...actions,
    pass: false,
    passReleased: false,
    shoot: false,
    shootReleased: false,
    tackle: false,
    switchPlayer: false,
    toggleCamera: false,
    menu: false,
  }
}
