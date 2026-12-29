#!/usr/bin/env node
/**
 * Load monitor: watch live how hard the graphics cards and the processor cores work, and run a
 * test of the game beside it (Windows, with Edge).
 *
 *   node tools/loadmon/loadmon.mjs [--port 8790] [--no-open]      or double-click start.bat
 *
 * It opens a page (index.html) that shows the load of the whole PC as it is, also without a test:
 * play the game yourself and look. "Start de test" opens the game in an Edge of its own (no window,
 * unless asked) and goes through: loading with the start check, the menu, the line-up, open play
 * (on the field, or in the hall if asked),
 * a goal with its replay, and the time per picture at every quality level (window.measureLevels).
 *
 * The built-in chip: Windows decides which card a browser draws on. For a test on the energy-saving
 * card the setting for Edge (Settings > Display > Graphics) is changed while the test browser
 * starts and put back as it was right after loading. Should this program be ended in between, it
 * puts the setting back the next time it starts (setting-to-restore.json).
 *
 * The game must have the test hooks (window.match): the dev server, a local build or devhockey.
 * Results: results/*.json beside this file (not in git).
 */
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

const HERE = dirname(fileURLToPath(import.meta.url))
const RESULTS = join(HERE, 'results')
const RESTORE = join(HERE, 'setting-to-restore.json')
const argv = process.argv.slice(2)
const PORT = Number(argv[argv.indexOf('--port') + 1]) || 8790
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
mkdirSync(RESULTS, { recursive: true })

// ------------------------------------------------------------------ what the page is told

/** Open pages (server-sent events) and what a page opened later still needs to know. */
const pages = new Set()
let machine = null
/** The last minutes of the PC's load, for a page that opens now. */
const recent = []
/** The test that runs or ran last. */
let run = null

function tell(type, data) {
  const text = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
  for (const p of pages) p.write(text)
}

// ------------------------------------------------------------------ the PC's load

let sampler = null
function startSampler() {
  if (sampler) return
  sampler = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(HERE, 'sample.ps1'), '-Parent', String(process.pid)], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  createInterface({ input: sampler.stdout }).on('line', (line) => {
    let d
    try { d = JSON.parse(line) } catch { return }
    if (d.cards) return tell('machine', (machine = d))
    recent.push(d)
    if (recent.length > 200) recent.shift()
    if (run?.busy) run.load.push(d)
    tell('load', d)
  })
  const mine = sampler
  mine.on('exit', () => { if (sampler === mine) sampler = null })
}
/** Only while someone looks or a test runs: measuring costs a little too. */
function stopSamplerIfIdle() {
  if (pages.size || run?.busy) return
  sampler?.kill()
  // Not only once it has ended: a test started just after would do without.
  sampler = null
}

// ------------------------------------------------------------------ Windows' choice of card for Edge

const GPU_KEY = 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences'
const EDGE = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].map((p) => `${p}\\Microsoft\\Edge\\Application\\msedge.exe`).find(existsSync)

function preferSavingCard() {
  let before = null
  try {
    const out = execFileSync('reg', ['query', GPU_KEY, '/v', EDGE], { stdio: ['ignore', 'pipe', 'ignore'] }).toString()
    before = /REG_SZ\s+(.*?)\s*$/m.exec(out)?.[1] ?? null
  } catch { /* not set */ }
  writeFileSync(RESTORE, JSON.stringify({ exe: EDGE, before }))
  execFileSync('reg', ['add', GPU_KEY, '/v', EDGE, '/t', 'REG_SZ', '/d', 'GpuPreference=1;', '/f'], { stdio: 'ignore' })
}
function restoreCard() {
  if (!existsSync(RESTORE)) return
  const { exe, before } = JSON.parse(readFileSync(RESTORE, 'utf8'))
  if (before === null) try { execFileSync('reg', ['delete', GPU_KEY, '/v', exe, '/f'], { stdio: 'ignore' }) } catch { /* already gone */ }
  else execFileSync('reg', ['add', GPU_KEY, '/v', exe, '/t', 'REG_SZ', '/d', before, '/f'], { stdio: 'ignore' })
  rmSync(RESTORE, { force: true })
}

// ------------------------------------------------------------------ the test browser

