import * as THREE from 'three'
import type { Match } from '../sim/match'
import { PITCH } from '../sim/pitch'
import { css, type OpponentTeam } from '../sim/teams'

export type VenueId = 'club' | 'arena'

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
}

/** Venue colours and light. Tweak these to restyle a ground. */
export const VENUES: Record<VenueId, Venue> = {
  club: {
    id: 'club',
    label: 'Clubveld',
    blurb: 'Groen veld, herfstbomen, tentjes langs de zijlijn',
    turfA: '#3f9a52',
    turfB: '#388f4a',
    runoff: 0x1f5fc0,
    surround: 0x3f7a3c,
    skyTop: 0x4f95e0,
    skyHorizon: 0xd6e9f7,
    fog: 0xc9dcea,
    sun: 0xfff6e8,
    sunIntensity: 2.3,
    sunPos: [-36, 60, 26],
    hemi: 0xdbeaff,
    hemiIntensity: 1.15,
    boardBg: '#16233f',
    boardAccent: '#e8692a',
  },
  arena: {
    id: 'arena',
    label: 'Stadion',
    blurb: 'Blauw veld, grote schermen, avondlicht',
    turfA: '#1f62c4',
    turfB: '#1b5ab6',
    runoff: 0xd2387c,
    surround: 0x3d6f46,
    skyTop: 0x2f6fc4,
    skyHorizon: 0xf3d2a8,
    fog: 0xd9c7b0,
    sun: 0xffe7c4,
    sunIntensity: 2.5,
    sunPos: [-42, 48, 30],
    hemi: 0xcfe3ff,
    hemiIntensity: 0.95,
    boardBg: '#c42d70',
    boardAccent: '#ffffff',
  },
}

export const VENUE_ORDER: VenueId[] = ['club', 'arena']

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
  line(PITCH.halfL - 23, -PITCH.halfW, PITCH.halfL - 23, PITCH.halfW)
  line(-PITCH.halfL + 23, -PITCH.halfW, -PITCH.halfL + 23, PITCH.halfW)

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
    circle(goalPositive, PITCH.circleR + 5, true)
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
  update(dt: number, match: Match): void
  dispose(): void
}

interface Updatable {
  update(dt: number, match: Match): void
}

