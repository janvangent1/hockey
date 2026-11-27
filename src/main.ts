import './style.css'
import * as THREE from 'three'
import { MatchCamera } from './camera/cameras'
import { Controls, muteEdges } from './input/controls'
import { Hud, type MenuMode } from './render/hud'
import { Actors } from './render/actors'
import { buildWorld, VENUES, VENUE_ORDER, type VenueId, type World } from './render/world'
import { Match } from './sim/match'
import { runSimTests } from './sim/simtest'
import { DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyId } from './sim/difficulty'
import { OPPONENTS, OPPONENT_ORDER, type OpponentId } from './sim/teams'
import { Post } from './render/post'
import { loadBodyTemplate } from './render/body'
import type { InputActions } from './sim/types'

const STEP = 1 / 60
const STORAGE_KEY = 'fieldhockey.difficulty'
const VENUE_KEY = 'fieldhockey.venue'
const OPPONENT_KEY = 'fieldhockey.opponent'

const app = document.querySelector('#app') as HTMLElement

/** Dev-only hooks for inspecting animation: a fixed camera and slow motion. */
const debug: { cam: number[] | null; timeScale: number } = { cam: null, timeScale: 1 }

let menuMode: MenuMode | null = 'start'
let selected: DifficultyId = loadDifficulty()
let venue: VenueId = loadVenue()
let opponentId: OpponentId = loadOpponent()

function loadOpponent(): OpponentId {
  const saved = localStorage.getItem(OPPONENT_KEY)
  return saved && saved in OPPONENTS ? (saved as OpponentId) : 'leeuwen'
}

function loadVenue(): VenueId {
  const saved = localStorage.getItem(VENUE_KEY)
  return saved && saved in VENUES ? (saved as VenueId) : 'club'
}

function loadDifficulty(): DifficultyId {
  const saved = localStorage.getItem(STORAGE_KEY)
  return saved && saved in DIFFICULTIES ? (saved as DifficultyId) : 'normal'
}

const hud = new Hud(app, {
  onSelect: (id) => select(id),
  onVenue: (id) => selectVenue(id),
  onOpponent: (id) => selectOpponent(id),
  onPause: () => {
    if (menuMode === null) openPause()
  },
  onStart: () => startMatch(),
  onResume: () => resume(),
})
const canvas = hud.canvas()
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
// Sharp enough on high-DPI screens without drawing 4x the pixels.
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25))
renderer.outputColorSpace = THREE.SRGBColorSpace
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 0.92
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFShadowMap

const scene = new THREE.Scene()
let world: World = buildWorld(scene, venue, OPPONENTS[opponentId])
hud.selectVenue(venue)
const match = new Match()
match.difficulty = DIFFICULTIES[selected]
match.setOpponent(OPPONENTS[opponentId])
hud.selectOpponent(opponentId)
const actors = new Actors(scene, match)
const camera = new MatchCamera()
// The rigged player model loads in the background; until then the simple players are shown.
// Add ?simpel to the address to keep the simple players (for slow computers or comparing).
if (!new URLSearchParams(location.search).has('simpel')) {
  loadBodyTemplate()
    .then((t) => actors.useBodies(t, match))
    .catch((err) => console.error('Player model could not be loaded, keeping simple players.', err))
}
const post = new Post(renderer, scene, camera.camera)
const controls = new Controls()

if (import.meta.env.DEV) {
  const failures = runSimTests()
  document.body.dataset.sim = failures.length ? failures.join('|') : 'ok'
  const debugWindow = window as unknown as { match?: Match; debug?: typeof debug }
  debugWindow.match = match
  debugWindow.debug = debug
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
  selected = id
  localStorage.setItem(STORAGE_KEY, id)
  hud.select(id)
  // Changing difficulty from the pause menu takes effect straight away.
  match.difficulty = DIFFICULTIES[id]
}

