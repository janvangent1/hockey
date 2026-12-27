/*
 * Keeps count of what WebGPU puts on the graphics card, from inside the page: every texture and
 * buffer made and not yet destroyed, with its size and who made it. Run it before the page's own
 * scripts (node tools/headless.mjs --init tools/gpumem.js ...), then ask in the page:
 *
 *   gpuMemory()        totals by kind, and the largest live textures and buffers (MB)
 *   gpuMemory(true)    the same with the call stack that made each of them
 *   gpuPipelines()     render pipelines (programs) made so far, at once and in the background
 *   gpuPipelinesSince(stacks)  the ones made at once since the last call: how long each took
 *
 * Only what the page asks WebGPU for: not the browser's own copies, staging memory or the
 * canvas's pictures (those show in the card's total, e.g. headless.mjs --vram).
 */
;(() => {
  if (typeof GPUDevice === 'undefined') return
  const BYTES = {
    r8unorm: 1, r8snorm: 1, r8uint: 1, r8sint: 1,
    r16float: 2, r16uint: 2, r16sint: 2, rg8unorm: 2, rg8snorm: 2, rg8uint: 2, rg8sint: 2, depth16unorm: 2,
    r32float: 4, r32uint: 4, r32sint: 4, rg16float: 4, rg16uint: 4, rg16sint: 4,
    rgba8unorm: 4, 'rgba8unorm-srgb': 4, rgba8snorm: 4, rgba8uint: 4, rgba8sint: 4, bgra8unorm: 4, 'bgra8unorm-srgb': 4,
    rgb10a2unorm: 4, rgb10a2uint: 4, rg11b10ufloat: 4, rgb9e5ufloat: 4, depth24plus: 4, depth32float: 4, 'depth24plus-stencil8': 4, stencil8: 1,
    'depth32float-stencil8': 5, rg32float: 8, rg32uint: 8, rg32sint: 8, rgba16float: 8, rgba16uint: 8, rgba16sint: 8,
    rgba32float: 16, rgba32uint: 16, rgba32sint: 16,
  }
  const bpp = (f) => BYTES[f] ?? (/^bc[14]|etc2-rgb8|eac-r11/.test(f) ? 0.5 : /^(bc|astc|etc|eac)/.test(f) ? 1 : 4)
  const live = new Map()
  const who = () =>
    (new Error().stack || '')
      .split('\n')
      .slice(3, 14)
      .map((l) => l.trim().replace(/^at /, '').replace(/\(?https?:\/\/[^/]+\//, '(').replace(/\?v=\w+/, ''))
      .join(' < ')
  const createTexture = GPUDevice.prototype.createTexture
  GPUDevice.prototype.createTexture = function (d) {
    const t = createTexture.call(this, d)
    const s = d.size
    const w = s.width ?? s[0]
    const h = s.height ?? s[1] ?? 1
    const layers = s.depthOrArrayLayers ?? s[2] ?? 1
    let bytes = 0
    for (let l = 0; l < (d.mipLevelCount || 1); l++) bytes += Math.max(1, w >> l) * Math.max(1, h >> l) * layers
    bytes *= bpp(d.format) * (d.sampleCount || 1)
    live.set(t, { kind: 'texture', bytes, what: `${w}x${h}x${layers} ${d.format} mips ${d.mipLevelCount || 1} samples ${d.sampleCount || 1}`, label: d.label || '', stack: who() })
    return t
  }
  const destroyTexture = GPUTexture.prototype.destroy
  GPUTexture.prototype.destroy = function () {
    live.delete(this)
    return destroyTexture.call(this)
  }
  const createBuffer = GPUDevice.prototype.createBuffer
  GPUDevice.prototype.createBuffer = function (d) {
    const b = createBuffer.call(this, d)
    live.set(b, { kind: 'buffer', bytes: d.size, what: `${d.size} B usage ${d.usage}`, label: d.label || '', stack: who() })
    return b
  }
  const destroyBuffer = GPUBuffer.prototype.destroy
  GPUBuffer.prototype.destroy = function () {
    live.delete(this)
    return destroyBuffer.call(this)
  }
  // Programs (pipelines) made: right away (the page waits for them) or in the background.
  const pipelines = { sync: 0, async: 0 }
  const made = []
  const createRenderPipeline = GPUDevice.prototype.createRenderPipeline
  GPUDevice.prototype.createRenderPipeline = function (d) {
    pipelines.sync++
    const t0 = performance.now()
    const p = createRenderPipeline.call(this, d)
    made.push({ ms: performance.now() - t0, label: d.label || '', vs: d.vertex?.module?.label || '', fs: d.fragment?.module?.label || '', targets: (d.fragment?.targets || []).map((t) => t.format).join('+'), samples: d.multisample?.count || 1, stack: who() })
    return p
  }
  /** The pipelines made right away since the last call, with what they were for (and the stacks). */
  window.gpuPipelinesSince = (stacks = false) => {
    const list = made.splice(0)
    return list.map((m) => `${m.ms.toFixed(0)} ms ${m.label} ${m.vs}/${m.fs} -> ${m.targets} x${m.samples}${stacks ? ' @ ' + m.stack : ''}`).join('\n')
  }
  const createRenderPipelineAsync = GPUDevice.prototype.createRenderPipelineAsync
  GPUDevice.prototype.createRenderPipelineAsync = function (d) {
    pipelines.async++
    return createRenderPipelineAsync.call(this, d)
  }
  /** Render pipelines made so far: { sync, async }. */
  window.gpuPipelines = () => ({ ...pipelines })
  const MB = (b) => (b / 1048576).toFixed(1)
  window.gpuMemory = (stacks = false) => {
    const all = [...live.values()]
    const total = (k) => all.filter((e) => e.kind === k).reduce((s, e) => s + e.bytes, 0)
    // Many small ones of the same shape (uniform buffers, sprites): grouped.
    const groups = new Map()
    for (const e of all) {
      const key = `${e.kind} ${e.what} ${e.label.replace(/\d+/g, '#')}${stacks ? ' @ ' + e.stack : ''}`
      const g = groups.get(key) ?? { n: 0, bytes: 0 }
      g.n++
      g.bytes += e.bytes
      groups.set(key, g)
    }
    const top = [...groups].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, stacks ? 15 : 30)
    return [`textures ${MB(total('texture'))} MB (${all.filter((e) => e.kind === 'texture').length}), buffers ${MB(total('buffer'))} MB (${all.filter((e) => e.kind === 'buffer').length})`, ...top.map(([k, g]) => `${MB(g.bytes)} MB  ${g.n}x ${k}`)].join('\n')
  }
})()
