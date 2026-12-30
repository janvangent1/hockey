import { store } from './game/storage'
import './style.css'
import * as THREE from 'three'
import { MatchCamera } from './camera/cameras'
import { Controls, muteEdges } from './input/controls'
import { TouchControls, attachPinchZoom, isTouchDevice } from './input/touch'
import { Haptics } from './input/haptics'
import { AutoFullscreen } from './input/fullscreen'
import type { Bindings } from './input/keymap'
import { Hud, keyLetter } from './render/hud'
import { Actors } from './render/actors'
import { simplifying } from './render/simplify'
import { AutoQuality, LAMBERT_LEVEL, LITE_LEVEL, NO_SHADOW_LEVEL, PIXEL_SCALE, ultraCost, ultraPixelRatio } from './render/quality'
import { setPropsLevel } from './render/props'
import { Post } from './render/post'
import { Sound } from './render/audio'
import { Replay } from './render/replay'
import { Announcer } from './render/announcer'
import { fallBackToWebgl, GFX } from './render/gfx'
import { drawingGpuName, firstQualityLevel, gpuKind } from './render/gpu'
import { setPlayerLight } from './render/playerlight'
import { Match } from './sim/match'
import { INTRO } from './sim/ceremony'
import { DIFFICULTIES } from './sim/difficulty'
import { OPPONENTS } from './sim/teams'
import { setGameMode } from './sim/pitch'
import { setCategory } from './sim/category'
import { setWeather, wetPitch } from './sim/weather'
import { emptyActions, type InputActions } from './sim/types'
import { reportEvent } from './net/net'
import { Settings } from './game/settings'
import type { Game } from './game/context'
import { RacketMode } from './game/racket-mode'
import { Online } from './game/online'
import { Training } from './game/training'
import { Cup } from './game/cup'
import { adviseGpu, PerfMeter } from './game/perf'
import { aimWithMouse } from './game/mouse-aim'
import { LobbyNotice } from './game/lobby-notice'
import { PositionZoneView } from './render/zone'
import { KeysView } from './ui/keys-view'
import { AlbumView, StickerToast } from './ui/album-view'
import { fixSources, LocalPlay } from './game/local-play'
import { Album } from './game/album'
import { Tips } from './game/tips'
import { Learn } from './game/learn'
import { LineupCard } from './ui/lineup'
import { GLOW } from './render/glow'

import { Menu } from './game/menu'
import { MatchEnd } from './game/match-end'
import { Startup } from './game/startup'
import { Stage } from './render/stage'
import { StillPicture } from './render/still'
import { StartCheck } from './render/startcheck'
import { rememberLanguage, t as tr } from './i18n/i18n'

/*
 * The game's start: it builds the renderer, the scene, the match and the menu and ties them together,
 * and runs the frame loop. What the parts do is elsewhere:
 *  - src/game: the menu (menu.ts), loading (startup.ts), what follows a match (match-end.ts), online
 *    play (online.ts), tennis and padel (racket-mode.ts), the trainings (training.ts), the
 *    tournament (cup.ts);
 *  - src/render: the stadium and preparing what is drawn (stage.ts), the start check (startcheck.ts).
 */

const STEP = 1 / 60

// The player's choices; the field, age and weather are set before anything is built.
const settings = new Settings()
/** Controllers connected now. */
const padCount = (): number => Array.from(navigator.getGamepads?.() ?? []).filter(Boolean).length
/** Two players on this computer (local-play.ts); each visit starts alone. */
const local = new LocalPlay(settings.localSources, padCount(), isTouchDevice())
setGameMode(settings.mode)
setCategory(settings.category)
setWeather(settings.weather)

const app = document.querySelector('#app') as HTMLElement

/** Dev-only hooks for inspecting animation: a fixed camera and slow motion. */
/** Dev server, test site (devhockey.*) or a local build: extra keys (O/P) and test hooks. */
const TEST_SITE = import.meta.env.DEV || /^(devhockey\.|localhost$|127\.0\.0\.1$)/.test(location.hostname)
const debug: { cam: number[] | null; timeScale: number } = { cam: null, timeScale: 1 }