export function buildWorld(scene: THREE.Scene, id: VenueId, opponent: OpponentTeam): World {
  const v = VENUES[id]
  HARBOUR = opponent.shirt
  OPP_TEXT = opponent.name.toUpperCase()
  OPP_FG = opponent.number
  const root = new THREE.Group()
  scene.add(root)
  scene.background = new THREE.Color(v.skyHorizon)
  scene.fog = new THREE.Fog(v.fog, 150, 360)
  root.add(skyDome(v))

  root.add(new THREE.HemisphereLight(v.hemi, 0x2c4a30, v.hemiIntensity))
  const sun = new THREE.DirectionalLight(v.sun, v.sunIntensity)
  sun.position.set(...v.sunPos)
  sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096)
  sun.shadow.camera.left = -62
  sun.shadow.camera.right = 62
  sun.shadow.camera.top = 48
  sun.shadow.camera.bottom = -48
  sun.shadow.camera.near = 10
  sun.shadow.camera.far = 170
  sun.shadow.bias = -0.0004
  sun.shadow.normalBias = 0.03
  sun.shadow.radius = 3
  root.add(sun)
  const fill = new THREE.DirectionalLight(0xbcd4ff, 0.5)
  fill.position.set(40, 30, -30)
  root.add(fill)

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(700, 700), std(v.surround, 1))
  ground.rotation.x = -Math.PI / 2
  ground.position.y = -0.05
  ground.receiveShadow = true
  root.add(ground)

  const runoff = new THREE.Mesh(new THREE.PlaneGeometry(PITCH.length + 10, PITCH.width + 9), std(v.runoff, 0.9))
  runoff.rotation.x = -Math.PI / 2
  runoff.position.y = -0.02
  runoff.receiveShadow = true
  root.add(runoff)

  const pitch = new THREE.Mesh(
    new THREE.PlaneGeometry(PITCH.length, PITCH.width),
    new THREE.MeshStandardMaterial({
      map: pitchTexture(v),
      roughness: 0.82,
      normalMap: turfNormalMap(),
      normalScale: new THREE.Vector2(0.45, 0.45),
    }),
  )
  pitch.rotation.x = -Math.PI / 2
  pitch.receiveShadow = true
  root.add(pitch)

  addGoals(root)
  addCornerFlags(root)
  const parts: Updatable[] = [addBoards(root, v)]
  const fans: Fan[] = []
  if (id === 'club') buildClub(root, fans)
  else parts.push(buildArena(root, fans))
  parts.push(addCrowd(root, fans))

  return {
    update(dt, match) {
      for (const p of parts) p.update(dt, match)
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
    { text: 'VELDHOCKEY', bg: v.boardBg, fg: '#ffffff' },
    { text: 'GANTOISE', bg: '#6cc0f0', fg: '#ffffff' },
    { text: 'HUP GANTOISE!', bg: v.boardBg, fg: v.boardAccent },
    { text: OPP_TEXT, bg: css(HARBOUR), fg: OPP_FG },
    { text: 'FAIR PLAY', bg: v.boardBg, fg: '#ffffff' },
  ])
  const goalTex = boardTexture([
    { text: 'GOAL!', bg: '#ffffff', fg: '#0b1a33' },
    { text: 'GOAL!', bg: '#e63946', fg: '#ffffff' },
  ])
  goalTex.repeat.x = 36 / 14.4
  const h = v.id === 'club' ? 0.6 : 0.9
  const mat = new THREE.MeshBasicMaterial({ map: normalTex, toneMapped: false })
  const goalMat = new THREE.MeshBasicMaterial({ map: goalTex, toneMapped: false })
  const backMat = std(0x111827, 0.8)
  const meshes: THREE.Mesh[] = []
  const place = (length: number, x: number, z: number, rotY: number) => {
    const g = new THREE.Group()
    const face = new THREE.Mesh(new THREE.PlaneGeometry(length, h), mat)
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
}