let browser = null
let profile = ''
let socket = null
function closeBrowser() {
  socket?.close()
  socket = null
  if (browser?.pid) try { execFileSync('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* gone */ }
  browser = null
  for (let i = 0; i < 10 && profile; i++) {
    try { rmSync(profile, { recursive: true, force: true }); profile = '' } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300) }
  }
}

async function openBrowser({ size, visible, phone }) {
  profile = mkdtempSync(join(tmpdir(), 'loadmon-'))
  const [w, h] = size.split('x').map(Number)
  browser = spawn(EDGE, [
    ...(visible ? [] : ['--headless=new']), `--user-data-dir=${profile}`, '--remote-debugging-port=0', `--window-size=${w},${h}`, '--window-position=0,0',
    '--mute-audio', '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', 'about:blank',
  ], { stdio: 'ignore' })
  let port = 0
  for (let i = 0; i < 120 && !port; i++) {
    await sleep(125)
    try { port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]) } catch { /* not yet */ }
  }
  if (!port) throw new Error('Edge start niet')
  const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page')
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = () => no(new Error('geen verbinding met Edge')) })
  let id = 0
  const waiting = new Map()
  socket.onmessage = (e) => {
    const m = JSON.parse(e.data)
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (w) m.error ? w.no(new Error(m.error.message)) : w.ok(m.result)
  }
  socket.onclose = () => { for (const w of waiting.values()) w.no(new Error('de browser is gesloten')); waiting.clear() }
  const send = (method, params = {}) => new Promise((ok, no) => {
    if (socket?.readyState !== 1) return no(new Error('de browser is gesloten'))
    waiting.set(++id, { ok, no })
    socket.send(JSON.stringify({ id, method, params }))
  })
  await send('Page.enable')
  await send('Performance.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: COUNTER })
  if (!visible || phone) await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: phone ? 2 : 1, mobile: !!phone })
  if (phone) {
    await send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await send('Emulation.setCPUThrottlingRate', { rate: 4 })
  }
  return {
    send,
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
      return r.result.value
    },
  }
}

/** In the page: counts the pictures and remembers the slowest. */
const COUNTER = `(() => {
  const c = (window.__load = { n: 0, worst: 0, last: 0 })
  const f = (now) => { c.n++; if (c.last) c.worst = Math.max(c.worst, now - c.last); c.last = now; requestAnimationFrame(f) }
  requestAnimationFrame(f)
})()`
const key = (code, k) => `(async () => {
  const o = { code: ${JSON.stringify(code)}, key: ${JSON.stringify(k)}, bubbles: true }
  document.body.dispatchEvent(new KeyboardEvent('keydown', o)); await new Promise((r) => setTimeout(r, 80)); document.body.dispatchEvent(new KeyboardEvent('keyup', o))
})()`

/** Every second: pictures drawn, the slowest, how busy the page's main thread was, and the game's own numbers. */
async function watchPage(page, of) {
  let before = null
  while (of.busy && of === run) {
    const from = Date.now()
    try {
      const [text, metrics] = await Promise.all([
        page.eval(`(() => { const c = window.__load; const r = c ? { n: c.n, worst: c.worst } : { n: 0, worst: 0 }; if (c) c.worst = 0
          return JSON.stringify({ ...r, perf: document.querySelector('.perf')?.textContent ?? '' }) })()`),
        page.send('Performance.getMetrics'),
      ])
      const now = Date.now()
      const d = JSON.parse(text)
      const busy = metrics.metrics.find((m) => m.name === 'TaskDuration').value
      if (before && d.n >= before.n) {
        const s = (now - before.now) / 1000
        const num = (re) => { const m = re.exec(d.perf); return m ? Number(m[1]) : null }
        const sample = {
          t: now, fps: Math.round((d.n - before.n) / s), worst: Math.round(d.worst), main: Math.min(100, Math.max(0, Math.round(((busy - before.busy) / s) * 100))),
          logic: num(/logica ([\d.]+) ms/), draw: num(/tekenen ([\d.]+) ms/), gpu: num(/grafische kaart ([\d.]+) ms/), level: /kwaliteit (ultra|\d)/.exec(d.perf)?.[1] ?? null,
          px: /getekend op (\d+x\d+)/.exec(d.perf)?.[1] ?? null,
        }
        of.page.push(sample)
        tell('page', sample)
      }
      before = { n: d.n, busy, now }
    } catch { if (!of.busy) return }
    await sleep(Math.max(100, 1000 - (Date.now() - from)))
  }
}