const hud = new Hud(app, {
  onSelect: (id) => menu.select(id),
  onOpponent: (id) => menu.selectOpponent(id),
  onMode: (mode) => {
    menu.selectMode(mode)
    // Choosing Fluo shows the news with the poster of the real tournament.
    if (mode === 'glow' && GLOW.chosen) hud.showGlowNews()
  },
  onCategory: (id) => menu.selectCategory(id),
  onTraining: () => menu.startTraining(),
  onPause: () => {
    if (g.menuMode === null) menu.openPause()
  },
  // Paused: "Opnieuw beginnen" (the same thing again). Start menu: "Start wedstrijd" is a match,
  // also after a training or "Leer spelen".
  onStart: () => (g.menuMode === 'pause' ? menu.restart() : menu.startChosen()),
  onResume: () => menu.resume(),
  onMultiplayer: () => online.open(),
  onLeaveMultiplayer: () => online.leave(),
  onMic: () => void online.toggleMic(),
  onChat: (text) => online.chat(text),
  onRacket: (sport) => racket.start(sport),
  onRacketLength: (games) => {
    settings.racketGames = games
    settings.save()
    hud.selectRacketLength(games)
  },
  onRacketAuto: (on) => {
    settings.racketAuto = on
    settings.save()
    hud.selectRacketAuto(on)
    racket.current?.game.setAutoRun(racket.current.game.meIndex, on)
  },
  onRacketResume: () => menu.resume(),
  onRacketQuit: () => (online.playing ? online.leave() : racket.quit()),
  onTactic: (t) => menu.selectTactic(t),
  onWeather: (id) => menu.selectWeather(id),
  onShootout: (on) => {
    settings.shootout = on
    settings.save()
    if (!cup.playing && !online.playing) match.shootoutOnDraw = on
  },
  onTournamentTab: () => cup.render(),
  onTrainingTab: () => training.render(),
  onKeys: () => keysView.show(settings.bindings),
  onAlbum: () => albumView.show(),
  // Every text is made while the game loads: open it again in the other language.
  onLanguage: (lang) => {
    rememberLanguage(lang)
    const url = new URL(location.href)
    url.searchParams.delete('taal')
    if (url.href === location.href) location.reload()
    else location.replace(url)
  },
  // Only remember it: rebuilding the list while it is in use would undo the choice.
  onMyRole: (role) => {
    settings.myRole = role
    settings.save()
  },

  onLearn: () => {
    if (online.playing) return
    tips.force = true
    learn.start(match)
  },
  // After (part of) "Leer spelen" the match sheet, so "Start wedstrijd" is right there.
  onMainMenu: () => menu.showStart(learn.active ? 'match' : match.training ? 'training' : cup.playing ? 'tournament' : 'match'),
  onLocal: (mode) => {
    local.mode = mode
    showLocal()
  },
  onLocalSource: (seat, source) => {
    local.sources = fixSources(local.sources, seat, source)
    settings.localSources = local.sources
    settings.save()
    showLocal()
  },
})
const canvas = hud.canvas()
// Soft darkening towards the screen edges, as on TV. Plain CSS above the canvas and below the
// HUD: the browser blends it in, the 3D drawing doesn't change.
const vignette = document.createElement('div')
vignette.className = 'vignette'
canvas.insertAdjacentElement('afterend', vignette)
// Computers with a separate graphics card: ask for that one rather than the chip built into the
// processor (browsers on laptops with both otherwise often pick the weaker, energy-saving one).
// WebGPU where the browser has it (chosen in boot.ts, see render/gfx.ts), otherwise WebGL. Both
// are driven through the same handful of calls, so the rest of the game sees one renderer.
const renderer = (
  GFX.webgpu && GFX.gpu
    ? // trackTimestamp: the card's own time per picture, for the ultra level (render/gputimer.ts);
      // computers only, as tablets and phones never get ultra.
      new GFX.gpu.WebGPURenderer({ canvas, antialias: true, powerPreference: 'high-performance', trackTimestamp: !isTouchDevice() })
    : new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: isTouchDevice() ? 'default' : 'high-performance' })
) as THREE.WebGLRenderer
/** WebGPU starts up in the background; nothing is drawn before it is ready. */
const rendererReady: Promise<unknown> = GFX.webgpu ? (renderer as unknown as { init(): Promise<unknown> }).init() : Promise.resolve()
// Sharp enough on high-DPI screens without drawing 4x the pixels.
// Tablets have very sharp screens but modest graphics chips: draw at 1:1 there.
renderer.setPixelRatio(isTouchDevice() ? 1 : Math.min(window.devicePixelRatio, 1.25))
renderer.outputColorSpace = THREE.SRGBColorSpace
renderer.toneMapping = THREE.NeutralToneMapping
renderer.toneMappingExposure = 0.92
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFShadowMap

const scene = new THREE.Scene()
const camera = new MatchCamera()
/** The stadium, and preparing what is drawn (render/stage.ts). */
const stage = new Stage(renderer, scene, rendererReady, OPPONENTS[settings.opponent], {
  camera: camera.camera,
  busy: () => actors.busy,
  level: () => quality.level,
  calm: () => !inPlay() && match.introAt < 0,
  render: () => post.render(),
  part: (part, fraction) => startup.part('scenery', part, fraction),
})
/** The last picture, over the view while something is switched behind it (render/still.ts). */
const still = new StillPicture(app, canvas, () => stage.holdPicture())
const match = new Match()
match.difficulty = DIFFICULTIES[settings.difficulty]
match.setOpponent(OPPONENTS[settings.opponent])
match.setTactic(0, settings.tactic)
match.shootoutOnDraw = settings.shootout
hud.selectOpponent(settings.opponent)
hud.selectMode(settings.mode)
hud.selectCategory(settings.category)
showLocal()
// A controller plugged in or out: the menu says which ones it sees.
for (const type of ['gamepadconnected', 'gamepaddisconnected'] as const) window.addEventListener(type, () => showLocal())
hud.selectTactic(settings.tactic)
hud.selectWeather(settings.weather)
hud.selectShootout(settings.shootout)
hud.selectRacketLength(settings.racketGames)
hud.selectRacketAuto(settings.racketAuto)
const actors = new Actors(scene, match)
// The low-poly players load when a lower level first needs them: prepare their programs too.
actors.onModelLoaded = () => stage.warmUp()
// The stadium's shadows on the players (playerlight.ts SUNLIT).
actors.sunAt = (x, y, z) => stage.world.sunAt(x, y, z)
/** "Mijn speler" on a fixed position: the darker turf where the position belongs. */
const zoneView = new PositionZoneView(scene)
// Sounds: browsers only start audio after the player presses a key or clicks.
const sound = new Sound()
for (const type of ['keydown', 'pointerdown'] as const) window.addEventListener(type, () => sound.unlock())
window.addEventListener('keydown', (event) => {
  // By letter, not position: M sits elsewhere on AZERTY.
  if (event.key.toLowerCase() === 'm' && !event.repeat) sound.toggleMute()
})
// The stadium announcer and the parents along the side-line (the browser's Dutch voice).
const announcer = new Announcer()
// The crowd after a goal quietens down as soon as the announcer speaks.
announcer.onSpeak = () => sound.duckCrowd()
/** Loading the models and the scenery, with the loading line in the menu (game/startup.ts). */
const startup = new Startup(stage, still, actors, match, hud)
const post = new Post(renderer, scene, camera.camera, rendererReady)
// A preparation in progress still draws into the renderer's output target.
post.canFreeOutput = () => stage.idle
const controls = new Controls()
controls.bindings = settings.bindings
hud.bindings = settings.bindings
// Tablets: on-screen joystick and buttons.
const touch = new TouchControls(app)
controls.attachTouch(touch)
attachPinchZoom(canvas, (amount) => controls.addZoom(amount))
const haptics = new Haptics()
const fullscreen = new AutoFullscreen()

