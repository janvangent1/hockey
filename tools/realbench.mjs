#!/usr/bin/env node
/**
 * Measure frame rate and picture quality in a real, visible browser window (not headless), the way
 * a player sees the game: Edge (DevTools protocol) or Firefox (WebDriver BiDi).
 *
 *   node tools/realbench.mjs --browser edge|firefox --url URL [--sizes 1280x720,1920x1080,full]
 *        [--levels ultra,0,1,2,3] [--auto SECONDS] [--out DIR] [--shots] [--headless]
 *
 * The page must expose the test hooks (window.match, window.replay): the dev server, the test site
 * (devhockey.*) or a local production build (vite preview on localhost).
 *
 * For every window size and quality level (fixed with ?kwaliteit=...) it measures four scenes:
 *   opstelling  the line-up before kick-off (close camera)
 *   spel        open play (the normal, zoomed-out camera)
 *   viering     a goal celebration (close camera on the scorer)
 *   herhaling   the replay after that goal
 * Per scene: frames per second, frame-time percentiles, share of late frames, and the game's own
 * per-frame numbers (logic, drawing on the CPU, the graphics card's time, draw calls, triangles,
 * drawn resolution). --auto S also plays S seconds with automatic quality and reports where it
 * settles. Results go to DIR/results.json (one object per scene) and DIR/*.png with --shots.
 *
 * --photos: picture comparison instead of timing. The game is frozen (debug.timeScale 0) at one
 * moment per scene and every quality level is drawn in turn (O/P) and saved: the same moment, the
 * same camera, so only the level differs. DIR/photo-<size>-<scene>-q<level>.png.
 *
 * --stale (with --check): start as a returning visitor with level 2 saved and old slow-match marks.
 * --check: the start check (render/calibrate.ts) as on a first visit: the level it picks and what it
 * measured, then the match view's time per picture at every level (window.measureLevels).
 *
 * --headless runs Edge or Firefox without a window (the same measurements, to compare with the real window).
 * --flag F passes an extra switch to Edge (repeatable), e.g. to draw on the built-in chip:
 *   --flag --use-webgpu-power-preference=force-low-power
 *
 * The window really opens on the screen: keep it uncovered while it runs. Audio is muted. The
 * browser and its temporary profile are removed afterwards, also on errors or Ctrl+C.
 */
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const opts = { browser: 'edge', url: '', sizes: '1280x720,1920x1080,2560x1440,full', levels: 'ultra,0,1,2,3', auto: 0, out: '', shots: false, headless: false, cycle: 0, photos: false, check: false, stale: false, scenes: 'opstelling,spel,herhaling', flags: [] }
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]
  const v = () => process.argv[++i]
  if (a === '--browser') opts.browser = v()
  else if (a === '--url') opts.url = v()
  else if (a === '--sizes') opts.sizes = v()
  else if (a === '--levels') opts.levels = v()
  else if (a === '--auto') opts.auto = Number(v())
  else if (a === '--out') opts.out = v()
  else if (a === '--shots') opts.shots = true
  else if (a === '--headless') opts.headless = true
  else if (a === '--cycle') opts.cycle = Number(v())
  else if (a === '--photos') opts.photos = true
  else if (a === '--check') opts.check = true
  else if (a === '--stale') opts.stale = true
  else if (a === '--scenes') opts.scenes = v()
  else if (a === '--flag') opts.flags.push(v())
  else throw new Error(`unknown option ${a}`)
}
if (!opts.url) throw new Error('--url is required')
const OUT = opts.out || mkdtempSync(join(tmpdir(), 'realbench-'))
mkdirSync(OUT, { recursive: true })
const RESULTS = join(OUT, 'results.json')

// ------------------------------------------------------------------ in-page helpers