// ------------------------------------------------------------------ the test

function phase(of, name) {
  if (of !== run || !of.busy) throw new Error('gestopt')
  const p = { t: Date.now(), name }
  of.phases.push(p)
  tell('phase', p)
}

async function test(o) {
  const me = (run = { busy: true, options: o, started: Date.now(), phases: [], load: [], page: [], levels: {}, check: null, error: null })
  startSampler()
  tell('start', { options: o, started: me.started })
  try {
    // How busy the PC is without the game: other programs make a test worthless.
    phase(me, 'vooraf')
    await sleep(4500)
    if (o.card === 'saving') preferSavingCard()
    const page = await openBrowser(o)
    const u = new URL(o.url)
    if (o.level !== 'auto') u.searchParams.set('kwaliteit', o.level)
    if (o.phone) u.searchParams.set('renderer', 'webgl')
    phase(me, 'laden')
    await page.send('Page.navigate', { url: u.toString() })
    void watchPage(page, me)
    const opened = Date.now()
    const limit = o.phone ? 90000 : 60000
    for (;;) {
      await sleep(250)
      if (!me.busy) throw new Error('gestopt')
      const s = JSON.parse(await page.eval(`JSON.stringify({ hooks: !!window.match, perf: !!document.querySelector('.perf'), check: window.startCheck ?? null })`).catch(() => '{}'))
      if (s.check) { me.check = s.check; tell('check', s.check); break }
      const waited = Date.now() - opened
      // A fixed quality has no start check: the game is ready a while after its first pictures.
      if (o.level !== 'auto' && s.hooks && waited > 14000) break
      if (waited > limit) {
        if (!s.hooks) throw new Error('Het spel laadt niet, of deze site heeft geen testfuncties (gebruik devhockey of een lokale versie).')
        break
      }
    }
    restoreCard()
    if (o.hall) {
      // From the field (where the game opens and its start check runs) into the hall.
      phase(me, 'naar de zaal')
      await page.eval(`document.querySelector('[data-mode="indoor"]').click()`)
      await sleep(6000)
    }
    phase(me, 'menu')
    await sleep(4000)
    phase(me, 'opstelling')
    await page.eval(key('Enter', 'Enter'))
    await sleep(5500)
    await page.eval(key('Space', ' '))
    await sleep(1500)
    phase(me, 'spel')
    // The match waits for the push-back until someone takes it.
    const pushBack = `(() => { const m = window.match; if (m.phase === 'set' && m.phaseTime > 1.5) { ${key('Space', ' ')} } })()`
    for (const end = Date.now() + o.seconds * 1000; Date.now() < end;) {
      if (!me.busy) throw new Error('gestopt')
      await page.eval(pushBack)
      await sleep(500)
    }
    if (o.goal) {
      phase(me, 'doelpunt')
      await page.eval(`(() => { const m = window.match; m.scoreGoal(m.lastTouchBy[1] >= 0 ? 1 : 0) })()`)
      await sleep(11000)
    }
    if (o.levels) {
      phase(me, 'niveaus')
      for (const level of [7, 6, 5, 4, 3, 2, 1, 0, -1]) {
        if (!me.busy) throw new Error('gestopt')
        const ms = await page.eval(`measureLevels([${level}]).then((r) => r[${level}])`)
        me.levels[level] = ms
        tell('level', { level, ms })
      }
    }
  } catch (e) {
    me.error = String(e.message ?? e)
  }
  // The browser first: with the setting back too early it could still start on the other card.
  closeBrowser()
  restoreCard()
  me.busy = false
  me.ended = Date.now()
  me.summary = summarize(me)
  if (me.page.length) {
    me.file = `${new Date(me.started).toISOString().slice(0, 19).replace(/[T:]/g, '-')}.json`
    writeFileSync(join(RESULTS, me.file), JSON.stringify({ machine, ...me }))
  }
  tell('end', { error: me.error, summary: me.summary, file: me.file })
  stopSamplerIfIdle()
}

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null)
const round = (x) => (x === null ? null : Math.round(x))
/** The averages of each phase. */
function summarize(r) {
  return r.phases.map((p, i) => {
    const to = r.phases[i + 1]?.t ?? r.ended
    // A sample tells about the time before it: the first of a phase still holds the one before.
    const load = r.load.filter((x) => x.t > p.t + 1200 && x.t <= to)
    const page = r.page.filter((x) => x.t > p.t + 900 && x.t <= to)
    const gpus = {}
    for (const name of Object.keys(load[0]?.gpus ?? {})) gpus[name] = round(mean(load.map((x) => x.gpus[name])))
    const own = (k) => mean(page.map((x) => x[k]).filter((v) => v !== null))
    return {
      name: p.name, seconds: Math.round((to - p.t) / 100) / 10, gpus, cpu: round(mean(load.map((x) => x.cpu))), top: round(mean(load.map((x) => Math.max(...x.cores)))),
      fps: round(own('fps')), worst: page.length ? Math.max(...page.map((x) => x.worst)) : null, main: round(own('main')), level: page.at(-1)?.level ?? null,
    }
  })
}