/* The sticker album: stickers come in at full time, after a training, a tennis or padel win, ... */
const album = new Album()
const albumView = new AlbumView(hud.slot('album'), app.querySelector('#menu .menuA') as HTMLElement, album, app.querySelector('[data-albumbtn]') as HTMLElement)
const stickerToast = new StickerToast(hud.slot('stickers'))
/** One tip at the right moment, until the player knows it (tips.ts). */
const tips = new Tips()
/** "Leer spelen": the gates, passing, then a match on easy, with all the tips (learn.ts). */
const learn = new Learn({
  begin: (drill) => {
    if (drill) {
      settings.drill = drill
      menu.startTraining()
    } else menu.startMatch()
    match.difficulty = DIFFICULTIES.easy
  },
  finished: () => {
    tips.force = false
    earn(['learned'])
  },
})

/** Something else was chosen: the lesson is over. */
function leaveLesson(): void {
  if (learn.starting || !learn.active) return
  learn.stop()
  tips.force = false
}

/** Stick in earned stickers; the new ones are marked in the album and (`toast`) shown at once. */
function earn(ids: readonly string[], toast = true): string[] {
  const fresh = album.award(ids)
  albumView.added(fresh)
  if (toast) stickerToast.push(fresh)
  return fresh
}

const g: Game = {
  app,
  canvas,
  scene,
  match,
  actors,
  camera,
  hud,
  controls,
  touch,
  haptics,
  sound,
  fullscreen,
  settings,
  menuMode: 'start',
  world: () => stage.world,
  bodyTemplate: () => startup.bodyTemplate,
  rebuildWorld: (opponent) => stage.rebuild(opponent),
  closeMenu: () => menu.close(),
  openPause: () => menu.openPause(),
  resume: () => menu.resume(),
  showStart: (tab) => menu.showStart(tab),
  menuInput: (actions) => menu.input(actions),
  swallowButtons: (actions) => menu.swallowButtons(actions),
  swallowNow: () => {
    menu.swallow = true
  },
  warmUp: () => stage.warmUp(),
  earn: (ids) => earn(ids),
}

const racket = new RacketMode(g)
const online = new Online(g, racket, {
  useSettings: (...choices) => menu.useSettings(...choices),
  restore: () => menu.restoreOwn(),
  lookedAway: () => menu.openPause(),
  replaying: () => replay.playing,
})
racket.online = online
// "Someone is waiting online" in the bottom-left corner, also while playing alone.
new LobbyNotice(g.app, {
  myId: () => online.id,
  hidden: () => online.lobby.visible || online.mp !== null,
  menuOpen: () => g.menuMode !== null,
  open: () => online.open(),
})
const training = new Training(g, () => menu.startTraining())
const cup = new Cup(g, {
  play: (s, opponent, final) => {
    // The tournament's own field, age and level (they show in the menu as well).
    // In the hall the tournament is played in fluo when that is the choice.
    menu.selectMode(s.mode === 'indoor' && settings.glow ? 'glow' : s.mode)
    menu.selectCategory(s.category)
    menu.select(s.difficulty)
    menu.selectOpponent(opponent)
    menu.startMatch(true, final)
  },
})
const keysView = new KeysView(hud.slot('keys'), app.querySelector('#menu .menuA') as HTMLElement, keyLetter, (b: Bindings) => {
  settings.bindings = b
  controls.bindings = b
  hud.bindings = b
  settings.save()
})
const replay = new Replay()
/** Full time, the review after a period, and the stickers a match earns (game/match-end.ts). */
const end = new MatchEnd(
  g,
  { online, cup, racket, local, replay, album, albumView },
  {
    onAgain: () => (online.role === 'host' ? match.startMatch() : menu.restart()),
    onNext: () => menu.showStart('tournament'),
    onMenu: () => (online.playing ? menu.openPause() : menu.showStart(cup.playing || end.cupNews ? 'tournament' : undefined)),
  },
)

/* ------------------------------------------------------------------ replays */