/** Installed in the page after each load: keys, frame timing and the game's diagnostics line. */
const BENCH = String.raw`(() => {
  const B = (window.__bench = {})
  B.key = async (code, key) => {
    const o = { code, key, bubbles: true }
    document.body.dispatchEvent(new KeyboardEvent('keydown', o))
    await new Promise((r) => setTimeout(r, 80))
    document.body.dispatchEvent(new KeyboardEvent('keyup', o))
  }
  const num = (t, re) => { const m = re.exec(t); return m ? Number(m[1]) : NaN }
  B.parse = () => {
    const t = document.querySelector('.perf')?.textContent ?? ''
    const px = /getekend op (\d+)x(\d+)/.exec(t)
    const lv = /kwaliteit (ultra|\d)/.exec(t)
    const line2 = t.split('\n')[1] ?? ''
    return {
      logic: num(t, /logica ([\d.]+) ms/), draw: num(t, /tekenen ([\d.]+) ms/), gpu: num(t, /grafische kaart ([\d.]+) ms/),
      calls: num(t, /(\d+) tekenopdrachten/), tris: num(t, /(\d+)k driehoeken/),
      level: lv ? lv[1] : '?', px: px ? px[1] + 'x' + px[2] : '?', adapter: line2.split(' · ').pop() ?? '',
    }
  }
  /** Time frames for up to maxSec seconds, while until() holds. */
  B.run = (maxSec, until) => new Promise((done) => {
    const t = []
    const samples = []
    let last = null
    const start = performance.now()
    // The diagnostics line is a one-second average: the first sample may still be the last scene's.
    let skip = true
    const iv = setInterval(() => { if (skip) skip = false; else samples.push(B.parse()) }, 1000)
    const step = (now) => {
      if (last !== null) t.push(now - last)
      last = now
      if (now - start < maxSec * 1000 && (!until || until())) requestAnimationFrame(step)
      else { clearInterval(iv); if (!samples.length) samples.push(B.parse()); done(B.stats(t, samples, (now - start) / 1000)) }
    }
    requestAnimationFrame(step)
  })
  const avg = (a) => { const v = a.filter(Number.isFinite); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : NaN }
  B.stats = (t, samples, sec) => {
    const s = [...t].sort((a, b) => a - b)
    const q = (p) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN)
    const sum = t.reduce((a, b) => a + b, 0)
    const lastS = samples[samples.length - 1]
    return {
      seconds: +sec.toFixed(1), frames: t.length, fps: +(t.length / (sum / 1000)).toFixed(1),
      p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), p99: +q(0.99).toFixed(1), max: +(s[s.length - 1] ?? NaN).toFixed(1),
      late: +((t.filter((x) => x > 20).length / Math.max(1, t.length)) * 100).toFixed(1),
      hitches: t.filter((x) => x > 50).length,
      logic: +avg(samples.map((x) => x.logic)).toFixed(2), draw: +avg(samples.map((x) => x.draw)).toFixed(2), gpu: +avg(samples.map((x) => x.gpu)).toFixed(2),
      calls: Math.round(avg(samples.map((x) => x.calls))), ktris: Math.round(avg(samples.map((x) => x.tris))),
      level: lastS.level, px: lastS.px, adapter: lastS.adapter,
      viewport: innerWidth + 'x' + innerHeight + '@' + devicePixelRatio,
    }
  }
  return true
})()`

// ------------------------------------------------------------------ browsers

let proc = null
let profile = ''
let cleaned = false
const EXE = {
  edge: [`${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`, `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`],
  firefox: [`${process.env.ProgramFiles}\\Mozilla Firefox\\firefox.exe`, `${process.env['ProgramFiles(x86)']}\\Mozilla Firefox\\firefox.exe`],
}

/** Browser processes started with our profile folder (its name is on their command line). */
function ourProcesses() {
  if (!profile) return []
  const marker = profile.split(/[\\/]/).pop()
  const out = execFileSync('powershell', ['-NoProfile', '-Command',
    `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='firefox.exe'" | Where-Object { $_.CommandLine -like '*${marker}*' } | ForEach-Object { $_.ProcessId }`,
  ]).toString()
  return out.split(/\s+/).filter(Boolean).map(Number)
}

/**
 * Which graphics adapter our browser processes keep busy: GPU engine use (Windows performance
 * counters) over two seconds, summed per adapter (LUID). An adapter's name comes from its memory:
 * the one with dedicated memory in use is the separate card.
 */
