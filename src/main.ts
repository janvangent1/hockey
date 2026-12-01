import './style.css'
import * as THREE from 'three'
import { MatchCamera } from './camera/cameras'
import { Controls, muteEdges } from './input/controls'
import { TouchControls, attachPinchZoom, isTouchDevice } from './input/touch'
import { Haptics } from './input/haptics'
import { AutoFullscreen } from './input/fullscreen'
import { Hud, type MenuMode } from './render/hud'
import { Actors } from './render/actors'
import { buildWorld, type World } from './render/world'
import { Match } from './sim/match'
import { runSimTests } from './sim/simtest'
import { DIFFICULTIES, DIFFICULTY_ORDER, VERSUS, type DifficultyId } from './sim/difficulty'
import { OPPONENTS, OPPONENT_ORDER, type OpponentId, type OpponentTeam } from './sim/teams'
import { AutoQuality } from './render/quality'
import { rendererName } from './render/gpu'
import { Post } from './render/post'
import { setGameMode, type GameMode } from './sim/pitch'
import { CATEGORIES, setCategory, type CategoryId } from './sim/category'
import { loadBodyTemplate } from './render/body'
import { Sound } from './render/audio'
import { Replay } from './render/replay'
import { detectOs, gpuAdvice, strongGpuVendor } from './render/gpu'
import { fallBackToWebgl, GFX } from './render/gfx'
import { emptyActions, type Basis, type InputActions } from './sim/types'
import { lineup, Net, reportEvent, type NetMessage, type RoomView } from './net/net'
import { Voice } from './net/voice'
import { GameLinks } from './net/link'
import { Lobby, teamName, teamShort } from './net/lobby'
import type { NetSnapshot, RemoteInput, SimEvent } from './sim/match'
import { MODE } from './sim/pitch'
import { HOME_NAME, HOME_SHORT } from './sim/player'
import { RACKET_LEVELS, RacketGame, type RacketEvent, type RacketSnapshot, type Sport } from './racket/sim'
import { RacketView } from './racket/view'
import { RacketHud } from './racket/hud'
import { runRacketTests } from './racket/racktest'
import { RacketSound } from './racket/sound'
import type { BodyTemplate } from './render/body'
import type { Object3D } from 'three'

const STEP = 1 / 60
const STORAGE_KEY = 'fieldhockey.difficulty'
const OPPONENT_KEY = 'fieldhockey.opponent'
const MODE_KEY = 'fieldhockey.mode'
const CATEGORY_KEY = 'fieldhockey.category'
// Outdoor or indoor, and the age category: the field size and rules switch before anything is built.
let gameMode: GameMode = localStorage.getItem(MODE_KEY) === 'indoor' ? 'indoor' : 'outdoor'
setGameMode(gameMode)
let categoryId: CategoryId = loadCategory()
setCategory(categoryId)

function loadCategory(): CategoryId {
  const saved = localStorage.getItem(CATEGORY_KEY)
  return saved && saved in CATEGORIES ? (saved as CategoryId) : 'u10'
}

const app = document.querySelector('#app') as HTMLElement

/** Tennis and padel: how many games win a match (2, 4 or 6), remembered on this device. */
const RACKET_LEN_KEY = 'fieldhockey.racketGames'
let racketGames = [2, 4, 6].includes(Number(localStorage.getItem(RACKET_LEN_KEY))) ? Number(localStorage.getItem(RACKET_LEN_KEY)) : 4

/** Dev-only hooks for inspecting animation: a fixed camera and slow motion. */
const debug: { cam: number[] | null; timeScale: number } = { cam: null, timeScale: 1 }

let menuMode: MenuMode | null = 'start'
let selected: DifficultyId = loadDifficulty()
let opponentId: OpponentId = loadOpponent()

function loadOpponent(): OpponentId {
  const saved = localStorage.getItem(OPPONENT_KEY)
  return saved && saved in OPPONENTS ? (saved as OpponentId) : 'leeuwen'
}


function loadDifficulty(): DifficultyId {
  const saved = localStorage.getItem(STORAGE_KEY)
  return saved && saved in DIFFICULTIES ? (saved as DifficultyId) : 'normal'
}

const hud = new Hud(app, {
  onSelect: (id) => select(id),
  onOpponent: (id) => selectOpponent(id),
  onMode: (mode) => selectMode(mode),
  onCategory: (id) => selectCategory(id),
  onTraining: () => startTraining(),
  onPause: () => {
    if (menuMode === null) openPause()
  },
  onStart: () => startMatch(),
  onResume: () => resume(),
  onMultiplayer: () => openLobby(),
  onLeaveMultiplayer: () => leaveMultiplayer(),
  onMic: () => void toggleMic(),
  onChat: (text) => net.send({ t: 'chat', text }),
  onRacket: (sport) => startRacket(sport),
  onRacketLength: (games) => {
    racketGames = games
    localStorage.setItem(RACKET_LEN_KEY, String(games))
    hud.selectRacketLength(games)
  },
  onRacketResume: () => resume(),
  onRacketQuit: () => (mp?.playing ? leaveMultiplayer() : quitRacket()),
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
    ? new GFX.gpu.WebGPURenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
    : new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: isTouchDevice() ? 'default' : 'high-performance' })
) as THREE.WebGLRenderer
/** WebGPU starts up in the background; nothing is drawn before it is ready. */
const rendererReady: Promise<unknown> = GFX.webgpu ? (renderer as unknown as { init(): Promise<unknown> }).init() : Promise.resolve()
// Sharp enough on high-DPI screens without drawing 4x the pixels.
// Tablets have very sharp screens but modest graphics chips: draw at 1:1 there.
renderer.setPixelRatio(isTouchDevice() ? 1 : Math.min(window.devicePixelRatio, 1.25))
renderer.outputColorSpace = THREE.SRGBColorSpace
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 0.92
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFShadowMap

const scene = new THREE.Scene()
let world: World = buildWorld(scene, OPPONENTS[opponentId])
/** Build the stadium (or hall) again, e.g. for another opponent's colours or the other field. */
function rebuildWorld(opponent: OpponentTeam): void {
  world.dispose()
  world = buildWorld(scene, opponent)
  world.setDetail(quality.level)
}
const match = new Match()
match.difficulty = DIFFICULTIES[selected]
match.setOpponent(OPPONENTS[opponentId])
hud.selectOpponent(opponentId)
hud.selectMode(gameMode)
hud.selectCategory(categoryId)
const actors = new Actors(scene, match)
const camera = new MatchCamera()
// Sounds: browsers only start audio after the player presses a key or clicks.
const sound = new Sound()
for (const type of ['keydown', 'pointerdown'] as const) window.addEventListener(type, () => sound.unlock())
window.addEventListener('keydown', (event) => {
  // By letter, not position: M sits elsewhere on AZERTY.
  if (event.key.toLowerCase() === 'm' && !event.repeat) sound.toggleMute()
})
// The rigged player model loads in the background; until then the simple players are shown.
// Add ?simpel to the address to keep the simple players (for slow computers or comparing).
if (!new URLSearchParams(location.search).has('simpel')) {
  hud.setLoading(0)
  loadBodyTemplate((f) => hud.setLoading(f))
    .then((t) => {
      bodyTemplate = t
      actors.useBodies(t, match)
      hud.setLoading(null)
    })
    .catch((err) => {
      console.error('Player model could not be loaded, keeping simple players.', err)
      hud.setLoading(null)
    })
}
const post = new Post(renderer, scene, camera.camera, rendererReady)
hud.selectRacketLength(racketGames)
const controls = new Controls()
// Tablets: on-screen joystick and buttons.
const touch = new TouchControls(app)
controls.attachTouch(touch)
attachPinchZoom(canvas, (amount) => controls.addZoom(amount))
const haptics = new Haptics()
const replay = new Replay()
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
const fullscreen = new AutoFullscreen()

if (import.meta.env.DEV) {
  const failures = [...runSimTests(), ...runRacketTests()]
  document.body.dataset.sim = failures.length ? failures.join('|') : 'ok'
  const debugWindow = window as unknown as { match?: Match; debug?: typeof debug; actors?: Actors; camera?: MatchCamera }
  debugWindow.match = match
  debugWindow.debug = debug
  debugWindow.actors = actors
  debugWindow.camera = camera
  // The tennis/padel match under way (null when none).
  Object.defineProperty(window, 'racket', { get: () => racket })
  ;(window as unknown as { sound?: Sound; replay?: Replay }).sound = sound
  ;(window as unknown as { replay?: Replay }).replay = replay
  if (failures.length) {
    console.error('Rule checks failed', failures)
    document.title = `Field Hockey — checks failed: ${failures.join(', ')}`
  }
}