const lineup = new LineupCard(app)
const replayBox = document.createElement('div')
replayBox.className = 'replay'
replayBox.innerHTML = `<div class="replay-bar top"></div><div class="replay-bar bottom"></div><div class="replay-tag">${tr('HERHALING')}</div><div class="replay-skip"></div>`
app.appendChild(replayBox)
let replayJustStarted = false
/** When the last replay ended: the key that skipped it must not also open the menu. */
let replayEndedAt = -Infinity

function startReplay(): void {
  if (!replay.start(match)) return
  replayJustStarted = true
  const skip = replayBox.querySelector('.replay-skip') as HTMLElement
  skip.textContent = controls.lastDevice === 'touch' ? tr('Tik om over te slaan') : controls.lastDevice === 'gamepad' ? tr('Druk op A om over te slaan') : tr('Druk op een toets om over te slaan')
  replayBox.classList.add('on')
  app.classList.add('replaying')
}

function stopReplay(): void {
  if (!replay.playing) return
  replay.stop()
  replayEndedAt = performance.now()
  replayBox.classList.remove('on')
  app.classList.remove('replaying')
  // The button used to skip should not also pass or shoot.
  menu.swallow = true
}

// Skip the replay: any key, a click or a tap on the field.
window.addEventListener('keydown', () => stopReplay())
canvas.addEventListener('pointerdown', () => stopReplay())

/** The menu's choices, starting and pausing (game/menu.ts). */
const menu = new Menu(g, { online, racket, training, cup, local, learn, replay, announcer, keysView, albumView, end, startup, leaveLesson })
menu.refreshMyPlayer()
hud.showMenu('start', settings.difficulty)

// The rule checks run with `npm test` (and on GitHub). In the browser only on request
// (?tests in the address): they take seconds and would freeze the page while it opens.
if (import.meta.env.DEV && new URLSearchParams(location.search).has('tests')) void runChecksInBrowser()
// Hooks for tests and measurements (tools/realbench.mjs): the dev server, the test site and a
// local production build (vite preview), never the public site.
if (TEST_SITE) {
  const debugWindow = window as unknown as { match?: Match; debug?: typeof debug; actors?: Actors; camera?: MatchCamera; online?: Online }
  debugWindow.match = match
  debugWindow.debug = debug
  debugWindow.actors = actors
  debugWindow.camera = camera
  debugWindow.online = online
  // Scene and renderer, for measuring what is drawn (draw calls, culling, matrix updates).
  Object.assign(window, { scene, renderer, post })
  // The tennis/padel match under way (null when none).
  Object.defineProperty(window, 'racket', { get: () => racket.current })
  ;(window as unknown as { sound?: Sound; replay?: Replay }).sound = sound
  ;(window as unknown as { replay?: Replay }).replay = replay
  // For tuning the light and the tone mapping from the console.
  Object.assign(window, { renderer, scene })
  // Build the stadium again (measuring what a rebuild leaves behind).
  Object.assign(window, { rebuild: () => stage.rebuild(match.opponent), playerLight: setPlayerLight })
}

/** Development, with ?tests: the rule checks, once the menu is on screen. */
async function runChecksInBrowser(): Promise<void> {
  await new Promise((r) => window.setTimeout(r, 1500))
  const [{ runSimTests }, { runRacketTests }, { runGameTests }] = await Promise.all([import('./sim/simtest'), import('./racket/racktest'), import('./game/gametest')])
  const failures = [...runSimTests(), ...runRacketTests(), ...runGameTests()]
  document.body.dataset.sim = failures.length ? failures.join('|') : 'ok'
  if (failures.length) {
    console.error('Rule checks failed', failures)
    document.title = `Field Hockey — checks failed: ${failures.join(', ')}`
  } else console.info('Rule checks: ok')
}

function resize(): void {
  const width = window.innerWidth
  const height = window.innerHeight
  renderer.setSize(width, height, false)
  camera.resize(width, height)
}
window.addEventListener('resize', resize)
resize()

/* ------------------------------------------------------------------ quality, performance, tips */

/** Automatic quality for slow computers and tablets: see render/quality.ts. */
const basePixelRatio = renderer.getPixelRatio()
/** Ultra (strong graphics cards): a sharper picture within limits, see render/quality.ts. */
const ultraRatio = () => ultraPixelRatio(basePixelRatio, window.devicePixelRatio, window.innerWidth, window.innerHeight)
let appliedLevel = -1
/** The quality was applied once (at start): later switches prepare their programs (see apply). */
let qualityApplied = false
/** The level the stadium was last built for, and whether a rebuild waits for a stoppage. */
let worldLevel = 0
let rebuildPending = false
/** Play is running: heavy switches (rebuilding the stadium) wait for the next stoppage. */
const inPlay = () => g.menuMode === null && match.phase === 'play'
/** The stadium must be built again to show `level` (see apply below). */
const needsRebuild = (level: number) =>
  (worldLevel >= LAMBERT_LEVEL && level < LAMBERT_LEVEL) || worldLevel < LITE_LEVEL !== level < LITE_LEVEL
/** Each frame: tell the quality whether play is stopped, and do a waiting rebuild at a stoppage. */
function qualityTick(): void {
  const calm = !inPlay()
  quality.setCalm(calm)
  if (rebuildPending && calm) rebuildForQuality()
}
function rebuildForQuality(): void {
  rebuildPending = false
  worldLevel = appliedLevel
  stage.rebuild(match.opponent)
}
const qualityToast = document.createElement('div')
qualityToast.className = 'qtoast'
app.appendChild(qualityToast)

