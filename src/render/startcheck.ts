import type * as THREE from 'three'
import { MatchCamera } from '../camera/cameras'
import type { Startup } from '../game/startup'
import type { Match } from '../sim/match'
import { calibrate, describe, STEP_UP_COST } from './calibrate'
import { GFX } from './gfx'
import type { Post } from './post'
import { MAX_QUALITY_LEVEL, type AutoQuality } from './quality'
import type { Stage } from './stage'
import type { StillPicture } from './still'

/**
 * How much more ultra takes in the start check than level 0, for deciding whether to try it: about
 * the least it was measured at (1.06-1.29 on a Quadro T2000 at 1920x1080 and 3440x1440, WebGPU
 * and WebGL; 1.27 on an Intel HD 620 in Firefox at 1920x1080), so ultra is skipped only when it
 * clearly can't fit and is otherwise measured. Its extra pixels cost the card more, but three's own
 * work for each picture on the processor, also in the time measured, stays the same: the guess from
 * the pixels alone (ultraCost, 1.8-1.9) fits the card's own time (the automatic quality's measure).
 */
const ULTRA_CHECK_COST = 1.1

interface QueueDevice {
  queue: { submit(work: unknown[]): void; onSubmittedWorkDone(): Promise<void> }
  createCommandEncoder(): { beginRenderPass(d: object): { end(): void }; finish(): unknown }
}
interface TinyContext {
  configure(c: object): void
  unconfigure(): void
  getCurrentTexture(): { createView(): unknown }
}
/** A message within this time (ms) with nothing left to do came at once: Edge takes 0.1-0.5, Firefox 70-100. */
const PROMPT_MESSAGE_MS = 4

/**
 * A measuring round that takes longer than this gives up (the check then fails and the quality
 * adapts while playing): the frame loop waits while it measures, so a round that never finished
 * (a card that stopped answering, a hidden window) left the screen frozen, black after a resize.
 */
const ROUND_LIMIT_MS = 3000
function within<T>(p: Promise<T>): Promise<T> {
  let timer = 0
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error(`a measuring round took over ${ROUND_LIMIT_MS} ms`)), ROUND_LIMIT_MS)
    }),
  ]).finally(() => clearTimeout(timer))
}

export interface StartCheckHooks {
  /** Something waits to be prepared or built: not a moment to measure. */
  drawPending(): boolean
  onStartMenu(): boolean
  /** The test site: what was measured goes on the window, for the tests. */
  testSite: boolean
}

/*
 * The start check (render/calibrate.ts): once everything has loaded, the match view is drawn a few
 * times behind the start menu to see what this device can hold, and the match starts at that level.
 * Not with a level or frame rate fixed in the address (tests), nor with ?geenmeting.
 */