function resize(): void {
  const width = window.innerWidth
  const height = window.innerHeight
  renderer.setSize(width, height, false)
  camera.resize(width, height)
}
window.addEventListener('resize', resize)
resize()

function select(id: DifficultyId): void {
  if (mp?.playing) return
  selected = id
  localStorage.setItem(STORAGE_KEY, id)
  hud.select(id)
  // Changing difficulty from the pause menu takes effect straight away.
  match.difficulty = DIFFICULTIES[id]
}


function selectOpponent(id: OpponentId): void {
  if (id === opponentId || mp?.playing) return
  opponentId = id
  localStorage.setItem(OPPONENT_KEY, id)
  hud.selectOpponent(id)
  match.setOpponent(OPPONENTS[id])
  // Boards and crowd show the opponent's colours.
  rebuildWorld(OPPONENTS[id])
}

function selectMode(mode: GameMode): void {
  if (mp?.playing) return
  hud.selectMode(mode)
  if (mode === gameMode) return
  gameMode = mode
  localStorage.setItem(MODE_KEY, mode)
  setGameMode(mode)
  rebuildWorld(OPPONENTS[opponentId])
  match.startMatch()
}

/** Another age category: its rules and its squad; a new match starts with the new line-up. */
function selectCategory(id: CategoryId): void {
  if (mp?.playing) return
  hud.selectCategory(id)
  if (id === categoryId) return
  categoryId = id
  localStorage.setItem(CATEGORY_KEY, id)
  setCategory(id)
  match.startMatch()
  actors.fit(match)
}

function cycleOpponent(): void {
  selectOpponent(OPPONENT_ORDER[(OPPONENT_ORDER.indexOf(opponentId) + 1) % OPPONENT_ORDER.length])
}


function cycle(dir: number): void {
  const i = DIFFICULTY_ORDER.indexOf(selected)
  select(DIFFICULTY_ORDER[(i + dir + DIFFICULTY_ORDER.length) % DIFFICULTY_ORDER.length])
}

/** Ignore pass/shoot until the buttons used to leave the menu are let go. */
let swallow = false

function closeMenu(): void {
  menuMode = null
  hud.hideMenu()
  swallow = true
}

/* ------------------------------------------------------------------ tennis and padel */

/** The player model, once loaded (tennis and padel use the same figures). */
let bodyTemplate: BodyTemplate | null = null
const racketHud = new RacketHud(app, () => {
  if (racket && menuMode === null) openPause()
})
let racketSound: RacketSound | null = null
/** A tennis or padel match under way, with what it hid of the hockey match. */
let racket: {
  sport: Sport
  game: RacketGame
  view: RacketView
  hidden: { o: Object3D; visible: boolean }[]
  /** Online: this screen's role, and which player each member of the room steers. */
  online: { role: 'host' | 'guest'; players: Map<string, number> } | null
} | null = null
/** Online tennis/padel. Maker: each guest's latest controls, by player (presses kept until used). */
const racketRemotes = new Map<number, InputActions>()
/** Maker: events since the last picture sent. Guest: the newest picture not yet shown. */
const racketOut: RacketEvent[] = []
let racketIncoming: RacketSnapshot | null = null
let racketSendClock = 0
/** Guest: presses since the last controls sent (a short tap must not get lost between sends). */
let racketTapPass = false
let racketTapShoot = false
/** Set when tennis/padel switched the world from the hall to the outdoor ground. */
let racketLeftHall = false
let racketAcc = 0

/** Start tennis or padel on one of the ground's real courts. */
function startRacket(sport: Sport, online: { role: 'host' | 'guest'; players: Map<string, number>; level: DifficultyId; games: number } | null = null): void {
  if (mp?.playing && !online) return
  endRacket()
  // The courts lie round the outdoor ground: leave the hall for it if needed.
  if (MODE.indoor) {
    setGameMode('outdoor')
    rebuildWorld(OPPONENTS[opponentId])
    racketLeftHall = true
  }
  const spots = world.courts[sport]
  // Tennis: the left court of the row behind the second pitch; padel: the middle court.
  const spot = sport === 'tennis' ? (spots[4] ?? spots[0]) : (spots[1] ?? spots[0])
  if (!spot) return
  const game = new RacketGame(sport, RACKET_LEVELS[online?.level ?? selected], online?.games ?? racketGames)
  if (online) {
    // People steer their own players; the computer plays the rest (partners, or the other side).
    game.setHumans([...online.players.values()])
    game.meIndex = online.players.get(net.id) ?? 0
  }
  const view = new RacketView(scene, game, spot, bodyTemplate, OPPONENTS[opponentId])
  // The hockey players, umpires and ball stand still meanwhile: hide them.
  const hidden = scene.children.filter((o) => o !== world.root && o !== view.root).map((o) => ({ o, visible: o.visible }))
  for (const h of hidden) h.o.visible = false
  racket = { sport, game, view, hidden, online: online ? { role: online.role, players: online.players } : null }
  racketAcc = 0
  racketRemotes.clear()
  racketOut.length = 0
  racketIncoming = null
  app.classList.add('racket')
  touch.setRacket(true)
  racketHud.show(game, OPPONENTS[opponentId])
  closeMenu()
  fullscreen.again()
  if (!online) reportEvent({ type: `${sport}_start`, difficulty: selected })
}

/**
 * Online tennis or padel starts: each member gets a player. Gantoise's members take the near
 * side's players in join order, the others the far side's. Tennis: one each side. Padel: two each
 * side; whoever is alone on a side gets a computer partner.
 */
function beginRacketOnline(room: RoomView, role: 'host' | 'guest'): void {
  const sport: Sport = room.game === 'padel' ? 'padel' : 'tennis'
  const players = new Map<string, number>()
  for (const team of [0, 1] as const) {
    room.members.filter((m) => m.team === team).forEach((m, k) => {
      if (sport === 'tennis' && k > 0) return
      players.set(m.id, sport === 'tennis' ? team : team * 2 + Math.min(k, 1))
    })
  }
  // Together against the computer: its level; otherwise the computer partners play at 'normal'.
  const level: DifficultyId = room.mode === 'coop' ? room.difficulty : 'normal'
  startRacket(sport, { role, players, level, games: 4 })
  if (racket) {
    const names = (team: 0 | 1) => (room.mode === 'coop' && team === 1 ? OPPONENTS[room.opponent].name : teamName(room.members, team))
    racketHud.setNames(names(0), names(1))
  }
}

/** Maker: a guest's controls arrived (for their player). */
function racketInput(from: string, data: Record<string, unknown>): void {
  const idx = racket?.online?.players.get(from)
  if (idx === undefined) return
  const before = racketRemotes.get(idx)
  const a = emptyActions()
  a.moveX = Number(data.mx) || 0
  a.moveY = Number(data.my) || 0
  a.passHeld = data.ph === 1
  a.shootHeld = data.sh === 1
  // A press stays until a step has used it.
  a.pass = data.p === 1 || (before?.pass ?? false)
  a.shoot = data.s === 1 || (before?.shoot ?? false)
  a.menu = false
  racketRemotes.set(idx, a)
}

/** Stop tennis/padel and bring the hockey match back (and the hall, if it was left for the courts). */
function endRacket(): void {
  if (!racket) return
  racketSound?.stop()
  racket.view.dispose()
  for (const h of racket.hidden) h.o.visible = h.visible
  racket = null
  app.classList.remove('racket')
  touch.setRacket(false)
  racketHud.hide()
  if (racketLeftHall && gameMode === 'indoor') {
    setGameMode('indoor')
    rebuildWorld(OPPONENTS[opponentId])
  }
  racketLeftHall = false
}

/** From the tennis/padel pause menu (or the end of a match) back to the start menu. */
function quitRacket(): void {
  const sport = racket?.sport
  endRacket()
  menuMode = 'start'
  hud.showMenu('start', selected)
  if (sport) hud.setTab(sport)
}

