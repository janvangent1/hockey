import * as THREE from 'three'
import { GFX } from './gfx'
import type { Match } from '../sim/match'
import { MODE, PITCH } from '../sim/pitch'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { css, type OpponentTeam } from '../sim/teams'
import { WEATHER } from '../sim/weather'
import { Rain } from './rain'

export type VenueId = 'gantoise' | 'hall'

interface Venue {
  id: VenueId
  label: string
  blurb: string
  turfA: string
  turfB: string
  runoff: number
  surround: number
  skyTop: number
  skyHorizon: number
  fog: number
  sun: number
  sunIntensity: number
  sunPos: [number, number, number]
  hemi: number
  hemiIntensity: number
  boardBg: string
  boardAccent: string
  /** Text colour on the boards. */
  boardFg: string
}

/** Venue colours and light. Tweak these to restyle a ground. */
export const VENUES: Record<VenueId, Venue> = {
  gantoise: {
    id: 'gantoise',
    label: 'Gantoise',
    blurb: 'Het Gantoise-stadion: blauw veld, clubhuis en tribune',
    turfA: '#1e60d4',
    turfB: '#1b59c6',
    runoff: 0x1a54bd,
    surround: 0x5b8a4a,
    skyTop: 0x2f78d6,
    skyHorizon: 0xd8e9f6,
    fog: 0xcfe0ee,
    sun: 0xfff6e8,
    sunIntensity: 2.4,
    sunPos: [-30, 62, -34],
    hemi: 0xdbeaff,
    hemiIntensity: 1.1,
    boardBg: '#ffffff',
    boardAccent: '#1e60d4',
    boardFg: '#14325a',
  },

  hall: {
    id: 'hall',
    label: 'Blaashal',
    blurb: 'Zaalhockey in de opblaashal',
    turfA: '#2f7ad9',
    turfB: '#2f7ad9',
    runoff: 0xd9d2c3,
    surround: 0xcfc8b8,
    skyTop: 0x2f78d6,
    skyHorizon: 0xeef3f7,
    fog: 0xeef3f7,
    sun: 0xffffff,
    sunIntensity: 1.6,
    sunPos: [4, 60, 8],
    hemi: 0xffffff,
    hemiIntensity: 1.5,
    boardBg: '#ffffff',
    boardAccent: '#1e60d4',
    boardFg: '#14325a',
  },
}


const NORTH = 0x6cc0f0 // Gantoise light blue
/** Opponent colour, set by buildWorld. */
let HARBOUR = 0xd62839
let OPP_TEXT = 'TEGENSTANDER'
let OPP_FG = '#ffffff'

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function std(color: number, roughness = 0.8, metalness = 0): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness })
}

function canvas2d(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')
  if (!g) throw new Error('canvas')
  return [c, g]
}

function noisePattern(ctx: CanvasRenderingContext2D, seed: number): CanvasPattern {
  const size = 256
  const [c, g] = canvas2d(size, size)
  const img = g.createImageData(size, size)
  const rand = mulberry32(seed)
  for (let i = 0; i < img.data.length; i += 4) {
    const v = rand() * 255
    img.data[i] = v
    img.data[i + 1] = v
    img.data[i + 2] = v
    img.data[i + 3] = 255
  }
  g.putImageData(img, 0, 0)
  const pattern = ctx.createPattern(c, 'repeat')
  if (!pattern) throw new Error('pattern')
  return pattern
}

function pitchTexture(v: Venue): THREE.CanvasTexture {
  const width = 4096
  const height = Math.round((width * PITCH.width) / PITCH.length)
  const [canvas, ctx] = canvas2d(width, height)

  if (MODE.indoor) {
    // Indoor sports floor: interlocking tiles.
    ctx.fillStyle = v.turfA
    ctx.fillRect(0, 0, width, height)
    const tile = (width / PITCH.length) * 0.5
    ctx.strokeStyle = 'rgba(0,0,40,0.16)'
    ctx.lineWidth = 2
    ctx.beginPath()
    for (let x = 0; x < width; x += tile) {
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
    }
    for (let y = 0; y < height; y += tile) {
      ctx.moveTo(0, y)
      ctx.lineTo(width, y)
    }
    ctx.stroke()
  }
  // Bands across the pitch, then a fine grain so the turf isn't flat.
  const bands = 16
  for (let i = 0; i < bands; i++) {
    ctx.fillStyle = i % 2 === 0 ? v.turfA : v.turfB
    ctx.fillRect(Math.floor((i * width) / bands), 0, Math.ceil(width / bands) + 1, height)
  }
  ctx.globalAlpha = 0.06
  ctx.globalCompositeOperation = 'overlay'
  ctx.fillStyle = noisePattern(ctx, 3)
  ctx.fillRect(0, 0, width, height)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'

  const xOf = (x: number) => ((x + PITCH.halfL) / PITCH.length) * width
  const yOf = (z: number) => ((PITCH.halfW - z) / PITCH.width) * height
  const ppm = width / PITCH.length
  ctx.strokeStyle = 'rgba(255,255,255,0.96)'
  ctx.lineWidth = Math.max(4, 0.075 * ppm)
  ctx.lineCap = 'butt'

  const line = (x1: number, z1: number, x2: number, z2: number) => {
    ctx.beginPath()
    ctx.moveTo(xOf(x1), yOf(z1))
    ctx.lineTo(xOf(x2), yOf(z2))
    ctx.stroke()
  }

  const inset = ctx.lineWidth / 2
  ctx.strokeRect(inset, inset, width - inset * 2, height - inset * 2)
  line(0, -PITCH.halfW, 0, PITCH.halfW)
  if (!MODE.indoor) {
    line(PITCH.halfL - PITCH.area23, -PITCH.halfW, PITCH.halfL - PITCH.area23, PITCH.halfW)
    line(-PITCH.halfL + PITCH.area23, -PITCH.halfW, -PITCH.halfL + PITCH.area23, PITCH.halfW)
  }

  // Shooting circle (solid) and the broken line 5 m outside it.
  const circle = (goalPositive: boolean, r: number, dashed: boolean) => {
    const goalX = goalPositive ? PITCH.halfL : -PITCH.halfL
    const dir = goalPositive ? -1 : 1
    ctx.setLineDash(dashed ? [0.9 * ppm, 1.6 * ppm] : [])
    ctx.lineWidth = Math.max(4, (dashed ? 0.11 : 0.075) * ppm)
    ctx.beginPath()
    const steps = 40
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * (Math.PI / 2)
      const x = xOf(goalX + dir * r * Math.sin(t))
      const y = yOf(PITCH.post + r * Math.cos(t))
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    for (let i = steps; i >= 0; i--) {
      const t = (i / steps) * (Math.PI / 2)
      ctx.lineTo(xOf(goalX + dir * r * Math.sin(t)), yOf(-PITCH.post - r * Math.cos(t)))
    }
    ctx.stroke()
    ctx.setLineDash([])
    ctx.lineWidth = Math.max(4, 0.075 * ppm)
  }
  for (const goalPositive of [true, false]) {
    circle(goalPositive, PITCH.circleR, false)
    if (!MODE.indoor) circle(goalPositive, PITCH.circleR + 5, true)
  }

  ctx.fillStyle = 'rgba(255,255,255,0.96)'
  const dot = (x: number, z: number, r: number) => {
    ctx.beginPath()
    ctx.arc(xOf(x), yOf(z), r * ppm, 0, Math.PI * 2)
    ctx.fill()
  }
  dot(0, 0, 0.12)
  for (const goalPositive of [true, false]) {
    const goalX = goalPositive ? PITCH.halfL : -PITCH.halfL
    const into = goalPositive ? -1 : 1
    dot(goalX + into * PITCH.penaltySpot, 0, 0.15)
    for (const zSign of [1, -1]) {
      for (const d of [5, 10]) {
        const z = zSign * (PITCH.post + d)
        line(goalX, z, goalX + into * 0.3, z)
      }
      line(goalX + into * 5, zSign * PITCH.halfW, goalX + into * 5, zSign * (PITCH.halfW - 0.3))
    }
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 12
  texture.flipY = false
  return texture
}

/** A tileable normal map of fine grass/turf bumps, generated from noise. */
function turfNormalMap(): THREE.CanvasTexture {
  const n = 256
  const rand = mulberry32(11)
  const h = new Float32Array(n * n)
  for (let i = 0; i < h.length; i++) h[i] = rand()
  // Blur once so the bumps are a few pixels wide rather than single-pixel noise.
  const b = new Float32Array(n * n)
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let sum = 0
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += h[((y + dy + n) % n) * n + ((x + dx + n) % n)]
      b[y * n + x] = sum / 9
    }
  }
  const [c, g] = canvas2d(n, n)
  const img = g.createImageData(n, n)
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = (b[y * n + ((x + 1) % n)] - b[y * n + ((x - 1 + n) % n)]) * 6
      const dy = (b[((y + 1) % n) * n + x] - b[((y - 1 + n) % n) * n + x]) * 6
      const len = Math.hypot(dx, dy, 1)
      const i = (y * n + x) * 4
      img.data[i] = ((-dx / len) * 0.5 + 0.5) * 255
      img.data[i + 1] = ((-dy / len) * 0.5 + 0.5) * 255
      img.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255
      img.data[i + 3] = 255
    }
  }
  g.putImageData(img, 0, 0)
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(PITCH.length / 1.5, PITCH.width / 1.5)
  tex.anisotropy = 8
  return tex
}

function skyDome(v: Venue): THREE.Mesh {
  const geo = new THREE.SphereGeometry(360, 32, 16)
  if (GFX.webgpu && GFX.gpu && GFX.tsl) {
    // WebGPU: the same gradient as nodes. The GLSL version writes its mix to the screen as it is;
    // here the renderer converts colours for the screen, so the mix is converted back first.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const T = GFX.tsl as any
    const m = new GFX.gpu.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false })
    m.toneMapped = false
    const h = T.normalize(T.positionWorld).y
    m.colorNode = T.sRGBTransferEOTF(T.mix(T.uniform(new THREE.Color(v.skyHorizon)), T.uniform(new THREE.Color(v.skyTop)), T.pow(T.clamp(h, 0, 1), 0.55)))
    return new THREE.Mesh(geo, m)
  }
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      top: { value: new THREE.Color(v.skyTop) },
      horizon: { value: new THREE.Color(v.skyHorizon) },
    },
    vertexShader: `
      varying vec3 vPos;
      void main() {
        vPos = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 top;
      uniform vec3 horizon;
      varying vec3 vPos;
      void main() {
        float h = normalize(vPos).y;
        float t = pow(clamp(h, 0.0, 1.0), 0.55);
        gl_FragColor = vec4(mix(horizon, top, t), 1.0);
      }`,
  })
  return new THREE.Mesh(geo, mat)
}

/**
 * Where a tennis or padel court lies in the world: its centre and how it is turned. In the
 * court's own frame (see racket/sim.ts) z runs along the court and the near side is z < 0;
 * `rotY` turns that frame into the world.
 */