function selectVenue(id: VenueId): void {
  if (id === venue) return
  venue = id
  localStorage.setItem(VENUE_KEY, id)
  hud.selectVenue(id)
  world.dispose()
  world = buildWorld(scene, id, OPPONENTS[opponentId])
}

function selectOpponent(id: OpponentId): void {
  if (id === opponentId) return
  opponentId = id
  localStorage.setItem(OPPONENT_KEY, id)
  hud.selectOpponent(id)
  match.setOpponent(OPPONENTS[id])
  // Boards and crowd show the opponent's colours.
  world.dispose()
  world = buildWorld(scene, venue, OPPONENTS[id])
}

function cycleOpponent(): void {
  selectOpponent(OPPONENT_ORDER[(OPPONENT_ORDER.indexOf(opponentId) + 1) % OPPONENT_ORDER.length])
}

function toggleVenue(): void {
  selectVenue(VENUE_ORDER[(VENUE_ORDER.indexOf(venue) + 1) % VENUE_ORDER.length])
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
  match.difficulty = DIFFICULTIES[selected]
  match.startMatch()
  closeMenu()
}

function resume(): void {
  if (menuMode === 'pause') closeMenu()
}

function openPause(): void {
  menuMode = 'pause'
  hud.showMenu('pause', selected)
}

window.addEventListener('keydown', (event) => {
  if (menuMode === null) return
  if (event.repeat) return
  if (event.code === 'ArrowLeft' || event.code === 'KeyA') cycle(-1)
  else if (event.code === 'ArrowRight' || event.code === 'KeyD') cycle(1)
  else if (event.code === 'Digit1' || event.code === 'Numpad1') select('easy')
  else if (event.code === 'Digit2' || event.code === 'Numpad2') select('normal')
  else if (event.code === 'Digit3' || event.code === 'Numpad3') select('hard')
  else if (event.code === 'KeyV') toggleVenue()
  else if (event.code === 'KeyT') cycleOpponent()
  else if (event.code === 'Enter' || event.code === 'Space') {
    event.preventDefault()
    if (menuMode === 'pause') resume()
    else startMatch()
  } else if (event.code === 'KeyR' && menuMode === 'pause') startMatch()
  // Escape is handled in the frame loop through the 'menu' action.
})

hud.showMenu('start', selected)

let padStickLatch = 0
function menuInput(actions: InputActions): void {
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
  if (actions.switchPlayer || actions.toggleCamera) toggleVenue()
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
  perfBox.textContent = text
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
  const frameMs = now - last
  const t0 = performance.now()
  const dt = Math.min(0.05, (now - last) / 1000) * debug.timeScale
  last = now
  let actions = controls.sample()

  if (menuMode !== null) {
    menuInput(actions)
    acc = 0
  } else {
    if (actions.menu) {
      openPause()
    } else {
      actions = withCarry(swallowButtons(actions))
      acc += dt
      let guard = 0
      while (acc >= STEP && guard < 5) {
        match.step(STEP, actions, camera.basis)
        actions = muteEdges(actions)
        acc -= STEP
        guard++
      }
      carry = guard === 0 ? actions : null
    }
  }
  const ta = performance.now()
  actors.sync(match, dt)
  const playersMs = performance.now() - ta
  if (debug.cam) {
    const [x, y, z, tx, ty, tz] = debug.cam
    const p = match.players[match.controlled]
    camera.camera.position.set(p.x + x, y, p.z + z)
    camera.camera.lookAt(p.x + tx, ty, p.z + tz)
  } else camera.update(match, dt)
  world.update(dt, match, camera.camera)
  hud.update(match, controls.lastDevice, controls.padConnected)
  const t1 = performance.now()
  post.render()
  const t2 = performance.now()
  perfReport(now, frameMs, t1 - t0, t2 - t1, playersMs)
  requestAnimationFrame(frame)
}

camera.update(match, 0)
requestAnimationFrame(frame)