function racketFrame(dt: number, actions: InputActions): void {
  if (!racket) return
  const r = racket
  const g = r.game
  touch.setVisible(menuMode === null)
  if (r.online?.role === 'guest') return racketGuestFrame(dt, actions)
  const online = r.online?.role === 'host'
  if (menuMode !== null && !online) menuInput(actions)
  else if (g.phase === 'done') {
    if (menuMode !== null) menuInput(actions)
    // Match over: again, or back to the menu.
    else if (actions.menu) return online ? openPause() : quitRacket()
    // Again (online: the maker starts the next match for everyone).
    else if (actions.pass) return online && mp ? beginRacketOnline(mp.room, 'host') : startRacket(r.sport)
  } else {
    if (menuMode !== null) menuInput(actions)
    else if (actions.menu) openPause()
    // Online the match goes on while the menu is open: the others keep playing.
    let input = menuMode !== null ? emptyActions() : swallowButtons(actions)
    racketAcc += dt
    let guard = 0
    while (racketAcc >= STEP && guard < 5) {
      g.step(STEP, input, online ? racketRemotes : undefined)
      input = muteEdges(input)
      if (online) {
        for (const e of g.events) racketOut.push(e)
        // The guests' presses have been used.
        for (const a of racketRemotes.values()) a.pass = a.shoot = false
      }
      racketAcc -= STEP
      guard++
      const dev = controls.lastDevice
      racketSound ??= new RacketSound(sound)
      racketSound.onEvents(g.events, g)
      const local = g.me.team
      for (const e of g.events) {
        if (e.kind === 'hit' && e.team === local) haptics.buzz(dev, [[60, 0.35]])
        else if (e.kind === 'match' && e.team === local) haptics.buzz(dev, [[150, 1], [150, 1], [220, 1]])
        else if (e.kind === 'point' && e.team !== local) haptics.buzz(dev, [[140, 0.8]])
      }
    }
  }
  if (online) {
    // About 20 pictures a second to the others.
    racketSendClock += dt
    if (racketSendClock >= 0.05 && mp) {
      racketSendClock = 0
      const snap = g.makeSnapshot(racketOut.splice(0))
      for (const id of mp.seats.slice(1)) if (!mp.left.has(id)) sendTo(id, { rs: snap })
    }
  }
  racketDraw(dt)
}

/** Online guest: send the controls, show the maker's pictures, and let the ball fly on in between. */
function racketGuestFrame(dt: number, actions: InputActions): void {
  const r = racket
  if (!r || !mp) return
  const g = r.game
  if (menuMode !== null) menuInput(actions)
  else if (actions.menu) openPause()
  const a = menuMode !== null ? emptyActions() : swallowButtons(actions)
  racketTapPass ||= a.pass
  racketTapShoot ||= a.shoot
  racketSendClock += dt
  if (racketSendClock >= 1 / 30) {
    racketSendClock = 0
    sendTo(mp.seats[0], { ri: { mx: a.moveX, my: a.moveY, p: racketTapPass ? 1 : 0, s: racketTapShoot ? 1 : 0, ph: a.passHeld ? 1 : 0, sh: a.shootHeld ? 1 : 0 } })
    racketTapPass = racketTapShoot = false
  }
  if (racketIncoming) {
    g.applySnapshot(racketIncoming)
    racketIncoming = null
  } else g.coast(dt)
  racketDraw(dt)
}

/** Sounds, vibration, players, camera and scoreboard for the tennis/padel match on screen. */
function racketDraw(dt: number): void {
  const r = racket
  if (!r) return
  const g = r.game
  // (Alone and as maker the sounds follow each step; a guest hears the events of the pictures.)
  if (r.online?.role === 'guest') {
    racketSound ??= new RacketSound(sound)
    racketSound.onEvents(g.events, g)
  }
  haptics.watch(controls.lastDevice)
  r.view.update(dt)
  r.view.updateCamera(camera.camera, dt)
  world.update(dt, match, camera.camera)
  racketHud.update(g, controls.lastDevice, r.online?.role !== 'guest')
}

function startMatch(): void {
  if (mp?.playing) return
  endRacket()
  match.difficulty = DIFFICULTIES[selected]
  match.startMatch()
  replay.reset()
  closeMenu()
  fullscreen.again()
  reportEvent({ type: 'match_start', mode: gameMode, category: categoryId, difficulty: selected, opponent: opponentId })
}

/** Best training lap per course: the hall's course is much shorter than the field's. */
const bestLapKey = (): string => (gameMode === 'indoor' ? 'fieldhockey.bestLap.indoor' : 'fieldhockey.bestLap')

function startTraining(): void {
  endRacket()
  match.difficulty = DIFFICULTIES[selected]
  match.startTraining()
  replay.reset()
  const best = Number(localStorage.getItem(bestLapKey()))
  match.bestLap = best > 0 ? best : null
  closeMenu()
  fullscreen.again()
  reportEvent({ type: 'training_start', mode: gameMode, category: categoryId, difficulty: selected })
}

function resume(): void {
  if (menuMode === 'pause') {
    closeMenu()
    fullscreen.again()
  }
}

function openPause(): void {
  menuMode = 'pause'
  // Tennis or padel: its own pause sheet (carry on, start again, back to the menu), also when
  // the game pauses by itself because the window lost focus.
  if (racket) hud.showRacketPause(racket.sport, selected, racket.online !== null)
  else hud.showMenu('pause', selected)
}

window.addEventListener('keydown', (event) => {
  // Multiplayer: Enter opens the chat line during the match.
  if (menuMode === null && mp?.playing && event.code === 'Enter' && !hud.chatting) {
    event.preventDefault()
    hud.openChat()
    return
  }
  if (menuMode === null || lobby.visible) return
  if (event.repeat) return
  if (mp?.playing) {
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
    if (menuMode === 'pause') resume()
    else if (!hud.loading) startFromMenu()
  } else if (event.code === 'KeyR' && menuMode === 'pause') {
    if (racket) startRacket(racket.sport)
    else startMatch()
  }
  // Escape is handled in the frame loop through the 'menu' action.
})

hud.showMenu('start', selected)

let padStickLatch = 0
function menuInput(actions: InputActions): void {
  if (lobby.visible) return
  if (actions.menu) {
    resume()
    return
  }
  if (actions.device !== 'gamepad') return
  const x = actions.moveX
  if (Math.abs(x) > 0.6 && padStickLatch === 0) {
    padStickLatch = Math.sign(x)
    cycle(padStickLatch)
  } else if (Math.abs(x) < 0.3) padStickLatch = 0
  if (actions.pass) {
    if (menuMode === 'pause') resume()
    else startFromMenu()
  }
}

