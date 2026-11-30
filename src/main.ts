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
import { adviseGpu, rendererName } from './render/gpu'
import { Post } from './render/post'
import { setGameMode, type GameMode } from './sim/pitch'
import { loadBodyTemplate } from './render/body'
import { Sound } from './render/audio'
import { Replay } from './render/replay'
import { emptyActions, type Basis, type InputActions } from './sim/types'
import { Net, reportEvent, type NetMessage, type RoomView } from './net/net'
import { Voice } from './net/voice'
import { Lobby } from './net/lobby'
import type { NetSnapshot, SimEvent } from './sim/match'
import { MODE } from './sim/pitch'
import { HOME_NAME, HOME_SHORT } from './sim/player'

const STEP = 1 / 60
const STORAGE_KEY = 'fieldhockey.difficulty'
const OPPONENT_KEY = 'fieldhockey.opponent'
const MODE_KEY = 'fieldhockey.mode'
// Outdoor or indoor: the field size and rules switch before anything is built.
let gameMode: GameMode = localStorage.getItem(MODE_KEY) === 'indoor' ? 'indoor' : 'outdoor'
setGameMode(gameMode)

const app = document.querySelector('#app') as HTMLElement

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
})
const canvas = hud.canvas()
// Soft darkening towards the screen edges, as on TV. Plain CSS above the canvas and below the
// HUD: the browser blends it in, the 3D drawing doesn't change.
const vignette = document.createElement('div')
vignette.className = 'vignette'
canvas.insertAdjacentElement('afterend', vignette)
// Computers with a separate graphics card: ask for that one rather than the chip built into the
// processor (browsers on laptops with both otherwise often pick the weaker, energy-saving one).
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: isTouchDevice() ? 'default' : 'high-performance' })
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
      actors.useBodies(t, match)
      hud.setLoading(null)
    })
    .catch((err) => {
      console.error('Player model could not be loaded, keeping simple players.', err)
      hud.setLoading(null)
    })
}
const post = new Post(renderer, scene, camera.camera)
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
  const failures = runSimTests()
  document.body.dataset.sim = failures.length ? failures.join('|') : 'ok'
  const debugWindow = window as unknown as { match?: Match; debug?: typeof debug; actors?: Actors }
  debugWindow.match = match
  debugWindow.debug = debug
  debugWindow.actors = actors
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

function startMatch(): void {
  if (mp?.playing) return
  match.difficulty = DIFFICULTIES[selected]
  match.startMatch()
  replay.reset()
  closeMenu()
  fullscreen.again()
  reportEvent({ type: 'match_start', mode: gameMode, difficulty: selected, opponent: opponentId })
}

/** Best training lap per course: the hall's course is much shorter than the field's. */
const bestLapKey = (): string => (gameMode === 'indoor' ? 'fieldhockey.bestLap.indoor' : 'fieldhockey.bestLap')

function startTraining(): void {
  match.difficulty = DIFFICULTIES[selected]
  match.startTraining()
  replay.reset()
  const best = Number(localStorage.getItem(bestLapKey()))
  match.bestLap = best > 0 ? best : null
  closeMenu()
  fullscreen.again()
  reportEvent({ type: 'training_start', mode: gameMode, difficulty: selected })
}

function resume(): void {
  if (menuMode === 'pause') {
    closeMenu()
    fullscreen.again()
  }
}

