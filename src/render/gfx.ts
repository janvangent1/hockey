/**
 * Which drawing technique the game uses: WebGPU where the browser offers it (computers with a
 * recent Chrome, Edge, Safari or Firefox), otherwise WebGL as before.
 *
 * The choice is made once, before the game itself is loaded (see boot.ts), because the WebGPU
 * parts of three.js are a separate, large download that only WebGPU browsers need, and because
 * materials with their own shader code exist in two versions (GLSL for WebGL, nodes for WebGPU).
 *
 *   ?renderer=webgl    always WebGL        ?renderer=webgpu   WebGPU also on tablets and phones
 *
 * Tablets and phones stay on WebGL unless asked: WebGPU there is newer and not always faster.
 */
type Gpu = typeof import('three/webgpu')
type Tsl = typeof import('three/tsl')

interface Gfx {
  webgpu: boolean
  gpu: Gpu | null
  tsl: Tsl | null
  adapter: string
}

// Kept on the window, not only in this module: the boot code and the game are built as separate
// files, and the bundler otherwise gives the game its own copy that never hears about the choice.
const shared = globalThis as typeof globalThis & { __hockeyGfx?: Gfx }
export const GFX: Gfx = (shared.__hockeyGfx ??= { webgpu: false, gpu: null, tsl: null, adapter: '' })

/** Set when WebGPU failed to start on this device: the next load goes straight to WebGL. */
const FAILED_KEY = 'fieldhockey.webgpuFailed'

interface Adapter {
  info?: { vendor?: string; architecture?: string; description?: string; device?: string }
}

export async function prepareGfx(): Promise<void> {
  const asked = new URLSearchParams(location.search).get('renderer')
  if (asked === 'webgl' || (asked !== 'webgpu' && sessionStorage.getItem(FAILED_KEY))) return
  const touch = matchMedia?.('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches
  if (touch && asked !== 'webgpu') return
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(o: { powerPreference: string }): Promise<Adapter | null> } }).gpu
  if (!gpu) return
  try {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) return
    const [g, t] = await Promise.all([import('three/webgpu'), import('three/tsl')])
    GFX.gpu = g
    GFX.tsl = t
    GFX.webgpu = true
    const i = adapter.info ?? {}
    GFX.adapter = i.description || [i.vendor, i.architecture || i.device].filter(Boolean).join(' ') || 'onbekende kaart'
  } catch (err) {
    console.warn('WebGPU is not available, using WebGL.', err)
  }
}

/** WebGPU did not start after all: remember it and load the game again on WebGL. */
export function fallBackToWebgl(err: unknown): void {
  console.error('WebGPU failed to start, falling back to WebGL.', err)
  sessionStorage.setItem(FAILED_KEY, '1')
  location.reload()
}