/** Enter or the controller's A in the menu: what the open sheet is for. */
function startFromMenu(): void {
  if (hud.tab === 'training') startTraining()
  else if (hud.tab === 'online') openLobby()
  else if (hud.tab === 'tennis' || hud.tab === 'padel') startRacket(hud.tab)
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

/**
 * Performance meter: F toggles an on-screen readout; every 5 s a summary is logged
 * (it shows up in the launcher's log as "[browser info] perf ...").
 */
const perf = { frames: 0, worst: 0, logic: 0, draw: 0, players: 0, since: performance.now(), logAt: performance.now() + 5000 }
const perfBox = document.createElement('div')
perfBox.className = 'perf'
perfBox.style.display = 'none'
app.appendChild(perfBox)
window.addEventListener('keydown', (event) => {
  if (event.code === 'KeyF' && !event.repeat) perfBox.style.display = perfBox.style.display === 'none' ? 'block' : 'none'
})

/** The graphics card as the browser reports it (some browsers hide it). */
let gpu: string | null = null
function gpuName(): string {
  if (gpu === null && GFX.webgpu) gpu = `${GFX.adapter} (WebGPU)`
  if (gpu === null) gpu = rendererName(renderer.getContext())
  return gpu
}

// On a computer: when the weak built-in chip draws the game, say so in the menu, with the steps
// for this operating system to use the strong card. (A page can ask for the strong card, as the
// renderer above does, but cannot force it.) × hides it for good on this computer. On Windows the
// steps include a PowerShell command that sets the same choice.
const GPU_HINT_KEY = 'fieldhockey.gpuHintHidden'
if (!isTouchDevice()) {
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? ''
  const browser = /\bedg/i.test(navigator.userAgent) ? 'Edge' : /firefox/i.test(navigator.userAgent) ? 'Firefox' : /chrome/i.test(navigator.userAgent) ? 'Chrome' : 'je browser'
  const os = detectOs(platform, navigator.userAgent)
  const applyGpuAdvice = (strong: string | null) => {
    if (localStorage.getItem(GPU_HINT_KEY) === gpuName()) {
      hud.setGpuAdvice(null)
      return
    }
    hud.setGpuAdvice(gpuAdvice(gpuName(), os, browser, strong), () => localStorage.setItem(GPU_HINT_KEY, gpuName()))
  }
  applyGpuAdvice(null)
  void strongGpuVendor().then(applyGpuAdvice)
}

function perfReport(now: number, frameMs: number, logicMs: number, drawMs: number, playersMs: number): void {
  perf.frames++
  perf.players += playersMs
  perf.worst = Math.max(perf.worst, frameMs)
  perf.logic += logicMs
  perf.draw += drawMs
  const span = now - perf.since
  if (span < 1000) return
  const fps = (perf.frames * 1000) / span
  const info = renderer.info.render
  const text = `${fps.toFixed(0)} fps · traagste frame ${perf.worst.toFixed(0)} ms · logica ${(perf.logic / perf.frames).toFixed(1)} ms (waarvan spelers ${(perf.players / perf.frames).toFixed(1)} ms) · tekenen ${(perf.draw / perf.frames).toFixed(1)} ms · ${info.calls} tekenopdrachten · ${(info.triangles / 1000).toFixed(0)}k driehoeken`
  const hz = quality.screenHz
  perfBox.textContent = `${text}
kwaliteit ${quality.level < 0 ? 'ultra' : quality.level}${quality.locked ? ' (vast)' : ` (auto: ${quality.reason})`} · scherm ${hz ? `~${hz.toFixed(0)} Hz` : '?'} · getekend op ${renderer.domElement.width}x${renderer.domElement.height} (${Math.round((renderer.domElement.width / Math.max(1, Math.round(window.innerWidth * window.devicePixelRatio))) * 100)} % van het venster van ${Math.round(window.innerWidth * window.devicePixelRatio)}x${Math.round(window.innerHeight * window.devicePixelRatio)}; scherm ${Math.round(screen.width * window.devicePixelRatio)}x${Math.round(screen.height * window.devicePixelRatio)}) · ${gpuName()}${networkLine()}`
  if (now >= perf.logAt) {
    perf.logAt = now + 5000
    console.info(`perf ${text} · ${renderer.domElement.width}x${renderer.domElement.height}px`)
  }
  perf.frames = 0
  perf.worst = 0
  perf.logic = 0
  perf.draw = 0
  perf.players = 0
  perf.since = now
}

/** Automatic quality for slow computers and tablets: see render/quality.ts. */
const basePixelRatio = renderer.getPixelRatio()
const PIXEL_SCALE = [1, 1, 0.8, 0.8, 0.65, 0.5]
/** Ultra (strong graphics cards): more pixels than the screen's own scale, for a smoother, sharper picture. */
const ULTRA_PIXEL_RATIO = Math.min(2, window.devicePixelRatio * 1.25)
let appliedLevel = -1
const qualityToast = document.createElement('div')
qualityToast.className = 'qtoast'
app.appendChild(qualityToast)
const quality = new AutoQuality({
  apply(level) {
    const before = appliedLevel
    appliedLevel = level
    const shadows = level < 1
    if (renderer.shadowMap.enabled !== shadows) {
      renderer.shadowMap.enabled = shadows
      scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
        for (const mat of Array.isArray(m) ? m : m ? [m] : []) mat.needsUpdate = true
      })
    }
    renderer.setPixelRatio(level < 0 ? ULTRA_PIXEL_RATIO : basePixelRatio * PIXEL_SCALE[level])
    resize()
    actors.detailRange = level >= 3 ? 7 : 15
    vignette.style.display = level >= 3 ? 'none' : ''
    // The cheaper stadium materials can't be switched back: build it again when going up.
    if (before >= 4 && level < 4) rebuildWorld(match.opponent)
    else world.setDetail(level)
  },
  notify(text) {
    qualityToast.textContent = text
    qualityToast.classList.remove('show')
    void qualityToast.offsetWidth
    qualityToast.classList.add('show')
  },
}, !isTouchDevice())
quality.start()

/*
 * Multiplayer. The player who made the room (host) runs the match; 20 times a second it sends
 * the state to the other players (guests), who show it and send back their buttons and stick.
 * Everything goes through the game server's WebSocket; voice goes directly between the players.
 * A room holds two players (against each other or together), or four (2 against 2).
 */
interface MpState {
  role: 'host' | 'guest'
  room: RoomView
  playing: boolean
  /** This player's place in the room (0 = host); fixed for the whole match. */
  seat: number
  /** Member ids by seat when the match started (the host's `others` follow seats 1, 2, 3). */
  seats: string[]
  /** Seats whose player left during the match (the computer plays on for them). */
  left: Set<string>
}
let mp: MpState | null = null
const net = new Net()
let voice: Voice | null = null
/** Host: events since the last snapshot. Guest: when the last snapshot arrived and the usual gap. */
const outEvents: SimEvent[] = []
let sendClock = 0
let snapAt = 0
let snapGap = 50
/** Host: each guest's latest input; button presses are kept until a simulation step used them. */
interface RemoteState {
  actions: InputActions
  basis: Basis
  edges: { pass: boolean; passReleased: boolean; shoot: boolean; shootReleased: boolean; tackle: boolean; switchPlayer: boolean }
  /** The player whose ball the guest's last tackle took on their screen, until a step used it; -1 = none. */
  claim: number
  /** The newest input message used, the guest's press counts in it, and their count of tackle hits. */
  seq: number
  counts: number[]
  claims: number
}
const remotes = new Map<string, RemoteState>()
/** Guest: input gathered since the last send. */
let pending: InputActions | null = null


const lobby = new Lobby(app, {
  onConnect: (name) => connect(name),
  // The room plays in the age category picked in the main menu.
  onCreate: (settings) => net.send({ t: 'create', ...settings }),
  onJoin: (room) => net.send({ t: 'join', room }),
  onLeave: () => {
    net.send({ t: 'leave' })
    leaveRoom()
  },
  onStart: () => net.send({ t: 'start' }),
  onTeam: () => net.send({ t: 'team' }),
  onChat: (text) => net.send({ t: 'chat', text }),
  onMic: () => void toggleMic(),
  onTab: (tab) => {
    lobby.hide()
    hud.showMenu(menuMode ?? 'start', selected)
    hud.setTab(tab)
  },
  onClose: () => {
    lobby.hide()
    hud.showMenu(menuMode ?? 'start', selected)
  },
})

function connect(name: string): void {
  lobby.setStatus('Verbinden…')
  net.connect(name).then(
    () => lobby.setConnected(true),
    () => lobby.setStatus('Geen verbinding met de server. Multiplayer werkt via hockey.jbouquet.be (of de lokale server).'),
  )
}

function openLobby(): void {
  endRacket()
  hud.hideMenu()
  // What a new room plays is chosen in the lobby; it starts from the menu's choices.
  lobby.preset({ game: gameMode, difficulty: selected, opponent: opponentId, category: categoryId }, hud.sport)
  lobby.show()
  const name = localStorage.getItem('fieldhockey.name')
  if (!net.connected && name) connect(name)
}

const num = (v: unknown, lo = -1, hi = 1) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0)

/*
 * Everyone plays the same version. The server says which build it serves; a browser that still
 * runs an older one (the tab was open during an update) reloads itself in the lobby, before it can
 * join a match. Once per build: if a reload doesn't help, the lobby says so instead of looping.
 */
declare const __BUILD__: string
let reloading = false
function checkVersion(serverBuild: unknown): boolean {
  if (import.meta.env.DEV || typeof serverBuild !== 'string' || !serverBuild || serverBuild === __BUILD__) return true
  // The server sends this more than once: the first time decides.
  if (reloading) return false
  let tried = ''
  try {
    tried = sessionStorage.getItem('fieldhockey.reloadedFor') ?? ''
    sessionStorage.setItem('fieldhockey.reloadedFor', serverBuild)
  } catch {
    // no storage: reload anyway
  }
  if (tried === serverBuild) {
    lobby.setStatus('Er is een nieuwe versie van het spel. Sluit dit tabblad en open het spel opnieuw.')
    return false
  }
  reloading = true
  lobby.setStatus('Er is een nieuwe versie van het spel: even opnieuw laden…')
  window.setTimeout(() => location.reload(), 900)
  return false
}