function openPause(): void {
  menuMode = 'pause'
  hud.showMenu('pause', selected)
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
    else if (!hud.loading) startMatch()
  } else if (event.code === 'KeyR' && menuMode === 'pause') startMatch()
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
    else startMatch()
  }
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
  gpu ??= rendererName(renderer.getContext())
  return gpu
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
kwaliteit ${quality.level < 0 ? 'ultra' : quality.level}${quality.locked ? ' (vast)' : ` (auto: ${quality.reason})`} · scherm ${hz ? `~${hz.toFixed(0)} Hz` : '?'} · ${renderer.domElement.width}x${renderer.domElement.height}px · ${gpuName()}`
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

// Drawing with the processor's built-in chip while a separate card sits unused (or without any
// graphics hardware): explain in the menu how to switch, until the player closes the notice.
const GPU_HINT_KEY = 'fieldhockey.gpuHintHidden'
if (!isTouchDevice()) {
  void adviseGpu(renderer.getContext()).then((advice) => {
    if (advice && localStorage.getItem(GPU_HINT_KEY) !== advice.renderer) {
      hud.showGpuAdvice(advice, () => localStorage.setItem(GPU_HINT_KEY, advice.renderer))
    }
  })
}

/*
 * Multiplayer. The player who made the room (host) runs the match; 20 times a second it sends
 * the state to the other player (guest), who shows it and sends back their buttons and stick.
 * Everything goes through the game server's WebSocket; voice goes directly between the two.
 */
interface MpState {
  role: 'host' | 'guest'
  room: RoomView
  playing: boolean
}
let mp: MpState | null = null
const net = new Net()
let voice: Voice | null = null
/** Host: events since the last snapshot. Guest: when the last snapshot arrived and the usual gap. */
const outEvents: SimEvent[] = []
let sendClock = 0
let snapAt = 0
let snapGap = 50
/** Host: the guest's latest input; button presses are kept until a simulation step used them. */
let remote: InputActions = emptyActions()
let remoteBasis: Basis = { fwdX: 1, fwdZ: 0, rightX: 0, rightZ: 1 }
const remoteEdges = { pass: false, passReleased: false, shoot: false, shootReleased: false, tackle: false, switchPlayer: false }
/** Guest: input gathered since the last send. */
let pending: InputActions | null = null

const lobby = new Lobby(app, {
  onConnect: (name) => connect(name),
  onCreate: (settings) => net.send({ t: 'create', ...settings }),
  onJoin: (room) => net.send({ t: 'join', room }),
  onLeave: () => {
    net.send({ t: 'leave' })
    leaveRoom()
  },
  onStart: () => net.send({ t: 'start' }),
  onChat: (text) => net.send({ t: 'chat', text }),
  onMic: () => void toggleMic(),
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
  hud.hideMenu()
  lobby.preset(gameMode, selected, opponentId)
  lobby.show()
  const name = localStorage.getItem('fieldhockey.name')
  if (!net.connected && name) connect(name)
}

const num = (v: unknown, lo = -1, hi = 1) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0)

net.on('lobby', (m: NetMessage) => lobby.setRooms(m.rooms ?? [], m.online ?? 0))
net.on('room', (m) => {
  const room = m.room as RoomView
  const role = m.you as 'host' | 'guest'
  mp = { role, room, playing: mp?.playing ?? false }
  lobby.setRoom(room, role)
  const together = room.guest !== null
  lobby.setMicVisible(together)
  if (together && !voice) voice = new Voice((data) => net.relay({ v: data }), role === 'guest')
  if (!together) closeVoice()
})
net.on('started', (m) => beginMultiplayer(m.room as RoomView, m.you as 'host' | 'guest'))
net.on('peer_left', (m) => {
  if (mp?.playing) {
    endMultiplayer()
    openLobby()
  }
  lobby.chat('', `${m.name} heeft de kamer verlaten.`, true)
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
net.on('relay', (m) => {
  const data = m.data as { v?: unknown; s?: NetSnapshot; i?: Record<string, unknown>; b?: Record<string, unknown> } | null
  if (!data || !mp) return
  if (data.v && voice) void voice.onSignal(data.v as Parameters<Voice['onSignal']>[0])
  if (data.s && mp.playing && mp.role === 'guest') receiveSnapshot(data.s)
  if (data.i && mp.playing && mp.role === 'host') receiveInput(data.i, data.b)
})

function leaveRoom(): void {
  mp = null
  closeVoice()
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

/** Field, opponent and difficulty of the room (the world is rebuilt when they differ). */
/** `difficulty` null: the computer players of both teams at 'normal' (two people against each other). */
function useSettings(game: GameMode, difficulty: DifficultyId | null, opponent: OpponentId): void {
  const rebuild = MODE.indoor !== (game === 'indoor') || match.opponent.id !== opponent
  setGameMode(game)
  hud.selectMode(game)
  match.difficulty = difficulty ? DIFFICULTIES[difficulty] : VERSUS
  if (difficulty) hud.select(difficulty)
  match.setOpponent(OPPONENTS[opponent])
  hud.selectOpponent(opponent)
  if (rebuild) {
    rebuildWorld(OPPONENTS[opponent])
  }
}

function beginMultiplayer(room: RoomView, role: 'host' | 'guest'): void {
  mp = { role, room, playing: true }
  const versus = room.mode === 'versus'
  // Against each other: no computer opponent and no difficulty. Each team is named after its
  // player, and both teams' computer team-mates play at 'normal'.
  useSettings(room.game, versus ? null : room.difficulty, versus ? 'leeuwen' : room.opponent)
  if (versus) {
    const host = (room.host?.name ?? 'Speler 1').trim() || 'Speler 1'
    const guest = (room.guest?.name ?? 'Gast').trim() || 'Gast'
    match.homeName = `Team ${host}`
    hud.setHomeName(host.slice(0, 3).toUpperCase())
    match.setOpponent({ ...OPPONENTS.leeuwen, name: `Team ${guest}`, short: guest.slice(0, 3).toUpperCase() })
    hud.setAwayName(guest.slice(0, 3).toUpperCase())
    hud.levelText = 'TEGEN ELKAAR'
    rebuildWorld(match.opponent)
  }
  // The other human: on the host, the guest (opponent team in versus); on the guest, the host.
  match.human2 = { controlled: 0, team: role === 'host' && versus ? 1 : 0, charging: false, shotPower: 0, passCharging: false, passPower: 0, lift: 0 }
  match.startMatch()
  remote = emptyActions()
  pending = null
  outEvents.length = 0
  snapAt = performance.now()
  lobby.hide()
  hud.setMultiplayer(true)
  hud.setMic(voice?.micOn ?? false)
  closeMenu()
  const peer = role === 'host' ? room.guest?.name : room.host?.name
  hud.chat('', `Wedstrijd met ${peer ?? 'je medespeler'} — Enter om te chatten`)
  if (role === 'host') reportEvent({ type: 'mp_start', mode: room.game, difficulty: room.difficulty, opponent: room.opponent, multiplayer: room.mode })
}

/** Back to playing alone, with the player's own settings. */
function endMultiplayer(): void {
  if (mp) mp.playing = false
  match.human2 = null
  hud.setMultiplayer(false)
  hud.levelText = null
  match.homeName = HOME_NAME
  hud.setHomeName(HOME_SHORT)
  useSettings(gameMode, selected, opponentId)
  match.setOpponent(OPPONENTS[opponentId])
  hud.selectOpponent(opponentId)
  rebuildWorld(OPPONENTS[opponentId])
  match.startMatch()
  // New line-ups: rebuild every model.
  match.players.forEach((_, i) => actors.rebuild(i, match))
  menuMode = 'start'
  hud.showMenu('start', selected)
}

function leaveMultiplayer(): void {
  net.send({ t: 'leave' })
  endMultiplayer()
  leaveRoom()
  openLobby()
}

function receiveSnapshot(s: NetSnapshot): void {
  const now = performance.now()
  snapGap += (Math.min(200, now - snapAt) - snapGap) * 0.2
  snapAt = now
  match.savePrevious()
  const changed = match.applySnapshot(s)
  for (const i of changed) actors.rebuild(i, match)
}

function receiveInput(i: Record<string, unknown>, b: Record<string, unknown> | undefined): void {
  const flag = (k: string) => i[k] === true || i[k] === 1
  remote = {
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
  for (const k of Object.keys(remoteEdges) as (keyof typeof remoteEdges)[]) if (flag(k)) remoteEdges[k] = true
  if (b) remoteBasis = { fwdX: num(b.fwdX), fwdZ: num(b.fwdZ), rightX: num(b.rightX), rightZ: num(b.rightZ) }
}

/** Host: the guest's input for one simulation step (each button press is used once). */
function takeRemote(): InputActions {
  const a = { ...remote, ...remoteEdges }
  for (const k of Object.keys(remoteEdges) as (keyof typeof remoteEdges)[]) remoteEdges[k] = false
  return a
}

/** Guest: gather this frame's input; button presses are kept until they are sent. */
function gatherInput(a: InputActions): void {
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
  net.relay({
    i: { ...a, moveX: r(a.moveX), moveY: r(a.moveY), aimX: r(a.aimX), aimY: r(a.aimY), lift: r(a.lift), toggleCamera: false, menu: false },
    b: { fwdX: r(b.fwdX), fwdZ: r(b.fwdZ), rightX: r(b.rightX), rightZ: r(b.rightZ) },
  })
  pending = null
}

if (import.meta.env.DEV) (window as unknown as { mpDebug?: () => unknown }).mpDebug = () => ({ mp, voice })

/** Statistics for the admin page: goals and finished matches (the host counts multiplayer ones). */
let lastPhase = match.phase
function reportMatch(): void {
  if ((mp?.playing && mp.role === 'guest') || match.training) return
  for (const e of match.events) if (e.kind === 'whistle' && e.signal === 'goal') reportEvent({ type: 'goal' })
  if (match.phase === 'full' && lastPhase !== 'full') reportEvent({ type: 'match_end' })
  lastPhase = match.phase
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
    let guard = 0
    while (acc >= STEP && guard < 5) {
      match.savePrevious()
      if (online === 'host') match.step(STEP, actions, camera.basis, takeRemote(), remoteBasis)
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
      net.relay({ s: match.makeSnapshot(outEvents) })
      outEvents.length = 0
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
  else match.beginRender(online === 'guest' ? (now - snapAt) / snapGap : menuMode !== null && !online ? 1 : acc / STEP)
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

// The page opens on the start menu: begin straight in the aerial view.
camera.overview(0)
requestAnimationFrame(frame)
