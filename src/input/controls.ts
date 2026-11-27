import type { Device, InputActions } from '../sim/types'
import { emptyActions } from '../sim/types'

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
    tackle: edge(1),
    shoot: edge(2),
    shootHeld: down[2] === true,
    shootReleased: prevDown[2] === true && down[2] !== true,
    switchPlayer: edge(4),
    toggleCamera: edge(5),
    menu: edge(9),
    sprint: (buttons[7] ?? 0) > 0.55,
    lift: Math.max(0, Math.min(1, ((buttons[6] ?? 0) - 0.08) / 0.84)),
    moveX,
    moveY,
    aimX,
    aimY,
    aimActive: aimMag > 0.01,
    active: stickActive || buttonActive,
  }
  return { reading, nextDown: down }
}

const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD'])
const AIM_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

/**
 * Keyboard and Xbox-style pad share one action map.
 * The device that last sent an input owns the player until the other one does.
 */
export class Controls {
  readonly actions: InputActions = emptyActions()
  lastDevice: Device = 'keyboard'
  padConnected = false

  private keys = new Set<string>()
  private mousePass = false
  private mouseShoot = false
  private prevMousePass = false
  private prevMouseShoot = false
  private prevPad: boolean[] = []
  private keyEdge = new Set<string>()

  constructor(target: Window = window) {
    target.addEventListener('keydown', (event) => {
      if (event.repeat) return
      if (event.code === 'Tab' || event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault()
      this.keys.add(event.code)
      this.keyEdge.add(event.code)
    })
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

  sample(): InputActions {
    const pad = this.samplePad()
    const keyActive = this.keyboardActive()
    if (pad?.active) this.lastDevice = 'gamepad'
    else if (keyActive) this.lastDevice = 'keyboard'

    const usePad = this.lastDevice === 'gamepad' && pad
    const actions = emptyActions()
    actions.device = this.lastDevice

    if (usePad && pad) {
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
    } else {
      const up = this.keys.has('KeyW')
      const down = this.keys.has('KeyS')
      const left = this.keys.has('KeyA')
      const right = this.keys.has('KeyD')
      actions.moveX = (right ? 1 : 0) - (left ? 1 : 0)
      actions.moveY = (up ? 1 : 0) - (down ? 1 : 0)
      const aUp = this.keys.has('ArrowUp')
      const aDown = this.keys.has('ArrowDown')
      const aLeft = this.keys.has('ArrowLeft')
      const aRight = this.keys.has('ArrowRight')
      actions.aimX = (aRight ? 1 : 0) - (aLeft ? 1 : 0)
      actions.aimY = (aUp ? 1 : 0) - (aDown ? 1 : 0)
      const aimMag = Math.hypot(actions.aimX, actions.aimY)
      if (aimMag > 1) {
        actions.aimX /= aimMag
        actions.aimY /= aimMag
      }
      const moveMag = Math.hypot(actions.moveX, actions.moveY)
      if (moveMag > 1) {
        actions.moveX /= moveMag
        actions.moveY /= moveMag
      }
      actions.aimActive = aimMag > 0.01
      actions.sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')
      actions.pass = this.keyEdge.has('KeyK') || (this.mousePass && !this.prevMousePass)
      const passDown = this.keys.has('KeyK') || this.mousePass
      actions.passHeld = passDown
      actions.passReleased = this.keyWasPass && !passDown
      const shootDown = this.keys.has('KeyJ') || this.mouseShoot
      actions.shoot = this.keyEdge.has('KeyJ') || (this.mouseShoot && !this.prevMouseShoot)
      actions.shootHeld = shootDown
      actions.shootReleased = this.keyWasShoot && !shootDown
      actions.lift = this.keys.has('Space') ? 1 : 0
      actions.tackle = this.keyEdge.has('KeyL')
      actions.switchPlayer = this.keyEdge.has('KeyQ') || this.keyEdge.has('Tab')
      actions.toggleCamera = this.keyEdge.has('KeyC')
      actions.menu = this.keyEdge.has('Escape')
    }

    this.keyWasShoot = this.keys.has('KeyJ') || this.mouseShoot
    this.keyWasPass = this.keys.has('KeyK') || this.mousePass
    this.prevMousePass = this.mousePass
    this.prevMouseShoot = this.mouseShoot
    this.keyEdge.clear()
    return actions
  }

  private keyWasShoot = false
  private keyWasPass = false

  private keyboardActive(): boolean {
    for (const code of this.keys) {
      if (MOVE_KEYS.has(code) || AIM_KEYS.has(code) || code.startsWith('Shift')) return true
      if (code === 'KeyK' || code === 'KeyJ' || code === 'KeyL' || code === 'KeyQ' || code === 'KeyC' || code === 'Tab' || code === 'Space') {
        return true
      }
    }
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
    const wasShoot = this.prevPad[2] === true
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