export interface CourtSpot {
  x: number
  z: number
  rotY: number
}

/** The courts of the ground just built (empty in the indoor hall). */
const COURT_SPOTS: { tennis: CourtSpot[]; padel: CourtSpot[] } = { tennis: [], padel: [] }

export interface World {
  /** Everything the world put in the scene. */
  readonly root: THREE.Object3D
  /** The tennis and padel courts round the ground (none in the hall). */
  readonly courts: { tennis: CourtSpot[]; padel: CourtSpot[] }
  update(dt: number, match: Match, camera: THREE.Camera): void
  dispose(): void
  /**
   * Lighter drawing for slow computers and tablets (see the automatic quality in main.ts):
   * from level 3 the crowd is hidden, from level 4 the surfaces use a simpler (cheaper) lighting.
   * At the extra "ultra" level (-1, strong graphics cards) shadows get twice the resolution.
   */
  setDetail(level: number): void
}

/**
 * Things behind each goal (end stand, its crowd, the ball-stop fence) go in a group per end,
 * so they can be hidden when the camera is behind them and they would block the view.
 */
function endGroup(root: THREE.Group, side: number): THREE.Group {
  const name = side > 0 ? 'end+' : 'end-'
  let g = root.getObjectByName(name) as THREE.Group | undefined
  if (!g) {
    g = new THREE.Group()
    g.name = name
    g.userData.occluder = side
    root.add(g)
  }
  return g
}

interface Updatable {
  update(dt: number, match: Match, camera: THREE.Camera): void
  /** Follows the automatic quality level (see `World.setDetail`). */
  setDetail?(level: number): void
}

/**
 * The ground's colours and light for the weather (see sim/weather.ts). Rain: a grey sky and a soft,
 * flat light. Evening: a dark sky; the floodlights high above the pitch light the players.
 */
function weatherVenue(v: Venue): Venue {
  if (!WEATHER.night && !WEATHER.rain) return v
  if (WEATHER.night) {
    return {
      ...v,
      skyTop: 0x040a1c,
      skyHorizon: WEATHER.rain ? 0x1d2536 : 0x18233d,
      fog: WEATHER.rain ? 0x161d2b : 0x0f1729,
      sun: 0xf2f5ff,
      sunIntensity: WEATHER.rain ? 2.2 : 2.6,
      // The floodlights stand along both sides; together they light from high above.
      sunPos: [6, 78, -20],
      hemi: 0x9db0dc,
      hemiIntensity: 0.34,
      surround: 0x2c3d2a,
    }
  }
  return { ...v, skyTop: 0x5d6875, skyHorizon: 0xaab3bc, fog: 0x9fa8b1, sun: 0xe6ecf2, sunIntensity: 1.15, hemi: 0xd0d8e2, hemiIntensity: 0.95 }
}

export function buildWorld(scene: THREE.Scene, opponent: OpponentTeam): World {
  const v = MODE.indoor ? VENUES.hall : weatherVenue(VENUES.gantoise)
  HARBOUR = opponent.shirt
  OPP_TEXT = opponent.name.toUpperCase()
  OPP_FG = opponent.number
  const root = new THREE.Group()
  scene.add(root)
  COURT_SPOTS.tennis = []
  COURT_SPOTS.padel = []
  scene.background = new THREE.Color(v.skyHorizon)
  // Rain hangs in the air: the far side of the ground fades sooner.
  scene.fog = new THREE.Fog(v.fog, !MODE.indoor && WEATHER.rain ? 90 : 150, !MODE.indoor && WEATHER.rain ? 300 : 360)
  root.add(skyDome(v))

  // Light bouncing up from the blue turf tints the players' undersides blue, as on a real pitch.
  root.add(new THREE.HemisphereLight(v.hemi, 0x1d3f7c, v.hemiIntensity))
  const sun = new THREE.DirectionalLight(v.sun, v.sunIntensity)
  sun.position.set(...v.sunPos)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.camera.left = -62
  sun.shadow.camera.right = 62
  sun.shadow.camera.top = 48
  sun.shadow.camera.bottom = -48
  sun.shadow.camera.near = 20
  sun.shadow.camera.far = 200
  sun.shadow.bias = -0.0004
  sun.shadow.normalBias = 0.03
  sun.shadow.radius = 3
  root.add(sun)
  root.add(sun.target)
  const fitShadow = shadowFitter(sun, v.sunPos)
  const fill = new THREE.DirectionalLight(0xbcd4ff, !MODE.indoor && WEATHER.night ? 0.22 : 0.5)
  fill.position.set(40, 30, -30)
  root.add(fill)

  // Outdoors the land ends at the quay of the Watersportbaan, east of the pitch; the water starts there.
  const landEast = MODE.indoor ? 350 : waterX()
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(350 + landEast, 700), std(v.surround, 1))
  ground.rotation.x = -Math.PI / 2
  ground.position.set((landEast - 350) / 2, -0.05, 0)
  ground.receiveShadow = true
  root.add(ground)

  const runoff = new THREE.Mesh(new THREE.PlaneGeometry(PITCH.length + (MODE.indoor ? 16 : 10), PITCH.width + (MODE.indoor ? 14 : 9)), std(v.runoff, 0.9))
  runoff.rotation.x = -Math.PI / 2
  runoff.position.y = -0.02
  runoff.receiveShadow = true
  root.add(runoff)

  const pitch = new THREE.Mesh(
    new THREE.PlaneGeometry(PITCH.length, PITCH.width),
    new THREE.MeshStandardMaterial({
      map: pitchTexture(v),
      // Water-based hockey turf has a soft sheen where the sun catches it; in the rain it shines.
      roughness: MODE.indoor ? 0.6 : WEATHER.rain ? 0.3 : 0.66,
      normalMap: turfNormalMap(),
      normalScale: new THREE.Vector2(0.45, 0.45),
    }),
  )
  pitch.rotation.x = -Math.PI / 2
  pitch.receiveShadow = true
  root.add(pitch)

  addGoals(root)
  addCornerFlags(root)
  const fans: Fan[] = []
  const parts: Updatable[] = []
  if (MODE.indoor) {
    addSideBoards(root)
    buildHall(root, fans)
  } else {
    parts.push(addBoards(root, v))
    parts.push(...buildGantoise(root, fans))
  }
  // Only the goals cast real shadows; stands, buildings, trees and fences don't need the
  // shadow pass (it was a large share of the drawing work).
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !o.userData.keepShadow) o.castShadow = false
  })
  parts.push(addCrowd(root, fans.filter((f) => !f.end)))
  if (!MODE.indoor && WEATHER.rain) {
    // Lines are left alone by the merging below: the rain stays one object of its own.
    const rain = new Rain(WEATHER.night)
    root.add(rain.object)
    parts.push(rain)
  }
  for (const side of [1, -1]) {
    const endFans = fans.filter((f) => f.end === side)
    if (endFans.length) parts.push(addCrowd(endGroup(root, side), endFans))
  }
  mergeStatic(root)
  const ends = root.children.filter((c) => c.userData.occluder) as THREE.Group[]
  for (const g of ends) mergeStatic(g)
  root.traverse((o) => {
    if (o.userData.separate) mergeStatic(o as THREE.Group)
  })

  let simple = false
  return {
    root,
    courts: { tennis: [...COURT_SPOTS.tennis], padel: [...COURT_SPOTS.padel] },
    setDetail(level) {
      for (const p of parts) p.setDetail?.(level)
      // Sharper shadows at ultra; the shadow map is made again at the new size.
      const shadowSize = level < 0 ? 4096 : 2048
      if (sun.shadow.mapSize.x !== shadowSize) {
        sun.shadow.mapSize.set(shadowSize, shadowSize)
        sun.shadow.map?.dispose()
        sun.shadow.map = null
      }
      root.traverse((o) => {
        if (o.userData.crowd) o.visible = level < 3
      })
      if (level < 4 || simple) return
      // Physically based materials cost a lot per pixel on old graphics chips; Lambert is cheap.
      simple = true
      root.traverse((o) => {
        const m = o as THREE.Mesh
        if (!m.isMesh || o.userData.crowd) return
        const swap = (mat: THREE.Material): THREE.Material => {
          const std = mat as THREE.MeshStandardMaterial
          if (!std.isMeshStandardMaterial) return mat
          const lam = new THREE.MeshLambertMaterial({
            color: std.color,
            map: std.map,
            transparent: std.transparent,
            opacity: std.opacity,
            side: std.side,
            vertexColors: std.vertexColors,
            emissive: std.emissive,
            emissiveMap: std.emissiveMap,
            alphaTest: std.alphaTest,
            depthWrite: std.depthWrite,
          })
          lam.name = std.name
          std.dispose()
          return lam
        }
        m.material = Array.isArray(m.material) ? m.material.map(swap) : swap(m.material)
      })
    },
    update(dt, match, camera) {
      for (const p of parts) p.update(dt, match, camera)
      fitShadow(camera)
      // Hide whatever stands between a camera behind the goal and the pitch.
      for (const g of ends) g.visible = camera.position.x * g.userData.occluder < PITCH.halfL + 3
    },
    dispose() {
      scene.remove(root)
      root.traverse((o) => {
        const m = o as THREE.Mesh
        if (m.geometry) m.geometry.dispose()
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []
        for (const mat of mats) {
          const map = (mat as THREE.MeshStandardMaterial).map
          if (map) map.dispose()
          mat.dispose()
        }
      })
    },
  }
}

/**
 * The sun's shadow map covers only the part of the field the camera shows, instead of the whole
 * field: the same map then gives much sharper player shadows (2 to 4 times in close views).
 * The covered box moves in whole shadow-map texels, so the shadow edges don't crawl.
 */