net.on('lobby', (m: NetMessage) => {
  if (!checkVersion(m.build)) return
  lobby.me = net.id
  lobby.setRooms(m.rooms ?? [], m.online ?? 0, m.players ?? [])
})
net.on('room', (m) => {
  const room = m.room as RoomView
  const role = m.you as 'host' | 'guest'
  // During a match the seats stay as they were at the start (someone may have left).
  mp = mp?.playing ? { ...mp, room } : { role, room, playing: false, seat: Number(m.seat) || 0, seats: [], left: new Set() }
  lobby.setRoom(room, role)
  const together = room.members.length >= 2
  lobby.setMicVisible(together)
  if (together && !voice) voice = new Voice((to, data) => net.relay({ v: data }, to), net.id)
  if (together) voice?.setPeers(room.members.map((p) => p.id).filter((id) => id !== net.id))
  else closeVoice()
  // The match itself goes straight between the players where it can (see net/link.ts): the maker
  // connects to every guest as soon as they are in the room, so it is ready at the start.
  if (together) {
    links ??= new GameLinks((to, data) => net.relay({ rtc: data }, to), onPeerData)
    if (role === 'host') links.connect(room.members.slice(1).map((p) => p.id))
    else links.keep(room.host ? [room.host.id] : [])
  } else closeLinks()
})
/*
 * Looking away pauses the game. When the tab goes to the background or the window loses focus:
 *  - playing alone: the pause menu opens;
 *  - online: the match stands still for everyone until that player is back, with a line on screen
 *    saying who it waits for. Each guest tells the maker (who runs the match); the maker tells all.
 */
const away = new Set<string>()
const waitingBox = document.createElement('div')
waitingBox.className = 'waiting'
waitingBox.style.display = 'none'
app.appendChild(waitingBox)

function showWaiting(names: string[]): void {
  waitingBox.style.display = names.length ? 'block' : 'none'
  waitingBox.textContent = names.length ? `Pauze — ${names.join(' en ')} ${names.length === 1 ? 'is' : 'zijn'} even weg` : ''
}

/** Maker: a player looked away or came back. */
function setAway(id: string, on: boolean): void {
  if (!mp?.playing || mp.role !== 'host') return
  if (on && mp.seats.includes(id) && !mp.left.has(id)) away.add(id)
  else away.delete(id)
  const names = [...away].map((a) => mp?.room.members.find((p) => p.id === a)?.name ?? 'Iemand')
  showWaiting(names)
  // By the server, not the direct connection: this message must not get lost.
  net.relay({ pz: names })
}

function focusChanged(): void {
  const here = !document.hidden && document.hasFocus()
  if (mp?.playing) {
    if (mp.role === 'host') setAway(net.id, !here)
    else net.relay({ aw: here ? 0 : 1 })
  } else if (!here && menuMode === null && !lobby.visible && !replay.playing) openPause()
}
document.addEventListener('visibilitychange', focusChanged)
window.addEventListener('focus', focusChanged)
// A moment's patience: some things (a permission question, going full screen) take the focus for an instant.
window.addEventListener('blur', () => window.setTimeout(focusChanged, 200))

net.on('started', (m) => beginMultiplayer(m.room as RoomView, m.you as 'host' | 'guest', Number(m.seat) || 0))
net.on('peer_left', (m) => {
  lobby.chat('', `${m.name} heeft de kamer verlaten.`, true)
  if (!mp?.playing) return
  // With three or four (teams, or together): the others play on and the computer takes over that
  // player. 1 against 1, or when nobody else is left: the match is over.
  const id = String(m.id ?? '')
  mp.left.add(id)
  setAway(id, false)
  // Tennis or padel: the computer takes over that player, as long as someone is left to play with.
  if (racket?.online && mp.seats.slice(1).some((s) => !mp?.left.has(s))) {
    const idx = racket.online.players.get(id)
    if (idx !== undefined && mp.role === 'host') {
      racket.game.players[idx].human = false
      racketRemotes.delete(idx)
    }
    hud.chat('', `${m.name} is weg — de computer neemt die speler over.`)
    return
  }
  const guestsLeft = mp.seats.slice(1).filter((s) => !mp?.left.has(s)).length
  if (mp.room.mode !== 'versus' && guestsLeft > 0 && mp.seats.includes(id)) {
    const k = mp.seats.indexOf(id) - 1
    if (mp.role === 'host' && match.others[k]) match.others[k].controlled = -1
    remotes.delete(id)
    hud.chat('', `${m.name} is weg — de computer neemt die speler over.`)
    return
  }
  endMultiplayer()
  openLobby()
})
net.on('closed', (m) => {
  if (mp?.playing) {
    endMultiplayer()
    openLobby()
  }
  leaveRoom()
  lobby.chat('', String(m.reason ?? 'De kamer is gesloten.'), true)
})
net.on('chat', (m) => {
  lobby.chat(String(m.from), String(m.text))
  if (mp?.playing) hud.chat(String(m.from), String(m.text))
})
net.on('error', (m) => lobby.chat('', String(m.text), true))
net.on('disconnected', () => {
  if (mp?.playing) {
    endMultiplayer()
    openLobby()
  }
  leaveRoom()
  lobby.setConnected(false)
  lobby.setStatus('De verbinding met de server is verbroken. Probeer opnieuw te verbinden.')
})
interface PeerData {
  v?: unknown
  rtc?: unknown
  s?: NetSnapshot
  n?: unknown
  e?: unknown
  t?: unknown
  aw?: unknown
  pz?: unknown
  i?: Record<string, unknown>
  b?: Record<string, unknown>
  c?: unknown
  tc?: unknown
  pg?: unknown
  po?: unknown
}

net.on('relay', (m) => {
  const data = m.data as PeerData | null
  const from = String(m.from ?? '')
  if (!data || !mp) return
  // Setting up voice and the direct connection always goes through the server.
  if (data.v && voice) void voice.onSignal(from, data.v as Parameters<Voice['onSignal']>[1])
  if (data.rtc && links) void links.onSignal(from, data.rtc as Parameters<GameLinks['onSignal']>[1])
  onPeerData(from, data)
})

/** The direct connections for the match (null outside a room). */
let links: GameLinks | null = null

function closeLinks(): void {
  links?.close()
  links = null
}

/** Send match data to one player: straight to them when there is a direct connection, else by the server. */
function sendTo(id: string, data: unknown): void {
  if (!links?.send(id, JSON.stringify(data))) net.relay(data, id)
}

/** Match data from another player, by the direct connection or by the server. */
function onPeerData(from: string, raw: unknown): void {
  const data = raw as PeerData | null
  if (!data || typeof data !== 'object' || !mp) return
  // Timing the whole way to another player and back (see the network line under F).
  if (typeof data.pg === 'number') sendTo(from, { po: data.pg })
  if (typeof data.po === 'number') {
    const list = peerPings.get(from) ?? []
    list.push(performance.now() - data.po)
    if (list.length > 10) list.shift()
    peerPings.set(from, list)
  }
  // Someone looked away from the game (to the maker), and who the match waits for (from the maker).
  if (typeof data.aw === 'number' && mp.playing && mp.role === 'host') setAway(from, data.aw === 1)
  if (Array.isArray(data.pz) && mp.playing && mp.role === 'guest' && from === mp.seats[0]) showWaiting(data.pz.map(String))
  if (data.s && mp.playing && mp.role === 'guest' && from === mp.seats[0]) receiveSnapshot(data.s, Number(data.n) || 0, data.e, Number(data.t) || 0)
  if (data.i && mp.playing && mp.role === 'host') receiveInput(from, data.i, data.b, Number(data.n) || 0, data.c, data.tc)
  // Tennis and padel: the maker's picture of the game, and a guest's controls.
  const d = data as unknown as { rs?: RacketSnapshot; ri?: Record<string, unknown> }
  if (d.rs && mp.playing && racket?.online?.role === 'guest' && from === mp.seats[0]) racketIncoming = d.rs
  if (d.ri && mp.playing && racket?.online?.role === 'host') racketInput(from, d.ri)
}

/*
 * Network meter (the line under F). Three things are timed:
 *  - the round trip to the game server (Net.serverPings);
 *  - the round trip to each other player, the way every button press and every picture of the
 *    match travels: straight to them, or by the server when there is no direct connection;
 *  - on a guest, how regularly the maker's pictures of the match arrive (20 a second when all is
 *    well). A long gap is a stutter: everything on the field stands still for that long.
 */
