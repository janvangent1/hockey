import './style.css'
import * as THREE from 'three'
import { MatchCamera } from './camera/cameras'
import { Controls, muteEdges } from './input/controls'
import { TouchControls, attachPinchZoom, isTouchDevice } from './input/touch'
import { Haptics } from './input/haptics'
import { AutoFullscreen } from './input/fullscreen'
import type { Bindings } from './input/keymap'
import { Hud, keyLetter, type MenuTab } from './render/hud'
import { Actors } from './render/actors'
import { OWN_SHADOW } from './render/shadowproxy'
import { simplifying } from './render/simplify'
import { buildWorld, type World } from './render/world'
import { AutoQuality, LAMBERT_LEVEL, LITE_LEVEL, MAX_QUALITY_LEVEL, NO_SHADOW_LEVEL, PIXEL_SCALE, ultraCost, ultraPixelRatio } from './render/quality'
import { loadProps, setPropsLevel } from './render/props'
import { Post } from './render/post'
import { loadBodyTemplate, REALISTIC, type BodyTemplate } from './render/body'
import { Sound } from './render/audio'
import { Replay } from './render/replay'
import { Announcer } from './render/announcer'
import { fallBackToWebgl, GFX } from './render/gfx'
import { drawingGpuName, firstQualityLevel, gpuKind } from './render/gpu'
import { calibrate, describe, STEP_UP_COST } from './render/calibrate'
import { LoadProgress } from './game/loading'
import { setKeyLight, setPlayerLight } from './render/playerlight'
import { Match } from './sim/match'
import { INTRO } from './sim/ceremony'
import { DIFFICULTIES, DIFFICULTY_ORDER, VERSUS, type DifficultyId } from './sim/difficulty'
import { OPPONENTS, OPPONENT_ORDER, type OpponentId, type OpponentTeam } from './sim/teams'
import { MODE, setGameMode, type GameMode } from './sim/pitch'
import { category, setCategory, type CategoryId } from './sim/category'
import { setWeather, WEATHER, wetPitch, type WeatherId } from './sim/weather'
import type { Tactic } from './sim/tactics'
import { HOME_NAME, HOME_SHORT } from './sim/player'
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
import { FullTime } from './ui/fulltime'
import { PeriodView } from './ui/period-view'
import { ZoneIntro } from './ui/zone-intro'
import { PositionZoneView } from './render/zone'
import { POSITION_NAME, PositionCoach } from './sim/position-coach'
import { KeysView } from './ui/keys-view'
import { AlbumView, StickerToast } from './ui/album-view'
import { fixSources, LocalPlay } from './game/local-play'
import { Album, MatchWatch, stickersForGoals, type MatchFacts } from './game/album'
import { Tips } from './game/tips'
import { playerReport, type PlayerReport } from './sim/stats'
import { Learn } from './game/learn'
import { teamShape } from './sim/player'
import { parkedRoles } from './sim/squad'
import { LineupCard } from './ui/lineup'
import { GLOW, loadGlowFlag } from './render/glow'

/*
 * The game's start: the renderer, the scene, the match and the menu, and the frame loop. The modes
 * live in src/game: online play (online.ts), tennis and padel (racket-mode.ts), the trainings
 * (training.ts) and the tournament (cup.ts).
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
  onSelect: (id) => select(id),
  onOpponent: (id) => selectOpponent(id),
  onMode: (mode) => {
    selectMode(mode)
    // Choosing Fluo shows the news with the poster of the real tournament.
    if (mode === 'glow' && GLOW.chosen) hud.showGlowNews()
  },
  onCategory: (id) => selectCategory(id),
  onTraining: () => startTraining(),
  onPause: () => {
    if (g.menuMode === null) openPause()
  },
  // Paused: "Opnieuw beginnen" (the same thing again). Start menu: "Start wedstrijd" is a match,
  // also after a training or "Leer spelen".
  onStart: () => (g.menuMode === 'pause' ? restartFromMenu() : startFromMenu()),
  onResume: () => resume(),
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
  onRacketResume: () => resume(),
  onRacketQuit: () => (online.playing ? online.leave() : racket.quit()),
  onTactic: (t) => selectTactic(t),
  onWeather: (id) => selectWeather(id),
  onShootout: (on) => {
    settings.shootout = on
    settings.save()
    if (!cup.playing && !online.playing) match.shootoutOnDraw = on
  },
  onTournamentTab: () => cup.render(),
  onTrainingTab: () => training.render(),
  onKeys: () => keysView.show(settings.bindings),
  onAlbum: () => albumView.show(),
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
  onMainMenu: () => showStart(learn.active ? 'match' : match.training ? 'training' : cup.playing ? 'tournament' : 'match'),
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
/*
 * A still of the last picture, over the 3D view and under the vignette and the menu: up while the
 * start check switches levels behind it (resolution, shadows, a rebuilt stadium: the picture jumped
 * at each switch) and while the realistic scenery replaces the simpler one, then faded out once the
 * new picture is on screen (style.css). Copied from the canvas straight after a picture was drawn,
 * in the same task: later the browser may have handed that picture on and cleared it. Its memory
 * (the canvas's own size, e.g. 31 MB at ultra at 3440x1440) is given back once it has faded.
 */
const still = document.createElement('canvas')
still.className = 'still'
canvas.insertAdjacentElement('afterend', still)
let stillUp = false
let stillFree = 0
/** A picture has been drawn (before that the view is empty: nothing to keep). */
let drawnOnce = false
/** Put up a still of the picture just drawn; false when none could be taken. */
function showStill(): boolean {
  if (!drawnOnce) return false
  try {
    window.clearTimeout(stillFree)
    if (still.width !== canvas.width || still.height !== canvas.height) {
      still.width = canvas.width
      still.height = canvas.height
    }
    const ctx = still.getContext('2d')
    if (!ctx) return false
    ctx.drawImage(canvas, 0, 0)
  } catch (err) {
    console.warn('No still of the picture; the view shows what is drawn meanwhile.', err)
    return false
  }
  still.classList.add('on')
  stillUp = true
  return true
}
function hideStill(): void {
  if (!stillUp) return
  stillUp = false
  still.classList.remove('on')
  stillFree = window.setTimeout(() => {
    still.width = 0
    still.height = 0
  }, 800)
}
/** Waiting to run straight after the next picture, with a still of it up (see stillThen). */
const stillWaiting: Array<() => void> = []
let stillWaitUntil = 0
/** The still put up for the scenery's rebuild goes once the new stadium has been drawn. */
let uncoverWhenDrawn = false
/**
 * Run `then` straight after the next picture with a still of it up; at once when nothing is on
 * screen yet, and without a still if no picture comes within half a second (programs prepared).
 */
function stillThen(then: () => void): void {
  if (!drawnOnce) return then()
  stillWaiting.push(then)
  stillWaitUntil = performance.now() + 500
}
/** Each picture, straight after it was drawn. */
function afterPicture(): void {
  if (!drawnOnce) {
    // The first picture fades in over the one the page opened with (style.css), not all at once.
    drawnOnce = true
    canvas.classList.add('shown')
    // The picture the page opened with (index.html) goes once the view covers it.
    window.setTimeout(() => app.style.removeProperty('background'), 1000)
  }
  if (stillWaiting.length) {
    showStill()
    for (const then of stillWaiting.splice(0)) then()
  } else if (uncoverWhenDrawn && !holdPicture()) {
    uncoverWhenDrawn = false
    hideStill()
  }
}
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
let world: World = buildWorld(scene, OPPONENTS[settings.opponent])
// The players' rim light and skin follow the stadium's key light (render/playerlight.ts).
setKeyLight(scene)
/*
 * The stadium's shadows on the turf, drawn once per stadium (render/groundshade.ts). Only after
 * the new stadium has been on screen once: the first picture of it uploads all of its geometry,
 * which, if the shadow picture did it, froze a built-in chip for over a second.
 */