function shadowFitter(sun: THREE.DirectionalLight, sunPos: [number, number, number]): (camera: THREE.Camera) => void {
  const toSun = new THREE.Vector3(...sunPos).normalize()
  const DIST = 100
  // The light's own axes (fixed, since the sun doesn't move).
  const axes = new THREE.Object3D()
  axes.position.copy(toSun)
  axes.lookAt(0, 0, 0)
  axes.updateMatrixWorld(true)
  const right = new THREE.Vector3().setFromMatrixColumn(axes.matrixWorld, 0)
  const up = new THREE.Vector3().setFromMatrixColumn(axes.matrixWorld, 1)
  const corners: [number, number][] = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [0, 1]]
  const foot = corners.map(() => new THREE.Vector3())
  const center = new THREE.Vector3()
  const pt = new THREE.Vector3()
  const dir = new THREE.Vector3()
  const cam = sun.shadow.camera
  return (camera) => {
    const size = sun.shadow.mapSize.x
    const limX = PITCH.halfL + 6
    const limZ = PITCH.halfW + 6
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    // Where the edges of the view meet the ground (looking above the horizon: up to 90 m away).
    corners.forEach(([x, y], i) => {
      pt.set(x, y, 0.5).unproject(camera)
      dir.subVectors(pt, camera.position).normalize()
      const t = dir.y < -0.01 ? Math.min(90, -camera.position.y / dir.y) : 90
      const f = foot[i].copy(camera.position).addScaledVector(dir, t)
      f.x = Math.max(-limX, Math.min(limX, f.x))
      f.z = Math.max(-limZ, Math.min(limZ, f.z))
      f.y = 0
      minX = Math.min(minX, f.x)
      maxX = Math.max(maxX, f.x)
      minZ = Math.min(minZ, f.z)
      maxZ = Math.max(maxZ, f.z)
    })
    center.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2)
    // Size in the light's view, with room for players just outside the view casting into it.
    let hx = 0
    let hy = 0
    for (const f of foot) {
      pt.subVectors(f, center)
      hx = Math.max(hx, Math.abs(pt.dot(right)))
      hy = Math.max(hy, Math.abs(pt.dot(up)))
    }
    // Whole 4 m steps: the texel size only changes now and then.
    hx = Math.max(16, Math.ceil((hx + 4) / 4) * 4)
    hy = Math.max(16, Math.ceil((hy + 4) / 4) * 4)
    // Move the box in whole texels.
    const tx = (2 * hx) / size
    const ty = (2 * hy) / size
    const cr = center.dot(right)
    const cu = center.dot(up)
    center.addScaledVector(right, Math.round(cr / tx) * tx - cr).addScaledVector(up, Math.round(cu / ty) * ty - cu)
    sun.target.position.copy(center)
    sun.position.copy(center).addScaledVector(toSun, DIST)
    if (cam.right !== hx || cam.top !== hy) {
      cam.left = -hx
      cam.right = hx
      cam.top = hy
      cam.bottom = -hy
      cam.updateProjectionMatrix()
    }
  }
}

/* ---------------------------------------------------------------- shared */

function addGoals(root: THREE.Group): void {
  const white = std(0xf6f6f6, 0.4)
  const board = std(0x13233f, 0.7)
  const netMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 })
  const W = PITCH.goalWidth
  const H = PITCH.goalHeight
  const D = PITCH.goalDepth
  const t = 0.05
  for (const sign of [1, -1]) {
    const group = new THREE.Group()
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
      mesh.position.set(x, y, z)
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.userData.keepShadow = true
      group.add(mesh)
    }
    box(t, H, t, 0, H / 2, PITCH.post, white)
    box(t, H, t, 0, H / 2, -PITCH.post, white)
    box(t, t, W + t, 0, H, 0, white)
    box(t * 0.6, H * 0.9, t * 0.6, sign * D, (H * 0.9) / 2, PITCH.post, white)
    box(t * 0.6, H * 0.9, t * 0.6, sign * D, (H * 0.9) / 2, -PITCH.post, white)
    // Back-board and side-boards (46 cm tall, as on a real hockey goal).
    box(0.04, 0.46, W, sign * D, 0.23, 0, board)
    box(D, 0.46, 0.04, (sign * D) / 2, 0.23, PITCH.post, board)
    box(D, 0.46, 0.04, (sign * D) / 2, 0.23, -PITCH.post, board)

    const pts: number[] = []
    const seg = (a: THREE.Vector3, b: THREE.Vector3) => pts.push(a.x, a.y, a.z, b.x, b.y, b.z)
    const step = 0.16
    const backH = H * 0.9
    const roofAt = (u: number) => H + (backH - H) * u
    for (let z = -PITCH.post; z <= PITCH.post + 1e-3; z += step) {
      seg(new THREE.Vector3(sign * D, 0.46, z), new THREE.Vector3(sign * D, backH, z))
      seg(new THREE.Vector3(0, H, z), new THREE.Vector3(sign * D, backH, z))
    }
    for (let y = 0.46; y <= backH + 1e-3; y += step) {
      seg(new THREE.Vector3(sign * D, y, -PITCH.post), new THREE.Vector3(sign * D, y, PITCH.post))
    }
    for (let u = 0; u <= 1 + 1e-3; u += step / D) {
      const x = sign * D * u
      seg(new THREE.Vector3(x, roofAt(u), -PITCH.post), new THREE.Vector3(x, roofAt(u), PITCH.post))
      for (const z of [PITCH.post, -PITCH.post]) seg(new THREE.Vector3(x, 0.46, z), new THREE.Vector3(x, roofAt(u), z))
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    group.add(new THREE.LineSegments(geo, netMat))
    group.position.set(sign * PITCH.halfL, 0, 0)
    root.add(group)
  }
}

function addCornerFlags(root: THREE.Group): void {
  const pole = new THREE.CylinderGeometry(0.02, 0.02, 1.4, 6)
  const poleMat = std(0xffffff, 0.5)
  const flagGeo = new THREE.PlaneGeometry(0.4, 0.3)
  for (const sx of [1, -1]) {
    for (const sz of [1, -1]) {
      const g = new THREE.Group()
      const p = new THREE.Mesh(pole, poleMat)
      p.position.y = 0.7
      p.castShadow = true
      g.add(p)
      const flag = new THREE.Mesh(flagGeo, new THREE.MeshStandardMaterial({ color: sx > 0 ? HARBOUR : NORTH, side: THREE.DoubleSide }))
      flag.position.set(0.2, 1.22, 0)
      g.add(flag)
      g.position.set(sx * (PITCH.halfL + 0.4), 0, sz * (PITCH.halfW + 0.4))
      root.add(g)
    }
  }
}

interface BoardMessage {
  text: string
  bg: string
  fg: string
  /** Canvas font; default the boards' bold italic. */
  font?: string
  /** Text in several colours, drawn side by side (`text` is then ignored). */
  parts?: { text: string; fg: string }[]
  /** The partner's logo (file in public/sponsors); the text shows until it has loaded. */
  logo?: string
  /** Also write the name beside the logo (for logos that are too small to read from afar). */
  withName?: boolean
}

const BOARD_FONT = 'italic 800 40px "Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif'
const SERIF_FONT = '500 40px Georgia, "Times New Roman", serif'
const SANS_FONT = '800 40px "Bahnschrift", "Segoe UI", Arial, sans-serif'

/**
 * Gantoise's head partner and platinum partners, with the logos from the club's partners page
 * (gantoise.be). The head partner shows twice.
 */
const SPONSORS: BoardMessage[] = [
  { text: 'Degroof Petercam', bg: '#ffffff', fg: '#111111', font: SERIF_FONT, logo: 'degroof-petercam.png' },
  { text: 'ACG', bg: '#ffffff', fg: '#24306e', font: SANS_FONT, logo: 'acg.png' },
  { text: '', bg: '#ffffff', fg: '#253671', font: SANS_FONT, parts: [{ text: 'CMB', fg: '#253671' }, { text: '.TECH', fg: '#ec1c24' }], logo: 'cmb-tech.png' },
  { text: 'DELIRIUM', bg: '#ffffff', fg: '#111111', font: SANS_FONT, logo: 'delirium.png', withName: true },
  { text: 'EXMAR', bg: '#ffffff', fg: '#e3271e', font: '700 42px "Times New Roman", Georgia, serif', logo: 'exmar.png', withName: true },
  { text: 'MARSH', bg: '#ffffff', fg: '#00104a', font: SANS_FONT, logo: 'marsh.png' },
]

/** Logo images, loaded once and shared by every board built later (a new opponent rebuilds the stadium). */
const logoImages = new Map<string, HTMLImageElement>()
function logoImage(file: string): HTMLImageElement {
  let img = logoImages.get(file)
  if (!img) {
    img = new Image()
    img.src = `${import.meta.env.BASE_URL}sponsors/${file}`
    logoImages.set(file, img)
  }
  return img
}

function boardTexture(messages: BoardMessage[]): THREE.CanvasTexture {
  const segW = 512
  const segH = 64
  const [canvas, ctx] = canvas2d(segW * messages.length, segH)
  /** Width of a line of text, in the message's font (set by the caller). */
  const textWidth = (parts: { text: string }[]) => parts.reduce((w, p) => w + ctx.measureText(p.text).width, 0)
  const drawText = (parts: { text: string; fg: string }[], x: number) => {
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    for (const p of parts) {
      ctx.fillStyle = p.fg
      ctx.fillText(p.text, x, segH / 2 + 2)
      x += ctx.measureText(p.text).width
    }
  }
  const draw = (m: BoardMessage, i: number, logo: HTMLImageElement | null) => {
    const x0 = i * segW
    ctx.fillStyle = m.bg
    ctx.fillRect(x0, 0, segW, segH)
    // A thin seam between messages, so two white boards don't run into each other.
    ctx.fillStyle = 'rgba(20, 30, 50, 0.35)'
    ctx.fillRect(x0, 0, 3, segH)
    ctx.font = m.font ?? BOARD_FONT
    const parts = m.parts ?? [{ text: m.text, fg: m.fg }]
    if (!logo) {
      // Centre the whole line, whatever colours it is made of.
      drawText(parts, x0 + (segW - textWidth(parts)) / 2)
      return
    }
    const h = segH - 8
    const w = (logo.naturalWidth / logo.naturalHeight) * h
    if (m.withName) {
      // Small logo: the logo with the name written large beside it.
      const total = w + 18 + textWidth(parts)
      const x = x0 + (segW - total) / 2
      ctx.drawImage(logo, x, 4, w, h)
      drawText(parts, x + w + 18)
      return
    }
    // A short logo shows twice across the board, a long one once.
    const count = w < 170 ? 2 : 1
    for (let k = 0; k < count; k++) ctx.drawImage(logo, x0 + (segW * (k + 0.5)) / count - w / 2, 4, w, h)
  }
  const tex = new THREE.CanvasTexture(canvas)
  messages.forEach((m, i) => {
    const img = m.logo ? logoImage(m.logo) : null
    if (img?.complete && img.naturalWidth > 0) return draw(m, i, img)
    draw(m, i, null)
    img?.addEventListener('load', () => {
      draw(m, i, img)
      tex.needsUpdate = true
    })
  })
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.anisotropy = 8
  return tex
}

/**
 * Pitch-side boards that scroll, and flash GOAL after a goal. The club's own messages alternate
 * with its partners; each board starts at another point of the strip, so they don't all show the
 * same message at once.
 */