/*
 * The graphics card stopped drawing for this page (WebGPU device lost, WebGL context lost: a
 * driver reset, the card's memory full while other programs hold much of it). Nothing it drew
 * comes back, so the menu stood over a black screen. Load the page again, which starts the card
 * afresh; lost again within two minutes of that, WebGPU gives way to WebGL, and if that is lost
 * too, the player is told.
 */
const CARD_LOST_KEY = 'fieldhockey.cardLostAt'
function cardLost(what: string): void {
  console.error(`The graphics card stopped drawing (${what}).`)
  let before = 0
  try {
    before = Number(sessionStorage.getItem(CARD_LOST_KEY) ?? 0)
    sessionStorage.setItem(CARD_LOST_KEY, String(Date.now()))
  } catch {
    before = Date.now()
  }
  if (Date.now() - before > 120000) {
    location.reload()
    return
  }
  if (GFX.webgpu) {
    fallBackToWebgl(new Error(what))
    return
  }
  qualityToast.textContent = tr('De grafische kaart is gestopt met tekenen. Herlaad de pagina (F5).')
  qualityToast.classList.remove('show')
  qualityToast.classList.add('stay')
}
if (GFX.webgpu) {
  const r = renderer as unknown as { onDeviceLost: (info: { message?: string; reason?: string | null }) => void }
  const report = r.onDeviceLost.bind(r)
  r.onDeviceLost = (info) => {
    report(info)
    cardLost(`WebGPU: ${info.reason ?? ''} ${info.message ?? ''}`.trim())
  }
} else {
  canvas.addEventListener('webglcontextlost', () => cardLost('WebGL context lost'))
}
// A first visit on a weaker chip (built into the processor, a phone or tablet) starts at a level it
// can hold (render/gpu.ts firstQualityLevel) rather than at full detail, so the first minute of
// play is not spent stuttering down to it.
const gpuName = drawingGpuName(renderer)
const firstLevel = firstQualityLevel(gpuKind(gpuName), gpuName, isTouchDevice(), window.innerWidth * window.innerHeight * basePixelRatio ** 2)
const quality = new AutoQuality(
  {
    apply(level) {
      appliedLevel = level
      post.level = level
      const shadows = level < NO_SHADOW_LEVEL
      if (renderer.shadowMap.enabled !== shadows) {
        renderer.shadowMap.enabled = shadows
        scene.traverse((o) => {
          const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
          for (const mat of Array.isArray(m) ? m : m ? [m] : []) mat.needsUpdate = true
        })
        // Every material gets a new program (with or without the shadows): prepared in the
        // background while the last picture stays, rather than all at once on the next picture
        // (1.3 to 1.8 s of standstill at 3440x1440, e.g. at each step of the start check).
        if (qualityApplied) stage.warmUp()
      }
      // WebGPU keeps the canvas at the screen's size and enlarges the scene itself, sharper than the
      // browser stretches a smaller canvas (post-gpu.ts); WebGL makes the canvas smaller.
      const scale = level < 0 ? 1 : PIXEL_SCALE[level]
      post.scale = GFX.webgpu ? scale : 1
      renderer.setPixelRatio(level < 0 ? ultraRatio() : GFX.webgpu ? basePixelRatio : basePixelRatio * scale)
      resize()
      actors.detailRange = level >= LITE_LEVEL ? 7 : 15
      actors.setLevel(level)
      vignette.style.display = level >= LITE_LEVEL ? 'none' : ''
      // The cheaper stadium materials can't be switched back, and the crowd, trees and cars are
      // built as the realistic or the older ones: build the stadium again when that changes. That
      // is a visible hitch, so in open play it waits for the next stoppage (ball out, goal, break),
      // unless the cheaper stadium (Lambert) is needed now because the device really struggles.
      setPropsLevel(level)
      stage.world.setDetail(level)
      if (!needsRebuild(level)) rebuildPending = false
      else if (!inPlay() || (level >= LAMBERT_LEVEL && worldLevel < LAMBERT_LEVEL)) rebuildForQuality()
      else rebuildPending = true
    },
    notify(text) {
      qualityToast.textContent = text
      qualityToast.classList.remove('show')
      void qualityToast.offsetWidth
      qualityToast.classList.add('show')
    },
    ultraCost: () => ultraCost(basePixelRatio, ultraRatio()),
  },
  !isTouchDevice(),
  { storage: store, search: location.search, now: performance.now(), firstLevel },
)
quality.start()
qualityApplied = true
// Test site (devhockey.*) and local builds only: O one quality level better, P one lower,
// to compare levels and frame rates by hand. The stadium is rebuilt at once when needed.
if (TEST_SITE) {
  window.addEventListener('keydown', (event) => {
    if (event.repeat || (event.code !== 'KeyO' && event.code !== 'KeyP')) return
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    quality.step(event.code === 'KeyO' ? -1 : 1, performance.now())
    if (rebuildPending) rebuildForQuality()
    const level = quality.level < 0 ? 'ultra' : String(quality.level)
    qualityToast.textContent = `Kwaliteit ${level} (handmatig)`
    qualityToast.classList.remove('show')
    void qualityToast.offsetWidth
    qualityToast.classList.add('show')
  })
}
// Ultra's pixel count depends on the window's size: keep it within its limits when that changes.
window.addEventListener('resize', () => {
  if (appliedLevel >= 0) return
  renderer.setPixelRatio(ultraRatio())
  resize()
})