let shadeDue = true
let shading = 0
/** Settles when the stadium's shadows being drawn now are done (or given up). */
let shadeDone: Promise<unknown> = Promise.resolve()
function shadeGround(): void {
  const w = world
  shadeDue = false
  shading++
  shadeDone = rendererReady
    .then(() => (w === world ? w.shadeGround(renderer) : false))
    .then(() => {
      if (sceneryIn && w === world) loading.part('scenery', 'shadows', 1)
    })
    .catch((err) => console.warn('No stadium shadows on the pitch.', err))
    .finally(() => shading--)
}
/** Build the stadium (or hall) again, e.g. for another opponent's colours, the other field or the weather. */
function rebuildWorld(opponent: OpponentTeam): void {
  const old = world
  old.dispose()
  world = buildWorld(scene, opponent)
  setKeyLight(scene)
  shadeDue = true
  world.setDetail(quality.level)
  warmUp()
  // Programs still being prepared for the old stadium upload its textures as they go, after it
  // was taken down: those stayed on the card until the next rebuild (a second copy of the pitch's
  // 4096 texture, 50 MB, when the realistic scenery arrived during the first one; the preparation
  // for the new stadium also brought back the old sun's shadow map, 32 MB). Once the preparations
  // running now are done (the new stadium's too), it is taken down once more, which frees
  // whatever they put back.
  void Promise.allSettled([...compiling]).then(() => old.dispose())
}

/*
 * New materials (another stadium, the player models, a tennis court) need their graphics programs
 * compiled before they can be drawn. Drawing straight away makes the browser wait for that, which
 * froze the page for a few seconds (e.g. switching between field and hall). Instead the programs
 * are compiled in the background (compileAsync) while the last picture stays on screen; the menu
 * keeps working meanwhile. At most a few seconds, in case the browser never says it is done.
 */
let warming = 0
let warmUntil = 0
/** The program preparations still running (see rebuildWorld). */
const compiling = new Set<Promise<unknown>>()
function warmUp(): void {
  // A second later: new bodies come in a few per frame (actors.ts), and the drone camera of the
  // menu then shows each player as the model it will have.
  drawAllAt = performance.now() + (loadingDone ? 1000 : 200)
  restStarted = false
  const r = renderer as unknown as { compileAsync?: Compile }
  if (!r.compileAsync) return
  warming++
  warmUntil = performance.now() + 6000
  // (Through the renderer's own output target, which render/post.ts frees again once no
  // preparation is running: canFreeOutput below.)
  // Not while the old stadium's shadows are still being drawn: those prepare programs for a picture
  // of their own, and what they freed when the stadium changed (the hall chosen within a second or
  // two of loading, on a slow or busy computer) was still in use here: some thirty programs
  // failed, and the old stadium stayed on the screen.
  // While loading (WebGPU), everything at once, once the bodies are in: nothing is drawn meanwhile,
  // and the picture with everything (drawEverything) can follow straight away.
  const all = GFX.webgpu && !loadingDone && sceneryIn && REALISTIC
  if (all) restStarted = true
  const round = all ? ++restRound : 0
  if (all) {
    restDone = false
    restUntil = performance.now() + 12000
    warmUntil = performance.now() + 12000
    // The shadows on the pitch first, while the bodies come in (never beside a preparation: the
    // picture stayed black).
    if (shadeDue && compiling.size === 0) shadeGround()
  }
  const prepare = async () => {
    if (!all) return r.compileAsync!(scene, camera.camera, null, counter())
    const until = performance.now() + 2000
    // (A few frames in a row: the bodies follow the models, the low-poly ones the level.)
    for (let calm = 0; calm < 4 && performance.now() < until && round === restRound; calm = actors.busy ? 0 : calm + 1) await new Promise((done) => requestAnimationFrame(done))
    // Another preparation was asked for meanwhile (the low-poly models): it does all of this.
    if (round !== restRound) return
    const undo = revealAll(false)
    try {
      return r.compileAsync!(scene, camera.camera, null, counter())
    } finally {
      undo()
    }
  }
  const job = shading > 0 ? shadeDone.then(prepare) : prepare()
  compiling.add(job)
  job
    .catch(() => {})
    .finally(() => {
      if (all && round === restRound) restDone = true
      warming = Math.max(0, warming - 1)
      compiling.delete(job)
    })
}
/** three's compileAsync; WebGPU's also says how many programs it has made of how many (WebGL's doesn't). */
type Compile = (s: THREE.Object3D, c: THREE.Camera, target?: null, progress?: (e: ProgressEvent) => void) => Promise<unknown>
/** Programs made and to make by each preparation while loading, for the loading line: [made, of]. */
const preparations: Array<[number, number]> = []
/** The preparations from here on count (the ones for the realistic scenery and after). */
let countFrom = 0
/** A preparation's counter (none once loading is over). */
function counter(): ((e: ProgressEvent) => void) | undefined {
  if (loadingDone) return undefined
  const count: [number, number] = [0, 0]
  preparations.push(count)
  return (e) => {
    count[0] = e.loaded
    count[1] = e.total
  }
}
/** The share of the programs counted so far that have been made. */
function preparedFraction(): number {
  let made = 0
  let of = 0
  for (let i = countFrom; i < preparations.length; i++) {
    made += preparations[i][0]
    of += preparations[i][1]
  }
  return of > 0 ? made / of : 0
}
/** Still compiling: skip drawing this frame (the last picture stays). */
const holdPicture = (): boolean => performance.now() < waitScenery || (warming > 0 && performance.now() < warmUntil)
/**
 * Until then (ms) nothing is drawn or prepared: the realistic scenery is on its way, and the simpler
 * stadium it replaces took a third of all programs (WebGPU). The page shows the picture it opened with
 * (index.html). 0: not waiting (any more).
 */
let waitScenery = 0

/*
 * compileAsync only prepares what the camera sees right now, for the screen: not what is hidden
 * (the players' close-up parts, the tunnel, the celebration), not what lies behind the camera, not
 * the shadow pass, and under WebGPU not for the effect chain's own picture either. All of that was
 * still prepared on first sight, mostly as the teams walk out: a freeze of up to a second at the
 * start of every first match (seconds on a built-in graphics chip). So once things are loaded, at
 * a moment play is stopped (the menu, a stoppage), one picture is drawn with everything visible
 * and nothing culled, and straight after it the real picture, in the same frame: the screen only
 * ever shows the real one. That one frame is slow, behind the menu, instead of the match start.
 */
let drawAllAt = Infinity
/** Show everything, cull nothing (and let every body cast its own shadow): returns the undo. */
function revealAll(casters: boolean): () => void {
  const shown: THREE.Object3D[] = []
  const culled: THREE.Object3D[] = []
  const casting: THREE.Object3D[] = []
  scene.traverse((o) => {
    // (Not a lamp that is off, world.ts: with one lamp more, every program is another one.)
    if (!o.visible && !(o as THREE.Light).isLight) {
      shown.push(o)
      o.visible = true
    }
    if (o.frustumCulled) {
      culled.push(o)
      o.frustumCulled = false
    }
    // Far players cast their shadow through a stand-in (shadowproxy.ts); close up the pieces of
    // their own bodies do: prepare that shadow pass too (not the brows and lashes, which never do).
    if (casters && o.userData[OWN_SHADOW] && !o.castShadow) {
      casting.push(o)
      o.castShadow = true
    }
  })
  return () => {
    for (const o of shown) o.visible = false
    for (const o of culled) o.frustumCulled = true
    for (const o of casting) o.castShadow = false
  }
}
/*
 * Before that one picture, the programs of everything it draws are prepared in the background
 * (compileAsync with everything shown), while the game goes on drawing: otherwise the picture made
 * some 20 of them on the spot (1.6 s of standstill at 3440x1440, then over a second more while
 * the card built them). The picture then only adds the shadow pass, whose programs the players
 * share (render/gfx.ts). It waits for that preparation, at most a few seconds.
 */