/** Instanced spectators that idle, and jump when their team scores. */
function addCrowd(root: THREE.Group, fans: Fan[]): Updatable {
  const rand = mulberry32(99)
  const bodyGeo = new THREE.BoxGeometry(0.42, 1, 0.3)
  bodyGeo.translate(0, 0.5, 0)
  const headGeo = new THREE.SphereGeometry(0.13, 8, 6)
  const bodies = new THREE.InstancedMesh(bodyGeo, std(0xffffff, 0.85), Math.max(1, fans.length))
  const heads = new THREE.InstancedMesh(headGeo, std(0xffffff, 0.8), Math.max(1, fans.length))
  bodies.castShadow = true
  const neutral = [0xffffff, 0xd8dde6, 0x2b2b2b, 0xc0392b, 0x16a085, 0x8e44ad, 0x34495e]
  const skins = [0xf0c7a4, 0xd9a47a, 0xc68642, 0x8d5524, 0xf3d3b8]
  const color = new THREE.Color()
  fans.forEach((f, i) => {
    const shirt = rand() < 0.55 ? (f.team === 0 ? NORTH : HARBOUR) : neutral[Math.floor(rand() * neutral.length)]
    bodies.setColorAt(i, color.setHex(shirt))
    heads.setColorAt(i, color.setHex(skins[Math.floor(rand() * skins.length)]))
  })
  if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true
  if (heads.instanceColor) heads.instanceColor.needsUpdate = true
  bodies.count = fans.length
  heads.count = fans.length
  root.add(bodies)
  root.add(heads)

  const dummy = new THREE.Object3D()
  let t = 0
  let excite = 0
  let cheerTeam = -1
  const write = () => {
    fans.forEach((f, i) => {
      const cheering = cheerTeam === f.team
      const amp = cheering ? 0.32 * excite : 0.025
      const speed = cheering ? 9 : 1.6
      const hop = Math.max(0, Math.sin(t * speed + f.phase)) * amp
      const h = f.standing ? 1.45 : 0.62
      dummy.position.set(f.x, f.y + hop, f.z)
      dummy.rotation.set(0, f.rot, 0)
      dummy.scale.set(1, h, 1)
      dummy.updateMatrix()
      bodies.setMatrixAt(i, dummy.matrix)
      dummy.position.y = f.y + hop + h + 0.14
      dummy.scale.set(1, 1, 1)
      dummy.updateMatrix()
      heads.setMatrixAt(i, dummy.matrix)
    })
    bodies.instanceMatrix.needsUpdate = true
    heads.instanceMatrix.needsUpdate = true
  }
  write()

  let acc = 0
  return {
    update(dt, match) {
      t += dt
      if (match.phase === 'goal') {
        cheerTeam = match.goalTeam
        excite = Math.min(1, excite + dt * 4)
      } else {
        excite = Math.max(0, excite - dt * 0.8)
        if (excite === 0) cheerTeam = -1
      }
      acc += dt
      if (excite > 0 || acc > 0.05) {
        acc = 0
        write()
      }
    },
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

/* ---------------------------------------------------------------- club ground */

function buildClub(root: THREE.Group, fans: Fan[]): void {
  const rand = mulberry32(7)
  const sideZ = PITCH.halfW + 4.5
  const endX = PITCH.halfL + 5

  // Tall chain-link ball-stop fences behind each goal.
  const linkTex = chainLinkTexture()
  const poleMat = std(0x1d2228, 0.6, 0.4)
  for (const sx of [1, -1]) {
    const len = PITCH.width + 9
    const tex = linkTex.clone()
    tex.repeat.set(len / 0.6, 4 / 0.6)
    tex.needsUpdate = true
    const fence = new THREE.Mesh(
      new THREE.PlaneGeometry(len, 4),
      new THREE.MeshStandardMaterial({ map: tex, transparent: true, alphaTest: 0.3, side: THREE.DoubleSide }),
    )
    fence.position.set(sx * (endX + 0.6), 2, 0)
    fence.rotation.y = Math.PI / 2
    root.add(fence)
    for (let i = 0; i <= 12; i++) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 4.2, 6), poleMat)
      p.position.set(sx * (endX + 0.6), 2.1, -len / 2 + (i * len) / 12)
      p.castShadow = true
      root.add(p)
    }
  }

  // A low hedge around the ground.
  const hedge = std(0x2c5a34, 1)
  for (const sz of [1, -1]) {
    const h = new THREE.Mesh(new THREE.BoxGeometry(PITCH.length + 40, 1.8, 1.6), hedge)
    h.position.set(0, 0.9, sz * (sideZ + 12))
    h.castShadow = true
    root.add(h)
  }

  // Pop-up tents and team benches along the near side-line.
  const tentColors = [0xe8692a, 0x1f9a6a, 0x2f8fe0, 0x1b2440, 0xe8692a, 0x1b2440, 0x2f8fe0]
  const legGeo = new THREE.CylinderGeometry(0.04, 0.04, 2.2, 5)
  const legMat = std(0xdddddd, 0.4, 0.5)
  tentColors.forEach((color, i) => {
    const g = new THREE.Group()
    const size = 3
    for (const [lx, lz] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      const leg = new THREE.Mesh(legGeo, legMat)
      leg.position.set((lx * size) / 2, 1.1, (lz * size) / 2)
      g.add(leg)
    }
    const roof = new THREE.Mesh(new THREE.ConeGeometry(size * 0.72, 0.9, 4), std(color, 0.7))
    roof.rotation.y = Math.PI / 4
    roof.position.y = 2.6
    roof.castShadow = true
    g.add(roof)
    const valance = new THREE.Mesh(new THREE.BoxGeometry(size, 0.25, size), std(color, 0.7))
    valance.position.y = 2.1
    g.add(valance)
    const table = new THREE.Mesh(new THREE.BoxGeometry(2, 0.08, 0.8), std(0xf2f2f2, 0.6))
    table.position.set(0, 0.75, 0.6)
    g.add(table)
    g.position.set(-24 + i * 8, 0, sideZ + 3.5)
    root.add(g)
    // A couple of people under each tent.
    for (let k = 0; k < 3; k++) {
      fans.push({ x: g.position.x - 1 + k, y: 0, z: g.position.z + (rand() - 0.5), rot: Math.PI, phase: rand() * 6, team: rand() < 0.5 ? 0 : 1, standing: true })
    }
  })

  // Low aluminium bleachers on the far side with a seated crowd, plus people standing at the rail.
  const alu = std(0xc9ced6, 0.4, 0.6)
  const rows = 5
  for (const cx of [-20, 20]) {
    const length = 26
    const g = new THREE.Group()
    for (let r = 0; r < rows; r++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(length, 0.08, 0.7), alu)
      step.position.set(0, 0.45 + r * 0.45, r * 0.8)
      step.castShadow = true
      g.add(step)
    }
    g.position.set(cx, 0, -(sideZ + 3))
    g.rotation.y = Math.PI
    root.add(g)
    g.updateMatrixWorld(true)
    const vec = new THREE.Vector3()
    for (let r = 0; r < rows; r++) {
      for (let i = 0; i < 38; i++) {
        if (rand() < 0.4) continue
        vec.set(-length / 2 + (i + 0.5) * (length / 38), 0.49 + r * 0.45, r * 0.8)
        vec.applyMatrix4(g.matrixWorld)
        fans.push({ x: vec.x, y: vec.y, z: vec.z, rot: 0, phase: rand() * 6, team: rand() < 0.6 ? 1 : 0, standing: false })
      }
    }
  }
  for (let i = 0; i < 70; i++) {
    const x = (rand() - 0.5) * (PITCH.length + 4)
    if (Math.abs(x + 20) < 13.5 || Math.abs(x - 20) < 13.5) continue
    fans.push({ x, y: 0, z: -(sideZ + 1.6 + rand() * 1.2), rot: 0, phase: rand() * 6, team: rand() < 0.5 ? 0 : 1, standing: true })
  }

  // Slim floodlight poles.
  const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff6dc).multiplyScalar(5), toneMapped: false })
  for (const sx of [-1, -0.33, 0.33, 1]) {
    for (const sz of [1, -1]) {
      const g = new THREE.Group()
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.25, 18, 8), poleMat)
      pole.position.y = 9
      g.add(pole)
      const head = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.8, 0.3), poleMat)
      head.position.y = 18.2
      g.add(head)
      const lamp = new THREE.Mesh(new THREE.PlaneGeometry(2, 0.6), lampMat)
      lamp.position.set(0, 18.2, -sz * 0.16)
      lamp.rotation.y = sz > 0 ? Math.PI : 0
      g.add(lamp)
      g.position.set(sx * (PITCH.halfL - 4), 0, sz * (sideZ + 8))
      root.add(g)
    }
  }

  // Suburban houses behind the hedges.
  const walls = [0xf4f1ea, 0xd7e3ea, 0x9aa8b8, 0x4a5568, 0xe9e3d6, 0x6b7a8f]
  const roofs = [0x2f3640, 0x3e4a59, 0x1f2933, 0x4a3b36]
  for (const sz of [1, -1]) {
    for (let i = 0; i < 9; i++) {
      const w = 7 + rand() * 3
      const h = 4.5 + rand() * 3
      const hs = house(w, 7, h, walls[Math.floor(rand() * walls.length)], roofs[Math.floor(rand() * roofs.length)])
      hs.position.set(-62 + i * 15.5 + (rand() - 0.5) * 3, 0, sz * (sideZ + 24 + rand() * 6))
      hs.rotation.y = sz > 0 ? Math.PI : 0
      root.add(hs)
    }
  }
  for (const sx of [1, -1]) {
    for (let i = 0; i < 5; i++) {
      const hs = house(8, 7, 5 + rand() * 2, walls[Math.floor(rand() * walls.length)], roofs[Math.floor(rand() * roofs.length)])
      hs.position.set(sx * (endX + 26 + rand() * 5), 0, -36 + i * 18)
      hs.rotation.y = sx > 0 ? -Math.PI / 2 : Math.PI / 2
      root.add(hs)
    }
  }

  // A distant tower block on the skyline.
  const [wc, wg] = canvas2d(128, 256)
  wg.fillStyle = '#c9d3dd'
  wg.fillRect(0, 0, 128, 256)
  wg.fillStyle = '#6f8396'
  for (let y = 6; y < 256; y += 16) for (let x = 6; x < 128; x += 16) wg.fillRect(x, y, 10, 10)
  const towerTex = new THREE.CanvasTexture(wc)
  towerTex.colorSpace = THREE.SRGBColorSpace
  const tower = new THREE.Mesh(new THREE.BoxGeometry(22, 60, 18), new THREE.MeshStandardMaterial({ map: towerTex, roughness: 0.7 }))
  tower.position.set(120, 30, -95)
  root.add(tower)
  const tower2 = tower.clone()
  tower2.scale.set(0.8, 0.75, 0.8)
  tower2.position.set(150, 22, 60)
  root.add(tower2)

  // Trees: autumn colour in front, dark pines behind.
  const place = (x: number, z: number, near: boolean) => {
    const t = near && rand() < 0.75 ? autumnTree(rand, 0.9 + rand() * 0.5) : pineTree(rand, 1 + rand() * 0.9)
    t.position.set(x, 0, z)
    root.add(t)
  }
  for (const sz of [1, -1]) {
    for (let i = 0; i < 22; i++) place(-70 + i * 6.6 + (rand() - 0.5) * 3, sz * (sideZ + 16 + rand() * 4), true)
    for (let i = 0; i < 18; i++) place(-80 + i * 9.5, sz * (sideZ + 38 + rand() * 12), false)
  }
  for (const sx of [1, -1]) {
    for (let i = 0; i < 10; i++) place(sx * (endX + 12 + rand() * 6), -40 + i * 9, true)
    for (let i = 0; i < 10; i++) place(sx * (endX + 42 + rand() * 12), -50 + i * 11, false)
  }
}