const perf = new PerfMeter(app, renderer, () => quality, () => post.gpu, () => online.networkLine() + inputLine() + announcer.statusLine() + `\nnabewerking: ${post.summary}`)
adviseGpu(hud, () => perf.gpuName())

/** Something waits to be prepared or built: not a moment to measure. */
const drawPending = () => stage.pending || rebuildPending || actors.busy || simplifying()
/** What this device can draw, measured behind the start menu (render/startcheck.ts). */
const check = new StartCheck(renderer, camera.camera, match, stage, startup, still, post, quality, {
  drawPending,
  onStartMenu: () => g.menuMode === 'start' && online.role === null && !racket.active,
  testSite: TEST_SITE,
})
// (await measureLevels([0, 1, 2]) -> { level: ms })
if (TEST_SITE) Object.assign(window, { measureLevels: (levels: number[]) => check.measureLevels(levels) })

/** The input line under F: which device plays, and whether mouse movements arrive while running. */
function inputLine(): string {
  const m = controls.mouseMoves
  const device = controls.lastDevice === 'gamepad' ? 'controller' : controls.lastDevice === 'touch' ? 'aanraakscherm' : 'toetsenbord'
  const pad = controls.touchpadBlocked() ? ' — het touchpad lijkt uit te gaan tijdens het typen' : ''
  return `\ninvoer: ${device} · muis ${m.idle} keer bewogen in rust, ${m.running} keer tijdens het lopen (${m.runningSeconds.toFixed(0)} s gelopen)${pad}`
}

/*
 * Many laptops switch the touchpad off while keys are held (against touching it with the palm
 * while typing), so aiming with it doesn't work while running. When that is clearly happening,
 * a tip says how to change it, once (× hides it for good).
 */
const TIP_KEY = 'fieldhockey.touchpadTip'
const tip = hud.slot('tip')
function touchpadTip(): void {
  if (tip.classList.contains('show') || store.getItem(TIP_KEY) || !controls.touchpadBlocked()) return
  tip.innerHTML =
    `<span>${tr('<b>Mikken met het touchpad werkt niet tijdens het lopen?</b> Windows zet het touchpad uit zolang je toetsen indrukt. Zet bij <b>Instellingen → Bluetooth en apparaten → Touchpad → Tikken</b> de touchpadgevoeligheid op <b>Meest gevoelig</b>, of gebruik een gewone muis.')}</span><button type="button">OK</button>`
  tip.classList.add('show')
  ;(tip.querySelector('button') as HTMLElement).onclick = () => {
    tip.classList.remove('show')
    store.setItem(TIP_KEY, '1')
  }
  window.setTimeout(() => tip.classList.remove('show'), 20000)
}

/** Statistics for the admin page: goals and finished matches (the host counts multiplayer ones). */
let lastPhase = match.phase
function reportMatch(): void {
  if (online.role === 'guest' || match.training) return
  for (const e of match.events) if (e.kind === 'whistle' && e.signal === 'goal') reportEvent({ type: 'goal' })
  if (match.phase === 'full' && lastPhase !== 'full') reportEvent({ type: 'match_end' })
  lastPhase = match.phase
}

/* ------------------------------------------------------------------ the frame loop */

let last = performance.now()
let acc = 0
/** Seconds into the walk-out at the last frame (-1: none), to start the applause once. */
let lastIntroAt = -1
/** Button taps from frames where no physics step ran (high refresh rate screens), kept for the next step. */
let carry: InputActions | null = null

function withCarry(actions: InputActions): InputActions {
  if (!carry) return actions
  return {
    ...actions,
    pass: actions.pass || carry.pass,
    passReleased: actions.passReleased || carry.passReleased,
    shoot: actions.shoot || carry.shoot,
    shootReleased: actions.shootReleased || carry.shootReleased,
    tackle: actions.tackle || carry.tackle,
    switchPlayer: actions.switchPlayer || carry.switchPlayer,
    toggleCamera: actions.toggleCamera || carry.toggleCamera,
  }
}

/** Errors reported from failed frames so far (only the first few go to the console). */
let frameErrors = 0
function frame(now: number): void {
  // One picture that fails must not stop the game for good (a frozen screen, black after the next
  // resize): report it and carry on with the next frame.
  try {
    drawFrame(now)
  } catch (err) {
    if (frameErrors++ < 5) console.error('A frame failed; carrying on with the next one.', err)
    resetRenderer()
  }
  requestAnimationFrame(frame)
}

/**
 * Put the renderer back as it is between frames after a picture broke off halfway. three.js sets
 * these during a picture and puts them back at its end: left as they were, the next pictures drew
 * into the output target they also read from (WebGPU refuses every one of them) without tone
 * mapping, a dark or black screen for good.
 */
function resetRenderer(): void {
  try {
    const r = renderer as unknown as { _currentRenderContext?: unknown; _currentRenderObjectFunction?: unknown }
    if (GFX.webgpu) {
      r._currentRenderContext = null
      r._currentRenderObjectFunction = null
    }
    renderer.setRenderTarget(null)
    renderer.toneMapping = THREE.NeutralToneMapping
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.xr.enabled = false
    // A time query begun for the broken picture (WebGL) is closed.
    post.gpu.end()
  } catch (err) {
    console.error('Could not reset the renderer after a failed frame.', err)
  }
}

