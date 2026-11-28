/**
 * Full screen on phones and small tablets.
 *
 * Browsers only allow full screen right after a touch or click, so it can't happen on page load:
 * the first tap switches it on (and turns the screen sideways where the browser allows that).
 * If the player leaves full screen themselves (back gesture, swipe), it is not forced again until
 * they start or resume a match.
 *
 * iPhones don't offer full screen to web pages; there "Add to Home Screen" opens the game
 * without the browser bars instead (see manifest.json and the meta tags in index.html).
 */
import { isSmallScreen } from '../camera/cameras'
import { isTouchDevice } from './touch'

type FullscreenDoc = Document & { webkitFullscreenElement?: Element | null }
type FullscreenEl = HTMLElement & { webkitRequestFullscreen?: () => void }
type LockableOrientation = ScreenOrientation & { lock?: (o: 'landscape') => Promise<void> }

export class AutoFullscreen {
  /** The player left full screen on their own: respect that until the next start. */
  private declined = false
  private entered = false

  constructor() {
    if (!this.wanted()) return
    window.addEventListener('pointerup', () => this.enter(), { passive: true })
    const onChange = () => {
      if (isFullscreen()) this.entered = true
      else if (this.entered) {
        this.entered = false
        this.declined = true
      }
    }
    document.addEventListener('fullscreenchange', onChange)
    document.addEventListener('webkitfullscreenchange', onChange)
  }

  /** Starting or resuming a match: try again, even if the player left full screen before. */
  again(): void {
    this.declined = false
    this.enter()
  }

  private wanted(): boolean {
    const el = document.documentElement as FullscreenEl
    return isTouchDevice() && isSmallScreen() && (typeof el.requestFullscreen === 'function' || typeof el.webkitRequestFullscreen === 'function')
  }

  private enter(): void {
    if (this.declined || isFullscreen() || !this.wanted()) return
    const el = document.documentElement as FullscreenEl
    const turn = () => {
      ;(screen.orientation as LockableOrientation | undefined)?.lock?.('landscape').catch(() => undefined)
    }
    try {
      if (el.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' }).then(turn, () => undefined)
      else el.webkitRequestFullscreen?.()
    } catch {
      // Refused (no recent tap): the next tap tries again.
    }
  }
}

function isFullscreen(): boolean {
  const doc = document as FullscreenDoc
  return Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement)
}