/* ---------------------------------------------------------------- arena */

function scoreScreenTexture(): { tex: THREE.CanvasTexture; draw: (match: Match) => void } {
  const [c, g] = canvas2d(512, 256)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  let last = ''
  const font = '"Bahnschrift", "Arial Narrow", "Segoe UI", sans-serif'
  const draw = (match: Match) => {
    const secs = Math.ceil(match.clock)
    const clock = `${Math.floor(secs / 60)}:${(secs % 60).toString().padStart(2, '0')}`
    const goal = match.phase === 'goal'
    const key = `${match.score[0]}-${match.score[1]}-${clock}-${match.quarter}-${goal}-${match.opponent.id}-${match.scorer}`
    if (key === last) return
    last = key
    g.fillStyle = '#0b1a33'
    g.fillRect(0, 0, 512, 256)
    g.fillStyle = '#c42d70'
    g.fillRect(0, 0, 512, 46)
    g.fillStyle = '#ffffff'
    g.font = `italic 800 28px ${font}`
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.fillText('VELDHOCKEY STADION', 256, 24)
    if (goal) {
      g.fillStyle = match.goalTeam === 0 ? '#6cc0f0' : css(match.opponent.shirt)
      g.fillRect(0, 46, 512, 210)
      g.fillStyle = '#ffffff'
      g.font = `italic 800 110px ${font}`
      g.fillText('GOAL!', 256, match.scorer ? 128 : 152)
      if (match.scorer) {
        g.font = `italic 800 40px ${font}`
        g.fillText(match.scorer.toUpperCase(), 256, 214)
      }
    } else {
      g.fillStyle = '#6cc0f0'
      g.fillRect(24, 70, 140, 10)
      g.fillStyle = css(match.opponent.shirt)
      g.fillRect(348, 70, 140, 10)
      g.fillStyle = '#ffffff'
      g.font = `800 40px ${font}`
      g.fillText('GAN', 94, 112)
      g.fillText(match.opponent.short, 418, 112)
      g.font = `800 110px ${font}`
      g.fillText(`${match.score[0]} - ${match.score[1]}`, 256, 140)
      g.font = `700 34px ${font}`
      g.fillStyle = '#ffe08a'
      g.fillText(`Q${match.quarter}  ${clock}`, 256, 220)
    }
    tex.needsUpdate = true
  }
  return { tex, draw }
}