function drawFrame(now: number): void {
  // The start check is drawing its own pictures (see measurePicture).
  if (check.measuring) return
  // Slowest devices: draw every other screen refresh (the match still runs at full speed).
  if (!quality.shouldDraw(now)) return
  const frameMs = now - last
  const t0 = performance.now()
  const dt = Math.min(0.05, (now - last) / 1000) * debug.timeScale
  last = now
  // Two players on this computer: each one's own input (the menu is worked with any of them).
  const two = local.playing(match) && online.role === null && g.menuMode === null && !racket.active && !replay.playing
  let second: InputActions | null = null
  let actions: InputActions
  if (two) {
    ;[actions, second] = controls.sampleLocal(local.sources)
    // The camera stays on the side-line: both players have to see their player.
    actions.toggleCamera = false
  } else actions = controls.sample()
  /** This frame's input as it came in (for the tips: what the player pressed). */
  const pressed = actions
  sound.setRain(wetPitch() && !racket.active)
  // Hockey, tennis or padel with others: the online sticker.
  if (online.playing && !album.has('online')) earn(['online'])
  if (racket.active) {
    // Tennis or padel: its own little loop; the hockey match waits.
    racket.frame(dt, actions)
    post.focus = null
    hud.showTip(null, controls.lastDevice)
    leaveLesson()
    hud.showLearn('')
    const t1 = performance.now()
    if (!stage.holdPicture()) {
      post.render()
      still.afterPicture()
    }
    perf.report(now, frameMs, t1 - t0, performance.now() - t1, 0)
    qualityTick()
    if (g.menuMode === null) quality.sample(now, frameMs, post.gpu.ms)
    return
  }
  if (!two) aimWithMouse(g, actions)
  // With two on this computer the on-screen buttons only show when one of them plays on the screen.
  touch.setVisible(g.menuMode === null && !replay.playing && !end.panelOpen && !(local.playing(match) && !local.sources.includes('touch')))
  const role = online.role
  if (performance.now() - replayEndedAt < 200) {
    actions.menu = false
    actions.toggleCamera = false
  }
  // Replay: the match stands still meanwhile; a button press skips it.
  if (replay.playing) {
    if (actions.pass || actions.shoot || actions.tackle || actions.switchPlayer || actions.menu || actions.toggleCamera) stopReplay()
    else if (!replay.update(dt)) stopReplay()
  }
  if (g.menuMode === null && !replay.playing) {
    controls.noteRunning(dt)
    touchpadTip()
  }
  // Full time: Escape goes back to the menu (the statistics close).
  if (end.fullTime.visible && actions.menu && role === null) {
    actions.menu = false
    menu.showStart(end.cupNews ? 'tournament' : undefined)
  }

  if (role === 'guest') {
    // The host runs the match; here only the input goes out and the state comes in.
    if (g.menuMode !== null) menu.input(actions)
    else if (actions.menu) menu.openPause()
    if (actions.toggleCamera && g.menuMode === null) match.cameraMode = match.cameraMode === 'side' ? 'broadcast' : match.cameraMode === 'broadcast' ? 'pro' : 'side'
    online.guestFrame(dt, g.menuMode !== null || hud.chatting ? emptyActions() : menu.swallowButtons(actions))
  } else if ((g.menuMode !== null || replay.playing || end.panelOpen) && role !== 'host') {
    if (end.panelOpen && g.menuMode === null) {
      if (actions.menu) menu.openPause()
      else if (actions.pass || actions.shoot || actions.tackle) end.closePanel()
    }
    if (g.menuMode !== null) menu.input(actions)
    acc = 0
  } else {
    if (g.menuMode !== null) menu.input(actions)
    else if (actions.menu) menu.openPause()
    // Online the match goes on while the menu is open (the other player keeps playing).
    actions = g.menuMode !== null || hud.chatting ? emptyActions() : withCarry(menu.swallowButtons(actions))
    acc += dt
    // Online: the match waits while a player is looking away or lost the connection.
    if (role === 'host' && online.waiting) acc = 0
    let guard = 0
    // Player 2 on this computer (same camera, so the same directions on screen).
    let p2 = second && g.menuMode === null ? local.remote(second, camera.basis) : null
    while (acc >= STEP && guard < 5) {
      match.savePrevious()
      if (role === 'host') match.step(STEP, actions, camera.basis, online.takeRemotes())
      else match.step(STEP, actions, camera.basis, p2 ? [p2] : [])
      if (role === null) end.coach.sample(match, STEP)
      actions = muteEdges(actions)
      if (p2) p2 = local.stepped(p2)
      acc -= STEP
      guard++
    }
    carry = guard === 0 ? actions : null
    local.frameDone(p2, guard)
  }
  if (role === 'host') online.hostFrame(dt)
  reportMatch()
  end.periodFrame()
  training.watch(match)
  if (role === null && !match.training) {
    end.albumWatch.frame(match)
    end.goalStickers()
  }
  if (online.playing) leaveLesson()
  if (g.menuMode === null) learn.frame(dt, match)
  hud.showLearn(g.menuMode === null ? learn.label() : '')
  // Tips name one player's keys: not with two on this computer (each has their own keys).
  if (g.menuMode === null && !replay.playing && !end.fullTime.visible && !end.panelOpen && !hud.chatting && !local.playing(match)) hud.showTip(tips.frame(dt, match, pressed), controls.lastDevice)
  else {
    tips.clear()
    hud.showTip(null, controls.lastDevice)
  }
  end.frame()
  // Solo matches keep the last seconds for a replay after a goal or foul (not in a shoot-out).
  if (role === null && !match.training && !match.session && !replay.playing && !end.panelOpen && g.menuMode === null) {
    replay.record(match)
    if (replay.due(match)) startReplay()
  }
  if (replay.playing) for (const e of replay.view.events) sound.onEvent(e)
  haptics.watch(controls.lastDevice)
  for (const e of match.events) {
    sound.onEvent(e)
    haptics.onEvent(e, match, controls.lastDevice)
  }
  announcer.watch(match, match.events, sound.muted || g.menuMode !== null)
  // The crowd welcomes the teams as they walk on.
  const introAt = match.introAt
  if (lastIntroAt < INTRO.walkFrom && introAt >= INTRO.walkFrom) sound.applause(0.6)
  lastIntroAt = introAt
  lineup.update(match, controls.lastDevice, g.menuMode !== null)
  // The panels make way for the celebration (style.css).
  app.classList.toggle('celebrating', match.celebrating && g.menuMode === null)
  // Zoom only while playing; asks made in a menu (scrolling a list) are dropped.
  const zoom = controls.takeZoom(dt)
  if (g.menuMode === null && zoom !== 0) camera.zoomBy(zoom)
  // Draw players and ball between the last two simulation steps (smooth on fast screens).
  // During a replay the recorded copy of the match is drawn instead of the live one.
  const shown = replay.playing ? replay.view : match
  if (replay.playing) shown.beginRender(replay.alpha())
  else if (role === 'guest') online.beginGuestRender()
  else match.beginRender(g.menuMode !== null && !role ? 1 : acc / STEP)
  const ta = performance.now()
  actors.sync(shown, replay.playing ? dt * replay.speed : dt)
  // The ball cracked against a goal's back-board.
  for (const k of actors.knocks) sound.onEvent({ kind: 'board', player: -1, power: k })
  actors.knocks.length = 0
  const playersMs = performance.now() - ta
  zoneView.update(match, dt, role === null && g.menuMode === null && !replay.playing && match.introAt < 0 && !match.celebrating)
  // Close cameras (replay, line-up, celebration) keep their subject sharp and soften the rest.
  let closeCamera = false
  if (replay.playing) {
    camera.replay(shown, dt, replay.spot, replayJustStarted)
    replayJustStarted = false
    closeCamera = true
  } else if (debug.cam) {
    const [x, y, z, tx, ty, tz] = debug.cam
    const p = match.players[match.controlled]
    camera.camera.position.set(p.x + x, y, p.z + z)
    camera.camera.lookAt(p.x + tx, ty, p.z + tz)
  } else if (g.menuMode === 'start' && !role) {
    // Start menu: a drone flying round the ground behind the menu (it stops on slow computers).
    // It waits while a still covers the view, so the picture under it matches when it fades.
    if (!still.up) camera.overview(dt, frameMs)
  } else if (match.introAt >= 0 && match.introAt < INTRO.lineTo) {
    camera.intro(match, dt)
    closeCamera = match.introAt >= INTRO.walkTo
  } else if (match.celebrating && match.scorerIndex >= 0) {
    camera.celebrate(match, dt)
    closeCamera = true
  } else camera.update(match, dt, actors.umpireFocus())
  post.focus = closeCamera ? camera.focusDistance() : null
  post.idle = g.menuMode !== null
  actors.setCamera(camera.camera.position, (1.8 * window.innerHeight * window.devicePixelRatio) / (2 * Math.tan((camera.camera.fov * Math.PI) / 360)))
  // The bodies are posed now that this frame's camera is known: only those it may show.
  const tp = performance.now()
  actors.pose(camera.camera)
  const posingMs = performance.now() - tp
  stage.world.update(dt, shown, camera.camera)
  hud.update(match, controls.lastDevice, controls.padConnected)
  const t1 = performance.now()
  still.tick()
  if (!stage.holdPicture()) {
    // Not while the teams walk out either: that is what it prepares for.
    if (stage.everythingDue(performance.now())) stage.drawEverything()
    post.render()
    still.afterPicture()
    stage.afterPicture()
    if (startup.loaded && !check.started && !drawPending()) check.start()
  }
  shown.endRender()
  const t2 = performance.now()
  perf.report(now, frameMs, t1 - t0, t2 - t1, playersMs + posingMs)
  qualityTick()
  if (g.menuMode === null) quality.sample(now, frameMs, post.gpu.ms)
}

// The page opens on the start menu: begin straight in the aerial view. WebGPU starts in the
// background; the first frame waits until it can draw, and falls back to WebGL if it cannot.
camera.overview(0)
rendererReady.then(() => {
  // The first picture: compile everything in the background first (the menu is already there).
  stage.warmUp()
  requestAnimationFrame(frame)
}, fallBackToWebgl)

/** The menu's "Spelers" choice and, with two, each player's input. */
function showLocal(): void {
  hud.selectLocal(local.mode, local.sources, padCount())
}
