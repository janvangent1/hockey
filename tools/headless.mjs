#!/usr/bin/env node
/**
 * Open the game in a headless browser for a test, light on the computer, and clean up afterwards.
 *
 *   node tools/headless.mjs [--url URL] [--full] [--uncapped] [--size 1280x720] [--mobile] [steps...]
 *
 * Without --url it serves the built game (dist/, run `npm run build` first) on a free port. With
 * --url it opens that address instead, e.g. the Vite dev server: --url http://localhost:5173/
 *
 * --query 'a=1&b' adds these to the address (e.g. --query renderer=webgl on the built game).
 *
 * Light by default: the address gets ?kwaliteit=6&fps=30 (the flat lighting, nearly the lowest quality, at most 30 drawn frames
 * a second) unless --full is given or the address already sets them. Not ?simpel: the simple
 * players are hundreds of separate parts and take about twice as long to draw as the 3D models.
 *
 * --uncapped switches the browser's frame limit and screen sync off, so frames come as fast as the
 * computer can make them: the drawn fps then shows how heavy a setting is (for comparing settings;
 * this works the computer hard, keep such runs short).
 *
 * --seed N makes Math.random a fixed sequence from the page's first script on (comparable
 * screenshots before and after a change: same teams, same line-up).
 *
 * --init FILE runs the script in FILE in the page before any of its own (e.g. tools/gpumem.js, which
 * keeps count of what WebGPU puts on the graphics card: window.gpuMemory()).
 *
 * --record DIR records what the screen shows from the moment the page opens until the last step
 * (the browser's own screencast, every composited frame as a JPEG, at most 960 pixels wide) into
 * DIR, named by milliseconds since the page was opened; with timeline.json beside them: the loading
 * line's text and bar each time it changes, and the main thread's long tasks (over 50 ms). For
 * catching what the player sees while loading (a frozen bar, a picture that jumps). Encoding the
 * frames costs the browser some work: time the loading itself without it.
 *
 * --mobile acts as a phone: the --size viewport (e.g. --size 390x844 or 844x390), sharp pixels and a
 * touch screen, so the game shows its touch layout. A --click is then a tap.
 *
 * --slow N makes the page's own processor core N times slower (--slow 4 is roughly a mid-range phone
 * beside this PC). Only that core: the graphics card and the page's workers keep their speed.
 *
 * Steps run in the order given, after the page has loaded:
 *   --wait S          wait S seconds
 *   --click SELECTOR  click the first element matching the CSS selector
 *   --key KEY         press and release a key (e.g. Enter, Escape, ArrowUp, " ", d)
 *   --eval JS         evaluate JavaScript in the page (awaited) and print the result
 *   --shot FILE.png   save a screenshot
 *   --measure S       measure for S seconds: drawn frames, main-thread load, CPU of the browser
 *   --profile S       record the page's JavaScript for S seconds and list the functions that took
 *                     the most time (readable names with the Vite dev server: --url)
 *   --vram LABEL      print the graphics card's memory in use (NVIDIA, nvidia-smi), and how much
 *                     more than before the browser started: what the page holds on the card
 *
 * The browser runs on the graphics card. It never gets --disable-gpu: that makes the browser draw
 * on the processor, which takes about the whole CPU of this PC at a quarter of the frame rate.
 * If the page still ends up drawing in software, the script says so and stops (--allow-software
 * to go on anyway).
 *
 * Whatever happens (error, Ctrl+C), the browser, its helper processes and the temporary profile
 * folder are removed, and the script checks that none of its processes are left.
 */
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// Not ?simpel: the simple players are many separate parts and cost more to draw than the models.
const LIGHT = { kwaliteit: '6', fps: '30' }
const SOFTWARE = /swiftshader|llvmpipe|basic render|software/i
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** The graphics card's memory in use (MiB, the whole card, every program), or null without nvidia-smi. */
function vram() {
  try {
    return Number(execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).split('\n')[0])
  } catch {
    return null
  }
}
/** Before the browser starts (see --vram). */
const VRAM_START = process.argv.includes('--vram') ? vram() : null