function gpuUse() {
  const pids = new Set(ourProcesses())
  // Firefox's GPU process does not carry the profile on its command line: add every descendant.
  const all = execFileSync('powershell', ['-NoProfile', '-Command',
    `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='firefox.exe'" | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }`,
  ]).toString().trim().split(/\r?\n/).map((l) => l.trim().split(/\s+/).map(Number))
  if (proc?.pid) pids.add(proc.pid)
  for (let grew = true; grew;) {
    grew = false
    for (const [pid, parent] of all) if (pids.has(parent) && !pids.has(pid)) { pids.add(pid); grew = true }
  }
  if (!pids.size) return null
  const out = execFileSync('powershell', ['-NoProfile', '-Command',
    "$s = (Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -SampleInterval 1 -MaxSamples 2).CounterSamples; $s | ForEach-Object { $_.InstanceName + ' ' + $_.CookedValue }; '--'; (Get-Counter '\\GPU Adapter Memory(*)\\Dedicated Usage').CounterSamples | ForEach-Object { $_.InstanceName + ' ' + $_.CookedValue }",
  ]).toString()
  const [engines, memory] = out.split('--')
  const dedicated = new Map()
  for (const line of memory.trim().split(/\r?\n/)) {
    const m = /luid_(0x[0-9a-f]+_0x[0-9a-f]+)\S* ([\d.,]+)/i.exec(line)
    if (m) dedicated.set(m[1], Number(m[2].replace(',', '.')))
  }
  const use = {}
  for (const line of engines.trim().split(/\r?\n/)) {
    const m = /pid_(\d+)_luid_(0x[0-9a-f]+_0x[0-9a-f]+)\S* ([\d.,]+)/i.exec(line)
    if (!m || !pids.has(Number(m[1]))) continue
    const name = (dedicated.get(m[2]) ?? 0) > 256 * 2 ** 20 ? 'aparte kaart' : `ingebouwd/${m[2].slice(-5)}`
    use[name] = (use[name] ?? 0) + Number(m[3].replace(',', '.')) / 2
  }
  for (const k of Object.keys(use)) use[k] = Math.round(use[k])
  return use
}

/** Close the browser we started (its whole process tree) and remove its profile. */
function closeBrowser() {
  if (proc?.pid) try { execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* gone */ }
  for (let round = 0; round < 3; round++) {
    const left = ourProcesses()
    if (!left.length) break
    for (const pid of left) try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* gone */ }
  }
  const left = ourProcesses().length
  if (left) console.error(`realbench: WARNING, ${left} browser process(es) still running`)
  for (let i = 0; i < 8 && profile; i++) {
    try { rmSync(profile, { recursive: true, force: true }); break } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400) }
  }
  proc = null
  profile = ''
}

function cleanup() {
  if (cleaned) return
  cleaned = true
  closeBrowser()
  console.error('realbench: browser closed, no processes left')
}

/** Memory in use on the NVIDIA card (MiB), or NaN without nvidia-smi. */
function vram() {
  try { return Number(execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits']).toString().trim()) } catch { return NaN }
}
process.on('exit', cleanup)
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { cleanup(); process.exit(130) })

class Socket {
  constructor(ws, onEvent) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data)
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id)
        this.pending.delete(m.id)
        if (m.error) reject(new Error(typeof m.error === 'string' ? `${m.error}: ${m.message}` : m.error.message))
        else resolve(m.result)
      } else onEvent?.(m)
    })
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
}
async function openSocket(url) {
  const ws = new WebSocket(url)
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j) })
  return ws
}
const errors = []
const noteError = (text) => { if (errors.length < 200) errors.push(text); if (errors.length <= 5) console.log(`[page] ${text.slice(0, 300)}`) }

/** Edge through the DevTools protocol: a normal window with a fresh profile. */
async function edge() {
  profile = mkdtempSync(join(tmpdir(), 'realbench-edge-'))
  proc = spawn(EXE.edge.find(existsSync), [
    ...(opts.headless ? ['--headless=new'] : []),
    ...opts.flags,
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-position=0,0', '--window-size=1280,800',
    '--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required',
    // Keep drawing even when another window covers part of it.
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
    'about:blank',
  ], { stdio: 'ignore' })
  let port = 0
  for (let i = 0; i < 120 && !port; i++) {
    await sleep(125)
    try { port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]) } catch { /* not yet */ }
  }
  if (!port) throw new Error('Edge did not start')
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page')
  const s = new Socket(await openSocket(target.webSocketDebuggerUrl), (m) => {
    if (m.method === 'Runtime.exceptionThrown') noteError(`exception: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`)
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') noteError(`console.error: ${m.params.args.map((x) => x.value ?? x.description ?? '').join(' ')}`)
  })
  await s.send('Runtime.enable')
  await s.send('Page.enable')
  const { windowId } = await s.send('Browser.getWindowForTarget')
  return {
    name: opts.headless ? 'edge-headless' : 'edge',
    async navigate(url) { await s.send('Page.navigate', { url }) },
    async eval(expression) {
      const r = await s.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
      return r.result.value
    },
    async shot(file) { writeFileSync(file, Buffer.from((await s.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')) },
    async size(w, h) {
      // Headless has no screen to fill: "full" is the screen's size there.
      if (opts.headless && w === 'full') [w, h] = [3440, 1440]
      await s.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } })
      if (w === 'full') await s.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'fullscreen' } })
      else await s.send('Browser.setWindowBounds', { windowId, bounds: { left: 0, top: 0, width: w, height: h } })
    },
  }
}