function addBoards(root: THREE.Group, v: Venue): Updatable {
  const [head, ...platinum] = SPONSORS
  const messages: BoardMessage[] = [
    { text: 'GANTOISE HOCKEY', bg: v.boardBg, fg: v.boardFg },
    head,
    platinum[0],
    platinum[1],
    { text: 'HUP GANTOISE!', bg: v.boardBg, fg: v.boardAccent },
    platinum[2],
    { text: OPP_TEXT, bg: css(HARBOUR), fg: OPP_FG },
    head,
    platinum[3],
    platinum[4],
    { text: 'GANTOISE', bg: '#6cc0f0', fg: '#ffffff' },
  ]
  const normalTex = boardTexture(messages)
  // Each message takes 7.2 m of board, as before; the whole strip is longer now.
  const stripM = 7.2 * messages.length
  const goalTex = boardTexture([
    { text: 'GOAL!', bg: '#ffffff', fg: '#0b1a33' },
    { text: 'GOAL!', bg: '#e63946', fg: '#ffffff' },
  ])
  // GOAL! every 7.2 m, whatever the length of the sponsor strip.
  goalTex.repeat.x = stripM / 14.4
  const h = 0.9
  const mat = new THREE.MeshBasicMaterial({ map: normalTex, toneMapped: false })
  const goalMat = new THREE.MeshBasicMaterial({ map: goalTex, toneMapped: false })
  const backMat = std(0x111827, 0.8)
  const meshes: THREE.Mesh[] = []
  const place = (length: number, x: number, z: number, rotY: number, start: number) => {
    const g = new THREE.Group()
    const face = new THREE.Mesh(new THREE.PlaneGeometry(length, h), mat)
    face.userData.dynamic = true // swaps to the GOAL texture
    face.position.y = h / 2 + 0.05
    const uv = face.geometry.attributes.uv as THREE.BufferAttribute
    for (let i = 0; i < uv.count; i++) uv.setX(i, start + uv.getX(i) * (length / stripM))
    meshes.push(face)
    g.add(face)
    const back = new THREE.Mesh(new THREE.BoxGeometry(length, h + 0.1, 0.12), backMat)
    back.position.set(0, (h + 0.1) / 2, -0.07)
    back.castShadow = true
    g.add(back)
    g.position.set(x, 0, z)
    g.rotation.y = rotY
    root.add(g)
  }
  const sideZ = PITCH.halfW + 4.4
  const endX = PITCH.halfL + 4.8
  place(PITCH.length + 8, 0, sideZ, Math.PI, 0)
  place(PITCH.length + 8, 0, -sideZ, 0, 0.5)
  place(PITCH.width + 8, endX, 0, -Math.PI / 2, 0.25)
  place(PITCH.width + 8, -endX, 0, Math.PI / 2, 0.75)

  let t = 0
  return {
    update(dt, match, camera) {
      // Seen from far away (the start menu's aerial view) the small scrolling text only
      // flickers: the boards stand still then.
      if (camera.position.lengthSq() < 90 * 90) t += dt
      const goal = match.phase === 'goal'
      // About 1.3 m per second, whatever the length of the strip.
      normalTex.offset.x = ((t * 1.26) / stripM) % 1
      goalTex.offset.x = (t * 0.25) % 1
      for (const m of meshes) m.material = goal ? goalMat : mat
    },
  }
}

interface Fan {
  x: number
  y: number
  z: number
  rot: number
  phase: number
  team: number
  standing: boolean
  /** +1 / -1 for fans in the stand behind a goal. */
  end?: number
}

/**
 * Instanced spectators that idle, and jump when their team scores.
 * The bobbing runs in the vertex shader (per-instance phase and team), so the CPU never
 * rewrites thousands of instance matrices.
 */