let restRound = 0
let restStarted = false
let restDone = false
let restUntil = 0
function prepareRest(): void {
  restStarted = true
  restDone = true
  const r = renderer as unknown as { compileAsync?: Compile }
  if (!r.compileAsync) return
  restDone = false
  restUntil = performance.now() + 8000
  const round = ++restRound
  const undo = revealAll(false)
  let job: Promise<unknown>
  try {
    // (What to draw is taken at once; only the programs are made later.)
    job = r.compileAsync(scene, camera.camera, null, counter())
  } finally {
    undo()
  }
  compiling.add(job)
  job
    .catch(() => {})
    .finally(() => {
      compiling.delete(job)
      if (round === restRound) restDone = true
    })
}
/** Time for the picture with everything (prepared first, see `prepareRest`)? */
function everythingDue(now: number): boolean {
  if (now < drawAllAt || (!loadingDone && actors.busy) || inPlay() || match.introAt >= 0) return false
  if (!restStarted) prepareRest()
  return restDone || now >= restUntil
}
function drawEverything(): void {
  drawAllAt = Infinity
  restStarted = false
  const undo = revealAll(true)
  try {
    post.render()
  } catch (err) {
    console.warn('Preparing everything for drawing failed; it is prepared on first sight instead.', err)
  } finally {
    undo()
    if (sceneryIn) loading.part('scenery', 'everything', 1)
  }
}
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
refreshMyPlayer()
hud.selectShootout(settings.shootout)
hud.selectRacketLength(settings.racketGames)
hud.selectRacketAuto(settings.racketAuto)
const actors = new Actors(scene, match)
// The low-poly players load when a lower level first needs them: prepare their programs too.
actors.onModelLoaded = () => warmUp()
// The stadium's shadows on the players (playerlight.ts SUNLIT).
actors.sunAt = (x, y, z) => world.sunAt(x, y, z)
/** "Mijn speler" on a fixed position: the darker turf where the position belongs. */
const zoneView = new PositionZoneView(scene)
const camera = new MatchCamera()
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
/** The player model, once loaded (tennis and padel use the same figures). */
let bodyTemplate: BodyTemplate | null = null
/** The player model and the realistic scenery have loaded (or failed): the start check may begin. */
let loaded = false
/*
 * The loading line under the teams, in three steps: the players, then the scenery (the realistic
 * stadium, its programs, its shadows on the pitch), then the check of what the graphics card can
 * draw (startCheck). The start buttons wait for all of it, so the switches and pauses of loading
 * happen while the player can see what is going on, not in the menu that looks ready. One
 * percentage over all three (game/loading.ts): what can be counted is (the files, the programs
 * prepared on WebGPU), and between counts each step creeps on with its time against the time it
 * took on the last visit, so the line never stands still (the scenery step used to stand at 60%
 * for 6-8 s).
 */
const LOAD_TIMES_KEY = 'fieldhockey.loadTimes'
const loading = new LoadProgress(
  [
    { id: 'players', text: 'Spelers laden…', expectMs: 2500, parts: { files: 0.85 } },
    // The scenery's files; the programs of the stadium and the players; the picture with everything
    // shown (drawEverything); the stadium's shadows on the pitch.
    { id: 'scenery', text: 'Omgeving laden…', expectMs: 7000, parts: { files: 0.15, programs: 0.35, everything: 0.15, shadows: 0.15 } },
    { id: 'check', text: 'Beeldkwaliteit bepalen…', expectMs: 1200, parts: { levels: 0.5 } },
  ],
  readLoadTimes(),
)
function readLoadTimes(): Record<string, number> | null {
  try {
    return JSON.parse(localStorage.getItem(LOAD_TIMES_KEY) ?? 'null')
  } catch {
    return null
  }
}
let loadingDone = false
/** The realistic scenery's files are in: what is prepared and drawn from now on is its own. */
let sceneryIn = !REALISTIC
let shownPercent = -1
let shownText = ''
let shownAt = -Infinity
/**
 * Each frame while loading (its own loop: the game's frame skips drawing while programs are
 * prepared): the line moves on at most four times a second, or when the step changes. Each change
 * has the browser compose the page again, which takes a little from the preparations beside it.
 */
function tickLoading(): void {
  if (loadingDone) return
  requestAnimationFrame(tickLoading)
  const now = performance.now()
  if (sceneryIn) loading.part('scenery', 'programs', preparedFraction())
  const { fraction, text } = loading.at(now)
  const percent = Math.floor(fraction * 100)
  if (text === shownText && (percent === shownPercent || now - shownAt < 250)) return
  shownPercent = percent
  shownText = text
  shownAt = now
  hud.setLoading(fraction, `${text} ${percent}%`)
}
loading.begin('players', performance.now())
tickLoading()
/** The players are in: the scenery step. Should anything after this hang, the buttons free up anyway. */
function sceneryNext(): void {
  loading.begin('scenery', performance.now())
  window.setTimeout(finishLoading, 30_000)
}
function finishLoading(): void {
  if (loadingDone) return
  loadingDone = true
  loading.end('check', performance.now())
  try {
    localStorage.setItem(LOAD_TIMES_KEY, JSON.stringify(loading.remember(readLoadTimes())))
  } catch {
    // (Private browsing without storage: the defaults next time.)
  }
  hud.setLoading(null)
  hideStill()
}
// The rigged player model loads in the background; until then the simple players are shown.
// Add ?simpel to the address to keep the simple players (for slow computers or comparing).
if (!new URLSearchParams(location.search).has('simpel')) {
  // The scenery at the same time as the players (render/props.ts), not after them.
  const scenery = REALISTIC ? loadProps((f) => loading.part('scenery', 'files', f)) : null
  scenery?.catch(() => {})
  if (scenery && GFX.webgpu) waitScenery = performance.now() + 15_000
  loadBodyTemplate((f) => loading.part('players', 'files', f))
    .then((t) => {
      bodyTemplate = t
      actors.useBodies(t, match)
      if (!waitScenery) warmUp()
      sceneryNext()
      loadFemale()
      loadYoung()
      // Then the realistic crowd and scenery (render/props.ts): the stadium is built again with them.
      if (scenery) {
        scenery
          .then(() => {
            waitScenery = 0
            sceneryIn = true
            countFrom = preparations.length
            // The simpler stadium on screen (WebGL draws it while WebGPU still prepares) gives way
            // to the realistic one behind a still of the last picture, which fades once that is drawn.
            stillThen(() => {
              rebuildWorld(match.opponent)
              uncoverWhenDrawn = true
            })
          })
          .catch((err) => {
            console.error('Realistic scenery could not be loaded, keeping the simple one.', err)
            if (waitScenery) {
              waitScenery = 0
              warmUp()
            }
          })
          .finally(() => (loaded = true))
      } else loaded = true
    })
    .catch((err) => {
      console.error('Player model could not be loaded, keeping simple players.', err)
      actors.simple = true
      waitScenery = 0
      warmUp()
      sceneryNext()
      loaded = true
    })
} else {
  actors.simple = true
  sceneryNext()
  loaded = true
}
/** The female model: loaded once a girls' or women's category is played (after the male one). */
let femaleLoad: Promise<void> | null = null
function loadFemale(): void {
  if (femaleLoad || !bodyTemplate || !category().girls) return
  femaleLoad = loadBodyTemplate(undefined, 'female')
    .then((t) => {
      actors.useFemale(t, match)
      warmUp()
    })
    .catch((err) => console.error('Female player model could not be loaded, keeping simple players.', err))
}
/**
 * The children's model for the boys or the girls: loaded once a youth category (U10, U12) is played,
 * after the men's (which the umpires keep). Without it (an older build) the adults play.
 */