/** Firefox through WebDriver BiDi: a normal window with a fresh profile. */
async function firefox() {
  profile = mkdtempSync(join(tmpdir(), 'realbench-ff-'))
  writeFileSync(join(profile, 'user.js'), [
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("browser.startup.homepage_override.mstone", "ignore");',
    'user_pref("browser.aboutwelcome.enabled", false);',
    'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
    'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
    'user_pref("media.volume_scale", "0.0");',
    'user_pref("media.autoplay.default", 0);',
  ].join('\n'))
  const port = 9300 + Math.floor(Math.random() * 500)
  proc = spawn(EXE.firefox.find(existsSync), [...(opts.headless ? ['-headless'] : []), '-profile', profile, '-no-remote', '-new-instance', '--remote-debugging-port', String(port), 'about:blank'], { stdio: 'ignore' })
  let ws = null
  for (let i = 0; i < 80 && !ws; i++) {
    await sleep(250)
    try { ws = await openSocket(`ws://127.0.0.1:${port}/session`) } catch { /* not yet */ }
  }
  if (!ws) throw new Error('Firefox did not start')
  const s = new Socket(ws, (m) => {
    if (m.method === 'log.entryAdded' && m.params.level === 'error') noteError(`${m.params.type}: ${m.params.text}`)
  })
  await s.send('session.new', { capabilities: {} })
  await s.send('session.subscribe', { events: ['log.entryAdded'] })
  const context = (await s.send('browsingContext.getTree', {})).contexts[0].context
  const clientWindow = (await s.send('browser.getClientWindows', {}).catch(() => null))?.clientWindows?.[0]?.clientWindow
  return {
    name: opts.headless ? 'firefox-headless' : 'firefox',
    async navigate(url) { await s.send('browsingContext.navigate', { context, url, wait: 'none' }) },
    async eval(expression) {
      const r = await s.send('script.evaluate', { expression, target: { context }, awaitPromise: true, resultOwnership: 'none', serializationOptions: { maxObjectDepth: 4 } })
      if (r.type === 'exception') throw new Error(r.exceptionDetails.text)
      return fromBidi(r.result)
    },
    async shot(file) { writeFileSync(file, Buffer.from((await s.send('browsingContext.captureScreenshot', { context })).data, 'base64')) },
    async size(w, h) {
      if (clientWindow) {
        try {
          if (w === 'full') await s.send('browser.setClientWindowState', { clientWindow, state: 'fullscreen' })
          else {
            await s.send('browser.setClientWindowState', { clientWindow, state: 'normal' })
            await s.send('browser.setClientWindowState', { clientWindow, state: 'normal', x: 0, y: 0, width: w, height: h })
          }
          return
        } catch (e) { console.log(`(window state not supported: ${e.message}; setting the viewport instead)`) }
      }
      await s.send('browsingContext.setViewport', { context, viewport: w === 'full' ? null : { width: w, height: h - 90 } })
    },
  }
}
/** BiDi values to plain JSON. */
function fromBidi(v) {
  if (!v) return v
  switch (v.type) {
    case 'undefined': case 'null': return null
    case 'string': case 'boolean': return v.value
    case 'number': return typeof v.value === 'number' ? v.value : Number(v.value)
    case 'array': return v.value.map(fromBidi)
    case 'object': return Object.fromEntries(v.value.map(([k, x]) => [typeof k === 'string' ? k : fromBidi(k), fromBidi(x)]))
    default: return v.value ?? null
  }
}

// ------------------------------------------------------------------ scenes