// ------------------------------------------------------------------ arguments

const opts = { url: '', full: false, uncapped: false, size: '1280x720', mobile: false, allowSoftware: false, seed: '', init: '', record: '', query: '', slow: 0, steps: [] }
const STEP_ARGS = new Set(['--wait', '--click', '--key', '--eval', '--shot', '--measure', '--profile', '--vram'])
{
  const argv = process.argv.slice(2)
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const value = () => {
      if (i + 1 >= argv.length) fail(`${a} needs a value`)
      return argv[++i]
    }
    if (a === '--url') opts.url = value()
    else if (a === '--size') opts.size = value()
    else if (a === '--full') opts.full = true
    else if (a === '--allow-software') opts.allowSoftware = true
    else if (a === '--mobile') opts.mobile = true
    else if (a === '--seed') opts.seed = value()
    else if (a === '--init') opts.init = value()
    else if (a === '--record') opts.record = value()
    else if (a === '--query') opts.query = value()
    else if (a === '--slow') opts.slow = Number(value())
    else if (a === '--uncapped') opts.uncapped = true
    else if (STEP_ARGS.has(a)) opts.steps.push([a.slice(2), value()])
    else if (a === '--help' || a === '-h') {
      console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^[\s\S]*?\/\*\*\n/, '').replace(/^ \* ?/gm, ''))
      process.exit(0)
    } else fail(`unknown argument: ${a}`)
  }
  if (!/^\d+x\d+$/.test(opts.size)) fail('--size must look like 1280x720')
}

function fail(message) {
  console.error(`headless: ${message}`)
  process.exit(2)
}

// ------------------------------------------------------------------ static server for dist/

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream', '.ktx2': 'image/ktx2',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
}

function serveDist() {
  const dist = join(ROOT, 'dist')
  if (!existsSync(join(dist, 'index.html'))) fail('dist/index.html is missing: run `npm run build` first, or pass --url')
  const server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '/').split('?')[0])
    let file = normalize(join(dist, path))
    if (!file.startsWith(dist)) return res.writeHead(403).end()
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html')
    if (!existsSync(file)) return res.writeHead(404).end('not found')
    res.writeHead(200, { 'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)))
}

// ------------------------------------------------------------------ browser

function findBrowser() {
  const env = process.env
  const candidates = process.platform === 'win32'
    ? [
        `${env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
        `${env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
        `${env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
        `${env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
      ]
    : ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  return candidates.find((p) => p && existsSync(p)) ?? fail('no Edge or Chrome found')
}

/** Process ids of every browser process started with our profile folder (Windows). */
function ourProcesses(profile) {
  if (process.platform !== 'win32') return []
  const marker = profile.split(/[\\/]/).pop()
  const out = execFileSync('powershell', ['-NoProfile', '-Command',
    // Only browser processes: this PowerShell has the marker on its own command line too.
    `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${marker}*' } | ForEach-Object { $_.ProcessId }`,
  ]).toString()
  return out.split(/\s+/).filter(Boolean).map(Number)
}

/** CPU seconds used so far by the given processes together. */
function cpuSeconds(pids) {
  if (!pids.length || process.platform !== 'win32') return NaN
  const out = execFileSync('powershell', ['-NoProfile', '-Command',
    `(Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | Measure-Object -Property CPU -Sum).Sum`,
  ]).toString().trim()
  return Number(out.replace(',', '.'))
}

let browser = null
let profile = ''
let server = null
let cleaned = false

function cleanup() {
  if (cleaned) return
  cleaned = true
  if (browser?.pid) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' })
      else process.kill(-browser.pid, 'SIGKILL')
    } catch { /* already gone */ }
  }
  if (profile) {
    // Helpers that outlived the main process (they carry the profile folder on their command line).
    for (let round = 0; round < 3; round++) {
      const left = ourProcesses(profile)
      if (!left.length) break
      for (const pid of left) {
        try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* gone */ }
      }
    }
    const left = ourProcesses(profile).length
    console.error(left ? `headless: WARNING, ${left} browser process(es) still running` : 'headless: browser closed, no processes left')
    for (let i = 0; i < 5; i++) {
      try { rmSync(profile, { recursive: true, force: true }); break } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300) }
    }
  }
  server?.close()
}
process.on('exit', cleanup)
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { cleanup(); process.exit(130) })