const peerPings = new Map<string, number[]>()
const snapGaps: { at: number; gap: number }[] = []
window.setInterval(() => {
  if (!mp?.playing) return
  const targets = mp.role === 'host' ? mp.seats.slice(1).filter((id) => !mp?.left.has(id)) : [mp.seats[0]]
  for (const id of targets) sendTo(id, { pg: performance.now() })
}, 2000)

function networkLine(): string {
  if (!net.connected) return ''
  const ms = (list: number[]) => (list.length ? `${Math.round(list.reduce((a, b) => a + b, 0) / list.length)} ms (hoogste ${Math.round(Math.max(...list))})` : 'meten…')
  const parts = [`server ${ms(net.serverPings)}${net.edge ? ` via Cloudflare ${net.edge}` : ''}`]
  if (mp?.playing) {
    for (const [id, list] of peerPings) {
      const who = mp.room.members.find((p) => p.id === id)?.name ?? 'speler'
      if (mp.seats.includes(id) && !mp.left.has(id)) parts.push(`${id === mp.seats[0] ? 'maker ' : ''}${who} ${ms(list)} ${links?.direct(id) ? 'rechtstreeks' : 'via de server'}`)
    }
    if (mp.role === 'guest' && snapGaps.length) {
      const gaps = snapGaps.map((g) => g.gap)
      const avg = gaps.reduce((a, b) => a + b, 0) / gaps.length
      const stutters = gaps.filter((g) => g > 120).length
      parts.push(`beeld om de ${Math.round(avg)} ms (langste ${Math.round(Math.max(...gaps))} ms, ${stutters} ${stutters === 1 ? 'hapering' : 'haperingen'} in 5 s) · vloeiend gemaakt met ${Math.round(drawDelay)} ms buffer`)
    }
  }
  return `\nnetwerk: ${parts.join(' · ')}`
}

function leaveRoom(): void {
  mp = null
  away.clear()
  showWaiting([])
  closeVoice()
  closeLinks()
  lobby.setRoom(null, null)
}

function closeVoice(): void {
  voice?.close()
  voice = null
  lobby.setMic(false)
  hud.setMic(false)
}

async function toggleMic(): Promise<void> {
  if (!voice) return
  const on = await voice.toggleMic()
  // No permission or no microphone: say so on the button.
  const available = on || voice.micOn || voice.hasMic
  lobby.setMic(on, available)
  hud.setMic(on, available)
}

/**
 * Field, age category, opponent and difficulty of the room (the world is rebuilt when they differ).
 * `difficulty` null: the computer players of both teams at 'normal' (people against each other).
 */
function useSettings(game: GameMode, difficulty: DifficultyId | null, opponent: OpponentId, cat: CategoryId): void {
  const rebuild = MODE.indoor !== (game === 'indoor') || match.opponent.id !== opponent
  setGameMode(game)
  hud.selectMode(game)
  setCategory(cat)
  hud.selectCategory(cat)
  match.difficulty = difficulty ? DIFFICULTIES[difficulty] : VERSUS
  if (difficulty) hud.select(difficulty)
  match.setOpponent(OPPONENTS[opponent])
  hud.selectOpponent(opponent)
  if (rebuild) {
    rebuildWorld(OPPONENTS[opponent])
  }
}

function beginMultiplayer(room: RoomView, role: 'host' | 'guest', seat: number): void {
  mp = { role, room, playing: true, seat, seats: room.members.map((m) => m.id), left: new Set() }
  if (room.game === 'tennis' || room.game === 'padel') {
    // Tennis or padel together: its own match; the lobby and chat work as for hockey.
    peerPings.clear()
    lobby.hide()
    hud.setMultiplayer(true)
    hud.setMic(voice?.micOn ?? false)
    beginRacketOnline(room, role)
    const peers = room.members.filter((m) => m.id !== net.id).map((m) => m.name)
    hud.chat('', `${room.game === 'tennis' ? 'Tennis' : 'Padel'} met ${peers.length ? peers.join(', ') : 'je medespeler'} — Enter om te chatten`)
    if (role === 'host') reportEvent({ type: 'mp_start', multiplayer: room.mode })
    return
  }
  const people = room.mode !== 'coop'
  // Against each other (1 against 1 or 2 against 2): no computer opponent and no difficulty.
  // Each team is named after its players, and the computer team-mates play at 'normal'.
  useSettings(room.game, people ? null : room.difficulty, people ? 'leeuwen' : room.opponent, room.category in CATEGORIES ? room.category : 'u10')
  if (people) {
    match.homeName = teamName(room.members, 0)
    hud.setHomeName(teamShort(room.members, 0))
    match.setOpponent({ ...OPPONENTS.leeuwen, name: teamName(room.members, 1), short: teamShort(room.members, 1) })
    hud.setAwayName(teamShort(room.members, 1))
    hud.levelText = room.mode === 'duo' ? lineup(room).toUpperCase() : 'TEGEN ELKAAR'
    rebuildWorld(match.opponent)
  }
  // The other humans. The host steers them by seat; a guest learns them from the snapshots.
  match.others = role === 'host' ? room.members.slice(1).map((m) => ({ controlled: 0, team: m.team, charging: false, shotPower: 0, passCharging: false, passPower: 0, lift: 0 })) : []
  match.startMatch()
  actors.fit(match)
  remotes.clear()
  peerPings.clear()
  snapGaps.length = 0
  snapSeq = lastSnapSeq = eventSeq = lastEventSeq = inputSeq = claimCount = 0
  lastClaim = -1
  pressCounts.fill(0)
  recentEvents.length = 0
  drawBuffer.length = 0
  arrivalOffsets.length = 0
  arrivalJitter = 0
  drawDelay = 70
  away.clear()
  showWaiting([])
  // Someone who is already looking elsewhere when the match starts.
  window.setTimeout(focusChanged, 300)
  pending = null
  outEvents.length = 0
  snapAt = performance.now()
  lobby.hide()
  hud.setMultiplayer(true)
  hud.setMic(voice?.micOn ?? false)
  closeMenu()
  const peers = room.members.filter((m) => m.id !== net.id).map((m) => m.name)
  hud.chat('', `Wedstrijd met ${peers.length ? peers.join(', ') : 'je medespeler'} — Enter om te chatten`)
  if (role === 'host') reportEvent({ type: 'mp_start', mode: room.game, category: room.category, difficulty: room.difficulty, opponent: room.opponent, multiplayer: room.mode })
}

/** Back to playing alone, with the player's own settings. */
function endMultiplayer(): void {
  if (mp) mp.playing = false
  endRacket()
  match.others = []
  remotes.clear()
  hud.setMultiplayer(false)
  hud.levelText = null
  match.homeName = HOME_NAME
  hud.setHomeName(HOME_SHORT)
  useSettings(gameMode, selected, opponentId, categoryId)
  match.setOpponent(OPPONENTS[opponentId])
  hud.selectOpponent(opponentId)
  rebuildWorld(OPPONENTS[opponentId])
  match.startMatch()
  // New line-ups, and a different number of players when the age category changed.
  actors.fit(match)
  menuMode = 'start'
  hud.showMenu('start', selected)
}

function leaveMultiplayer(): void {
  net.send({ t: 'leave' })
  endMultiplayer()
  leaveRoom()
  openLobby()
}

/*
 * Messages on the direct connection can get lost or arrive out of order, and are never sent
 * again. So: every picture of the match has a number (an older one than the last shown is
 * dropped), the things that happened (whistle, pass, goal: SimEvent) are repeated in the next
 * pictures for 0.4 s with a number each, and a guest's button presses are sent as running counts
 * (the maker acts on the difference), not as "pressed just now".
 */
let snapSeq = 0
let lastSnapSeq = 0
let eventSeq = 0
let lastEventSeq = 0
const recentEvents: { id: number; at: number; e: SimEvent }[] = []
const EDGES = ['pass', 'passReleased', 'shoot', 'shootReleased', 'tackle', 'switchPlayer'] as const
/** Guest: how often each button was pressed this match, and the tackles that hit on this screen. */
const pressCounts = [0, 0, 0, 0, 0, 0]
let claimCount = 0
let lastClaim = -1
let inputSeq = 0