async function waitFor(b, expr, ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await b.eval(expr).catch(() => false)) return true
    await sleep(250)
  }
  return false
}

async function load(b, level) {
  const u = new URL(opts.url)
  if (level !== 'auto') u.searchParams.set('kwaliteit', level)
  await b.navigate(u.toString())
  await sleep(1500)
  if (!(await waitFor(b, `document.readyState === 'complete' && !!window.match && !!document.querySelector('.perf')`, 60000))) throw new Error('the game did not load')
  await b.eval(BENCH)
  // The menu, the models and the stadium: give the first frames time.
  await sleep(4000)
}

function save(row) {
  appendFileSync(RESULTS, JSON.stringify(row) + '\n')
  const r = row.r
  if (row.gpuUse) console.log(`  GPU engine use by the browser: ${JSON.stringify(row.gpuUse)}`)
  console.log(`${row.browser} ${row.size} q=${row.level} ${row.scene.padEnd(10)} ${String(r.fps).padStart(5)} fps · p95 ${r.p95} ms · p99 ${r.p99} · late ${r.late}% · hitches ${r.hitches} · cpu ${r.logic}+${r.draw} ms · gpu ${r.gpu} ms · ${r.calls} calls · ${r.ktris}k tris · drawn ${r.px} (vp ${r.viewport}) · level ${r.level}`)
}

async function scenes(b, size, level) {
  const tag = `${b.name}-${size}-q${level}`
  const shot = async (scene) => { if (opts.shots) await b.shot(join(OUT, `${tag}-${scene}.png`)).catch((e) => console.log(`shot failed: ${e.message}`)) }
  await b.eval(`__bench.key('Enter', 'Enter')`)
  await waitFor(b, `window.match.introAt >= 0`, 8000)
  await sleep(1200)
  save({ browser: b.name, size, level, scene: 'opstelling', r: await b.eval(`__bench.run(5, () => window.match.introAt >= 0)`) })
  await shot('opstelling')
  // Space skips the walk-out.
  await b.eval(`__bench.key('Space', ' ')`)
  await waitFor(b, `window.match.introAt < 0`, 8000)
  await sleep(4000)
  save({ browser: b.name, size, level, scene: 'spel', r: await b.eval(`__bench.run(10)`), gpuUse: gpuUse() })
  await shot('spel')
  // A goal for whichever team touched the ball last: celebration, then its replay.
  await b.eval(`(() => { const m = window.match; m.scoreGoal(m.lastTouchBy[1] >= 0 ? 1 : 0); return true })()`)
  await sleep(300)
  save({ browser: b.name, size, level, scene: 'viering', r: await b.eval(`__bench.run(2.6, () => window.match.celebrating)`) })
  await shot('viering')
  if (await waitFor(b, `window.replay.playing`, 25000)) {
    await sleep(300)
    save({ browser: b.name, size, level, scene: 'herhaling', r: await b.eval(`__bench.run(4, () => window.replay.playing)`) })
    await shot('herhaling')
  } else console.log('no replay came')
}

/** The start check's result (it runs once everything has loaded, behind the menu). */
async function startCheck(b, size) {
  const t = Date.now()
  if (!(await waitFor(b, `window.startCheck !== undefined`, 60000))) {
    console.log(`${b.name} ${size} start check: no result`)
    return null
  }
  const c = await b.eval(`JSON.stringify(window.startCheck)`)
  console.log(`${b.name} ${size} start check: ${c} (waited ${((Date.now() - t) / 1000).toFixed(0)} s)`)
  return JSON.parse(c)
}