const youngLoad: Partial<Record<'male' | 'female', Promise<void>>> = {}
function loadYoung(): void {
  const c = category()
  const kind = c.girls ? 'female' : 'male'
  if (youngLoad[kind] || !bodyTemplate || c.age === 'senior') return
  youngLoad[kind] = loadBodyTemplate(undefined, kind, 'child')
    .then((t) => {
      actors.useYoung(t, match)
      warmUp()
    })
    .catch((err) => console.warn('Children\'s player model could not be loaded, the adults play.', err))
}
const post = new Post(renderer, scene, camera.camera, rendererReady)
// A preparation in progress still draws into the renderer's output target.
post.canFreeOutput = () => compiling.size === 0
const controls = new Controls()
controls.bindings = settings.bindings
hud.bindings = settings.bindings
// Tablets: on-screen joystick and buttons.
const touch = new TouchControls(app)
controls.attachTouch(touch)
attachPinchZoom(canvas, (amount) => controls.addZoom(amount))
const haptics = new Haptics()
const fullscreen = new AutoFullscreen()

/** Ignore pass/shoot until the buttons used to leave the menu are let go. */
let swallow = false

/* The sticker album: stickers come in at full time, after a training, a tennis or padel win, ... */
const album = new Album()
const albumWatch = new MatchWatch()
const albumView = new AlbumView(hud.slot('album'), app.querySelector('#menu .menuA') as HTMLElement, album, app.querySelector('[data-albumbtn]') as HTMLElement)
const stickerToast = new StickerToast(hud.slot('stickers'))
/** One tip at the right moment, until the player knows it (tips.ts). */
const tips = new Tips()
/** "Leer spelen": the gates, passing, then a match on easy, with all the tips (learn.ts). */
const learn = new Learn({
  begin: (drill) => {
    if (drill) {
      settings.drill = drill
      startTraining()
    } else startMatch()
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
  world: () => world,
  bodyTemplate: () => bodyTemplate,
  rebuildWorld,
  closeMenu,
  openPause,
  resume,
  showStart,
  menuInput,
  swallowButtons,
  swallowNow: () => {
    swallow = true
  },
  warmUp: () => warmUp(),
  earn: (ids) => earn(ids),
}

const racket = new RacketMode(g)
const online = new Online(g, racket, {
  useSettings,
  restore: restoreOwnSettings,
  lookedAway: () => openPause(),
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
const training = new Training(g, () => startTraining())
const cup = new Cup(g, {
  play: (s, opponent, final) => {
    // The tournament's own field, age and level (they show in the menu as well).
    // In the hall the tournament is played in fluo when that is the choice.
    selectMode(s.mode === 'indoor' && settings.glow ? 'glow' : s.mode)
    selectCategory(s.category)
    select(s.difficulty)
    selectOpponent(opponent)
    startMatch(true, final)
  },
})
const fullTime = new FullTime(hud.slot('fulltime'), {
  onAgain: () => (online.role === 'host' ? match.startMatch() : restartFromMenu()),
  onNext: () => showStart('tournament'),
  onMenu: () => (online.playing ? openPause() : showStart(cup.playing || fullTimeExtra ? 'tournament' : undefined)),
})
/** "Mijn speler" on a fixed position: a mark and a tip for the positional play after each period. */
const coach = new PositionCoach()
const periodView = new PeriodView(hud.slot('period'), () => closePeriod())
/** Before the match on a fixed position: where the position plays, with and without the ball. */
const zoneIntro = new ZoneIntro(hud.slot('zoneintro'), () => closePeriod())
/** A panel over the match that makes it wait (the zone explanation, or the review after a period). */
const panelOpen = (): boolean => periodView.visible || zoneIntro.visible
function closePeriod(): void {
  periodView.hide()
  zoneIntro.hide()
  // The press that closed the panel must not also pass or shoot.
  swallow = true
}
const keysView = new KeysView(hud.slot('keys'), app.querySelector('#menu .menuA') as HTMLElement, keyLetter, (b: Bindings) => {
  settings.bindings = b
  controls.bindings = b
  hud.bindings = b
  settings.save()
})

/* ------------------------------------------------------------------ replays */

const replay = new Replay()
const lineup = new LineupCard(app)
const replayBox = document.createElement('div')
replayBox.className = 'replay'
replayBox.innerHTML = '<div class="replay-bar top"></div><div class="replay-bar bottom"></div><div class="replay-tag">HERHALING</div><div class="replay-skip"></div>'
app.appendChild(replayBox)
let replayJustStarted = false
/** When the last replay ended: the key that skipped it must not also open the menu. */
let replayEndedAt = -Infinity

function startReplay(): void {
  if (!replay.start(match)) return
  replayJustStarted = true
  const skip = replayBox.querySelector('.replay-skip') as HTMLElement
  skip.textContent = controls.lastDevice === 'touch' ? 'Tik om over te slaan' : controls.lastDevice === 'gamepad' ? 'Druk op A om over te slaan' : 'Druk op een toets om over te slaan'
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
  swallow = true
}

// Skip the replay: any key, a click or a tap on the field.
window.addEventListener('keydown', () => stopReplay())
canvas.addEventListener('pointerdown', () => stopReplay())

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
  Object.assign(window, { rebuild: () => rebuildWorld(match.opponent), playerLight: setPlayerLight })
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

/* ------------------------------------------------------------------ menu choices */

function select(id: DifficultyId): void {
  if (online.playing) return
  settings.difficulty = id
  settings.save()
  hud.select(id)
  // Changing difficulty from the pause menu takes effect straight away.
  match.difficulty = DIFFICULTIES[id]
  if (hud.tab === 'tournament') cup.render()
}

function selectOpponent(id: OpponentId): void {
  if (online.playing) return
  if (id === settings.opponent && match.opponent.id === id) return
  settings.opponent = id
  settings.save()
  hud.selectOpponent(id)
  match.setOpponent(OPPONENTS[id])
  // Boards and crowd show the opponent's colours.
  rebuildWorld(OPPONENTS[id])
}

/** Field, hall, or the hall in fluo ("glow": only while the admin has that edition on). */
function selectMode(choice: GameMode | 'glow'): void {
  if (online.playing) return
  const glow = choice === 'glow' && GLOW.available
  const mode: GameMode = choice === 'glow' ? 'indoor' : choice
  hud.selectMode(mode, glow)
  if (mode === settings.mode && MODE.indoor === (mode === 'indoor') && GLOW.chosen === glow) return
  settings.mode = mode
  settings.glow = glow
  settings.save()
  GLOW.chosen = glow
  setGameMode(mode)
  // The hall dark or lit; the players are dressed again by themselves (actors.ts).
  rebuildWorld(OPPONENTS[settings.opponent])
  match.startMatch()
  refreshSheets()
}

/**
 * The glow-in-the-dark edition: on when the admin switched it on (asked once at start). Then
 * "Fluo" shows in the menu next to field and hall; the game still opens on the field.
 */
void loadGlowFlag().then((on) => {
  if (!on) return
  GLOW.available = true
  hud.setGlowAvailable(true)
})

/** Another age category: its rules and its squad; a new match starts with the new line-up. */
function selectCategory(id: CategoryId): void {
  if (online.playing) return
  hud.selectCategory(id)
  if (id === settings.category) return
  settings.category = id
  settings.save()
  setCategory(id)
  match.startMatch()
  actors.fit(match)
  loadFemale()
  loadYoung()
  warmUp()
  // Formations are named after the team size (3-3-1 or 4-3-3).
  hud.selectTactic(settings.tactic)
  refreshSheets()
  // The substitutes on the bench are of the category (girls or boys, children or adults).
  rebuildWorld(match.opponent)
}

function selectTactic(t: Tactic): void {
  settings.tactic = t
  settings.save()
  match.setTactic(0, t)
}

/** Rain or dry, day or evening: the ground is built again in that light. */
function selectWeather(id: WeatherId): void {
  if (online.playing) return
  settings.weather = id
  settings.save()
  hud.selectWeather(id)
  if (WEATHER.id === id) return
  setWeather(id)
  if (!MODE.indoor) rebuildWorld(match.opponent)
}

/** The training and tournament sheets show the field and age: draw them again after a change. */
function refreshSheets(): void {
  if (hud.tab === 'training') training.render()
  if (hud.tab === 'tournament') cup.render()
  refreshMyPlayer()
}

/** "Mijn speler": the choices for this age (its squad) and game form (the positions on the field). */
function refreshMyPlayer(): void {
  const out = parkedRoles()
  const roles = teamShape().filter((s) => !out.includes(s.role))
  hud.selectMyRole(roles, settings.myRole)
}

function cycleOpponent(): void {
  selectOpponent(OPPONENT_ORDER[(OPPONENT_ORDER.indexOf(settings.opponent) + 1) % OPPONENT_ORDER.length])
}

function cycle(dir: number): void {
  const i = DIFFICULTY_ORDER.indexOf(settings.difficulty)
  select(DIFFICULTY_ORDER[(i + dir + DIFFICULTY_ORDER.length) % DIFFICULTY_ORDER.length])
}

/**
 * Online: field, age category, opponent, difficulty and weather of the room (the world is rebuilt
 * when they differ). `difficulty` null: the computer players of both teams at 'normal' (people
 * against each other).
 */
function useSettings(game: GameMode, difficulty: DifficultyId | null, opponent: OpponentId, cat: CategoryId, weather: WeatherId): void {
  // Online everyone plays the whole team.
  match.myRole = null
  const rebuild = MODE.indoor !== (game === 'indoor') || match.opponent.id !== opponent || WEATHER.id !== weather || category().id !== cat
  setGameMode(game)
  hud.selectMode(game, GLOW.chosen && GLOW.available)
  setCategory(cat)
  hud.selectCategory(cat)
  loadFemale()
  loadYoung()
  setWeather(weather)
  hud.selectWeather(weather)
  match.difficulty = difficulty ? DIFFICULTIES[difficulty] : VERSUS
  if (difficulty) hud.select(difficulty)
  match.setOpponent(OPPONENTS[opponent])
  hud.selectOpponent(opponent)
  hud.selectTactic(settings.tactic)
  if (rebuild) rebuildWorld(OPPONENTS[opponent])
}

/** After online play: the player's own choices again, and a fresh match behind the menu. */
function restoreOwnSettings(): void {
  match.homeName = HOME_NAME
  hud.setHomeName(HOME_SHORT)
  useSettings(settings.mode, settings.difficulty, settings.opponent, settings.category, settings.weather)
  rebuildWorld(OPPONENTS[settings.opponent])
  match.shootoutOnDraw = settings.shootout
  match.restartOnPress = true
  match.startMatch()
  // New line-ups, and a different number of players when the age category changed.
  actors.fit(match)
}

/* ------------------------------------------------------------------ starting and the menu */

function closeMenu(): void {
  g.menuMode = null
  hud.hideMenu()
  swallow = true
}

/** `tournament`: one of the tournament's matches (a level final goes to a shoot-out). */
function startMatch(tournament = false, final = false): void {
  if (online.playing) return
  leaveLesson()
  racket.end()
  cup.playing = tournament
  fullTimeExtra = ''
  fullTimeStickers = []
  matchStickers = []
  albumWatch.reset()
  coach.reset()
  periodView.hide()
  zoneIntro.hide()
  // Two players on this computer: player 2 joins Gantoise or plays the opponent (not in the
  // tournament or the lesson). Then nobody has a fixed position, the camera stays on the side, and
  // against each other the computer players on both sides play at the same level.
  local.setup(match, hud.tab === 'multi' && !tournament && !learn.active)
  const two = local.playing(match)
  match.myRole = learn.active || two ? null : settings.myRole
  match.difficulty = two && local.versus ? VERSUS : DIFFICULTIES[settings.difficulty]
  hud.levelText = two && local.versus ? 'TEGEN ELKAAR' : null
  if (two) match.cameraMode = 'side'
  match.shootoutOnDraw = tournament ? final : settings.shootout
  match.restartOnPress = !tournament
  // The teams walk out first; a press skips it.
  match.startMatch(true)
  replay.reset()
  fullTime.hide()
  closeMenu()
  // A fixed position: first where it plays (the match and the walk-out wait).
  if (match.locked && !zoneIntro.off) zoneIntro.show(match, controls.lastDevice)
  fullscreen.again()
  reportEvent({ type: 'match_start', mode: settings.mode, category: settings.category, difficulty: settings.difficulty, opponent: settings.opponent })
}

function startTraining(): void {
  if (online.playing) return
  leaveLesson()
  local.setup(match, false)
  hud.levelText = null
  match.myRole = null
  periodView.hide()
  zoneIntro.hide()
  racket.end()
  cup.playing = false
  match.difficulty = DIFFICULTIES[settings.difficulty]
  if (settings.drill === 'gates') {
    match.startTraining()
    match.bestLap = training.best('gates')
  } else match.startDrill(settings.drill)
  replay.reset()
  fullTime.hide()
  closeMenu()
  fullscreen.again()
  reportEvent({ type: 'training_start', mode: settings.mode, category: settings.category, difficulty: settings.difficulty, drill: settings.drill })
}

/** "Opnieuw beginnen" in the pause menu (and R): the same thing again. */
function restartFromMenu(): void {
  // "Leer spelen" is never required: only "Opnieuw beginnen" in the pause menu repeats its step;
  // "Start wedstrijd" always starts a match.
  if (learn.active && g.menuMode === 'pause') learn.again(match)
  else if (racket.current) racket.start(racket.current.sport)
  else if (match.training) startTraining()
  else if (cup.playing) cup.play()
  else startMatch()
}

function resume(): void {
  if (g.menuMode === 'pause') {
    closeMenu()
    fullscreen.again()
  }
}

function openPause(): void {
  g.menuMode = 'pause'
  announcer.stop()
  fullTime.hide()
  keysView.close()
  albumView.close()
  // Tennis or padel: its own pause sheet (carry on, start again, back to the menu), also when
  // the game pauses by itself because the window lost focus.
  if (racket.current) hud.showRacketPause(racket.current.sport, settings.difficulty, racket.current.online !== null)
  else hud.showMenu('pause', settings.difficulty)
}

/** The start menu, on a sheet (default: the one that was open). */
function showStart(tab?: MenuTab): void {
  // Back to the start menu: the lesson is over (it can be started again from the menu).
  leaveLesson()
  g.menuMode = 'start'
  fullTime.hide()
  periodView.hide()
  zoneIntro.hide()
  hud.showMenu('start', settings.difficulty)
  if (tab) hud.setTab(tab)
}

window.addEventListener('keydown', (event) => {
  // Multiplayer: Enter opens the chat line during the match.
  if (g.menuMode === null && online.playing && event.code === 'Enter' && !hud.chatting) {
    event.preventDefault()
    hud.openChat()
    return
  }
  // After a quarter with "Mijn speler": Enter plays on.
  if (g.menuMode === null && panelOpen() && (event.code === 'Enter' || event.code === 'NumpadEnter')) {
    event.preventDefault()
    closePeriod()
    return
  }
  // Full time (alone): Enter plays again, or goes on in the tournament.
  if (g.menuMode === null && fullTime.visible && !online.playing && (event.code === 'Enter' || event.code === 'NumpadEnter')) {
    event.preventDefault()
    if (cup.playing || fullTimeExtra) showStart('tournament')
    else restartFromMenu()
    return
  }
  if (g.menuMode === null || online.lobby.visible || keysView.open || albumView.open) return
  if (event.repeat) return
  if (online.playing) {
    // Only resuming: the match settings belong to the room.
    if (event.code === 'Enter' || event.code === 'Space') {
      event.preventDefault()
      // Space is also the pass key: this press only closes the menu.
      controls.swallow(event.code)
      resume()
    }
    return
  }
  if (event.code === 'ArrowLeft' || event.code === 'KeyA') cycle(-1)
  else if (event.code === 'ArrowRight' || event.code === 'KeyD') cycle(1)
  else if (event.code === 'Digit1' || event.code === 'Numpad1') select('easy')
  else if (event.code === 'Digit2' || event.code === 'Numpad2') select('normal')
  else if (event.code === 'Digit3' || event.code === 'Numpad3') select('hard')
  else if (event.code === 'KeyT') cycleOpponent()
  else if (event.code === 'Enter' || event.code === 'Space') {
    event.preventDefault()
    // Space is also the pass key: this press only starts or resumes.
    controls.swallow(event.code)
    if (g.menuMode === 'pause') resume()
    else if (!hud.loading) startFromMenu()
  } else if (event.code === 'KeyR' && g.menuMode === 'pause') restartFromMenu()
  // Escape is handled in the frame loop through the 'menu' action.
})

hud.showMenu('start', settings.difficulty)

let padStickLatch = 0
function menuInput(actions: InputActions): void {
  if (online.lobby.visible) return
  if (actions.menu) {
    if (keysView.open) keysView.close()
    else if (albumView.open) albumView.close()
    else resume()
    return
  }
  if (actions.device !== 'gamepad') return
  const x = actions.moveX
  if (Math.abs(x) > 0.6 && padStickLatch === 0) {
    padStickLatch = Math.sign(x)
    cycle(padStickLatch)
  } else if (Math.abs(x) < 0.3) padStickLatch = 0
  if (actions.pass) {
    if (g.menuMode === 'pause') resume()
    else startFromMenu()
  }
}

/** Enter or the controller's A in the menu: what the open sheet is for. */
function startFromMenu(): void {
  if (hud.tab === 'training') startTraining()
  else if (hud.tab === 'online') online.open()
  else if (hud.tab === 'tournament') cup.play()
  else if (hud.tab === 'tennis' || hud.tab === 'padel') racket.start(hud.tab)
  else startMatch()
}

function swallowButtons(actions: InputActions): InputActions {
  if (!swallow) return actions
  if (!actions.passHeld && !actions.shootHeld) swallow = false
  return {
    ...actions,
    pass: false,
    passHeld: false,
    passReleased: false,
    shoot: false,
    shootHeld: false,
    shootReleased: false,
  }
}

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
  rebuildWorld(match.opponent)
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
  qualityToast.textContent = 'De grafische kaart is gestopt met tekenen. Herlaad de pagina (F5).'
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
        if (qualityApplied) warmUp()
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
      world.setDetail(level)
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
  { storage: localStorage, search: location.search, now: performance.now(), firstLevel },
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

/*
 * The start check (render/calibrate.ts): once everything has loaded, the match view is drawn a few
 * times behind the start menu to see what this device can hold, and the match starts at that level.
 * Not with a level or frame rate fixed in the address (tests), nor with ?geenmeting.
 */
let checkStarted = false
/**
 * How much more ultra takes in the start check than level 0, for deciding whether to try it: about
 * the least it was measured at (1.06-1.29 on a Quadro T2000 at 1920x1080 and 3440x1440, WebGPU
 * and WebGL; 1.27 on an Intel HD 620 in Firefox at 1920x1080), so ultra is skipped only when it
 * clearly can't fit and is otherwise measured. Its extra pixels cost the card more, but three's own
 * work for each picture on the processor, also in the time measured, stays the same: the guess from
 * the pixels alone (ultraCost, 1.8-1.9) fits the card's own time (the automatic quality's measure).
 */
const ULTRA_CHECK_COST = 1.1
/** The start check is drawing: the frame loop waits meanwhile (a fraction of a second at a time). */
let measuring = false
/** Something waits to be prepared or built: not a moment to measure. */
const drawPending = () => holdPicture() || rebuildPending || drawAllAt !== Infinity || actors.busy || shadeDue || shading > 0 || simplifying()
/** The camera the match view is measured with (the player's own camera choice and zoom). */
const checkCamera = new MatchCamera()
const onStartMenu = () => g.menuMode === 'start' && online.role === null && !racket.active
/** How the start check draws and decides (render/calibrate.ts); `onMeasured` after each level. */
const checkHooks = (best: number, onMeasured: () => void): Parameters<typeof calibrate>[0] => ({
  start: Math.max(best, quality.level),
  best,
  worst: MAX_QUALITY_LEVEL,
  // Every level: it decides on what it measures now, with its own room to spare, not on a
  // level having been too slow in an earlier match (see quality.calibrated).
  allowed: () => true,
  stepUpCost: (level) => (level < 0 ? ULTRA_CHECK_COST : STEP_UP_COST[level] ?? 1.3),
  apply: (level) => quality.preview(level, performance.now()),
  settled: () => !drawPending(),
  measure: async () => {
    const ms = await measurePicture()
    // Usually one or two levels, at most five (calibrate.ts).
    onMeasured()
    return ms
  },
  cardBound: () => measuredScript < 0.5,
  active: () => onStartMenu() && !quality.manual,
  nextFrame: () => new Promise((resolve) => requestAnimationFrame(resolve)),
})
function startCheck(): void {
  checkStarted = true
  uncoverWhenDrawn = false
  if (quality.locked || quality.manual || new URLSearchParams(location.search).has('geenmeting') || !onStartMenu()) {
    finishLoading()
    return
  }
  const began = performance.now()
  let measured = 0
  loading.begin('check', began)
  // The levels it switches between (resolution, shadows, a rebuilt stadium) and its own pictures
  // stay out of sight: a still of the menu's last picture covers the view until the chosen level
  // is on screen (startCheck runs straight after a picture, so the canvas still holds it).
  showStill()
  void checkMessages()
    .catch(() => {})
    .then(() => {
      // Not ultra where the card's messages come late (Firefox): it fitted here, but in the match it
      // took the card 15.4 of the 16.7 ms (3424x1207, Quadro T2000), against 6.9 at level 0. The
      // automatic quality may still go up to it.
      const best = quality.bestLevel < 0 && post.gpu.supported && !lateMessages ? quality.bestLevel : 0
      return calibrate(checkHooks(best, () => loading.part('check', 'levels', ++measured / 2)))
    })
    .then((done) => {
      if (!done || quality.manual) return
      const note = `meting bij het laden (${describe(done.results)})`
      console.info(`Start check: level ${done.level}; ${describe(done.results)} per picture`)
      quality.calibrated(done.level, performance.now(), note)
      // For the tests (test site): what it measured and how long it took.
      if (TEST_SITE) Object.assign(window, { startCheck: { level: done.level, results: Object.fromEntries(done.results), seconds: (performance.now() - began) / 1000, loadedAt: began / 1000 } })
    })
    .catch((err) => console.warn('The start check failed; the quality adapts while playing instead.', err))
    // The buttons once the chosen level is on screen (its programs prepared, a stadium rebuilt).
    .finally(() => whenDrawn(finishLoading))
}
/** Run `then` once nothing waits to be prepared or built any more (at most 5 s from now). */
function whenDrawn(then: () => void): void {
  const until = performance.now() + 5000
  const wait = () => (drawPending() && performance.now() < until ? requestAnimationFrame(wait) : then())
  requestAnimationFrame(wait)
}

// Test site: measure the match view at given levels the way the start check does
// (await measureLevels([0, 1, 2]) -> { level: ms }).
if (TEST_SITE) {
  Object.assign(window, {
    measureLevels: async (levels: number[]) => {
      const out: Record<number, number> = {}
      for (const level of levels) {
        quality.preview(level, performance.now())
        let calm = 0
        const until = performance.now() + 10000
        while (calm < 10 && performance.now() < until) {
          await new Promise((r) => requestAnimationFrame(r))
          calm = drawPending() ? 0 : calm + 1
        }
        out[level] = await measurePicture()
      }
      return out
    },
  })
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
let lateMessages = false
interface QueueDevice {
  queue: { submit(work: unknown[]): void; onSubmittedWorkDone(): Promise<void> }
  createCommandEncoder(): { beginRenderPass(d: object): { end(): void }; finish(): unknown }
}
interface TinyContext {
  configure(c: object): void
  unconfigure(): void
  getCurrentTexture(): { createView(): unknown }
}
const gpuDevice = () => (renderer as unknown as { backend?: { device?: QueueDevice } }).backend?.device
/** The tiny canvas and where its pixel is read (made when first needed). */
let tiny: { canvas: HTMLCanvasElement; ctx: TinyContext; read: CanvasRenderingContext2D } | null = null
function readBack(device: QueueDevice): void {
  if (!tiny) {
    const size = (c: HTMLCanvasElement) => ((c.width = c.height = 4), c)
    const canvas = size(document.createElement('canvas'))
    const ctx = canvas.getContext('webgpu') as unknown as TinyContext | null
    const read = size(document.createElement('canvas')).getContext('2d', { willReadFrequently: true })
    if (!ctx || !read) throw new Error('no canvas to read back from')
    const { gpu } = navigator as unknown as { gpu: { getPreferredCanvasFormat(): string } }
    ctx.configure({ device, format: gpu.getPreferredCanvasFormat() })
    tiny = { canvas, ctx, read }
  }
  const encoder = device.createCommandEncoder()
  encoder.beginRenderPass({ colorAttachments: [{ view: tiny.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] }).end()
  device.queue.submit([encoder.finish()])
  tiny.read.drawImage(tiny.canvas, 0, 0)
  tiny.read.getImageData(0, 0, 1, 1)
}
const pixel = new Uint8Array(4)
function cardDone(): Promise<unknown> {
  if (GFX.webgpu) {
    const device = gpuDevice()
    if (!device) return Promise.resolve()
    if (!lateMessages) return device.queue.onSubmittedWorkDone()
    readBack(device)
    return Promise.resolve()
  }
  // WebGL: reading back one pixel waits for the pictures before it.
  const gl = renderer.getContext()
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
  return Promise.resolve()
}
/** A message within this time (ms) with nothing left to do came at once: Edge takes 0.1-0.5, Firefox 70-100. */
const PROMPT_MESSAGE_MS = 4
/**
 * Does this browser tell late that the card is done (see cardDone)? Asked up to four times, with the
 * game's own pictures waiting meanwhile: two prompt answers and it doesn't.
 */
async function checkMessages(): Promise<void> {
  const device = gpuDevice()
  if (!GFX.webgpu || !device || lateMessages) return
  const before = measuring
  measuring = true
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
    measuring = before
  }
  try {
    // (The first time also makes the canvas: not in the times measured.)
    readBack(device)
    lateMessages = true
  } catch (err) {
    console.warn('No pixel could be read back: the start check keeps the late messages.', err)
  }
}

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

/*
 * WebGPU: the picture chain's scene pass (three's PassNode) draws the scene once per frame of
 * three's own clock (its node frame, stepped once per screen refresh); a second picture in the same
 * frame only redid the last pass over the first one's scene. So of the start check's four pictures
 * in one go only the first (the match view) was drawn: the check measured about a quarter of the
 * real cost, and the screen showed the match view instead of the menu's, a jump behind the menu
 * each time it measured. The clock is stepped before each of its pictures, so each is drawn whole.
 */
function nextNodeFrame(): void {
  if (GFX.webgpu) (renderer as unknown as { _nodes?: { nodeFrame?: { update(): void } } })._nodes?.nodeFrame?.update()
}

/** The share of the last round measured (measurePicture) that was the game's own work on the processor. */
let measuredScript = 0
/**
 * The match view's time per picture at the current level (ms): a few rounds, each drawing the match
 * view three times and the menu's own picture once in one frame (so the screen keeps showing the
 * menu's view), then waiting for the card. The first round prepares what the view still needs and
 * doesn't count; the middle of the rest is the answer.
 */
async function measurePicture(): Promise<number> {
  const cam = camera.camera
  const times: number[] = []
  measuring = true
  try {
    await checkMessages()
    checkCamera.update(match, 0)
    for (let round = 0; round < 6; round++) {
      await within(cardDone())
      const ms = await within(new Promise<number>((resolve, reject) => {
        requestAnimationFrame(() => {
          const pos = cam.position.clone()
          const turn = cam.quaternion.clone()
          const { focus, idle } = post
          try {
            const t0 = performance.now()
            cam.position.copy(checkCamera.camera.position)
            cam.quaternion.copy(checkCamera.camera.quaternion)
            cam.updateMatrixWorld()
            world.update(0, match, cam)
            post.focus = null
            post.idle = false
            for (let k = 0; k < 3; k++) {
              nextNodeFrame()
              post.render()
            }
            cam.position.copy(pos)
            cam.quaternion.copy(turn)
            cam.updateMatrixWorld()
            world.update(0, match, cam)
            post.focus = focus
            post.idle = idle
            nextNodeFrame()
            post.render()
            const script = performance.now() - t0
            const done = () => {
              const all = performance.now() - t0
              measuredScript = script / all
              resolve(all / 4)
            }
            cardDone().then(done, reject)
          } catch (err) {
            cam.position.copy(pos)
            cam.quaternion.copy(turn)
            post.focus = focus
            post.idle = idle
            reject(err)
          }
        })
      }))
      if (round > 0) times.push(ms)
    }
  } finally {
    measuring = false
  }
  times.sort((a, b) => a - b)
  return times[times.length >> 1]
}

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
  if (tip.classList.contains('show') || localStorage.getItem(TIP_KEY) || !controls.touchpadBlocked()) return
  tip.innerHTML =
    '<span><b>Mikken met het touchpad werkt niet tijdens het lopen?</b> Windows zet het touchpad uit zolang je toetsen indrukt. ' +
    'Zet bij <b>Instellingen → Bluetooth en apparaten → Touchpad → Tikken</b> de touchpadgevoeligheid op <b>Meest gevoelig</b>, of gebruik een gewone muis.</span><button type="button">OK</button>'
  tip.classList.add('show')
  ;(tip.querySelector('button') as HTMLElement).onclick = () => {
    tip.classList.remove('show')
    localStorage.setItem(TIP_KEY, '1')
  }
  window.setTimeout(() => tip.classList.remove('show'), 20000)
}

/* ------------------------------------------------------------------ full time */

/** The tournament news shown at full time of a tournament match ('' otherwise). */
let fullTimeExtra = ''
/** Album stickers earned with the match that just ended. */
let fullTimeStickers: string[] = []
/** Stickers earned by goals in the match under way (shown at once, and again at full time). */
let matchStickers: string[] = []

/**
 * A goal for the user's team, or a save by its keeper: their stickers (scorer, first goal,
 * hattrick, the keeper's sticker, ...) come in right away.
 */
function goalStickers(): void {
  if (!stickersCount()) return
  const me = match.userTeam
  const scored = match.events.some((e) => (e.kind === 'whistle' && e.signal === 'goal' && e.team === me) || (e.kind === 'save' && match.players[e.player]?.team === me))
  if (scored) matchStickers.push(...earn(stickersForGoals(matchFacts())))
}

/** Does this match earn stickers? Against the computer, alone or together (not against each other). */
function stickersCount(): boolean {
  return online.role === null && !match.training && !(local.versus && local.playing(match))
}
/** "Mijn speler": the mark for the user's player in the match that just ended. */
let fullTimeReport: PlayerReport | null = null
/** "Mijn speler" on a fixed position: the positional-play mark for the match that just ended. */
let fullTimePosition: { name: string; mark: number } | null = null
let wasFull = false

/** The finished match as the album sees it, from the user's side. */
function matchFacts(): MatchFacts {
  const me = match.userTeam
  const them = me === 0 ? 1 : 0
  const so = match.shootoutScore
  return {
    score: [match.score[me], match.score[them]],
    shootout: so ? [so[me], so[them]] : null,
    difficulty: match.difficulty.id,
    indoor: MODE.indoor,
    weather: WEATHER.id,
    opponent: match.opponent.id,
    scorers: match.stats.goalsOf(me),
    savers: match.stats.savesOf(me),
    setPieceGoals: albumWatch.setPieceGoals,
    trailed: albumWatch.trailed,
    category: category().id,
  }
}

/** Full time: the statistics screen; in the tournament the result goes in first. */
function fullTimeFrame(): void {
  const full = match.phase === 'full' && !match.training
  if (full && !wasFull) {
    const inCup = cup.playing
    fullTimeExtra = inCup ? cup.finish(match) : ''
    // Alone against the computer: the stickers this match earned (shown on the full-time screen).
    fullTimeStickers = []
    fullTimeReport = null
    fullTimePosition = null
    if (online.role === null && match.mySlot >= 0) {
      const p = match.players[match.mySlot]
      fullTimeReport = playerReport(match.stats.lineOf(p.team, p.name), p, match.score)
      const mark = coach.matchMark(match)
      if (mark !== null) fullTimePosition = { name: POSITION_NAME[p.label] ?? p.label, mark }
    }
    if (stickersCount()) {
      // The ones earned by goals during the match first, then the ones the result earns.
      const fresh = album.recordMatch(matchFacts())
      if (inCup && cup.won) fresh.push(...album.award(['cup']))
      albumView.added(fresh)
      fullTimeStickers = [...matchStickers, ...fresh]
    }
    matchStickers = []
  }
  wasFull = full
  // The last period's positional play comes first.
  const wanted = full && g.menuMode === null && !replay.playing && !racket.active && !periodView.visible
  if (wanted && !fullTime.visible) {
    const guest = online.role === 'guest'
    fullTime.show(match, {
      extra: fullTimeExtra || undefined,
      again: fullTimeExtra ? null : guest ? null : 'Opnieuw spelen',
      next: fullTimeExtra ? 'Verder in het toernooi' : null,
      stickers: fullTimeStickers,
      report: fullTimeReport,
      position: fullTimePosition,
    })
  } else if (!wanted && fullTime.visible) fullTime.hide()
}

/** The end of a quarter or half with "Mijn speler" on a fixed position: how the positional play went. */
function periodFrame(): void {
  if (online.role !== null || !match.locked) return
  if (!match.events.some((e) => e.kind === 'whistle' && e.signal === 'end')) return
  const r = coach.endPeriod(match)
  if (r) periodView.show(r, controls.lastDevice)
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
  if (measuring) return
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
    if (!holdPicture()) {
      post.render()
      afterPicture()
    }
    perf.report(now, frameMs, t1 - t0, performance.now() - t1, 0)
    qualityTick()
    if (g.menuMode === null) quality.sample(now, frameMs, post.gpu.ms)
    return
  }
  if (!two) aimWithMouse(g, actions)
  // With two on this computer the on-screen buttons only show when one of them plays on the screen.
  touch.setVisible(g.menuMode === null && !replay.playing && !panelOpen() && !(local.playing(match) && !local.sources.includes('touch')))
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
  if (fullTime.visible && actions.menu && role === null) {
    actions.menu = false
    showStart(fullTimeExtra ? 'tournament' : undefined)
  }

  if (role === 'guest') {
    // The host runs the match; here only the input goes out and the state comes in.
    if (g.menuMode !== null) menuInput(actions)
    else if (actions.menu) openPause()
    if (actions.toggleCamera && g.menuMode === null) match.cameraMode = match.cameraMode === 'side' ? 'broadcast' : match.cameraMode === 'broadcast' ? 'pro' : 'side'
    online.guestFrame(dt, g.menuMode !== null || hud.chatting ? emptyActions() : swallowButtons(actions))
  } else if ((g.menuMode !== null || replay.playing || panelOpen()) && role !== 'host') {
    if (panelOpen() && g.menuMode === null) {
      if (actions.menu) openPause()
      else if (actions.pass || actions.shoot || actions.tackle) closePeriod()
    }
    if (g.menuMode !== null) menuInput(actions)
    acc = 0
  } else {
    if (g.menuMode !== null) menuInput(actions)
    else if (actions.menu) openPause()
    // Online the match goes on while the menu is open (the other player keeps playing).
    actions = g.menuMode !== null || hud.chatting ? emptyActions() : withCarry(swallowButtons(actions))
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
      if (role === null) coach.sample(match, STEP)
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
  periodFrame()
  training.watch(match)
  if (role === null && !match.training) {
    albumWatch.frame(match)
    goalStickers()
  }
  if (online.playing) leaveLesson()
  if (g.menuMode === null) learn.frame(dt, match)
  hud.showLearn(g.menuMode === null ? learn.label() : '')
  // Tips name one player's keys: not with two on this computer (each has their own keys).
  if (g.menuMode === null && !replay.playing && !fullTime.visible && !panelOpen() && !hud.chatting && !local.playing(match)) hud.showTip(tips.frame(dt, match, pressed), controls.lastDevice)
  else {
    tips.clear()
    hud.showTip(null, controls.lastDevice)
  }
  fullTimeFrame()
  // Solo matches keep the last seconds for a replay after a goal or foul (not in a shoot-out).
  if (role === null && !match.training && !match.session && !replay.playing && !panelOpen() && g.menuMode === null) {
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
    if (!stillUp) camera.overview(dt, frameMs)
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
  world.update(dt, shown, camera.camera)
  hud.update(match, controls.lastDevice, controls.padConnected)
  const t1 = performance.now()
  // No picture came to take a still of (programs prepared): go on without one.
  if (stillWaiting.length && performance.now() > stillWaitUntil) for (const then of stillWaiting.splice(0)) then()
  if (!holdPicture()) {
    // Not while the teams walk out either: that is what it prepares for.
    if (everythingDue(performance.now())) drawEverything()
    post.render()
    afterPicture()
    if (shadeDue && !warming && drawAllAt === Infinity) shadeGround()
    if (loaded && !checkStarted && !drawPending()) startCheck()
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
  warmUp()
  requestAnimationFrame(frame)
}, fallBackToWebgl)

/** The menu's "Spelers" choice and, with two, each player's input. */
function showLocal(): void {
  hud.selectLocal(local.mode, local.sources, padCount())
}