// ------------------------------------------------------------------ the page's server

function options(o) {
  const url = new URL(String(o.url))
  if (!/^https?:$/.test(url.protocol)) throw new Error('geen webadres')
  const phone = o.device === 'phone'
  const size = phone ? '844x390' : String(o.size)
  if (!/^\d{3,4}x\d{3,4}$/.test(size)) throw new Error('geen geldige resolutie')
  if (!/^(auto|ultra|[0-7])$/.test(String(o.level))) throw new Error('geen geldige kwaliteit')
  return { url: url.toString(), size, phone, level: String(o.level), card: o.card === 'saving' ? 'saving' : 'default', hall: o.venue === 'hall', seconds: Math.min(300, Math.max(5, Number(o.seconds) || 20)), goal: !!o.goal, levels: !!o.levels, visible: !!o.visible }
}
/** Earlier tests, newest first. */
function history() {
  return readdirSync(RESULTS).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, 30).flatMap((f) => {
    try {
      const r = JSON.parse(readFileSync(join(RESULTS, f), 'utf8'))
      return [{ file: f, started: r.started, options: r.options, check: r.check, levels: r.levels, error: r.error, summary: r.summary }]
    } catch { return [] }
  })
}

const server = createServer(async (req, res) => {
  const json = (code, d) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(d)) }
  // Only this PC's own page may give orders (another website in the browser could try).
  const own = [`localhost:${PORT}`, `127.0.0.1:${PORT}`]
  if (!own.includes(req.headers.host)) return json(403, {})
  if (req.method === 'POST') {
    if (!own.some((h) => req.headers.origin === `http://${h}`)) return json(403, {})
    if (req.url === '/stop') { if (run?.busy) { run.busy = false; closeBrowser() } return json(200, {}) }
    if (req.url !== '/start') return json(404, {})
    if (run?.busy || browser) return json(409, { error: 'Er loopt al een test.' })
    let body = ''
    for await (const c of req) body += c
    try { const o = options(JSON.parse(body)); void test(o); return json(200, {}) } catch (e) { return json(400, { error: e.message }) }
  }
  if (req.url === '/history') return json(200, history())
  if (req.url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
    res.write(`event: hello\ndata: ${JSON.stringify({ machine, recent, run })}\n\n`)
    pages.add(res)
    startSampler()
    req.on('close', () => { pages.delete(res); stopSamplerIfIdle() })
    return
  }
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    return res.end(readFileSync(join(HERE, 'index.html')))
  }
  json(404, {})
})

function quit() {
  closeBrowser()
  restoreCard()
  sampler?.kill()
}
process.on('exit', quit)
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(0))

restoreCard()
if (!EDGE) { console.error('Edge not found'); process.exit(1) }
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is taken: is the monitor already open?` : e.message); process.exit(1) })
server.listen(PORT, '127.0.0.1', () => {
  const at = `http://localhost:${PORT}/`
  console.log(`Load monitor: ${at}  (Ctrl+C or close this window to stop)`)
  if (!argv.includes('--no-open')) spawn('cmd', ['/c', 'start', '', at], { stdio: 'ignore', windowsHide: true })
})