function addCrowd(root: THREE.Group, fans: Fan[]): Updatable {
  const rand = mulberry32(99)
  const n = Math.max(1, fans.length)
  const bodyGeo = new THREE.BoxGeometry(0.42, 1, 0.3)
  bodyGeo.translate(0, 0.5, 0)
  const headGeo = new THREE.SphereGeometry(0.13, 6, 4)
  const phase = new Float32Array(n)
  const team = new Float32Array(n)
  const invH = new Float32Array(n)
  fans.forEach((f, i) => {
    phase[i] = f.phase
    team[i] = f.team
    invH[i] = 1 / (f.standing ? 1.45 : 0.62)
  })
  for (const g of [bodyGeo, headGeo]) {
    g.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1))
    g.setAttribute('aTeam', new THREE.InstancedBufferAttribute(team, 1))
  }
  bodyGeo.setAttribute('aInvH', new THREE.InstancedBufferAttribute(invH, 1))
  headGeo.setAttribute('aInvH', new THREE.InstancedBufferAttribute(new Float32Array(n).fill(1), 1))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const T = GFX.webgpu ? (GFX.tsl as any) : null
  // The same three numbers drive both versions of the material (GLSL uniforms or WebGPU nodes).
  const uniforms: Record<'uTime' | 'uExcite' | 'uCheer', { value: number }> = T
    ? { uTime: T.uniform(0), uExcite: T.uniform(0), uCheer: T.uniform(-1) }
    : { uTime: { value: 0 }, uExcite: { value: 0 }, uCheer: { value: -1 } }
  const crowdMaterial = (roughness: number): THREE.Material => {
    if (T && GFX.gpu) {
      // WebGPU: the bobbing as nodes. It is added after the spectator is put in their seat, so
      // in metres (the GLSL version works before that, and divides by the spectator's height).
      const m = new GFX.gpu.MeshStandardNodeMaterial({ color: 0xffffff, roughness, metalness: 0 })
      const cheering = T.abs(T.attribute('aTeam', 'float').sub(uniforms.uCheer)).lessThan(0.5)
      const amp = T.select(cheering, T.float(0.32).mul(uniforms.uExcite), 0.025)
      const speed = T.select(cheering, 9, 1.6)
      const wave = T.max(0, T.sin(T.float(uniforms.uTime).mul(speed).add(T.attribute('aPhase', 'float')))).mul(amp)
      m.positionNode = T.positionLocal.add(T.vec3(0, wave, 0))
      return m
    }
    const m = std(0xffffff, roughness)
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute float aPhase; attribute float aTeam; attribute float aInvH;
          uniform float uTime; uniform float uExcite; uniform float uCheer;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          {
            bool cheering = abs(aTeam - uCheer) < 0.5;
            float amp = cheering ? 0.32 * uExcite : 0.025;
            float speed = cheering ? 9.0 : 1.6;
            transformed.y += max(0.0, sin(uTime * speed + aPhase)) * amp * aInvH;
          }`,
        )
    }
    m.customProgramCacheKey = () => 'crowd-v1'
    return m
  }
  const bodies = new THREE.InstancedMesh(bodyGeo, crowdMaterial(0.85), n)
  const heads = new THREE.InstancedMesh(headGeo, crowdMaterial(0.8), n)
  const neutral = [0xffffff, 0xd8dde6, 0x2b2b2b, 0xc0392b, 0x16a085, 0x8e44ad, 0x34495e]
  const skins = [0xf0c7a4, 0xd9a47a, 0xc68642, 0x8d5524, 0xf3d3b8]
  const color = new THREE.Color()
  const dummy = new THREE.Object3D()
  fans.forEach((f, i) => {
    const shirt = rand() < 0.55 ? (f.team === 0 ? NORTH : HARBOUR) : neutral[Math.floor(rand() * neutral.length)]
    bodies.setColorAt(i, color.setHex(shirt))
    heads.setColorAt(i, color.setHex(skins[Math.floor(rand() * skins.length)]))
    const h = f.standing ? 1.45 : 0.62
    dummy.position.set(f.x, f.y, f.z)
    dummy.rotation.set(0, f.rot, 0)
    dummy.scale.set(1, h, 1)
    dummy.updateMatrix()
    bodies.setMatrixAt(i, dummy.matrix)
    dummy.position.y = f.y + h + 0.14
    dummy.scale.set(1, 1, 1)
    dummy.updateMatrix()
    heads.setMatrixAt(i, dummy.matrix)
  })
  bodies.count = fans.length
  heads.count = fans.length
  bodies.userData.crowd = true
  heads.userData.crowd = true
  // The crowd sits outside the pitch: no need for it in the shadow map.
  root.add(bodies)
  root.add(heads)

  let excite = 0
  return {
    update(dt, match) {
      uniforms.uTime.value += dt
      if (match.phase === 'goal') {
        uniforms.uCheer.value = match.goalTeam
        excite = Math.min(1, excite + dt * 4)
      } else {
        excite = Math.max(0, excite - dt * 0.8)
        if (excite === 0) uniforms.uCheer.value = -1
      }
      uniforms.uExcite.value = excite
    },
  }
}

/**
 * Merge every static mesh into one mesh per material: hundreds of trees, windows, poles and
 * seats become a handful of draw calls. Meshes marked `userData.dynamic` are left alone.
 */
function mergeStatic(root: THREE.Group): void {
  root.updateMatrixWorld(true)
  const toLocal = root.matrixWorld.clone().invert()
  const rel = new THREE.Matrix4()
  const groups = new Map<string, { material: THREE.Material; cast: boolean; geos: THREE.BufferGeometry[] }>()
  const done: THREE.Mesh[] = []
  const visit = (o: THREE.Object3D) => {
    // End groups are merged on their own so they can still be hidden.
    // End groups and separate groups are merged on their own so they can still be hidden.
    if (o !== root && (o.userData.occluder || o.userData.separate)) return
    for (const c of o.children) visit(c)
    const m = o as THREE.Mesh
    if (!m.isMesh || (m as THREE.InstancedMesh).isInstancedMesh || m.userData.dynamic) return
    if (Array.isArray(m.material) || m.material instanceof THREE.ShaderMaterial) return
    let g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name)
    if (!g.attributes.normal) g.computeVertexNormals()
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2))
    g = g.applyMatrix4(rel.multiplyMatrices(toLocal, m.matrixWorld))
    const key = `${m.material.uuid}|${m.castShadow}`
    let group = groups.get(key)
    if (!group) {
      group = { material: m.material, cast: m.castShadow, geos: [] }
      groups.set(key, group)
    }
    group.geos.push(g)
    done.push(m)
  }
  visit(root)
  for (const m of done) m.parent?.remove(m)
  for (const g of groups.values()) {
    const merged = mergeGeometries(g.geos, false)
    if (!merged) continue
    const mesh = new THREE.Mesh(merged, g.material)
    mesh.castShadow = g.cast
    mesh.receiveShadow = true
    root.add(mesh)
  }
}

/** A gable-roofed house. Local +z faces the pitch. */
function house(w: number, d: number, h: number, wall: number, roof: number): THREE.Group {
  const g = new THREE.Group()
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), std(wall, 0.9))
  body.position.y = h / 2
  body.castShadow = true
  g.add(body)
  const shape = new THREE.Shape()
  shape.moveTo(-w / 2 - 0.4, 0)
  shape.lineTo(w / 2 + 0.4, 0)
  shape.lineTo(0, h * 0.55)
  shape.closePath()
  const roofGeo = new THREE.ExtrudeGeometry(shape, { depth: d + 0.6, bevelEnabled: false })
  roofGeo.translate(0, 0, -(d + 0.6) / 2)
  const r = new THREE.Mesh(roofGeo, std(roof, 0.8))
  r.position.y = h
  r.castShadow = true
  g.add(r)
  // Windows and a door on the front.
  const glass = std(0x9fc3e0, 0.2, 0.1)
  const frame = std(0xffffff, 0.6)
  for (const wx of [-w / 4, w / 4]) {
    for (const wy of h > 5 ? [h * 0.3, h * 0.72] : [h * 0.55]) {
      const f = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.2, 0.08), frame)
      f.position.set(wx, wy, d / 2 + 0.02)
      g.add(f)
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1, 0.1), glass)
      p.position.set(wx, wy, d / 2 + 0.03)
      g.add(p)
    }
  }
  return g
}

function autumnTree(rand: () => number, scale: number): THREE.Group {
  const g = new THREE.Group()
  const leaves = [0xd2342b, 0xe8642a, 0xf09a30, 0xc43a2c, 0xe25a28]
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.3, 2.4, 6), std(0x5b3d2b, 1))
  trunk.position.y = 1.2
  g.add(trunk)
  const color = leaves[Math.floor(rand() * leaves.length)]
  const m = std(color, 0.95)
  const blobs = 4 + Math.floor(rand() * 3)
  for (let i = 0; i < blobs; i++) {
    const r = 1.1 + rand() * 0.8
    const b = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1), m)
    b.position.set((rand() - 0.5) * 2.4, 3 + rand() * 1.8, (rand() - 0.5) * 2.4)
    b.castShadow = true
    g.add(b)
  }
  g.scale.setScalar(scale)
  return g
}

function pineTree(rand: () => number, scale: number): THREE.Group {
  const g = new THREE.Group()
  const m = std(rand() < 0.5 ? 0x2d5a3a : 0x264f34, 0.95)
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.28, 1.6, 6), std(0x4b3223, 1))
  trunk.position.y = 0.8
  g.add(trunk)
  for (let i = 0; i < 3; i++) {
    const c = new THREE.Mesh(new THREE.ConeGeometry(2.2 - i * 0.55, 3.2, 8), m)
    c.position.y = 2.6 + i * 1.7
    c.castShadow = true
    g.add(c)
  }
  g.scale.setScalar(scale)
  return g
}

function chainLinkTexture(): THREE.CanvasTexture {
  const [c, g] = canvas2d(64, 64)
  g.strokeStyle = 'rgba(30,35,40,0.95)'
  g.lineWidth = 3
  g.beginPath()
  g.moveTo(0, 0)
  g.lineTo(64, 64)
  g.moveTo(64, 0)
  g.lineTo(0, 64)
  g.stroke()
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  return tex
}

/* ---------------------------------------------------------------- Gantoise stadium */

/** Vertical timber cladding like the Gantoise clubhouse: light grey-brown boards. */
function woodTexture(): THREE.CanvasTexture {
  const [c, g] = canvas2d(256, 256)
  const rand = mulberry32(5)
  for (let x = 0; x < 256; x += 8) {
    const t = 150 + rand() * 40
    g.fillStyle = `rgb(${t + 18}, ${t + 8}, ${t - 8})`
    g.fillRect(x, 0, 8, 256)
    g.fillStyle = 'rgba(40,30,20,0.35)'
    g.fillRect(x, 0, 1, 256)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  return tex
}

/** Rows of dark solar panels with light frames, for the sports halls' roofs. */
function solarTexture(): THREE.CanvasTexture {
  const [c, g] = canvas2d(64, 64)
  g.fillStyle = '#c9ccd0'
  g.fillRect(0, 0, 64, 64)
  g.fillStyle = '#1f2a3d'
  g.fillRect(2, 2, 60, 60)
  g.strokeStyle = 'rgba(120,140,170,0.35)'
  g.lineWidth = 1
  for (let k = 12; k < 62; k += 12) {
    g.beginPath()
    g.moveTo(k, 2)
    g.lineTo(k, 62)
    g.stroke()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  return tex
}

/** Width of the Watersportbaan (metres). */
const WATER_WIDTH = 65

/**
 * The second, smaller blue hockey pitch: `len` along x, `wid` across. White border, centre line
 * and a shooting circle at each end (two quarter circles joined by a straight line).
 */
function secondPitchTexture(len: number, wid: number, circleR: number): THREE.CanvasTexture {
  const s = 8
  const [c, g] = canvas2d(len * s, wid * s)
  g.fillStyle = '#2458c4'
  g.fillRect(0, 0, c.width, c.height)
  g.strokeStyle = '#ffffff'
  g.lineWidth = 0.1 * s
  const m = 0.5
  g.strokeRect(m * s, m * s, (len - 2 * m) * s, (wid - 2 * m) * s)
  g.beginPath()
  g.moveTo((len / 2) * s, m * s)
  g.lineTo((len / 2) * s, (wid - m) * s)
  g.stroke()
  const cy = wid / 2
  for (const [x, dir] of [[m, 1], [len - m, -1]] as const) {
    // A quarter circle round each post (1.83 m either side of the middle), joined by a straight
    // line: drawn point by point, bulging into the pitch.
    g.beginPath()
    for (let k = 0; k <= 16; k++) {
      const a = (k / 16) * (Math.PI / 2)
      const px = x + dir * circleR * Math.sin(a)
      const py = cy - 1.83 - circleR * Math.cos(a)
      if (k === 0) g.moveTo(px * s, py * s)
      else g.lineTo(px * s, py * s)
    }
    for (let k = 0; k <= 16; k++) {
      const a = (k / 16) * (Math.PI / 2)
      g.lineTo((x + dir * circleR * Math.cos(a)) * s, (cy + 1.83 + circleR * Math.sin(a)) * s)
    }
    g.stroke()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  return tex
}

/** Where the land ends and the Watersportbaan begins, east of the pitch (x, metres). */
function waterX(): number {
  return PITCH.halfL + 41
}

type BoxFn = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, parent?: THREE.Object3D) => THREE.Mesh

/** A simple car: body, cabin with dark windows, dark underside. */
function car(paint: THREE.Material, glass: THREE.Material, under: THREE.Material): THREE.Group {
  const g = new THREE.Group()
  const part = (w: number, h: number, d: number, y: number, m: THREE.Material, x = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
    mesh.position.set(x, y, 0)
    g.add(mesh)
  }
  part(4.3, 0.75, 1.8, 0.62, paint)
  part(2.3, 0.62, 1.62, 1.3, glass, -0.25)
  part(2.1, 0.08, 1.5, 1.64, paint, -0.25)
  part(4.0, 0.3, 1.7, 0.2, under)
  return g
}

/**
 * Around the Gantoise ground as on the aerial photos:
 * - east, beyond the end of the pitch: a grass verge, the red cycle path, the Noorderlaan
 *   (one lane each way), along the water a cycle path and a Finnish running track (wood
 *   chips), a strip of grass, the quay, and the water of the Watersportbaan;
 * - opposite the stand: low terraces behind the fence, pavilions with green roofs, a small
 *   white box on the halfway line, and clay tennis courts;
 * - west: the street Halfweg with parked cars, and the park's trees;
 * - behind the sports halls: the car park.
 */
function addSurroundings(
  root: THREE.Group,
  rand: () => number,
  m: { box: BoxFn; concrete: THREE.Material; concreteDark: THREE.Material; black: THREE.Material; glass: THREE.Material; woodMat: (w: number, h: number) => THREE.Material },
  at: { far: number; hallBack: number; houseLeft: number },
): Updatable {
  const { box, concrete, concreteDark, black } = m
  /** A flat strip on the ground, drawn just above it. */
  const flat = (x0: number, x1: number, z0: number, z1: number, mat: THREE.Material, y = 0.005) => {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), mat)
    p.rotation.x = -Math.PI / 2
    p.position.set((x0 + x1) / 2, y, (z0 + z1) / 2)
    p.receiveShadow = true
    root.add(p)
    return p
  }
  const ground = (color: number, roughness = 0.95) => {
    const mat = std(color, roughness)
    // Laid on top of the big ground plane: keep it from flickering through.
    mat.polygonOffset = true
    mat.polygonOffsetFactor = -2
    mat.polygonOffsetUnits = -2
    return mat
  }
  const asphalt = ground(0x4b4e54, 0.9)
  const cycle = ground(0x9c4a3f, 0.9)
  const verge = ground(0x6f9a4a)
  const paint = ground(0xf2f2ee, 0.6)
  const under = std(0x1c1d20, 0.9)
  const carGlass = std(0x1d2733, 0.2, 0.3)
  const paints = [0xe9e9e6, 0x22252b, 0x8d939a, 0x2c4f86, 0xa8322d, 0x5b6168].map((c) => std(c, 0.35, 0.4))
  const pick = () => paints[Math.floor(rand() * paints.length)]

  // --- East: verge, cycle path, Noorderlaan, cycle path and Finnish track along the water, quay, water.
  const e0 = PITCH.halfL + 7
  const wx = waterX()
  const z0 = -340
  const z1 = 340
  flat(e0, e0 + 5, z0, z1, verge)
  flat(e0 + 5, e0 + 8, z0, z1, cycle)
  const lanesA = e0 + 9.5
  flat(lanesA, lanesA + 7.5, z0, z1, asphalt)
  // Lane markings: edge lines and a dashed line down the middle.
  for (const ex of [lanesA + 0.3, lanesA + 7.2]) flat(ex - 0.08, ex + 0.08, z0, z1, paint, 0.01)
  for (let z = z0; z < z1; z += 12) flat(lanesA + 3.67, lanesA + 3.83, z, z + 5, paint, 0.01)
  // Along the water: a cycle path and, beside it, the Finnish running track of wood chips.
  // Strips side by side, never on top of each other (from afar overlapping flats flicker).
  const bike = lanesA + 10
  flat(lanesA + 7.5, bike, z0, z1, verge)
  flat(bike, bike + 3.5, z0, z1, ground(0x5d6066, 0.9))
  flat(bike + 3.5, bike + 5, z0, z1, verge)
  flat(bike + 5, bike + 7.5, z0, z1, ground(0x8a6646, 1))
  flat(bike + 7.5, wx, z0, z1, verge)
  // Quay edges, and the Watersportbaan between them: a long, straight rowing canal.
  const bank = wx + WATER_WIDTH
  box(0.8, 0.5, z1 - z0, wx, 0.05, 0, concrete)
  box(0.8, 0.5, z1 - z0, bank, 0.05, 0, concrete)
  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(WATER_WIDTH, 700),
    new THREE.MeshStandardMaterial({ color: 0x2f5c63, roughness: 0.1, metalness: 0.15, envMapIntensity: 1.6 }),
  )
  water.rotation.x = -Math.PI / 2
  water.position.set(wx + WATER_WIDTH / 2, -0.25, 0)
  root.add(water)
  // The far bank: grass, the Zuiderlaan with cars parked along it, a row of trees, and offices.
  const farLand = new THREE.Mesh(new THREE.PlaneGeometry(420 - bank, 700), std(0x5b8a4a, 1))
  farLand.rotation.x = -Math.PI / 2
  farLand.position.set((bank + 420) / 2, -0.05, 0)
  farLand.receiveShadow = true
  root.add(farLand)
  const zuid = bank + 9
  flat(zuid, zuid + 7, z0, z1, asphalt)
  for (let z = z0; z < z1; z += 12) flat(zuid + 3.42, zuid + 3.58, z, z + 5, paint, 0.01)
  flat(zuid + 7, zuid + 9.5, z0, z1, ground(0x9d9d98, 0.9))
  for (let z = -180; z <= 180; z += 5.4) {
    if (rand() < 0.3) continue
    const c = car(pick(), carGlass, under)
    c.rotation.y = rand() < 0.5 ? Math.PI / 2 : -Math.PI / 2
    c.position.set(zuid + 8.2, 0, z)
    root.add(c)
  }
  for (let z = -200; z <= 200; z += 11 + rand() * 4) {
    const t = autumnTree(rand, 0.9 + rand() * 0.4)
    t.position.set(bank + 4 + rand() * 2, 0, z)
    root.add(t)
  }
  const offices = [0xe4e4e0, 0xcfd6dc, 0xb9b2a6, 0xdcd6cc]
  for (let z = -170; z <= 170; z += 30 + rand() * 20) {
    const h = 9 + rand() * 14
    const w = 16 + rand() * 12
    const ox = zuid + 30 + rand() * 6
    box(18, h, w, ox, h / 2, z, std(offices[Math.floor(rand() * offices.length)], 0.85))
    for (let f = 2.5; f < h - 1; f += 3.2) box(18.1, 1.1, w - 2, ox, f, z, m.glass)
  }
  // Street lights along the road.
  for (let z = -150; z <= 150; z += 30) {
    box(0.16, 8, 0.16, lanesA + 8.2, 4, z, black)
    box(1.6, 0.12, 0.3, lanesA + 7.5, 7.95, z, black)
  }
  // Cars on the road. Normally they stand still and are merged with the rest of the scenery
  // (almost free to draw). At the ultra quality level, when the computer has room to spare, a
  // second set drives up and down instead.
  const parked = new THREE.Group()
  parked.userData.separate = true
  root.add(parked)
  const traffic = new THREE.Group()
  traffic.visible = false
  root.add(traffic)
  const cars: { obj: THREE.Group; speed: number }[] = []
  for (const [x, dir] of [[lanesA + 1.9, 1], [lanesA + 5.6, -1]] as const) {
    for (let k = 0; k < 4; k++) {
      const z = -150 + k * 85 + rand() * 30
      const paintMat = pick()
      for (const moving of [false, true]) {
        const c = car(paintMat, carGlass, under)
        // Nose (+x of the model) in the direction of travel.
        c.rotation.y = dir > 0 ? -Math.PI / 2 : Math.PI / 2
        c.position.set(x, 0, z)
        if (moving) {
          c.traverse((o) => (o.userData.dynamic = true))
          traffic.add(c)
          cars.push({ obj: c, speed: dir * (11 + rand() * 4) })
        } else parked.add(c)
      }
    }
  }

  // --- Opposite the stand: three low terraces behind the fence, pavilions with green roofs.
  const far = at.far
  for (let s = 0; s < 3; s++) {
    const h = 0.35 * (s + 1)
    box(84, h, 1, 0, h / 2, far + 0.6 + s, s % 2 ? concrete : concreteDark)
  }
  const turfRoof = std(0x5c9d45, 0.95)
  const back = far + 3.6
  for (const px of [-32, -11, 11, 32]) {
    box(13, 3.2, 6, px, 1.6, back + 3, m.woodMat(13, 3.2))
    box(13.4, 0.3, 6.4, px, 3.35, back + 3, turfRoof)
  }
  // Grass banks between the pavilions, and a small white box on the halfway line.
  for (const gx of [-21.5, 21.5]) box(8, 2.2, 6, gx, 1.1, back + 3, turfRoof)
  box(8, 1.2, 6, 0, 0.6, back + 3, turfRoof)
  box(2.6, 2.4, 2.4, 0, 2.4, far + 1.8, std(0xf3f3f0, 0.6))
  box(2.2, 0.9, 0.06, 0, 2.6, far + 0.58, m.glass)

  // Behind the pavilions, as on the aerial photo: a smaller second hockey pitch on the east,
  // clay tennis courts to the west of it and in a row below it. Everything runs the same way
  // as the main pitch.
  const clay = ground(0xb5562f, 0.95)
  const clayLine = ground(0xf2efe8, 0.6)
  clayLine.polygonOffsetFactor = -4
  clayLine.polygonOffsetUnits = -4
  const fenceGlass = new THREE.MeshStandardMaterial({ color: 0x24412f, transparent: true, opacity: 0.35 })
  const fence = std(0x24412f, 0.8)
  const courtNet = new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.9, transparent: true, opacity: 0.45 })
  const courtTape = std(0xf4f4f0, 0.6)
  const netPost = std(0x2b2f35, 0.5, 0.4)
  /** A clay court (36 x 18 m with its run-off) centred on (cx, cz), length along x. */
  const court = (cx: number, cz: number) => {
    // Length along x: the court frame's z (along the court) points to world +x.
    COURT_SPOTS.tennis.push({ x: cx, z: cz, rotY: Math.PI / 2 })
    flat(cx - 18, cx + 18, cz - 9, cz + 9, clay)
    const line = (x0: number, x1: number, z0: number, z1: number) => flat(x0, x1, z0, z1, clayLine, 0.01)
    for (const lz of [-5.49, -4.11, 4.11, 5.49]) line(cx - 11.89, cx + 11.89, cz + lz - 0.05, cz + lz + 0.05)
    for (const lx of [-11.89, 11.89]) line(cx + lx - 0.05, cx + lx + 0.05, cz - 5.49, cz + 5.49)
    for (const lx of [-6.4, 6.4]) line(cx + lx - 0.05, cx + lx + 0.05, cz - 4.11, cz + 4.11)
    line(cx - 6.4, cx + 6.4, cz - 0.05, cz + 0.05)
    // Net: see-through mesh with a white band on top, and the posts outside the doubles lines.
    box(0.03, 0.85, 12.8, cx, 0.5, cz, courtNet)
    box(0.05, 0.07, 12.8, cx, 0.95, cz, courtTape)
    for (const pz of [-6.4, 6.4]) box(0.08, 1.07, 0.08, cx, 0.53, cz + pz, netPost)
  }
  /** A fenced block of courts: x0..x1, z0..z1. */
  const block = (x0: number, x1: number, z0: number, z1: number) => {
    for (const [fx, fz, w, d] of [[(x0 + x1) / 2, z0, x1 - x0, 0.06], [(x0 + x1) / 2, z1, x1 - x0, 0.06], [x0, (z0 + z1) / 2, 0.06, z1 - z0], [x1, (z0 + z1) / 2, 0.06, z1 - z0]] as const) {
      box(w, 3, d, fx, 1.5, fz, fenceGlass)
    }
    for (let fx = x0; fx <= x1 + 0.01; fx += 4) for (const fz of [z0, z1]) box(0.08, 3.1, 0.08, fx, 1.55, fz, fence)
  }
  const t0 = far + 12
  // West of the second pitch: two blocks of two courts side by side, the outer one by the car park.
  court(-66, t0 + 10)
  court(-66, t0 + 28)
  block(-84, -48, t0 + 1, t0 + 37)
  court(-26, t0 + 13)
  court(-26, t0 + 31)
  block(-44, -8, t0 + 4, t0 + 40)
  // The second pitch.
  const p2len = 56
  const p2wid = 46
  const p2x = 22
  const p2z = t0 + 2 + p2wid / 2 + 2
  flat(p2x - p2len / 2 - 2, p2x + p2len / 2 + 2, p2z - p2wid / 2 - 2, p2z + p2wid / 2 + 2, ground(0x1f3f86, 0.9))
  const p2Mat = new THREE.MeshStandardMaterial({ map: secondPitchTexture(p2len, p2wid, 12), roughness: 0.66 })
  // Pulled forward more than the surround under it, so the lines always win.
  p2Mat.polygonOffset = true
  p2Mat.polygonOffsetFactor = -4
  p2Mat.polygonOffsetUnits = -4
  const p2 = new THREE.Mesh(new THREE.PlaneGeometry(p2len, p2wid), p2Mat)
  p2.rotation.x = -Math.PI / 2
  p2.position.set(p2x, 0.03, p2z)
  p2.receiveShadow = true
  root.add(p2)
  const white = std(0xf4f4f4, 0.5)
  for (const sx of [-1, 1]) {
    const goal = new THREE.Group()
    box(0.06, 0.06, 3.66, 0, 2.14, 0, white, goal)
    for (const gz of [-1.83, 1.83]) box(0.06, 2.14, 0.06, 0, 1.07, gz, white, goal)
    goal.position.set(p2x + sx * (p2len / 2 - 0.5), 0, p2z)
    root.add(goal)
  }
  for (let fx = p2x - p2len / 2 - 2; fx <= p2x + p2len / 2 + 2.01; fx += 4) box(0.06, 3, 0.06, fx, 1.5, p2z + p2wid / 2 + 2, black)
  // Below it, a row of two more courts.
  const rowZ = p2z + p2wid / 2 + 13
  court(p2x - 18, rowZ)
  court(p2x + 18, rowZ)
  block(p2x - 36, p2x + 36, rowZ - 9, rowZ + 9)

  // --- West: the street Halfweg with parked cars along it, and the park's trees beyond.
  const w0 = -PITCH.halfL - 16
  flat(w0 - 6, w0, -140, 36, asphalt)
  flat(w0, w0 + 2.4, -140, 36, ground(0x9d9d98, 0.9))
  for (let z = -80; z <= 10; z += 5.2) {
    if (rand() < 0.25) continue
    const c = car(pick(), carGlass, under)
    c.rotation.y = Math.PI / 2
    c.position.set(w0 + 1.2, 0, z)
    root.add(c)
  }
  for (let i = 0; i < 26; i++) {
    const t = rand() < 0.5 ? autumnTree(rand, 0.9 + rand() * 0.5) : pineTree(rand, 0.9 + rand() * 0.6)
    t.position.set(w0 - 10 - rand() * 40, 0, -110 + rand() * 150)
    root.add(t)
  }

  // --- Behind the sports halls: the car park, two long rows.
  const pz = at.hallBack - 6
  flat(at.houseLeft, PITCH.halfL + 4, pz - 22, pz + 4, asphalt)
  for (const row of [0, 1]) {
    for (let x = at.houseLeft + 3; x < PITCH.halfL + 2; x += 2.7) {
      if (rand() < 0.2) continue
      const c = car(pick(), carGlass, under)
      // Parked side by side, nose in: across the row, some facing each way.
      c.rotation.y = rand() < 0.5 ? Math.PI / 2 : -Math.PI / 2
      c.position.set(x, 0, pz - 4 - row * 11)
      root.add(c)
    }
  }


  return {
    update(dt) {
      if (!traffic.visible) return
      for (const c of cars) {
        c.obj.position.z += c.speed * dt
        if (c.obj.position.z > z1) c.obj.position.z = z0
        else if (c.obj.position.z < z0) c.obj.position.z = z1
      }
    },
    setDetail(level) {
      traffic.visible = level < 0
      parked.visible = level >= 0
    },
  }
}

function buildGantoise(root: THREE.Group, fans: Fan[]): Updatable[] {
  const rand = mulberry32(21)
  const concrete = std(0xd8d5cf, 0.9)
  const concreteDark = std(0xbdb9b2, 0.9)
  const black = std(0x1b1d21, 0.5, 0.4)
  // Glass that picks up the sky, as on the photos.
  const glass = new THREE.MeshStandardMaterial({ color: 0x6f8ea6, roughness: 0.05, metalness: 0.35, envMapIntensity: 2.5 })
  const balustrade = new THREE.MeshStandardMaterial({ color: 0xbfd8e6, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.32 })
  const wood = woodTexture()
  const woodMat = (w: number, h: number) => {
    const t = wood.clone()
    t.repeat.set(w / 2, h / 2)
    t.needsUpdate = true
    return new THREE.MeshStandardMaterial({ map: t, roughness: 0.85 })
  }
  /** Where `box` puts things unless told otherwise. */
  let into: THREE.Object3D = root
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, parent: THREE.Object3D = into) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }

  // --- Main side (z < 0): concrete terraces and the clubhouse on top. As on the aerial photos they
  // sit left of the middle; the padel courts take the rest of that side, up to the corner.
  // Coordinates below are relative to MAIN_X; the terraces are centred on TC.
  const MAIN_X = -23
  const TC = 11.5
  const main = new THREE.Group()
  main.position.x = MAIN_X
  root.add(main)
  into = main
  const rows = 8
  const rise = 0.42
  const depth = 0.85
  const front = -(PITCH.halfW + 5.4)
  const len = 49
  for (let r = 0; r < rows; r++) {
    const h = rise * (r + 1)
    box(len, h, depth, TC, h / 2, front - r * depth - depth / 2, r % 2 ? concrete : concreteDark)
  }
  const top = rise * rows
  const back = front - rows * depth
  // Two staircases through the terraces (half-height steps, slightly darker).
  const stairs = [-1, 25]
  for (const sx of stairs) {
    for (let r = 0; r < rows * 2; r++) {
      const h = (rise / 2) * (r + 1)
      box(1.6, 0.04, depth / 2, sx, h + 0.02, front - r * (depth / 2) - depth / 4, concreteDark)
    }
  }
  // Black railings: along the front of the terraces and along the top.
  const rail = (x0: number, x1: number, z: number, y: number) => {
    box(x1 - x0, 0.05, 0.05, (x0 + x1) / 2, y + 1.05, z, black)
    for (let x = x0; x <= x1 + 0.01; x += 2) box(0.04, 1.05, 0.04, x, y + 0.52, z, black)
  }
  rail(TC - len / 2, TC + len / 2, front + 0.15, 0)
  rail(TC - len / 2, -9, back + 0.3, top)
  // Terrace (top level) and the plinth under the clubhouse.
  const houseX0 = -8
  const houseX1 = 26
  const houseFront = back - 1.2
  const houseDepth = 12.5
  box(len, top, 9, TC, top / 2, back - 4.5, concrete)
  box(houseX1 - houseX0 + 6, top, houseDepth + 4, (houseX0 + houseX1) / 2, top / 2, houseFront - houseDepth / 2, concrete)
  const hx = (houseX0 + houseX1) / 2
  const hw = houseX1 - houseX0
  // Ground floor: glass front with black mullions, timber ends.
  const g0 = top
  const g1 = g0 + 3.6
  box(hw, 3.6, 0.15, hx, g0 + 1.8, houseFront, glass)
  for (let x = houseX0; x <= houseX1; x += 1.7) box(0.08, 3.6, 0.2, x, g0 + 1.8, houseFront + 0.05, black)
  box(hw, 3.6, houseDepth, hx, g0 + 1.8, houseFront - houseDepth / 2 - 0.1, woodMat(hw, 3.6))
  // First floor slab with a timber band, balcony forwards, glass balustrade.
  const slabFront = houseFront + 2.2
  box(hw + 2, 0.55, houseDepth + 2.4, hx, g1 + 0.27, slabFront - (houseDepth + 2.4) / 2, woodMat(hw + 2, 0.55))
  box(hw + 2, 1.1, 0.04, hx, g1 + 1.1, slabFront, balustrade)
  // First floor: glass front set back, timber walls.
  const f0 = g1 + 0.55
  const f1 = f0 + 3.3
  const floorFront = houseFront - 1.2
  box(hw - 2, 3.3, 0.15, hx + 1, f0 + 1.65, floorFront, glass)
  for (let x = houseX0 + 2; x <= houseX1; x += 1.7) box(0.08, 3.3, 0.2, x, f0 + 1.65, floorFront + 0.05, black)
  box(hw - 2, 3.3, houseDepth - 1.4, hx + 1, f0 + 1.65, floorFront - (houseDepth - 1.4) / 2 - 0.1, woodMat(hw, 3.3))
  // Timber block at the left end (as on the photo from the pitch): closed timber on the first
  // floor, and on the ground floor a glass front with black mullions, one storey high.
  box(6, f1 - g0 + 0.6, houseDepth + 1, houseX0 - 3, g0 + (f1 - g0 + 0.6) / 2, houseFront - houseDepth / 2 + 0.5, woodMat(6, f1 - g0))
  box(5.4, 3.2, 0.12, houseX0 - 3, g0 + 1.7, houseFront + 1.05, glass)
  for (const mx of [-2.7, -0.9, 0.9, 2.7]) box(0.1, 3.2, 0.16, houseX0 - 3 + mx, g0 + 1.7, houseFront + 1.08, black)
  box(5.6, 0.14, 0.18, houseX0 - 3, g0 + 3.33, houseFront + 1.08, black)
  // Roof: thin dark slab with a timber fascia and a deep overhang; solar panels on top.
  const roofFront = houseFront + 0.8
  box(hw + 9, 0.5, houseDepth + 2, hx - 1.5, f1 + 0.25, roofFront - (houseDepth + 2) / 2, std(0x2b2d31, 0.8))
  box(hw + 9, 0.7, 0.12, hx - 1.5, f1 + 0.2, roofFront, woodMat(hw + 9, 0.7))
  const solar = std(0x1d2a44, 0.25, 0.6)
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 2; j++) {
      const p = box(3.2, 0.06, 1.8, houseX0 + 3 + i * 4.4, f1 + 0.75, roofFront - 4 - j * 3, solar)
      p.rotation.x = 0.3
    }
  }
  // A few tables and parasols on the terrace.
  const table = std(0x26282c, 0.6)
  for (let i = 0; i < 8; i++) {
    const tx = houseX0 + 1.5 + i * 4
    box(0.8, 0.05, 0.8, tx, top + 0.75, back - 2.5, table)
    box(0.06, 0.75, 0.06, tx, top + 0.37, back - 2.5, table)
  }

  // Spectators on the terraces and a few on the terrace above.
  const v = new THREE.Vector3()
  for (let r = 0; r < rows; r++) {
    const seats = Math.round(len * 1.5)
    for (let i = 0; i < seats; i++) {
      if (rand() < 0.62) continue
      const x = TC - len / 2 + 0.4 + i * (len / seats)
      if (stairs.some((sx) => Math.abs(x - sx) < 1)) continue
      v.set(x, rise * (r + 1), front - r * depth - depth / 2 + 0.1)
      fans.push({ x: v.x + MAIN_X, y: v.y, z: v.z, rot: Math.PI, phase: rand() * 6, team: rand() < 0.75 ? 0 : 1, standing: false })
    }
  }
  for (let i = 0; i < 26; i++) {
    fans.push({ x: houseX0 + MAIN_X + rand() * (hw - 2), y: top, z: back - 0.8 - rand() * 2, rot: Math.PI, phase: rand() * 6, team: 0, standing: true })
  }
  into = root

  // --- Opposite side (z > 0): black fence, dugouts, trees and houses.
  const far = PITCH.halfW + 5.2
  rail(-PITCH.halfL - 4, PITCH.halfL + 4, far, 0)
  for (const dx of [-9, 9]) {
    const g = new THREE.Group()
    box(5, 0.08, 1.6, 0, 2.2, 0, new THREE.MeshStandardMaterial({ color: 0xcfe6f2, transparent: true, opacity: 0.45 }), g)
    for (const px of [-2.4, 2.4]) box(0.08, 2.2, 0.08, px, 1.1, 0.7, black, g)
    box(5, 1.4, 0.06, 0, 0.9, -0.75, new THREE.MeshStandardMaterial({ color: 0xcfe6f2, transparent: true, opacity: 0.35 }), g)
    box(4.6, 0.45, 0.45, 0, 0.45, -0.4, std(0x1f3a66, 0.6), g)
    g.position.set(dx, 0, far - 1.6)
    root.add(g)
  }
  // Trees behind the pavilions (the tennis courts and the road keep their space).
  for (let i = 0; i < 22; i++) {
    const x = -90 + i * 6.5 + (rand() - 0.5) * 3
    const t = rand() < 0.6 ? autumnTree(rand, 0.9 + rand() * 0.4) : pineTree(rand, 0.9 + rand() * 0.6)
    t.position.set(x, 0, (x < -10 ? far + 58 : far + 100) + rand() * 10)
    root.add(t)
  }
  // The red-brick house with white trim, and neighbours, further back.
  const brick = house(9, 8, 7.5, 0xa4523a, 0x3b2f2c)
  brick.position.set(-100, 0, far + 30)
  brick.rotation.y = Math.PI
  root.add(brick)
  for (let i = 0; i < 4; i++) {
    const h = house(8, 7, 6 + rand() * 2, [0xe9e3d6, 0xd7e3ea, 0xb35a42][i % 3], 0x2f3640)
    h.position.set(-75 + i * 13, 0, far + 75 + rand() * 4)
    h.rotation.y = Math.PI
    root.add(h)
  }

  // --- Behind the goals: tall black ball-stop nets (hidden when the camera is behind them).
  const linkTex = chainLinkTexture()
  for (const sx of [1, -1]) {
    const end = endGroup(root, sx)
    const w = PITCH.width + 10
    const tex = linkTex.clone()
    tex.repeat.set(w / 0.5, 6 / 0.5)
    tex.needsUpdate = true
    const net = new THREE.Mesh(
      new THREE.PlaneGeometry(w, 6),
      new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide }),
    )
    net.position.set(sx * (PITCH.halfL + 5.6), 3, 0)
    net.rotation.y = Math.PI / 2
    end.add(net)
    for (let i = 0; i <= 10; i++) box(0.1, 6.2, 0.1, sx * (PITCH.halfL + 5.6), 3.1, -w / 2 + (i * w) / 10, black, end)
  }

  // --- Three padel courts beside the clubhouse, side by side along the side-line. Each runs
  // 20 m away from the pitch: blue floor, net across the middle, glass ends and black frames.
  const padelFloor = std(0x2456a8, 0.9)
  const courtNet = new THREE.MeshStandardMaterial({ color: 0x15181c, roughness: 0.9, transparent: true, opacity: 0.45 })
  const courtTape = std(0xf4f4f0, 0.6)
  const padelGlass = new THREE.MeshStandardMaterial({ color: 0xd6ecf5, transparent: true, opacity: 0.22, roughness: 0.05 })
  const padelLine = std(0xffffff, 0.6)
  const padelFront = -(PITCH.halfW + 8)
  // Centre of the first court: the three run from just right of the terraces to the corner.
  const PADEL_X = MAIN_X + TC + len / 2 + 6
  for (let i = 0; i < 3; i++) {
    const g = new THREE.Group()
    // Built along x (20 m) and turned a quarter so the length points away from the pitch.
    box(20, 0.05, 10, 0, 0.03, 0, padelFloor, g)
    for (const sx of [-6.95, 6.95]) box(0.05, 0.02, 9.6, sx, 0.07, 0, padelLine, g)
    box(13.9, 0.02, 0.05, 0, 0.07, 0, padelLine, g)
    // Net: see-through mesh with a white band on top, between two posts.
    box(0.03, 0.82, 10, 0, 0.47, 0, courtNet, g)
    box(0.05, 0.07, 10, 0, 0.88, 0, courtTape, g)
    for (const ez of [-5, 5]) box(0.07, 0.92, 0.07, 0, 0.46, ez, black, g)
    for (const ex of [-10, 10]) box(0.06, 3, 10, ex, 1.5, 0, padelGlass, g)
    // Side walls: glass for the first 4 m from each end, open (mesh) in between.
    for (const ez of [-5, 5]) for (const sx of [-8, 8]) box(4, 3, 0.06, sx, 1.5, ez, padelGlass, g)
    for (let p = -10; p <= 10; p += 4) for (const ez of [-5, 5]) box(0.07, 4, 0.07, p, 2, ez, black, g)
    for (const ez of [-5, 5]) box(20, 0.08, 0.08, 0, 4, ez, black, g)
    g.rotation.y = Math.PI / 2
    g.position.set(PADEL_X + i * 10.2, 0, padelFront - 10)
    // Length along z; the near side (court frame z < 0) faces the pitch, at world +z.
    COURT_SPOTS.padel.push({ x: PADEL_X + i * 10.2, z: padelFront - 10, rotY: Math.PI })
    root.add(g)
  }

  // --- Two closed sports halls side by side behind the clubhouse and the padel courts: light
  // concrete walls, a strip of high windows, and dark roofs covered in solar panels with a few
  // skylights (as on the aerial photo).
  const hallFront = padelFront - 21.5
  const hallDepth = 34
  const solarRoof = (w: number, d: number) => {
    const tex = solarTexture()
    tex.repeat.set(w / 2.2, d / 1.4)
    tex.needsUpdate = true
    return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35, metalness: 0.3 })
  }
  const hallWall = std(0xb7bbbf, 0.9)
  const skylight = std(0xe8edf0, 0.4)
  const halls: [number, number, number][] = [
    // [left x, right x, height]: behind the clubhouse, and behind the padel courts.
    [MAIN_X - 10, PADEL_X - 6, 10.5],
    [PADEL_X - 5.5, PADEL_X + 26, 9.5],
  ]
  for (const [x0, x1, h] of halls) {
    const w = x1 - x0
    const x = (x0 + x1) / 2
    const z = hallFront - hallDepth / 2
    box(w, h, hallDepth, x, h / 2, z, hallWall)
    box(w - 4, 1.2, 0.1, x, h - 1.8, hallFront + 0.01, glass)
    for (let wx = x0 + 2; wx <= x1 - 2; wx += 3) box(0.1, 1.2, 0.14, wx, h - 1.8, hallFront + 0.03, black)
    // A low-pitched roof with its ridge along the hall, both slopes covered in solar panels, and
    // a skylight on each slope (as on the aerial photo). The gable ends are closed in concrete.
    const rise = 2.2
    const half = hallDepth / 2
    const gable = new THREE.Shape()
    gable.moveTo(-half, 0)
    gable.lineTo(half, 0)
    gable.lineTo(0, rise)
    gable.closePath()
    const gableGeo = new THREE.ExtrudeGeometry(gable, { depth: w, bevelEnabled: false })
    gableGeo.rotateY(Math.PI / 2)
    gableGeo.translate(x0, h, z)
    const attic = new THREE.Mesh(gableGeo, hallWall)
    root.add(attic)
    const slope = Math.atan2(rise, half)
    const slopeLen = Math.hypot(rise, half) + 0.4
    for (const side of [1, -1]) {
      const panel = box(w + 0.4, 0.25, slopeLen, x, h + rise / 2 + 0.12, z + (side * half) / 2, solarRoof(w, slopeLen))
      panel.rotation.x = side * slope
      for (const f of [-0.2, 0.25]) {
        const sky = box(2.4, 0.6, 2.4, x + f * w, h + rise / 2 + 0.4, z + (side * half) / 2, skylight)
        sky.rotation.x = side * slope
      }
    }
  }

  // --- Slim floodlight masts along both sides.
  const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff6dc).multiplyScalar(3), toneMapped: false })
  for (const [i, mx] of [-40, 0, 40].entries()) {
    for (const sz of [1, -1]) {
      const g = new THREE.Group()
      box(0.25, 22, 0.25, 0, 11, 0, std(0x9aa3ad, 0.5, 0.6), g)
      box(2.6, 1.2, 0.3, 0, 22.4, 0, std(0x9aa3ad, 0.5, 0.6), g)
      for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++) {
        const l = new THREE.Mesh(new THREE.CircleGeometry(0.22, 10), lampMat)
        l.position.set(-0.9 + c * 0.6, 22.1 + r * 0.55, -sz * 0.16)
        l.rotation.y = sz > 0 ? Math.PI : 0
        g.add(l)
      }
      // On the far side the masts stand well back, behind the side-line camera.
      // On the far side they stand between the tennis courts and the second pitch, and at its edges.
      g.position.set(sz > 0 ? [-46, -7, 51][i] : mx, 0, sz > 0 ? PITCH.halfW + 70 : -(PITCH.halfW + 6.8))
      root.add(g)
    }
  }

  const roadCars = addSurroundings(root, rand, { box, concrete, concreteDark, black, glass, woodMat }, {
    far,
    hallBack: hallFront - hallDepth,
    houseLeft: MAIN_X - 14,
  })

  // --- Big white clouds in the sky (as in the photos); grey rain clouds, none in the dark.
  const cloudMat = WEATHER.rain
    ? new THREE.MeshStandardMaterial({ color: 0x8d96a0, roughness: 1, emissive: 0x3a424b, fog: false })
    : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, emissive: 0x8a99aa, fog: false })
  const blob = new THREE.IcosahedronGeometry(1, 1)
  for (let i = 0; i < (WEATHER.night ? 0 : WEATHER.rain ? 14 : 9); i++) {
    const a = rand() * Math.PI * 2
    const cx = Math.cos(a) * (250 + rand() * 50)
    const cz = Math.sin(a) * (240 + rand() * 50)
    const cy = 90 + rand() * 30
    for (let k = 0; k < 6; k++) {
      const m = new THREE.Mesh(blob, cloudMat)
      const s = 9 + rand() * 9
      m.scale.set(s * 1.4, s * 0.8, s)
      m.position.set(cx + (rand() - 0.5) * 30, cy + rand() * 8, cz + (rand() - 0.5) * 20)
      root.add(m)
    }
  }
  return [roadCars]
}

/* ---------------------------------------------------------------- indoor hall (blaashal) */

/** Indoor side-boards: low white boards with a wooden top along both side-lines. */
function addSideBoards(root: THREE.Group): void {
  const white = std(0xf4f4f2, 0.6)
  const wood = std(0xc8a06a, 0.7)
  for (const sz of [1, -1]) {
    const board = new THREE.Mesh(new THREE.BoxGeometry(PITCH.length, 0.12, 0.08), white)
    board.position.set(0, 0.06, sz * (PITCH.halfW + 0.04))
    board.userData.keepShadow = true
    root.add(board)
    const top = new THREE.Mesh(new THREE.BoxGeometry(PITCH.length, 0.02, 0.1), wood)
    top.position.set(0, 0.125, sz * (PITCH.halfW + 0.04))
    root.add(top)
  }
}

/** White membrane with seams, for the inside of the air dome. */
function membraneTexture(): THREE.CanvasTexture {
  const [c, g] = canvas2d(512, 64)
  g.fillStyle = '#f4f6f8'
  g.fillRect(0, 0, 512, 64)
  for (let x = 0; x < 512; x += 32) {
    g.fillStyle = 'rgba(150,165,180,0.35)'
    g.fillRect(x, 0, 3, 64)
    g.fillStyle = 'rgba(255,255,255,0.8)'
    g.fillRect(x + 3, 0, 4, 64)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  return tex
}

/**
 * The air dome ("blaashal"): a white inflated membrane over the hall, ceiling lamps,
 * a beige tiled floor round the field, benches and spectators along the side.
 * Only the inside of the membrane is drawn, so the high camera looks in through the roof.
 */
function buildHall(root: THREE.Group, fans: Fan[]): void {
  const rand = mulberry32(31)
  const a = PITCH.halfL + 12
  const c = PITCH.halfW + 10
  const h = 13
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(1, 64, 24, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: membraneTexture(), side: THREE.BackSide, roughness: 0.9, emissive: 0x9aa4ad, emissiveIntensity: 0.35 }),
  )
  dome.scale.set(a, h, c)
  dome.userData.dynamic = true
  root.add(dome)
  // The membrane meets the floor on a low anchoring skirt.
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.6, 64, 1, true), new THREE.MeshStandardMaterial({ color: 0xc9ced3, side: THREE.BackSide }))
  skirt.scale.set(a, 1, c)
  skirt.position.y = 0.3
  root.add(skirt)

  // (No lamp fittings: from the high camera they got in the way. The hall is lit by the scene lights.)

  // Team benches (blue chairs) along the far side, spectators sitting along the near side.
  const chair = std(0x2f6fd6, 0.6)
  for (let i = 0; i < 14; i++) {
    const x = -10 + i * 1.5 + (i >= 7 ? 3 : 0)
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.45, 0.45), chair)
    seat.position.set(x, 0.23, -(PITCH.halfW + 2.6))
    root.add(seat)
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.06), chair)
    back.position.set(x, 0.65, -(PITCH.halfW + 2.85))
    root.add(back)
  }
  for (let i = 0; i < 46; i++) {
    const x = -PITCH.halfL + 4 + rand() * (PITCH.length - 8)
    const standing = rand() < 0.3
    fans.push({ x, y: 0, z: PITCH.halfW + 2.4 + rand() * 2.5, rot: Math.PI, phase: rand() * 6, team: rand() < 0.75 ? 0 : 1, standing })
  }
  // Entrance door (airlock) at one end.
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.3, 2.4, 1.6), std(0xe6e9ec, 0.6))
  door.position.set(a - 1.2, 1.2, c * 0.45)
  root.add(door)
}