// ------------------------------------------------------------------ DevTools protocol

class Page {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.problems = []
    /** Event handlers by DevTools method name (one each). */
    this.listeners = new Map()
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data)
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id)
        this.pending.delete(m.id)
        if (m.error) reject(new Error(`${m.error.message}`))
        else resolve(m.result)
      } else if (m.method && this.listeners.has(m.method)) {
        this.listeners.get(m.method)(m.params)
      } else if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails
        this.report(`exception: ${d.exception?.description ?? d.text}`)
      } else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) {
        this.report(`console.${m.params.type}: ${m.params.args.map((x) => x.value ?? x.description ?? '').join(' ')}`)
      }
    })
  }
  report(text) {
    this.problems.push(text)
    console.log(`[page] ${text.slice(0, 500)}`)
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
}

/** --record: the loading line's text and bar as they change, and the long tasks, in window.__timeline. */
const RECORD_TIMELINE = `(() => {
  const t = (window.__timeline = { loading: [], longTasks: [] })
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) t.longTasks.push([Math.round(e.startTime), Math.round(e.duration)])
    }).observe({ type: 'longtask', buffered: true })
  } catch {}
  let last = ''
  const look = () => {
    const box = document.querySelector('[data-loading]')
    const fill = document.querySelector('.lfill2')
    const text = document.querySelector('[data-loadtext]')
    if (box && fill && text) {
      const now = box.style.display === 'none' ? 'done' : text.textContent + ' | ' + (fill.style.transform || fill.style.width)
      if (now !== last) t.loading.push([Math.round(performance.now()), (last = now)])
    }
  }
  new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
})()`

const KEYS = {
  Enter: { code: 'Enter', keyCode: 13, text: '\r' }, Escape: { code: 'Escape', keyCode: 27 }, Tab: { code: 'Tab', keyCode: 9 },
  ' ': { code: 'Space', keyCode: 32, text: ' ' }, Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 }, ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 }, ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  Shift: { code: 'ShiftLeft', keyCode: 16 }, Control: { code: 'ControlLeft', keyCode: 17 },
}

async function pressKey(page, name) {
  const k = KEYS[name] ?? (name.length === 1 ? { code: /[a-z]/i.test(name) ? `Key${name.toUpperCase()}` : `Digit${name}`, keyCode: name.toUpperCase().charCodeAt(0), text: name } : null)
  if (!k) throw new Error(`unknown key: ${name}`)
  const base = { key: k.key ?? name, code: k.code, windowsVirtualKeyCode: k.keyCode }
  await page.send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, text: k.text })
  await sleep(50)
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

async function click(page, selector) {
  const box = await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null;
    el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  if (!box) throw new Error(`nothing matches ${selector}`)
  if (opts.mobile) {
    // A tap (mouse events on an emulated touch screen can stall the protocol).
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x, y: box.y }] })
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    return
  }
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
  }
}

