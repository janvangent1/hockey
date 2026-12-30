import { store } from './storage'
import type * as THREE from 'three'
import { GFX } from '../render/gfx'
import { detectOs, drawingGpuName, gpuAdvice, strongGpuVendor } from '../render/gpu'
import { isTouchDevice } from '../input/touch'
import type { Hud } from '../render/hud'
import type { GpuTimer } from '../render/gputimer'
import type { AutoQuality } from '../render/quality'
import { t } from '../i18n/i18n'

/**
 * Performance meter: F toggles an on-screen readout; every 5 s a summary is logged
 * (it shows up in the launcher's log as "[browser info] perf ..."). Extra lines (network, input)
 * come from the callers.
 */
export class PerfMeter {
  private readonly box: HTMLElement
  private frames = 0
  private worst = 0
  private logic = 0
  private draw = 0
  private players = 0
  private since = performance.now()
  private logAt = performance.now() + 5000
  /** The graphics card as the browser reports it (some browsers hide it). */
  private gpu: string | null = null

  constructor(
    app: HTMLElement,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly quality: () => AutoQuality,
    private readonly gpuTimer: () => GpuTimer,
    private readonly extra: () => string,
  ) {
    this.box = document.createElement('div')
    this.box.className = 'perf'
    this.box.style.display = 'none'
    app.appendChild(this.box)
    window.addEventListener('keydown', (event) => {
      if (event.code === 'KeyF' && !event.repeat) this.box.style.display = this.box.style.display === 'none' ? 'block' : 'none'
    })
  }

  gpuName(): string {
    // (Firefox's WebGPU tells no name: then WebGL's, see render/gpu.ts drawingGpuName.)
    this.gpu ??= drawingGpuName(this.renderer) + (GFX.webgpu ? ' (WebGPU)' : '')
    return this.gpu
  }

  report(now: number, frameMs: number, logicMs: number, drawMs: number, playersMs: number): void {
    this.frames++
    this.players += playersMs
    this.worst = Math.max(this.worst, frameMs)
    this.logic += logicMs
    this.draw += drawMs
    const span = now - this.since
    if (span < 1000) return
    const fps = (this.frames * 1000) / span
    const info = this.renderer.info.render as typeof this.renderer.info.render & { drawCalls?: number }
    // WebGPU counts `calls` since the start; its draw calls of the last frame are `drawCalls`.
    const calls = GFX.webgpu ? (info.drawCalls ?? info.calls) : info.calls
    const timer = this.gpuTimer()
    const card = !timer.supported ? 'niet meetbaar' : Number.isNaN(timer.ms) ? '?' : `${timer.ms.toFixed(1)} ms`
    const text = `${fps.toFixed(0)} fps · traagste frame ${this.worst.toFixed(0)} ms · logica ${(this.logic / this.frames).toFixed(1)} ms (waarvan spelers ${(this.players / this.frames).toFixed(1)} ms) · tekenen ${(this.draw / this.frames).toFixed(1)} ms · grafische kaart ${card} · ${calls} tekenopdrachten · ${(info.triangles / 1000).toFixed(0)}k driehoeken`
    const quality = this.quality()
    const hz = quality.screenHz
    const el = this.renderer.domElement
    this.box.textContent = `${text}
kwaliteit ${quality.level < 0 ? 'ultra' : quality.level}${quality.locked ? ' (vast)' : quality.manual ? ' (handmatig: O beter, P lager)' : ` (auto: ${quality.reason}${quality.level === 0 && quality.ultraNote ? `; ${quality.ultraNote}` : ''})`} · scherm ${hz ? `~${hz.toFixed(0)} Hz` : '?'} · getekend op ${el.width}x${el.height} (${Math.round((el.width / Math.max(1, Math.round(window.innerWidth * window.devicePixelRatio))) * 100)} % van het venster van ${Math.round(window.innerWidth * window.devicePixelRatio)}x${Math.round(window.innerHeight * window.devicePixelRatio)}; scherm ${Math.round(screen.width * window.devicePixelRatio)}x${Math.round(screen.height * window.devicePixelRatio)}) · ${this.gpuName()}${this.extra()}`
    if (now >= this.logAt) {
      this.logAt = now + 5000
      console.info(`perf ${text} · ${el.width}x${el.height}px`)
    }
    this.frames = 0
    this.worst = 0
    this.logic = 0
    this.draw = 0
    this.players = 0
    this.since = now
  }
}

/**
 * On a computer: when the weak built-in chip draws the game, say so in the menu, with the steps
 * for this operating system to use the strong card. (A page can ask for the strong card, as the
 * renderer does, but cannot force it.) × hides it for good on this computer. On Windows the
 * steps include a PowerShell command that sets the same choice.
 */
export function adviseGpu(hud: Hud, gpuName: () => string): void {
  const GPU_HINT_KEY = 'fieldhockey.gpuHintHidden'
  if (isTouchDevice()) return
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? ''
  const browser = /\bedg/i.test(navigator.userAgent) ? 'Edge' : /firefox/i.test(navigator.userAgent) ? 'Firefox' : /chrome/i.test(navigator.userAgent) ? 'Chrome' : t('je browser')
  const os = detectOs(platform, navigator.userAgent)
  const apply = (strong: string | null) => {
    if (store.getItem(GPU_HINT_KEY) === gpuName()) {
      hud.setGpuAdvice(null)
      return
    }
    hud.setGpuAdvice(gpuAdvice(gpuName(), os, browser, strong), () => store.setItem(GPU_HINT_KEY, gpuName()))
  }
  apply(null)
  void strongGpuVendor().then(apply)
}
