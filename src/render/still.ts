/*
 * A still of the last picture, over the 3D view and under the vignette and the menu: up while the
 * start check switches levels behind it (resolution, shadows, a rebuilt stadium: the picture jumped
 * at each switch) and while the realistic scenery replaces the simpler one, then faded out once the
 * new picture is on screen (style.css). Copied from the canvas straight after a picture was drawn,
 * in the same task: later the browser may have handed that picture on and cleared it. Its memory
 * (the canvas's own size, e.g. 31 MB at ultra at 3440x1440) is given back once it has faded.
 */
export class StillPicture {
  private readonly still = document.createElement('canvas')

  /** `holdPicture`: nothing is drawn now (programs are being prepared). */
  constructor(
    private readonly app: HTMLElement,
    private readonly canvas: HTMLCanvasElement,
    private readonly holdPicture: () => boolean,
  ) {
    this.still.className = 'still'
    canvas.insertAdjacentElement('afterend', this.still)
  }

  up = false
  private freeTimer = 0
  /** A picture has been drawn (before that the view is empty: nothing to keep). */
  private drawnOnce = false
  /** Put up a still of the picture just drawn; false when none could be taken. */
  show(): boolean {
    if (!this.drawnOnce) return false
    try {
      window.clearTimeout(this.freeTimer)
      if (this.still.width !== this.canvas.width || this.still.height !== this.canvas.height) {
        this.still.width = this.canvas.width
        this.still.height = this.canvas.height
      }
      const ctx = this.still.getContext('2d')
      if (!ctx) return false
      ctx.drawImage(this.canvas, 0, 0)
    } catch (err) {
      console.warn('No still of the picture; the view shows what is drawn meanwhile.', err)
      return false
    }
    this.still.classList.add('on')
    this.up = true
    return true
  }

  hide(): void {
    if (!this.up) return
    this.up = false
    this.still.classList.remove('on')
    this.freeTimer = window.setTimeout(() => {
      this.still.width = 0
      this.still.height = 0
    }, 800)
  }

  /** Waiting to run straight after the next picture, with a still of it up (see whenCovered). */
  private readonly waiting: Array<() => void> = []
  private waitUntil = 0
  /** The still put up for the scenery's rebuild goes once the new stadium has been drawn. */
  uncoverWhenDrawn = false
  /**
   * Run `then` straight after the next picture with a still of it up; at once when nothing is on
   * screen yet, and without a still if no picture comes within half a second (programs prepared).
   */
  whenCovered(then: () => void): void {
    if (!this.drawnOnce) return then()
    this.waiting.push(then)
    this.waitUntil = performance.now() + 500
  }

  /** Each picture, straight after it was drawn. */
  afterPicture(): void {
    if (!this.drawnOnce) {
      // The first picture fades in over the one the page opened with (style.css), not all at once.
      this.drawnOnce = true
      this.canvas.classList.add('shown')
      // The picture the page opened with (index.html) goes once the view covers it.
      window.setTimeout(() => this.app.style.removeProperty('background'), 1000)
    }
    if (this.waiting.length) {
      this.show()
      for (const then of this.waiting.splice(0)) then()
    } else if (this.uncoverWhenDrawn && !this.holdPicture()) {
      this.uncoverWhenDrawn = false
      this.hide()
    }
  }

  /** No picture came to take a still of (programs prepared): go on without one. */
  tick(): void {
    if (this.waiting.length && performance.now() > this.waitUntil) for (const then of this.waiting.splice(0)) then()
  }
}