async function measure(page, seconds) {
  const metric = async () => (await page.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')?.value ?? 0
  const pids = ourProcesses(profile)
  const task0 = await metric()
  const cpu0 = cpuSeconds(pids)
  // Drawn frames: the game's own counter in its diagnostics line (F), which counts every frame it
  // drew in the last second. Sampled each second and averaged.
  const fps = await page.eval(`new Promise((done) => { const seen = []; let n = 0; const t = setInterval(() => {
    const m = /^(\\d+) fps/.exec(document.querySelector('.perf')?.textContent ?? ''); if (m) seen.push(Number(m[1]));
    if (++n >= ${Math.max(1, Math.round(seconds))}) { clearInterval(t); done(seen.length ? seen.reduce((a, b) => a + b, 0) / seen.length : null) } }, 1000) })`)
  const task1 = await metric()
  const cpu1 = cpuSeconds(pids)
  const cores = (cpu1 - cpu0) / seconds
  console.log(`measure ${seconds} s: ${fps === null ? '? drawn fps' : `${fps.toFixed(0)} drawn fps`} · main thread ${Math.round(((task1 - task0) / seconds) * 100)} % busy` +
    (Number.isFinite(cores) ? ` · browser ${cores.toFixed(2)} cores (${Math.round((cores / availableParallelism()) * 100)} % of the CPU)` : ''))
}


async function profileJs(page, seconds) {
  await page.send('Profiler.enable')
  await page.send('Profiler.setSamplingInterval', { interval: 200 })
  await page.send('Profiler.start')
  await sleep(seconds * 1000)
  const { profile: prof } = await page.send('Profiler.stop')
  await page.send('Profiler.disable')
  // PROFILE_OUT=file.cpuprofile keeps the whole profile (callers, total times; DevTools opens it).
  if (process.env.PROFILE_OUT) writeFileSync(process.env.PROFILE_OUT, JSON.stringify(prof))
  // Self time per function: each sample is charged to the node it landed in.
  const nodes = new Map(prof.nodes.map((n) => [n.id, n]))
  const self = new Map()
  let total = 0
  for (let i = 0; i < prof.samples.length; i++) {
    const dt = (prof.timeDeltas[i] ?? 0) / 1000
    total += dt
    const f = nodes.get(prof.samples[i]).callFrame
    const file = f.url ? f.url.replace(/^.*\//, '').replace(/\?.*$/, '') : ''
    const key = `${f.functionName || '(anonymous)'}  ${file}${file ? `:${f.lineNumber + 1}` : ''}`
    self.set(key, (self.get(key) ?? 0) + dt)
  }
  const idle = ['(idle)', '(program)', '(garbage collector)'].map((n) => self.get(`${n}  `) ?? 0)
  console.log(`profile ${seconds} s: busy ${Math.round(((total - idle[0]) / total) * 100)} % of the time (idle ${Math.round(idle[0])} ms, browser internals ${Math.round(idle[1])} ms, garbage collection ${Math.round(idle[2])} ms)`)
  for (const [k, ms] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`  ${(ms / seconds).toFixed(2).padStart(7)} ms/s  ${k}`)
}

// ------------------------------------------------------------------ main

async function main() {
  let url = opts.url
  if (!url) {
    server = await serveDist()
    url = `http://127.0.0.1:${server.address().port}/`
  }
  const u = new URL(url)
  for (const [k, v] of new URLSearchParams(opts.query)) u.searchParams.set(k, v)
  if (!opts.full) for (const [k, v] of Object.entries(LIGHT)) if (!u.searchParams.has(k)) u.searchParams.set(k, v)
  // "simpel=" works, but "?simpel" reads better in the log.
  url = u.toString().replace(/([?&]simpel)=(?=&|$)/, '$1')

  profile = mkdtempSync(join(tmpdir(), 'hockey-headless-'))
  const [w, h] = opts.size.split('x')
  browser = spawn(findBrowser(), [
    '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', `--window-size=${w},${h}`,
    '--mute-audio', '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required',
    ...(opts.uncapped ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : []),
    'about:blank',
  ], { stdio: 'ignore', detached: process.platform !== 'win32' })

  // The browser writes the port it picked into the profile folder.
  let port = 0
  for (let i = 0; i < 80 && !port; i++) {
    await sleep(125)
    try { port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]) } catch { /* not yet */ }
  }
  if (!port) throw new Error('the browser did not start')
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const target = targets.find((t) => t.type === 'page')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j) })
  const page = new Page(ws)
  await page.send('Runtime.enable')
  await page.send('Page.enable')
  await page.send('Performance.enable')
  if (opts.mobile) {
    // A phone: the --size viewport at 2x pixels, a touch screen (pointer: coarse), so the game uses
    // its touch layout (joystick, buttons, player card at the top).
    const [mw, mh] = opts.size.split('x').map(Number)
    await page.send('Emulation.setDeviceMetricsOverride', { width: mw, height: mh, deviceScaleFactor: 2, mobile: true })
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  }

  if (opts.seed) {
    // A fixed Math.random sequence (mulberry32) from the first script on, for comparable screenshots.
    const source = `{ let a = ${Number(opts.seed) >>> 0}; Math.random = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }`
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source })
  }
  if (opts.init) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: readFileSync(opts.init, 'utf8') })
  if (opts.slow > 1) await page.send('Emulation.setCPUThrottlingRate', { rate: opts.slow })
  let opened = 0
  let frames = 0
  if (opts.record) {
    mkdirSync(opts.record, { recursive: true })
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: RECORD_TIMELINE })
    page.listeners.set('Page.screencastFrame', ({ data, sessionId }) => {
      void page.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
      if (!opened) return
      const ms = Math.round(performance.now() - opened)
      writeFileSync(join(opts.record, `${String(ms).padStart(6, '0')}.jpg`), Buffer.from(data, 'base64'))
      frames++
    })
    await page.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: 960, maxHeight: 960, everyNthFrame: 1 })
  }
  console.log(`open ${url}`)
  opened = performance.now()
  await page.send('Page.navigate', { url })
  for (let i = 0; i < 120; i++) {
    await sleep(250)
    if (await page.eval(`document.readyState === 'complete' && !!document.querySelector('canvas')`).catch(() => false)) break
  }
  await sleep(1500)
  const gpu = await page.eval(`(() => { const g = document.createElement('canvas').getContext('webgl2');
    const e = g && g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown' })()`)
  console.log(`graphics: ${gpu}`)
  if (SOFTWARE.test(gpu) && !opts.allowSoftware) throw new Error('the browser draws in software (heavy on the CPU); pass --allow-software to go on anyway')
  const sim = await page.eval(`document.body.dataset.sim ?? null`)
  if (sim) console.log(`simulation checks (dev server): ${sim}`)

  for (const [kind, value] of opts.steps) {
    if (kind === 'wait') await sleep(Number(value) * 1000)
    else if (kind === 'click') await click(page, value)
    else if (kind === 'key') await pressKey(page, value)
    else if (kind === 'eval') console.log(`eval: ${JSON.stringify(await page.eval(value))}`)
    else if (kind === 'measure') await measure(page, Number(value))
    else if (kind === 'profile') await profileJs(page, Number(value))
    else if (kind === 'vram') {
      const now = vram()
      console.log(`vram ${value}: ${now ?? 'n/a'} MiB${now !== null && VRAM_START !== null ? ` (+${now - VRAM_START} since start)` : ''}`)
    }
    else if (kind === 'shot') {
      const data = (await page.send('Page.captureScreenshot', { format: 'png' })).data
      writeFileSync(value, Buffer.from(data, 'base64'))
      console.log(`screenshot: ${resolve(value)}`)
    }
  }
  if (opts.record) {
    await page.send('Page.stopScreencast').catch(() => {})
    const timeline = await page.eval('window.__timeline ?? null').catch(() => null)
    // The page's clock starts at its navigation, a few ms after `opened`: close enough.
    writeFileSync(join(opts.record, 'timeline.json'), JSON.stringify(timeline, null, 1))
    console.log(`recorded ${frames} frames and the timeline into ${resolve(opts.record)}`)
  }
  if (page.problems.length) console.log(`${page.problems.length} error(s)/warning(s) on the page`)
  ws.close()
}

main().then(
  () => { cleanup(); process.exit(0) },
  (err) => { console.error(`headless: ${err.message}`); cleanup(); process.exit(1) },
)