/*
 * Smooth drawing on a guest. The maker's pictures are made 50 ms apart but arrive unevenly (the
 * internet delays some more than others). Drawing each one the moment it arrives makes players
 * stutter. So the guest keeps the last pictures with the maker's time on each, and draws the
 * match a little in the past (`drawDelay`, about 60 ms on a good line), sliding evenly between
 * the two pictures around that moment. The delay grows by itself when arrivals get more uneven,
 * and when a picture is really late the movement is carried on for a moment instead of freezing.
 */
const drawBuffer: { t: number; p: number[]; b: number[] }[] = []
/** How much later than the maker's clock each recent picture arrived (ms); the smallest is "no delay". */
const arrivalOffsets: number[] = []
let arrivalJitter = 0
let drawDelay = 70

function beginGuestRender(now: number): void {
  const n = drawBuffer.length
  if (n < 2 || !arrivalOffsets.length) {
    match.beginRender(1)
    return
  }
  // The moment (on the maker's clock) to draw.
  const at = now - Math.min(...arrivalOffsets) - drawDelay
  let k = n - 2
  while (k > 0 && drawBuffer[k].t > at) k--
  const a = drawBuffer[k]
  const b = drawBuffer[k + 1]
  match.beginRenderBetween(a.p, a.b, b.p, b.b, (at - a.t) / Math.max(1, b.t - a.t))
}

function receiveSnapshot(s: NetSnapshot, seq: number, events: unknown, madeAt: number): void {
  // An older picture than the one on screen: too late, drop it.
  if (seq <= lastSnapSeq) return
  lastSnapSeq = seq
  s.ev = []
  if (Array.isArray(events)) {
    for (const item of events as [number, SimEvent][]) {
      if (!Array.isArray(item) || typeof item[0] !== 'number' || item[0] <= lastEventSeq) continue
      lastEventSeq = item[0]
      s.ev.push(item[1])
    }
  }
  const now = performance.now()
  snapGaps.push({ at: now, gap: now - snapAt })
  while (snapGaps.length && now - snapGaps[0].at > 5000) snapGaps.shift()
  snapGap += (Math.min(200, now - snapAt) - snapGap) * 0.2
  snapAt = now
  // Keep the picture for smooth drawing, and learn how unevenly they arrive.
  const last = drawBuffer[drawBuffer.length - 1]
  if (madeAt && (!last || madeAt > last.t)) {
    drawBuffer.push({ t: madeAt, p: s.p, b: s.b })
    if (drawBuffer.length > 12) drawBuffer.shift()
    const offset = now - madeAt
    if (arrivalOffsets.length) arrivalJitter += (offset - Math.min(...arrivalOffsets) - arrivalJitter) * 0.1
    arrivalOffsets.push(offset)
    if (arrivalOffsets.length > 100) arrivalOffsets.shift()
    const wanted = Math.max(60, Math.min(180, 58 + arrivalJitter * 2.5))
    // Change slowly: a sudden change would show as everyone speeding up or slowing down.
    drawDelay += (wanted - drawDelay) * 0.03
  }
  match.savePrevious()
  const changed = match.applySnapshot(s, mp?.seat ?? 1)
  for (const i of changed) actors.rebuild(i, match)
}

const emptyEdges = (): RemoteState['edges'] => ({ pass: false, passReleased: false, shoot: false, shootReleased: false, tackle: false, switchPlayer: false })

/** Host: a guest's latest buttons and stick (`from` is their id). */
function receiveInput(from: string, i: Record<string, unknown>, b: Record<string, unknown> | undefined, seq: number, counts: unknown, tackle: unknown): void {
  if (!mp || !mp.seats.includes(from) || mp.left.has(from)) return
  const flag = (k: string) => i[k] === true || i[k] === 1
  const state = remotes.get(from) ?? { actions: emptyActions(), basis: { fwdX: 1, fwdZ: 0, rightX: 0, rightZ: 1 }, edges: emptyEdges(), claim: -1, seq: 0, counts: [0, 0, 0, 0, 0, 0], claims: 0 }
  remotes.set(from, state)
  // An older message than the last one used: its stick position is out of date.
  if (seq <= state.seq) return
  state.seq = seq
  // Button presses: act on every press counted since the last message that arrived.
  if (Array.isArray(counts)) {
    EDGES.forEach((k, n) => {
      const c = Number(counts[n]) || 0
      if (c > state.counts[n]) state.edges[k] = true
      state.counts[n] = Math.max(state.counts[n], c)
    })
  }
  // A tackle that hit on the guest's screen: the player it took the ball from.
  if (Array.isArray(tackle)) {
    const [who, count] = tackle as number[]
    if (Number.isInteger(who) && who >= 0 && who < match.players.length && count > state.claims) state.claim = who
    state.claims = Math.max(state.claims, Number(count) || 0)
  }
  state.actions = {
    moveX: num(i.moveX),
    moveY: num(i.moveY),
    aimX: num(i.aimX),
    aimY: num(i.aimY),
    aimActive: flag('aimActive'),
    sprint: flag('sprint'),
    pass: false,
    passHeld: flag('passHeld'),
    passReleased: false,
    shoot: false,
    shootHeld: flag('shootHeld'),
    shootReleased: false,
    lift: num(i.lift, 0, 1),
    tackle: false,
    switchPlayer: false,
    toggleCamera: false,
    menu: false,
    device: i.device === 'gamepad' || i.device === 'touch' ? i.device : 'keyboard',
  }
  if (b) state.basis = { fwdX: num(b.fwdX), fwdZ: num(b.fwdZ), rightX: num(b.rightX), rightZ: num(b.rightZ) }
}

/**
 * Host: every guest's input for one simulation step, in seat order (each button press is used
 * once). A guest who sent nothing yet stands still; one who left gets null.
 */
function takeRemotes(): (RemoteInput | null)[] {
  if (!mp) return []
  return mp.seats.slice(1).map((id) => {
    if (mp?.left.has(id)) return null
    const state = remotes.get(id)
    if (!state) return { actions: emptyActions(), basis: { fwdX: 1, fwdZ: 0, rightX: 0, rightZ: 1 } }
    const actions = { ...state.actions, ...state.edges }
    const tackleClaim = state.claim
    state.edges = emptyEdges()
    state.claim = -1
    return { actions, basis: state.basis, tackleClaim }
  })
}

/** Guest: gather this frame's input; button presses are kept until they are sent. */
function gatherInput(a: InputActions): void {
  // A tackle is judged on this screen, as the guest sees the match (the host is ahead of it).
  if (a.tackle) {
    const hit = match.tackleTarget(match.controlled)
    if (hit >= 0) {
      lastClaim = hit
      claimCount++
    }
  }
  EDGES.forEach((k, n) => {
    if (a[k]) pressCounts[n]++
  })
  const p = pending
  pending = p
    ? { ...a, pass: a.pass || p.pass, passReleased: a.passReleased || p.passReleased, shoot: a.shoot || p.shoot, shootReleased: a.shootReleased || p.shootReleased, tackle: a.tackle || p.tackle, switchPlayer: a.switchPlayer || p.switchPlayer }
    : a
}

function sendInput(): void {
  if (!pending) return
  const r = (v: number) => Math.round(v * 100) / 100
  const a = pending
  const b = camera.basis
  if (!mp) return
  // What is held and where the stick points, plus the running counts of presses and tackle hits.
  sendTo(mp.seats[0], {
    i: { moveX: r(a.moveX), moveY: r(a.moveY), aimX: r(a.aimX), aimY: r(a.aimY), aimActive: a.aimActive, sprint: a.sprint, passHeld: a.passHeld, shootHeld: a.shootHeld, lift: r(a.lift), device: a.device },
    b: { fwdX: r(b.fwdX), fwdZ: r(b.fwdZ), rightX: r(b.rightX), rightZ: r(b.rightZ) },
    c: pressCounts,
    tc: [lastClaim, claimCount],
    n: ++inputSeq,
  })
  pending = null
}

if (import.meta.env.DEV) (window as unknown as { mpDebug?: () => unknown }).mpDebug = () => ({ mp, voice, direct: mp ? mp.seats.filter((id) => links?.direct(id)) : [] })

/** Statistics for the admin page: goals and finished matches (the host counts multiplayer ones). */
let lastPhase = match.phase
function reportMatch(): void {
  if ((mp?.playing && mp.role === 'guest') || match.training) return
  for (const e of match.events) if (e.kind === 'whistle' && e.signal === 'goal') reportEvent({ type: 'goal' })
  if (match.phase === 'full' && lastPhase !== 'full') reportEvent({ type: 'match_end' })
  lastPhase = match.phase
}