async function checkRun(b, size) {
  await load(b, 'auto')
  if (opts.stale) {
    // A returning visitor: level 2 saved, slow-match marks on 0 and 1 from an hour ago, no start check remembered.
    await b.eval(`(() => { localStorage.setItem('fieldhockey.quality', '2'); localStorage.removeItem('fieldhockey.qualityChecked3'); localStorage.setItem('fieldhockey.qualityFails', JSON.stringify({ 0: Date.now() - 3600000, 1: Date.now() - 3600000 })); return true })()`)
    await load(b, 'auto')
  }
  const check = await startCheck(b, size)
  if (opts.shots) {
    // What a visitor sees right after the check: the menu over the stadium, then the match start.
    const tag = `${b.name}-${size}-check`
    await sleep(1000)
    await b.shot(join(OUT, `${tag}-menu.png`))
    await b.eval(`__bench.key('Enter', 'Enter')`)
    await waitFor(b, `window.match.introAt >= 0`, 8000)
    await sleep(2500)
    await b.shot(join(OUT, `${tag}-match.png`))
  }
  const all = JSON.parse(await b.eval(`measureLevels([-1, 0, 1, 2, 3, 4, 5, 6, 7]).then((r) => JSON.stringify(r))`))
  const line = Object.entries(all).sort((a, b) => a[0] - b[0]).map(([l, ms]) => `${l < 0 ? 'ultra' : l}: ${ms.toFixed(1)}`).join(' · ')
  console.log(`${b.name} ${size} per level (ms per picture): ${line}`)
  appendFileSync(RESULTS, JSON.stringify({ browser: b.name, size, level: 'check', check, all }) + '\n')
}

async function autoRun(b, size, seconds) {
  // A fresh profile: nothing remembered, the quality starts as on a first visit.
  await load(b, 'auto')
  await startCheck(b, size)
  await b.eval(`__bench.key('Enter', 'Enter')`)
  await waitFor(b, `window.match.introAt >= 0`, 8000)
  await sleep(1000)
  await b.eval(`__bench.key('Space', ' ')`)
  const levels = []
  const end = Date.now() + seconds * 1000
  let nextGoal = Date.now() + 20000
  while (Date.now() < end) {
    await sleep(2000)
    levels.push((await b.eval(`__bench.parse().level`)) ?? '?')
    // A goal now and then: higher levels are only tried at stoppages.
    if (Date.now() > nextGoal) {
      nextGoal = Date.now() + 20000
      await b.eval(`(() => { const m = window.match; if (m.phase === 'play') m.scoreGoal(m.lastTouchBy[1] >= 0 ? 1 : 0); return true })()`)
    }
  }
  await waitFor(b, `window.match.phase === 'play' && !window.replay.playing`, 15000)
  await sleep(1500)
  const r = await b.eval(`__bench.run(8)`)
  const note = await b.eval(`(document.querySelector('.perf')?.textContent.split(String.fromCharCode(10))[1] ?? '').split(' · ')[0]`)
  save({ browser: b.name, size, level: 'auto', scene: 'spel', r, path: levels.join(' '), note })
  console.log(`  auto path: ${levels.join(' ')}  | ${note}`)
}

/**
 * --cycle N: one page, automatic quality, then N times three levels lower and back (P, O) while
 * playing: frame rate and the card's memory after each switch (does a stadium rebuild leak?).
 */
async function cycleRun(b, size) {
  await load(b, 'auto')
  await b.eval(`__bench.key('Enter', 'Enter')`)
  await waitFor(b, `window.match.introAt >= 0`, 8000)
  await sleep(1000)
  await b.eval(`__bench.key('Space', ' ')`)
  await sleep(5000)
  const step = async (label) => {
    await sleep(4000)
    const r = await b.eval(`__bench.run(5)`)
    const mem = vram()
    save({ browser: b.name, size, level: r.level, scene: `cycle-${label}`, r, vram: mem })
    console.log(`  card memory ${mem} MiB`)
  }
  await step('start')
  for (let i = 1; i <= opts.cycle; i++) {
    for (let k = 0; k < 3; k++) { await b.eval(`__bench.key('KeyP', 'p')`); await sleep(300) }
    await step(`${i}-down`)
    for (let k = 0; k < 3; k++) { await b.eval(`__bench.key('KeyO', 'o')`); await sleep(300) }
    await step(`${i}-up`)
  }
}

/** Freeze, then draw this moment at every level from ultra down to 5 and save each picture. */
async function photoSeries(b, size, scene) {
  await b.eval(`(window.debug.timeScale = 0, true)`)
  await sleep(800)
  // The message after O/P names the level at once (the diagnostics line lags up to a second).
  const level = () => b.eval(`(/Kwaliteit (ultra|\\d)/.exec(document.querySelector('.qtoast')?.textContent ?? '') ?? [])[1] ?? '?'`)
  for (let i = 0; i < 7; i++) { await b.eval(`__bench.key('KeyO', 'o')`); await sleep(250) }
  for (let i = 0; i < 7; i++) {
    await sleep(2500)
    const lv = await level()
    await b.shot(join(OUT, `photo-${size}-${scene}-q${lv}.png`))
    console.log(`photo ${size} ${scene} q${lv}`)
    if (lv === '5') break
    await b.eval(`__bench.key('KeyP', 'p')`)
  }
}

