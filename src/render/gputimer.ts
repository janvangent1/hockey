import type * as THREE from 'three'
import { GFX } from './gfx'

/** A measurement older than this no longer counts (the card stopped answering, or nothing is drawn). */
const STALE_MS = 1000
/** Longer than this for one picture is not a real measurement (a broken or wrapped timer). */
const IMPLAUSIBLE_MS = 1000

/**
 * How long the graphics card itself works on one picture, measured on the card (the time between
 * frames only shows whether the screen's rhythm was kept, not how much room was left).
 *
 * WebGPU: the renderer's timestamp queries (it is made with `trackTimestamp`), read back every few
 * frames. WebGL: the EXT_disjoint_timer_query_webgl2 extension around the picture, read back a few
 * frames later without waiting for the card.
 *
 * Only used on computers, to decide on the ultra level: tablets and phones never get ultra, so
 * they don't measure at all (`enabled` false), and their drivers are spared the extra queries.
 * Browsers that offer neither way (Firefox, Safari, older drivers) leave `ms` unknown (NaN), and so
 * does a timer that stops answering: the quality then never counts on it.
 */
export class GpuTimer {
  private latest = NaN
  private latestAt = -Infinity
  private readonly gl: WebGL2RenderingContext | null = null
  private readonly ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null
  /** WebGL queries waiting for their result, oldest first, and finished ones to use again. */
  private pending: WebGLQuery[] = []
  private free: WebGLQuery[] = []
  private frames = 0
  /** A WebGL query of ours is running (between begin and end). */
  private running = false

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly enabled: boolean,
  ) {
    if (!enabled || GFX.webgpu) return
    const gl = renderer.getContext()
    if (!(gl instanceof WebGL2RenderingContext)) return
    try {
      this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2')
    } catch {
      this.ext = null
    }
    if (this.ext) this.gl = gl
  }

  /** The card's time for a recent picture (ms); NaN while unknown, not supported or out of date. */
  get ms(): number {
    return performance.now() - this.latestAt <= STALE_MS ? this.latest : NaN
  }

  /** False when this device doesn't measure the card (then `ms` stays NaN). */
  get supported(): boolean {
    if (!this.enabled) return false
    if (GFX.webgpu) return (this.renderer as unknown as { backend?: { trackTimestamp?: boolean } }).backend?.trackTimestamp === true
    return this.gl !== null
  }

  /** Call right before drawing the picture. */
  begin(): void {
    const { gl, ext } = this
    if (!gl || !ext) return
    if (gl.isContextLost()) {
      // The queries died with the context; start again once it is back.
      this.pending = []
      this.free = []
      this.running = false
      return
    }
    this.collect()
    // A few pictures may be in flight; when the card is that far behind, this one is skipped.
    if (this.pending.length >= 4 || this.running) return
    const query = this.free.pop() ?? gl.createQuery()
    if (!query) return
    gl.beginQuery(ext.TIME_ELAPSED_EXT, query)
    this.pending.push(query)
    this.running = true
  }

  /** Call right after drawing the picture. */
  end(): void {
    if (GFX.webgpu) {
      // Reading back costs a little: every 4th frame is plenty for the quality check.
      if (++this.frames % 4 !== 0 || !this.supported) return
      const r = this.renderer as unknown as { resolveTimestampsAsync(type: string): Promise<number | undefined> }
      r.resolveTimestampsAsync('render').then(
        (ms) => this.note(ms),
        () => {},
      )
      return
    }
    const { gl, ext } = this
    // Only when begin() started one (it skips a picture while the card is far behind).
    if (!gl || !ext || !this.running) return
    this.running = false
    if (!gl.isContextLost()) gl.endQuery(ext.TIME_ELAPSED_EXT)
  }

  private note(ms: number | undefined): void {
    if (typeof ms !== 'number' || !(ms > 0 && ms < IMPLAUSIBLE_MS)) return
    this.latest = ms
    this.latestAt = performance.now()
  }

  /** Read the finished WebGL queries (never waits for the card). */
  private collect(): void {
    const { gl, ext } = this
    if (!gl || !ext) return
    // A disjoint event (power state, another program) makes the running measurements unreliable.
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) === true
    while (this.pending.length > 0) {
      const query = this.pending[0]
      if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) !== true) break
      const ns = gl.getQueryParameter(query, gl.QUERY_RESULT) as number
      if (!disjoint) this.note(ns / 1e6)
      this.free.push(this.pending.shift()!)
    }
  }
}