function glowTexture(): THREE.CanvasTexture {
  const [c, g] = canvas2d(128, 128)
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.25, 'rgba(255,246,220,0.6)')
  grad.addColorStop(1, 'rgba(255,240,200,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 128, 128)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function buildArena(root: THREE.Group, fans: Fan[]): Updatable {
  const rand = mulberry32(21)
  const concrete = std(0x2a3550, 0.95)
  const seatA = std(0x1b2a4a, 0.7)
  const seatB = std(0x24365e, 0.7)
  const roofMat = std(0x1f2633, 0.6, 0.3)
  const rowDepth = 0.9
  const rowRise = 0.48

  const stand = (length: number, rows: number, cx: number, cz: number, rotY: number, homeTeam: number, fill: number) => {
    const g = new THREE.Group()
    for (let r = 0; r < rows; r++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(length, rowRise * (r + 1), rowDepth), concrete)
      step.position.set(0, (rowRise * (r + 1)) / 2, r * rowDepth)
      step.receiveShadow = true
      g.add(step)
      const seat = new THREE.Mesh(new THREE.BoxGeometry(length, 0.1, 0.34), r % 3 === 0 ? seatB : seatA)
      seat.position.set(0, rowRise * (r + 1) + 0.05, r * rowDepth - 0.18)
      g.add(seat)
    }
    // Pink fascia along the front of the stand.
    const front = new THREE.Mesh(new THREE.BoxGeometry(length, 1, 0.1), std(0xc42d70, 0.6))
    front.position.set(0, 0.5, -rowDepth / 2 - 0.05)
    g.add(front)
    const backZ = rows * rowDepth
    const top = rows * rowRise
    const wall = new THREE.Mesh(new THREE.BoxGeometry(length, top + 4, 0.3), concrete)
    wall.position.set(0, (top + 4) / 2, backZ)
    g.add(wall)
    const roofDepth = rows * rowDepth + 2.5
    const roof = new THREE.Mesh(new THREE.BoxGeometry(length + 1, 0.25, roofDepth), roofMat)
    roof.position.set(0, top + 4.2, backZ - roofDepth / 2 + 0.3)
    roof.rotation.x = -0.06
    g.add(roof)
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(length + 1, 0.7, 0.15), std(0xc42d70, 0.5))
    fascia.position.set(0, top + 3.9, backZ - roofDepth + 0.3)
    g.add(fascia)
    // Flags along the roof line.
    const flagColors = [0xe63946, 0xf0a202, 0x6cc0f0, 0x19b37a, 0xffffff, 0xc42d70]
    for (let i = 0; i < Math.floor(length / 7); i++) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.4, 5), std(0xdddddd, 0.4))
      pole.position.set(-length / 2 + 3 + i * 7, top + 5.5, backZ - 0.2)
      g.add(pole)
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.55), new THREE.MeshStandardMaterial({ color: flagColors[i % flagColors.length], side: THREE.DoubleSide }))
      flag.position.set(-length / 2 + 3.45 + i * 7, top + 6.4, backZ - 0.2)
      g.add(flag)
    }
    g.position.set(cx, 0, cz)
    g.rotation.y = rotY
    root.add(g)
    g.updateMatrixWorld(true)

    const seatsPerRow = Math.floor(length / 0.62)
    const v = new THREE.Vector3()
    for (let r = 0; r < rows; r++) {
      for (let i = 0; i < seatsPerRow; i++) {
        if (rand() > fill) continue
        v.set(-length / 2 + (i + 0.5) * (length / seatsPerRow) + (rand() - 0.5) * 0.12, rowRise * (r + 1) + 0.1, r * rowDepth - 0.05)
        v.applyMatrix4(g.matrixWorld)
        fans.push({ x: v.x, y: v.y, z: v.z, rot: rotY, phase: rand() * Math.PI * 2, team: rand() < 0.7 ? homeTeam : 1 - homeTeam, standing: false })
      }
    }
  }

  const sideFront = PITCH.halfW + 6.5
  const endFront = PITCH.halfL + 7.5
  stand(PITCH.length - 4, 14, 0, sideFront, 0, 0, 0.7)
  stand(PITCH.length - 4, 14, 0, -sideFront, Math.PI, 1, 0.7)
  stand(PITCH.width - 6, 9, endFront, 0, Math.PI / 2, 1, 0.55)
  stand(PITCH.width - 6, 9, -endFront, 0, -Math.PI / 2, 0, 0.55)

  // Big video screens in two corners, showing the live score.
  const screen = scoreScreenTexture()
  const screenMat = new THREE.MeshBasicMaterial({ map: screen.tex, toneMapped: false })
  const frameMat = std(0x111111, 0.5, 0.4)
  for (const [sx, sz] of [
    [1, 1],
    [-1, -1],
  ]) {
    const g = new THREE.Group()
    const frame = new THREE.Mesh(new THREE.BoxGeometry(12.6, 6.6, 0.5), frameMat)
    frame.position.y = 14
    g.add(frame)
    const face = new THREE.Mesh(new THREE.PlaneGeometry(12, 6), screenMat)
    face.position.set(0, 14, 0.26)
    g.add(face)
    for (const lx of [-4, 4]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.5, 11, 0.5), frameMat)
      leg.position.set(lx, 5.5, -0.2)
      g.add(leg)
    }
    g.position.set(sx * (PITCH.halfL + 9), 0, sz * (PITCH.halfW + 9))
    root.add(g)
    g.lookAt(0, 0, 0)
  }

  // Floodlight towers.
  const steel = std(0x9aa3ad, 0.5, 0.6)
  const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff6dc).multiplyScalar(5), toneMapped: false })
  const glow = new THREE.SpriteMaterial({ map: glowTexture(), color: 0xfff1cf, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false })
  for (const sx of [1, -1]) {
    for (const sz of [1, -1]) {
      const g = new THREE.Group()
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.5, 30, 8), steel)
      mast.position.y = 15
      g.add(mast)
      const head = new THREE.Group()
      head.add(new THREE.Mesh(new THREE.BoxGeometry(6, 3.2, 0.4), steel))
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 6; c++) {
          const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.36, 12), lampMat)
          lamp.position.set(-2.5 + c, -1 + r, 0.21)
          head.add(lamp)
        }
      }
      const sprite = new THREE.Sprite(glow)
      sprite.scale.set(16, 10, 1)
      sprite.position.set(0, 0, 1)
      head.add(sprite)
      head.position.y = 31.2
      g.add(head)
      g.position.set(sx * (PITCH.halfL + 12), 0, sz * (PITCH.halfW + 16))
      root.add(g)
      head.lookAt(0, -14, 0)
    }
  }

  // Rounded trees outside the arena.
  const crownGeo = new THREE.IcosahedronGeometry(1, 1)
  for (let i = 0; i < 70; i++) {
    const a = rand() * Math.PI * 2
    const x = Math.cos(a) * (95 + rand() * 50)
    const z = Math.sin(a) * (75 + rand() * 40)
    const s = 2.5 + rand() * 2
    const crown = new THREE.Mesh(crownGeo, std(rand() < 0.5 ? 0x2f7d3a : 0x3c8c44, 0.95))
    crown.scale.set(s, s * 1.1, s)
    crown.position.set(x, s + 1, z)
    root.add(crown)
  }

  return {
    update(_dt, match) {
      screen.draw(match)
    },
  }
}