export class StartCheck {
  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    /** The game's own camera. */
    private readonly camera: THREE.PerspectiveCamera,
    private readonly match: Match,
    private readonly stage: Stage,
    private readonly startup: Startup,
    private readonly still: StillPicture,
    private readonly post: Post,
    private readonly quality: AutoQuality,
    private readonly hooks: StartCheckHooks,
  ) {}

  started = false
  /** The start check is drawing: the frame loop waits meanwhile (a fraction of a second at a time). */
  measuring = false
  /** The camera the match view is measured with (the player's own camera choice and zoom). */
  private readonly checkCamera = new MatchCamera()
  /** How the start check draws and decides (render/calibrate.ts); `onMeasured` after each level. */
  private checkHooks(best: number, onMeasured: () => void): Parameters<typeof calibrate>[0] {
    return {
      start: Math.max(best, this.quality.level),
      best,
      worst: MAX_QUALITY_LEVEL,
      // Every level: it decides on what it measures now, with its own room to spare, not on a
      // level having been too slow in an earlier match (see quality.calibrated).
      allowed: () => true,
      stepUpCost: (level) => (level < 0 ? ULTRA_CHECK_COST : STEP_UP_COST[level] ?? 1.3),
      apply: (level) => this.quality.preview(level, performance.now()),
      settled: () => !this.hooks.drawPending(),
      measure: async () => {
        const ms = await this.measurePicture()
        // Usually one or two levels, at most five (calibrate.ts).
        onMeasured()
        return ms
      },
      cardBound: () => this.measuredScript < 0.5,
      active: () => this.hooks.onStartMenu() && !this.quality.manual,
      nextFrame: () => new Promise((resolve) => requestAnimationFrame(resolve)),
    }
  }

  start(): void {
    this.started = true
    this.still.uncoverWhenDrawn = false
    if (this.quality.locked || this.quality.manual || new URLSearchParams(location.search).has('geenmeting') || !this.hooks.onStartMenu()) {
      this.startup.finish()
      return
    }
    const began = performance.now()
    let measured = 0
    this.startup.beginCheck(began)
    // The levels it switches between (resolution, shadows, a rebuilt stadium) and its own pictures
    // stay out of sight: a still of the menu's last picture covers the view until the chosen level
    // is on screen (this runs straight after a picture, so the canvas still holds it).
    this.still.show()
    void this.checkMessages()
      .catch(() => {})
      .then(() => {
        // Not ultra where the card's messages come late (Firefox): it fitted here, but in the match it
        // took the card 15.4 of the 16.7 ms (3424x1207, Quadro T2000), against 6.9 at level 0. The
        // automatic quality may still go up to it.
        const best = this.quality.bestLevel < 0 && this.post.gpu.supported && !this.lateMessages ? this.quality.bestLevel : 0
        return calibrate(this.checkHooks(best, () => this.startup.part('check', 'levels', ++measured / 2)))
      })
      .then((done) => {
        if (!done || this.quality.manual) return
        const note = `meting bij het laden (${describe(done.results)})`
        console.info(`Start check: level ${done.level}; ${describe(done.results)} per picture`)
        this.quality.calibrated(done.level, performance.now(), note)
        // For the tests (test site): what it measured and how long it took.
        if (this.hooks.testSite) Object.assign(window, { startCheck: { level: done.level, results: Object.fromEntries(done.results), seconds: (performance.now() - began) / 1000, loadedAt: began / 1000 } })
      })
      .catch((err) => console.warn('The start check failed; the quality adapts while playing instead.', err))
      // The buttons once the chosen level is on screen (its programs prepared, a stadium rebuilt).
      .finally(() => this.whenDrawn(() => this.startup.finish()))
  }

  /** Run `then` once nothing waits to be prepared or built any more (at most 5 s from now). */
  private whenDrawn(then: () => void): void {
    const until = performance.now() + 5000
    const wait = () => (this.hooks.drawPending() && performance.now() < until ? requestAnimationFrame(wait) : then())
    requestAnimationFrame(wait)
  }

  /**
   * Test site: measure the match view at given levels the way the start check does
   * (await measureLevels([0, 1, 2]) -> { level: ms }).
   */
  async measureLevels(levels: number[]): Promise<Record<number, number>> {
    const out: Record<number, number> = {}
    for (const level of levels) {
      this.quality.preview(level, performance.now())
      let calm = 0
      const until = performance.now() + 10000
      while (calm < 10 && performance.now() < until) {
        await new Promise((r) => requestAnimationFrame(r))
        calm = this.hooks.drawPending() ? 0 : calm + 1
      }
      out[level] = await this.measurePicture()
    }
    return out
  }

  /*
   * Wait until the graphics card has done everything handed to it so far.
   *
   * WebGPU's own message for that (onSubmittedWorkDone) comes at once in Chrome and Edge, but Firefox
   * only looks now and then: 5 to 130 ms later, also with nothing to do. The start check then read some
   * 22 ms per picture at every level (four pictures each round), on a card that draws them in 7, and
   * went down to the lowest quality. Where the message is that late, one pixel is read back instead,
   * from a tiny canvas drawn after everything else: the browser has to wait for the card for that, and
   * it comes within about a millisecond of the work being done.
   */
  private lateMessages = false
  private gpuDevice(): QueueDevice | undefined {
    return (this.renderer as unknown as { backend?: { device?: QueueDevice } }).backend?.device
  }

  /** The tiny canvas and where its pixel is read (made when first needed). */
  private tiny: { canvas: HTMLCanvasElement; ctx: TinyContext; read: CanvasRenderingContext2D } | null = null
  private readBack(device: QueueDevice): void {
    if (!this.tiny) {
      const size = (c: HTMLCanvasElement) => ((c.width = c.height = 4), c)
      const canvas = size(document.createElement('canvas'))
      const ctx = canvas.getContext('webgpu') as unknown as TinyContext | null
      const read = size(document.createElement('canvas')).getContext('2d', { willReadFrequently: true })
      if (!ctx || !read) throw new Error('no canvas to read back from')
      const { gpu } = navigator as unknown as { gpu: { getPreferredCanvasFormat(): string } }
      ctx.configure({ device, format: gpu.getPreferredCanvasFormat() })
      this.tiny = { canvas, ctx, read }
    }
    const encoder = device.createCommandEncoder()
    encoder.beginRenderPass({ colorAttachments: [{ view: this.tiny.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] }).end()
    device.queue.submit([encoder.finish()])
    this.tiny.read.drawImage(this.tiny.canvas, 0, 0)
    this.tiny.read.getImageData(0, 0, 1, 1)
  }

  private readonly pixel = new Uint8Array(4)
  private cardDone(): Promise<unknown> {
    if (GFX.webgpu) {
      const device = this.gpuDevice()
      if (!device) return Promise.resolve()
      if (!this.lateMessages) return device.queue.onSubmittedWorkDone()
      this.readBack(device)
      return Promise.resolve()
    }
    // WebGL: reading back one pixel waits for the pictures before it.
    const gl = this.renderer.getContext()
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.pixel)
    return Promise.resolve()
  }

  /**
   * Does this browser tell late that the card is done (see cardDone)? Asked up to four times, with the
   * game's own pictures waiting meanwhile: two prompt answers and it doesn't.
   */
  private async checkMessages(): Promise<void> {
    const device = this.gpuDevice()
    if (!GFX.webgpu || !device || this.lateMessages) return
    const before = this.measuring
    this.measuring = true
    try {
      await within(device.queue.onSubmittedWorkDone())
      let prompt = 0
      for (let k = 0; k < 4; k++) {
        const t0 = performance.now()
        device.queue.submit([device.createCommandEncoder().finish()])
        await within(device.queue.onSubmittedWorkDone())
        if (performance.now() - t0 <= PROMPT_MESSAGE_MS && ++prompt === 2) return
      }
    } finally {
      this.measuring = before
    }
    try {
      // (The first time also makes the canvas: not in the times measured.)
      this.readBack(device)
      this.lateMessages = true
    } catch (err) {
      console.warn('No pixel could be read back: the start check keeps the late messages.', err)
    }
  }

  /*
   * WebGPU: the picture chain's scene pass (three's PassNode) draws the scene once per frame of
   * three's own clock (its node frame, stepped once per screen refresh); a second picture in the same
   * frame only redid the last pass over the first one's scene. So of the start check's four pictures
   * in one go only the first (the match view) was drawn: the check measured about a quarter of the
   * real cost, and the screen showed the match view instead of the menu's, a jump behind the menu
   * each time it measured. The clock is stepped before each of its pictures, so each is drawn whole.
   */
  private nextNodeFrame(): void {
    if (GFX.webgpu) (this.renderer as unknown as { _nodes?: { nodeFrame?: { update(): void } } })._nodes?.nodeFrame?.update()
  }

  /** The share of the last round measured (measurePicture) that was the game's own work on the processor. */
  private measuredScript = 0
  /**
   * The match view's time per picture at the current level (ms): a few rounds, each drawing the match
   * view three times and the menu's own picture once in one frame (so the screen keeps showing the
   * menu's view), then waiting for the card. The first round prepares what the view still needs and
   * doesn't count; the middle of the rest is the answer.
   */
  private async measurePicture(): Promise<number> {
    const cam = this.camera
    const times: number[] = []
    this.measuring = true
    try {
      await this.checkMessages()
      this.checkCamera.update(this.match, 0)
      for (let round = 0; round < 6; round++) {
        await within(this.cardDone())
        const ms = await within(new Promise<number>((resolve, reject) => {
          requestAnimationFrame(() => {
            const pos = cam.position.clone()
            const turn = cam.quaternion.clone()
            const { focus, idle } = this.post
            try {
              const t0 = performance.now()
              cam.position.copy(this.checkCamera.camera.position)
              cam.quaternion.copy(this.checkCamera.camera.quaternion)
              cam.updateMatrixWorld()
              this.stage.world.update(0, this.match, cam)
              this.post.focus = null
              this.post.idle = false
              for (let k = 0; k < 3; k++) {
                this.nextNodeFrame()
                this.post.render()
              }
              cam.position.copy(pos)
              cam.quaternion.copy(turn)
              cam.updateMatrixWorld()
              this.stage.world.update(0, this.match, cam)
              this.post.focus = focus
              this.post.idle = idle
              this.nextNodeFrame()
              this.post.render()
              const script = performance.now() - t0
              const done = () => {
                const all = performance.now() - t0
                this.measuredScript = script / all
                resolve(all / 4)
              }
              this.cardDone().then(done, reject)
            } catch (err) {
              cam.position.copy(pos)
              cam.quaternion.copy(turn)
              this.post.focus = focus
              this.post.idle = idle
              reject(err)
            }
          })
        }))
        if (round > 0) times.push(ms)
      }
    } finally {
      this.measuring = false
    }
    times.sort((a, b) => a - b)
    return times[times.length >> 1]
  }
}
