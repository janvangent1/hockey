import { t } from '../i18n/i18n'

/**
 * On-screen controls for tablets and phones: a virtual joystick on the left and action
 * buttons on the right. Shown automatically on touch devices (or after the first touch).
 */
export interface TouchState {
  moveX: number
  moveY: number
  pass: boolean
  shoot: boolean
  tackle: boolean
  switchPlayer: boolean
  sprint: boolean
  camera: boolean
}

const BUTTONS: { key: keyof TouchState; label: string; cls: string }[] = [
  { key: 'pass', label: t('GROND'), cls: 'b-pass' },
  { key: 'shoot', label: t('LUCHT'), cls: 'b-shoot' },
  { key: 'tackle', label: t('TACKLE'), cls: 'b-tackle' },
  { key: 'switchPlayer', label: t('WISSEL'), cls: 'b-switch' },
  { key: 'sprint', label: t('SPRINT'), cls: 'b-sprint' },
  { key: 'camera', label: '🎥', cls: 'b-camera' },
]

export function isTouchDevice(): boolean {
  return window.matchMedia?.('(pointer: coarse)').matches === true || (navigator.maxTouchPoints > 0 && !window.matchMedia?.('(pointer: fine)').matches)
}

export class TouchControls {
  readonly state: TouchState = { moveX: 0, moveY: 0, pass: false, shoot: false, tackle: false, switchPlayer: false, sprint: false, camera: false }
  /** True once the touch controls are in use (shown). */
  active = false
  private readonly root: HTMLElement
  private readonly base: HTMLElement
  private readonly knob: HTMLElement
  private stickId: number | null = null
  private cx = 0
  private cy = 0
  private readonly radius = 60

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div')
    this.root.id = 'touch'
    this.root.innerHTML = `
      <div class="t-stickzone"><div class="t-base"><div class="t-knob"></div></div></div>
      <div class="t-buttons">${BUTTONS.map((b) => `<button class="t-btn ${b.cls}" data-key="${b.key}">${b.label}</button>`).join('')}</div>`
    parent.appendChild(this.root)
    this.base = this.root.querySelector('.t-base') as HTMLElement
    this.knob = this.root.querySelector('.t-knob') as HTMLElement
    const zone = this.root.querySelector('.t-stickzone') as HTMLElement

    zone.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' || this.stickId !== null) return
      this.stickId = e.pointerId
      zone.setPointerCapture(e.pointerId)
      this.cx = e.clientX
      this.cy = e.clientY
      this.base.style.left = `${e.clientX}px`
      this.base.style.top = `${e.clientY}px`
      this.base.classList.add('on')
      this.moveStick(e.clientX, e.clientY)
      e.preventDefault()
    })
    zone.addEventListener('pointermove', (e) => {
      if (e.pointerId === this.stickId) this.moveStick(e.clientX, e.clientY)
    })
    const release = (e: PointerEvent) => {
      if (e.pointerId !== this.stickId) return
      this.stickId = null
      this.state.moveX = 0
      this.state.moveY = 0
      this.knob.style.transform = 'translate(-50%, -50%)'
      this.base.classList.remove('on')
      // Back to its resting place in the bottom-left corner (see style.css).
      this.base.style.left = ''
      this.base.style.top = ''
    }
    zone.addEventListener('pointerup', release)
    zone.addEventListener('pointercancel', release)

    for (const btn of Array.from(this.root.querySelectorAll('.t-btn')) as HTMLElement[]) {
      const key = btn.dataset.key as keyof TouchState
      const set = (on: boolean) => {
        ;(this.state as unknown as Record<string, boolean>)[key] = on
        btn.classList.toggle('down', on)
      }
      btn.addEventListener('pointerdown', (e) => {
        btn.setPointerCapture(e.pointerId)
        set(true)
        e.preventDefault()
        e.stopPropagation()
      })
      btn.addEventListener('pointerup', () => set(false))
      btn.addEventListener('pointercancel', () => set(false))
      btn.addEventListener('contextmenu', (e) => e.preventDefault())
    }

    if (isTouchDevice()) this.show()
    // A first real touch anywhere also switches the on-screen controls on.
    window.addEventListener('touchstart', () => this.show(), { once: true, passive: true })
  }

  /**
   * Tennis and padel need only two buttons: the green one swings ("SLAAN"), the blue one lobs.
   * Tackle, switch, sprint and camera are hockey only.
   */
  setRacket(on: boolean): void {
    for (const btn of Array.from(this.root.querySelectorAll('.t-btn')) as HTMLElement[]) {
      const key = btn.dataset.key
      const b = BUTTONS.find((x) => x.key === key)
      if (key === 'pass') btn.textContent = on ? t('SLAAN') : (b?.label ?? '')
      else if (key === 'shoot') btn.textContent = on ? 'LOB' : (b?.label ?? '')
      else btn.style.display = on ? 'none' : ''
    }
  }

  show(): void {
    if (this.active) return
    this.active = true
    this.root.classList.add('show')
    document.body.classList.add('touch')
  }

  /** Hide while a menu is open. */
  setVisible(on: boolean): void {
    this.root.style.visibility = on ? 'visible' : 'hidden'
  }

  private moveStick(x: number, y: number): void {
    let dx = x - this.cx
    let dy = y - this.cy
    const d = Math.hypot(dx, dy)
    if (d > this.radius) {
      dx = (dx / d) * this.radius
      dy = (dy / d) * this.radius
    }
    this.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`
    const dead = 0.12
    const nx = dx / this.radius
    const ny = -dy / this.radius
    const mag = Math.hypot(nx, ny)
    this.state.moveX = mag < dead ? 0 : nx
    this.state.moveY = mag < dead ? 0 : ny
  }
}

/**
 * Two fingers on the field (not on the joystick or the buttons): spreading them zooms the camera
 * in, pinching zooms out. `onZoom` gets the change (positive = closer).
 */
export function attachPinchZoom(el: HTMLElement, onZoom: (amount: number) => void): void {
  const fingers = new Map<number, { x: number; y: number }>()
  let lastGap = 0
  const gap = () => {
    const [a, b] = [...fingers.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (fingers.size === 2) lastGap = gap()
  })
  el.addEventListener('pointermove', (e) => {
    const f = fingers.get(e.pointerId)
    if (!f) return
    f.x = e.clientX
    f.y = e.clientY
    if (fingers.size !== 2) return
    const now = gap()
    if (lastGap > 20 && now > 20) onZoom(Math.log(now / lastGap) * 1.6)
    lastGap = now
  })
  const lift = (e: PointerEvent) => {
    fingers.delete(e.pointerId)
    lastGap = fingers.size === 2 ? gap() : 0
  }
  el.addEventListener('pointerup', lift)
  el.addEventListener('pointercancel', lift)
}
