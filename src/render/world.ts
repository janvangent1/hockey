import * as THREE from 'three'
import { GFX } from './gfx'
import type { Match } from '../sim/match'
import { MODE, PITCH } from '../sim/pitch'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { css, type OpponentTeam } from '../sim/teams'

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

export interface World {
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
  update(dt: number, match: Match): void
}

export function buildWorld(scene: THREE.Scene, opponent: OpponentTeam): World {
  const v = MODE.indoor ? VENUES.hall : VENUES.gantoise
  HARBOUR = opponent.shirt
  OPP_TEXT = opponent.name.toUpperCase()
  OPP_FG = opponent.number
  const root = new THREE.Group()
  scene.add(root)
  scene.background = new THREE.Color(v.skyHorizon)
  scene.fog = new THREE.Fog(v.fog, 150, 360)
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
  const fill = new THREE.DirectionalLight(0xbcd4ff, 0.5)
  fill.position.set(40, 30, -30)
  root.add(fill)

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(700, 700), std(v.surround, 1))
  ground.rotation.x = -Math.PI / 2
  ground.position.y = -0.05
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
      // Water-based hockey turf has a soft sheen where the sun catches it.
      roughness: MODE.indoor ? 0.6 : 0.66,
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
    buildGantoise(root, fans)
  }
  // Only the goals cast real shadows; stands, buildings, trees and fences don't need the
  // shadow pass (it was a large share of the drawing work).
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !o.userData.keepShadow) o.castShadow = false
  })
  parts.push(addCrowd(root, fans.filter((f) => !f.end)))
  for (const side of [1, -1]) {
    const endFans = fans.filter((f) => f.end === side)
    if (endFans.length) parts.push(addCrowd(endGroup(root, side), endFans))
  }
  mergeStatic(root)
  const ends = root.children.filter((c) => c.userData.occluder) as THREE.Group[]
  for (const g of ends) mergeStatic(g)

  let simple = false
  return {
    setDetail(level) {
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
      for (const p of parts) p.update(dt, match)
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

function boardTexture(messages: { text: string; bg: string; fg: string }[]): THREE.CanvasTexture {
  const segW = 512
  const [canvas, ctx] = canvas2d(segW * messages.length, 64)
  messages.forEach((m, i) => {
    ctx.fillStyle = m.bg
    ctx.fillRect(i * segW, 0, segW, 64)
    ctx.fillStyle = m.fg
    ctx.font = 'italic 800 40px "Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(m.text, i * segW + segW / 2, 34)
  })
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.anisotropy = 8
  return tex
}

/** Pitch-side boards that scroll, and flash GOAL after a goal. */
function addBoards(root: THREE.Group, v: Venue): Updatable {
  const normalTex = boardTexture([
    { text: 'GANTOISE HOCKEY', bg: v.boardBg, fg: v.boardFg },
    { text: 'GANTOISE', bg: '#6cc0f0', fg: '#ffffff' },
    { text: 'HUP GANTOISE!', bg: v.boardBg, fg: v.boardAccent },
    { text: OPP_TEXT, bg: css(HARBOUR), fg: OPP_FG },
    { text: 'FAIR PLAY', bg: v.boardBg, fg: v.boardFg },
  ])
  const goalTex = boardTexture([
    { text: 'GOAL!', bg: '#ffffff', fg: '#0b1a33' },
    { text: 'GOAL!', bg: '#e63946', fg: '#ffffff' },
  ])
  goalTex.repeat.x = 36 / 14.4
  const h = 0.9
  const mat = new THREE.MeshBasicMaterial({ map: normalTex, toneMapped: false })
  const goalMat = new THREE.MeshBasicMaterial({ map: goalTex, toneMapped: false })
  const backMat = std(0x111827, 0.8)
  const meshes: THREE.Mesh[] = []
  const place = (length: number, x: number, z: number, rotY: number) => {
    const g = new THREE.Group()
    const face = new THREE.Mesh(new THREE.PlaneGeometry(length, h), mat)
    face.userData.dynamic = true // swaps to the GOAL texture
    face.position.y = h / 2 + 0.05
    const uv = face.geometry.attributes.uv as THREE.BufferAttribute
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * (length / ((36 * h) / 0.9)))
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
  place(PITCH.length + 8, 0, sideZ, Math.PI)
  place(PITCH.length + 8, 0, -sideZ, 0)
  place(PITCH.width + 8, endX, 0, -Math.PI / 2)
  place(PITCH.width + 8, -endX, 0, Math.PI / 2)

  let t = 0
  return {
    update(dt, match) {
      t += dt
      const goal = match.phase === 'goal'
      normalTex.offset.x = (t * 0.035) % 1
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
    if (o !== root && o.userData.occluder) return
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

function buildGantoise(root: THREE.Group, fans: Fan[]): void {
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
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, parent: THREE.Object3D = root) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }

  // --- Main side (z < 0): concrete terraces and the clubhouse on top.
  const rows = 8
  const rise = 0.42
  const depth = 0.85
  const front = -(PITCH.halfW + 5.4)
  const len = 62
  for (let r = 0; r < rows; r++) {
    const h = rise * (r + 1)
    box(len, h, depth, 0, h / 2, front - r * depth - depth / 2, r % 2 ? concrete : concreteDark)
  }
  const top = rise * rows
  const back = front - rows * depth
  // Two staircases through the terraces (half-height steps, slightly darker).
  for (const sx of [-16, 18]) {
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
  rail(-len / 2, len / 2, front + 0.15, 0)
  rail(-len / 2, -9, back + 0.3, top)
  // Terrace (top level) and the plinth under the clubhouse.
  const houseX0 = -8
  const houseX1 = 26
  const houseFront = back - 1.2
  const houseDepth = 12.5
  box(len, top, 9, 0, top / 2, back - 4.5, concrete)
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
  // Tall timber block at the left end (stairwell), with a glass corner.
  box(6, f1 - g0 + 0.6, houseDepth + 1, houseX0 - 3, g0 + (f1 - g0 + 0.6) / 2, houseFront - houseDepth / 2 + 0.5, woodMat(6, f1 - g0))
  box(4.5, f1 - g0 - 1, 0.12, houseX0 - 3, g0 + (f1 - g0 - 1) / 2, houseFront + 1.05, glass)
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
    for (let i = 0; i < 95; i++) {
      if (rand() < 0.62) continue
      const x = -len / 2 + 0.4 + i * (len / 95)
      if (Math.abs(x + 16) < 1 || Math.abs(x - 18) < 1) continue
      v.set(x, rise * (r + 1), front - r * depth - depth / 2 + 0.1)
      fans.push({ x: v.x, y: v.y, z: v.z, rot: Math.PI, phase: rand() * 6, team: rand() < 0.75 ? 0 : 1, standing: false })
    }
  }
  for (let i = 0; i < 26; i++) {
    fans.push({ x: houseX0 + rand() * (hw - 2), y: top, z: back - 0.8 - rand() * 2, rot: Math.PI, phase: rand() * 6, team: 0, standing: true })
  }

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
  for (let i = 0; i < 34; i++) {
    const x = -70 + i * 4.3 + (rand() - 0.5) * 2
    const t = rand() < 0.6 ? autumnTree(rand, 0.9 + rand() * 0.4) : pineTree(rand, 0.9 + rand() * 0.6)
    t.position.set(x, 0, far + 7 + rand() * 6)
    root.add(t)
  }
  // The red-brick house with white trim, and neighbours.
  const brick = house(9, 8, 7.5, 0xa4523a, 0x3b2f2c)
  brick.position.set(-30, 0, far + 22)
  brick.rotation.y = Math.PI
  root.add(brick)
  for (let i = 0; i < 4; i++) {
    const h = house(8, 7, 6 + rand() * 2, [0xe9e3d6, 0xd7e3ea, 0xb35a42][i % 3], 0x2f3640)
    h.position.set(-5 + i * 16, 0, far + 26 + rand() * 4)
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

  // --- Padel courts beside the clubhouse: blue courts, glass walls, black frames.
  const padelFloor = std(0x2456a8, 0.9)
  const padelGlass = new THREE.MeshStandardMaterial({ color: 0xd6ecf5, transparent: true, opacity: 0.22, roughness: 0.05 })
  for (let i = 0; i < 2; i++) {
    const g = new THREE.Group()
    box(20, 0.05, 10, 0, 0.03, 0, padelFloor, g)
    box(0.04, 0.02, 9.6, 0, 0.07, 0, std(0xffffff, 0.6), g)
    box(0.05, 0.9, 10, 0, 0.45, 0, std(0x111111, 0.7), g)
    for (const ex of [-10, 10]) box(0.06, 3, 10, ex, 1.5, 0, padelGlass, g)
    for (const ez of [-5, 5]) box(20, 3, 0.06, 0, 1.5, ez, padelGlass, g)
    for (let p = -10; p <= 10; p += 4) for (const ez of [-5, 5]) box(0.08, 4, 0.08, p, 2, ez, black, g)
    g.position.set(PITCH.halfL + 22 + i * 22.5, 0, -(PITCH.halfW + 18))
    root.add(g)
  }
  // The big dark sports hall behind.
  box(60, 7, 28, 30, 3.5, back - houseDepth - 26, std(0x5a5e64, 0.9))

  // --- Slim floodlight masts along both sides.
  const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff6dc).multiplyScalar(3), toneMapped: false })
  for (const mx of [-40, 0, 40]) {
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
      g.position.set(mx, 0, sz > 0 ? PITCH.halfW + 34 : -(PITCH.halfW + 6.8))
      root.add(g)
    }
  }

  // --- Big white clouds in the sky (as in the photos).
  const cloudMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, emissive: 0x8a99aa, fog: false })
  const blob = new THREE.IcosahedronGeometry(1, 1)
  for (let i = 0; i < 9; i++) {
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