const aimRay = new THREE.Raycaster()
const aimScreen = new THREE.Vector2()
const aimGround = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
const aimSpot = new THREE.Vector3()

/**
 * Aiming with the mouse (computer): while a pass or shot is charged, and on release, the ball goes
 * towards the spot on the field under the mouse pointer. The body keeps facing where it runs; the
 * stick and the arrow show the aim. It goes through the same aim input as the right stick on a
 * controller (also to the host online). Running stays on the keys, and keyboard-only play (mouse
 * untouched) is unchanged.
 */
function aimWithMouse(a: InputActions): void {
  match.mouseAim = null
  const striking = a.pass || a.passHeld || a.passReleased || a.shoot || a.shootHeld || a.shootReleased
  if (!striking || a.device !== 'keyboard') return
  const pointer = controls.aimPointer()
  if (!pointer) return
  const rect = canvas.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return
  aimScreen.set(((pointer.x - rect.left) / rect.width) * 2 - 1, -((pointer.y - rect.top) / rect.height) * 2 + 1)
  aimRay.setFromCamera(aimScreen, camera.camera)
  if (!aimRay.ray.intersectPlane(aimGround, aimSpot)) return
  const me = match.players[match.controlled]
  const dx = aimSpot.x - me.x
  const dz = aimSpot.z - me.z
  const d = Math.hypot(dx, dz)
  // Pointing at the player themselves gives no direction: keep where they face.
  if (d < 0.5) return
  // Into the camera's frame, as a stick would give it (the sim turns it back with the same basis).
  const b = camera.basis
  a.aimX = (dx * b.rightX + dz * b.rightZ) / d
  a.aimY = (dx * b.fwdX + dz * b.fwdZ) / d
  a.aimActive = true
  // For drawing: the stick and the arrow turn towards it, the body keeps running.
  match.mouseAim = Math.atan2(dz, dx)
}

let last = performance.now()
let acc = 0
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

function frame(now: number): void {
  // Slowest devices: draw every other screen refresh (the match still runs at full speed).
  if (!quality.shouldDraw(now)) {
    requestAnimationFrame(frame)
    return
  }
  const frameMs = now - last
  const t0 = performance.now()
  const dt = Math.min(0.05, (now - last) / 1000) * debug.timeScale
  last = now
  let actions = controls.sample()
  if (racket) {
    // Tennis or padel: its own little loop; the hockey match waits.
    racketFrame(dt, actions)
    const t1 = performance.now()
    post.render()
    perfReport(now, frameMs, t1 - t0, performance.now() - t1, 0)
    if (menuMode === null) quality.sample(now, frameMs)
    requestAnimationFrame(frame)
    return
  }
  aimWithMouse(actions)
  touch.setVisible(menuMode === null && !replay.playing)
  const online = mp?.playing ? mp.role : null
  if (performance.now() - replayEndedAt < 200) {
    actions.menu = false
    actions.toggleCamera = false
  }
  // Replay: the match stands still meanwhile; a button press skips it.
  if (replay.playing) {
    if (actions.pass || actions.shoot || actions.tackle || actions.switchPlayer || actions.menu || actions.toggleCamera) stopReplay()
    else if (!replay.update(dt)) stopReplay()
  }

  if (online === 'guest') {
    // The host runs the match; here only the input goes out and the state comes in.
    if (menuMode !== null) menuInput(actions)
    else if (actions.menu) openPause()
    if (actions.toggleCamera && menuMode === null) match.cameraMode = match.cameraMode === 'side' ? 'broadcast' : match.cameraMode === 'broadcast' ? 'pro' : 'side'
    gatherInput(menuMode !== null || hud.chatting ? emptyActions() : swallowButtons(actions))
    sendClock += dt
    if (sendClock >= 1 / 30) {
      sendClock = 0
      sendInput()
    }
  } else if ((menuMode !== null || replay.playing) && online !== 'host') {
    if (menuMode !== null) menuInput(actions)
    acc = 0
  } else {
    if (menuMode !== null) menuInput(actions)
    else if (actions.menu) openPause()
    // Online the match goes on while the menu is open (the other player keeps playing).
    actions = menuMode !== null || hud.chatting ? emptyActions() : withCarry(swallowButtons(actions))
    acc += dt
    // Online: the match waits while a player is looking away.
    if (online === 'host' && away.size) acc = 0
    let guard = 0
    while (acc >= STEP && guard < 5) {
      match.savePrevious()
      if (online === 'host') match.step(STEP, actions, camera.basis, takeRemotes())
      else match.step(STEP, actions, camera.basis)
      actions = muteEdges(actions)
      acc -= STEP
      guard++
    }
    carry = guard === 0 ? actions : null
  }
  if (online === 'host') {
    for (const e of match.events) outEvents.push(e)
    sendClock += dt
    if (sendClock >= 0.05) {
      sendClock = 0
      const nowMs = performance.now()
      for (const e of outEvents) recentEvents.push({ id: ++eventSeq, at: nowMs, e })
      outEvents.length = 0
      while (recentEvents.length && nowMs - recentEvents[0].at > 400) recentEvents.shift()
      // `t`: the maker's clock at this picture, so a guest can draw them evenly spaced however unevenly they arrive.
      const picture = { s: match.makeSnapshot([]), n: ++snapSeq, e: recentEvents.map((x) => [x.id, x.e]), t: Math.round(nowMs) }
      const text = JSON.stringify(picture)
      for (const id of mp?.seats.slice(1) ?? []) {
        if (mp?.left.has(id)) continue
        if (!links?.send(id, text)) net.relay(picture, id)
      }
    }
  }
  reportMatch()
  // Solo matches keep the last seconds for a replay after a goal or foul.
  if (online === null && !match.training && !replay.playing && menuMode === null) {
    replay.record(match)
    if (replay.due(match)) startReplay()
  }
  if (replay.playing) for (const e of replay.view.events) sound.onEvent(e)
  haptics.watch(controls.lastDevice)
  for (const e of match.events) {
    sound.onEvent(e)
    haptics.onEvent(e, match, controls.lastDevice)
  }
  // Zoom only while playing; asks made in a menu (scrolling a list) are dropped.
  const zoom = controls.takeZoom(dt)
  if (menuMode === null && zoom !== 0) camera.zoomBy(zoom)
  // Draw players and ball between the last two simulation steps (smooth on fast screens).
  // Keep the best training lap between sessions.
  if (match.training && match.bestLap !== null && String(match.bestLap) !== localStorage.getItem(bestLapKey())) {
    localStorage.setItem(bestLapKey(), String(match.bestLap))
  }
  // During a replay the recorded copy of the match is drawn instead of the live one.
  const shown = replay.playing ? replay.view : match
  if (replay.playing) shown.beginRender(replay.alpha())
  else if (online === 'guest') beginGuestRender(performance.now())
  else match.beginRender(menuMode !== null && !online ? 1 : acc / STEP)
  const ta = performance.now()
  actors.sync(shown, replay.playing ? dt * replay.speed : dt)
  const playersMs = performance.now() - ta
  if (replay.playing) {
    camera.replay(shown, dt, replay.spot, replayJustStarted)
    replayJustStarted = false
  } else if (debug.cam) {
    const [x, y, z, tx, ty, tz] = debug.cam
    const p = match.players[match.controlled]
    camera.camera.position.set(p.x + x, y, p.z + z)
    camera.camera.lookAt(p.x + tx, ty, p.z + tz)
  } else if (menuMode === 'start' && !online) {
    // Start menu: an aerial view of the whole ground behind the menu.
    camera.overview(dt)
  } else camera.update(match, dt, actors.umpireFocus())
  actors.setCamera(camera.camera.position)
  world.update(dt, shown, camera.camera)
  hud.update(match, controls.lastDevice, controls.padConnected)
  const t1 = performance.now()
  post.render()
  shown.endRender()
  const t2 = performance.now()
  perfReport(now, frameMs, t1 - t0, t2 - t1, playersMs)
  if (menuMode === null) quality.sample(now, frameMs)
  requestAnimationFrame(frame)
}

// The page opens on the start menu: begin straight in the aerial view. WebGPU starts in the
// background; the first frame waits until it can draw, and falls back to WebGL if it cannot.
camera.overview(0)
rendererReady.then(() => requestAnimationFrame(frame), fallBackToWebgl)
