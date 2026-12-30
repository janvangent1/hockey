import { bonesInOneBuffer } from './bonebuffer'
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

function failedBefore(): boolean {
  try {
    return sessionStorage.getItem(FAILED_KEY) !== null
  } catch {
    return false
  }
}

export async function prepareGfx(): Promise<void> {
  const asked = new URLSearchParams(location.search).get('renderer')
  if (asked === 'webgl' || (asked !== 'webgpu' && failedBefore())) return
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
    bonesInTexture(g)
    bonesInOneBuffer(g, t)
    shareShadowPrograms(g, t)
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
  try {
    sessionStorage.setItem(FAILED_KEY, '1')
    location.reload()
  } catch {
    // Nothing can be remembered here: the address says it, or this would go round for ever.
    const url = new URL(location.href)
    url.searchParams.set('renderer', 'webgl')
    location.replace(url)
  }
}

/**
 * For a skinned mesh the shared bone buffer (bonebuffer.ts) doesn't take: the bone matrices from the
 * skeleton's texture, uploaded once a frame, rather than three.js's uniform buffer per mesh, filled and
 * uploaded again in every pass. The same matrices, so the same picture (as WebGL does it).
 */
function bonesInTexture(g: Gpu): void {
  const proto = g.NodeBuilder.prototype as unknown as { getUniformBufferLimit(this: { object?: { isSkinnedMesh?: boolean } }): number }
  const limit = proto.getUniformBufferLimit
  proto.getUniformBufferLimit = function () {
    // 0: the bones never fit, so three.js takes its bone texture path for this mesh.
    return this.object?.isSkinnedMesh ? 0 : limit.call(this)
  }
}

interface ShadowNodes {
  version: number
  colorNode: unknown
  depthNode: unknown
  positionNode: unknown
}
type NodeLike = { isNode?: boolean } | null | undefined
interface ShadowSource {
  version: number
  alphaTest: number
  alphaMap: THREE_Texture | null
  map?: THREE_Texture | null
  transparent: boolean
  transmission?: number
  colorNode?: NodeLike
  castShadowNode?: NodeLike
  maskShadowNode?: NodeLike
  maskNode?: NodeLike
  depthNode?: NodeLike
  positionNode?: NodeLike
  castShadowPositionNode?: NodeLike
}
type THREE_Texture = { isTexture?: boolean; channel?: number }

/**
 * One shadow program for the many materials that cast the same shadow. WebGPU three.js (r187)
 * gives every material with a texture its own nodes for the shadow pass (the texture's alpha,
 * read through that material), so every material got a shadow program of its own, built on the
 * spot when it first cast a shadow. Each player has their own materials (number, skin, hair
 * colour): a new squad at the start of a match built some 85 of them in one frame (half a second
 * of standstill at the push-back).
 *
 * The alpha only matters to a material that cuts itself off by it (alphaTest): a solid one casts
 * the plain shadow, as one without a texture already did. A cut-off one (the hair) reads the
 * alpha from its texture and its colour nodes as three.js does, but with one set of nodes per
 * texture and colour graph rather than per material: the players with the same haircut share
 * them (the player materials share one colour graph, render/playerlight.ts). The same shadows.
 * Everything else (blended, alpha maps, own shadow or position nodes) goes the way three.js does it.
 */
function shareShadowPrograms(g: Gpu, t: Tsl): void {
  const proto = g.WebGPURenderer.prototype as unknown as { _getShadowNodes(this: unknown, m: ShadowSource): ShadowNodes }
  const own = proto._getShadowNodes
  if (typeof own !== 'function') return
  const plain: ShadowNodes = { version: 0, colorNode: null, depthNode: null, positionNode: null }
  const none = {}
  const shared = new WeakMap<object, WeakMap<object, ShadowNodes>>()
  const has = (n: NodeLike) => n?.isNode === true
  proto._getShadowNodes = function (m) {
    const special =
      m.transparent || (m.transmission ?? 0) > 0 || m.alphaMap || has(m.castShadowNode) || has(m.maskShadowNode) || has(m.maskNode) || has(m.depthNode) || has(m.positionNode) || has(m.castShadowPositionNode)
    if (special) return own.call(this, m)
    if (!(m.alphaTest > 0)) return plain
    const map = m.map?.isTexture ? m.map : null
    const color = has(m.colorNode) ? (m.colorNode as { a: unknown }) : null
    if (!map && !color) return plain
    let byColor = shared.get(map ?? none)
    if (!byColor) shared.set(map ?? none, (byColor = new WeakMap()))
    let nodes = byColor.get(color ?? none)
    if (!nodes) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let alpha: any = t.float(1)
      if (map) alpha = alpha.mul(t.texture(map as never, t.uv(map.channel ?? 0)).a)
      if (color) alpha = alpha.mul(color.a)
      nodes = { version: 0, colorNode: t.vec4(t.vec3(0), alpha), depthNode: null, positionNode: null }
      byColor.set(color ?? none, nodes)
    }
    return nodes
  }
}