/** A fresh page with the match under way (walk-out skipped) for `seconds` of play. */
async function playing(launch, size, seconds) {
  const b = await launch(size)
  await load(b, 'auto')
  await b.eval(`__bench.key('Enter', 'Enter')`)
  await waitFor(b, `window.match.introAt >= 0`, 8000)
  await sleep(1000)
  await b.eval(`__bench.key('Space', ' ')`)
  await waitFor(b, `window.match.introAt < 0`, 8000)
  await sleep(seconds * 1000)
  return b
}

async function photos(launch, size) {
  const want = new Set(opts.scenes.split(','))
  let b = null
  // The line-up, close: frozen once the camera stands in front of the teams.
  if (want.has('opstelling')) {
  b = await launch(size)
  await load(b, 'auto')
  await b.eval(`__bench.key('Enter', 'Enter')`)
  await waitFor(b, `window.match.introAt >= 8.4`, 30000)
  await photoSeries(b, size, 'opstelling')
  closeBrowser()
  }
  // Open play, then a close look at the controlled player (a fixed camera 3 m away).
  if (want.has('spel')) {
  b = await playing(launch, size, 7)
  await photoSeries(b, size, 'spel')
  await b.eval(`(window.debug.cam = [1.8, 1.65, 2.6, 0, 1.05, 0], true)`)
  await photoSeries(b, size, 'closeup')
  closeBrowser()
  }
  if (!want.has('herhaling')) return
  // A replay: a goal after some play, frozen inside its replay.
  b = await playing(launch, size, 8)
  await b.eval(`(() => { const m = window.match; m.scoreGoal(m.lastTouchBy[1] >= 0 ? 1 : 0); return true })()`)
  if (await waitFor(b, `window.replay.playing`, 25000)) {
    // Into the slow motion just before the goal, where the replay camera comes close (the whole
    // replay takes about four seconds here).
    await sleep(3400)
    // Any key skips a replay, O and P too: keep it running while the levels are switched.
    await b.eval(`(window.replay.stop = () => {}, true)`)
    await photoSeries(b, size, 'herhaling')
  } else console.log('no replay came')
  closeBrowser()
}

async function main() {
  console.log(`results: ${RESULTS}`)
  // A fresh browser for every measurement: pages loaded before in the same browser keep part of
  // the card's memory for a while, which made later measurements far slower than they are.
  const launch = async (sz) => {
    const b = opts.browser === 'firefox' ? await firefox() : await edge()
    const [w, h] = sz === 'full' ? ['full'] : sz.split('x').map(Number)
    await b.size(w, h)
    await sleep(800)
    return b
  }
  for (const sz of opts.sizes.split(',')) {
    if (opts.photos) {
      try { await photos(launch, sz) } catch (e) { console.log(`${sz} photos: ${e.message}`) }
      closeBrowser()
      continue
    }
    if (opts.check) {
      try { await checkRun(await launch(sz), sz) } catch (e) { console.log(`${sz} check: ${e.message}`) }
      closeBrowser()
      continue
    }
    if (opts.cycle > 0) {
      try { await cycleRun(await launch(sz), sz) } catch (e) { console.log(`${sz} cycle: ${e.message}`) }
      closeBrowser()
      continue
    }
    for (const level of opts.levels.split(',').filter(Boolean)) {
      try {
        const b = await launch(sz)
        await load(b, level)
        await scenes(b, sz, level)
      } catch (e) { console.log(`${sz} q=${level}: ${e.message}`) }
      closeBrowser()
      await sleep(1500)
    }
    if (opts.auto > 0) {
      try { await autoRun(await launch(sz), sz, opts.auto) } catch (e) { console.log(`${sz} auto: ${e.message}`) }
      closeBrowser()
    }
  }
  if (errors.length) {
    writeFileSync(join(OUT, 'errors.txt'), errors.join('\n'))
    console.log(`${errors.length} page error(s), see errors.txt`)
  }
}

main().then(() => { cleanup(); process.exit(0) }, (e) => { console.error(`realbench: ${e.stack ?? e.message}`); cleanup(); process.exit(1) })
