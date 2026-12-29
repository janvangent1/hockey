import * as THREE from 'three'
import { GFX } from './gfx'
import { coarseIndex } from './scenerycost'
import { WEATHER } from '../sim/weather'
import { MODE, PITCH } from '../sim/pitch'
import { css } from '../sim/teams'
import { type Venue, NORTH, OPP, mulberry32, std, canvas2d, type Updatable, type Fan } from './world-common'
import { realProps, type CrowdFigure } from './props'
import { SKIN_TONES } from '../sim/looks'
import { PIXEL_SCALE } from './quality'
import { glowing } from './glow'

/* The advertising boards round the pitch and the crowd in the stands. */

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
export function addBoards(root: THREE.Group, v: Venue): Updatable {
  const [head, ...platinum] = SPONSORS
  const messages: BoardMessage[] = [
    { text: 'GANTOISE HOCKEY', bg: v.boardBg, fg: v.boardFg },
    head,
    platinum[0],
    platinum[1],
    { text: 'HUP GANTOISE!', bg: v.boardBg, fg: v.boardAccent },
    platinum[2],
    { text: OPP.text, bg: css(OPP.shirt), fg: OPP.fg },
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
/**
 * Instanced spectators that idle, and jump when their team scores.
 * The bobbing runs in the vertex shader (per-instance phase and team), so the CPU never
 * rewrites thousands of instance matrices.
 */
export function addCrowd(root: THREE.Group, fans: Fan[]): Updatable {
  const props = realProps()
  if (props) return addRealCrowd(root, fans, props.crowd)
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
  // Outdoors the same colours as the realistic crowd it stands in for (addRealCrowd).
  const neutral = MODE.indoor ? [0xffffff, 0xd8dde6, 0x2b2b2b, 0xc0392b, 0x16a085, 0x8e44ad, 0x34495e] : [0xf4f4f0, 0xecebe5, 0xe4e1d6, 0xf7f5ee, 0xd8c9a8, 0xcdc6ba, 0xe3b9a4, 0x2b2b2e, 0x1f2a44, 0x4a3b33]
  const skins = [0xf0c7a4, 0xd9a47a, 0xc68642, 0x8d5524, 0xf3d3b8, 0xf0c7a4, 0xf3d3b8]
  const color = new THREE.Color()
  const dummy = new THREE.Object3D()
  fans.forEach((f, i) => {
    const shirt = rand() < (MODE.indoor || f.ultra || f.team === 1 ? 0.6 : 0.2) ? (f.team === 0 ? NORTH : OPP.shirt) : neutral[Math.floor(rand() * neutral.length)]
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

/** The three numbers that drive the crowd's movement, as GLSL uniforms or WebGPU nodes. */
type CrowdUniforms = Record<'uTime' | 'uExcite' | 'uCheer', { value: number }>

/**
 * The realistic spectators (props.ts): people sitting on the terraces and standing on the terrace
 * above, each in their own clothes, hair and skin, facing the pitch. When their team scores they
 * jump up and down with their arms in the air. One instanced mesh per figure; the colours and the
 * movement are worked out on the graphics card.
 */
function addRealCrowd(root: THREE.Group, fans: Fan[], figures: CrowdFigure[]): Updatable {
  const rand = mulberry32(99)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const T = GFX.webgpu ? (GFX.tsl as any) : null
  const uniforms: CrowdUniforms = T
    ? { uTime: T.uniform(0), uExcite: T.uniform(0), uCheer: T.uniform(-1) }
    : { uTime: { value: 0 }, uExcite: { value: 0 }, uCheer: { value: -1 } }
  const material = realCrowdMaterial(uniforms, T)
  // Clothes as on the club's match videos: a light, warm crowd (white, beige, salmon) with the
  // striped club shirt here and there, nearly everyone in it in the supporters' block. In rain and
  // at night more dark jackets and no short sleeves.
  const wet = WEATHER.rain || WEATHER.night
  const whites = [0xf4f4f0, 0xecebe5, 0xe4e1d6, 0xf7f5ee]
  const lights = [0xd8c9a8, 0xcdc6ba, 0xe3b9a4, 0xe6c9c6, 0xc9b48c, 0xb8c4d6, 0xc98a72, 0xcdb483]
  const darks = [0x1f2a44, 0x2b2b2e, 0x3a3f47, 0x1b1d22, 0x3c4636, 0x4a3b33, 0x5e3633]
  // Hockey indoors is a winter sport: jumpers and coats, nothing near the colour of skin.
  const winter = [0x24365c, 0x2b2b2e, 0x4a5058, 0x6f7780, 0x7a2a33, 0x2f5a46, 0x3f6a94, 0xb08a2e, 0xdcdcd6, 0x4b3a5e, 0x9a4a2c]
  const pick = <T>(list: T[]) => list[Math.floor(rand() * list.length)]
  /** Shirt colour and whether it has the club's white stripes. */
  const homeShirt = (f: Fan): [number, boolean] => {
    const u = rand()
    if (MODE.indoor) return u < 0.22 ? [NORTH, true] : u < 0.3 ? [NORTH, false] : [pick(winter), false]
    if (f.ultra) return u < 0.72 ? [NORTH, true] : u < 0.86 ? [NORTH, false] : [pick(whites), false]
    if (f.kid && u < 0.35) return [NORTH, true]
    const dark = wet ? 0.45 : 0.22
    if (u < 0.15) return [NORTH, true]
    if (u < 0.19) return [NORTH, false]
    if (u < 1 - dark - 0.27) return [pick(whites), false]
    if (u < 1 - dark) return [pick(lights), false]
    return [pick(darks), false]
  }
  const awayShirt = (): [number, boolean] => {
    const u = rand()
    if (MODE.indoor) return u < 0.45 ? [OPP.shirt, false] : [pick(winter), false]
    return u < 0.5 ? [OPP.shirt, false] : u < 0.75 ? [pick(whites), false] : [pick(darks), false]
  }
  const pants = [0x7d9cc4, 0x6a8ab5, 0x4f6f9c, 0x3b5578, 0x23272e, 0x1d1d20, 0xc8b78f, 0xb8bcc2, 0x2f4a6e]
  const hairs = [0x16110d, 0x2b1d14, 0x47301f, 0x6b4a2e, 0xa98455, 0x8f8a84, 0x6a3418, 0xc9c3b8]
  // Skin: SKIN_TONES by how often each is seen in the stand (mostly light ones, every one there).
  const skinTone = () => {
    const u = rand()
    return SKIN_TONES[u < 0.36 ? 0 : u < 0.6 ? 4 : u < 0.8 ? 1 : u < 0.91 ? 2 : 3]
  }
  // Which figures take each kind of place: adults or children, sitting or standing.
  const groups = new Map<CrowdFigure, Fan[]>()
  for (const f of fans) {
    const pose = f.standing ? 'stand' : 'sit'
    const kid = !!f.kid && figures.some((g) => g.kid)
    const options = figures.filter((g) => g.pose === pose && g.kid === kid)
    const choice = options.length ? options[Math.floor(rand() * options.length)] : figures[0]
    const list = groups.get(choice) ?? []
    list.push(f)
    groups.set(choice, list)
  }
  const color = new THREE.Color()
  const dummy = new THREE.Object3D()
  const levels: { mesh: THREE.InstancedMesh; lod: FigureLevels }[] = []
  for (const [figure, list] of groups) {
    const n = list.length
    const geo = figure.geometry.clone()
    const lod = withDistance(geo, geo.attributes.aPart)
    // Everything per spectator in one buffer (WebGPU allows only 8 vertex buffers per mesh):
    // shirt, trousers, skin, hair (rgb each), then phase, team, short sleeves, stripes.
    const buf = new THREE.InstancedInterleavedBuffer(new Float32Array(n * 16), 16, 1)
    const at = (size: number, offset: number) => new THREE.InterleavedBufferAttribute(buf, size, offset)
    const a = { shirt: at(3, 0), pants: at(3, 3), skin: at(3, 6), hair: at(3, 9), misc: at(4, 12) }
    const set = (attr: THREE.InterleavedBufferAttribute, i: number, hex: number) => {
      color.setHex(hex)
      attr.setXYZ(i, color.r, color.g, color.b)
    }
    const mesh = new THREE.InstancedMesh(geo, material, n)
    list.forEach((f, i) => {
      const [shirt, striped] = f.team === 0 ? homeShirt(f) : awayShirt()
      set(a.shirt, i, shirt)
      // Children in the club shirt wear the white kit shorts (and socks) with it.
      set(a.pants, i, f.kid && striped ? 0xf2f2f0 : pick(pants))
      const skin = skinTone()
      set(a.skin, i, skin)
      // Now and then a bald head (hair the colour of the skin).
      const bald = figure.kind === 'male' && !figure.kid && rand() < 0.12
      set(a.hair, i, bald ? skin : hairs[Math.floor(rand() * (figure.kid ? 6 : hairs.length))])
      // Club shirts have short sleeves; others now and then, never in the rain.
      const short = striped || (!wet && rand() < (MODE.indoor ? 0.1 : 0.4))
      a.misc.setXYZW(i, f.phase, f.team, short ? 1 : 0, striped ? 1 : 0)
      // Facing the pitch: the stands behind the goals look along the pitch, the others across it.
      const face = f.end ? Math.atan2(-Math.sign(f.x), 0) : Math.atan2(0, -Math.sign(f.z))
      const grow = 0.94 + rand() * 0.12
      dummy.position.set(f.x, f.y, f.z)
      dummy.rotation.set(0, face + (rand() - 0.5) * 0.5, 0)
      dummy.scale.set(grow * (0.95 + rand() * 0.12), grow, grow * (0.95 + rand() * 0.12))
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
    })
    geo.setAttribute('aShirt', a.shirt)
    geo.setAttribute('aPants', a.pants)
    geo.setAttribute('aSkin', a.skin)
    geo.setAttribute('aHair', a.hair)
    geo.setAttribute('aMisc', a.misc)
    mesh.computeBoundingSphere()
    mesh.userData.crowd = true
    root.add(mesh)
    levels.push({ mesh, lod })
  }
  const show = farFigures(levels)
  let excite = 0
  // The share of the screen's resolution that is drawn: a smaller picture shows less of a figure.
  let share = 1
  return {
    setDetail(level) {
      share = PIXEL_SCALE[Math.max(0, level)]
    },
    update(dt, match, camera) {
      show(camera, share)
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

/** Where a figure's versions stand in its index, the full one first: [start, count] each. */
type FigureLevels = [start: number, count: number][]

/**
 * The simpler versions of a figure: drawn where a metre is fewer than `pixels` high on the screen,
 * with the vertices within `cell` metres made one (about two pixels then).
 */
const FAR_FIGURES = [
  { pixels: 24, cell: 0.085 },
  { pixels: 17, cell: 0.14 },
]

/** Put simpler versions of the figure behind its own triangles (see `farFigures`). */
function withDistance(geo: THREE.BufferGeometry, part: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): FigureLevels {
  const index = geo.index ? Array.from(geo.index.array as ArrayLike<number>) : [...Array(geo.attributes.position.count).keys()]
  const levels: FigureLevels = [[0, index.length]]
  const all = [...index]
  for (const { cell } of FAR_FIGURES) {
    const simple = coarseIndex(geo, part, cell)
    levels.push([all.length, simple.length])
    all.push(...simple)
  }
  geo.setIndex(all)
  geo.setDrawRange(0, index.length)
  return levels
}

/**
 * In the zoomed-out view a spectator is some 20 pixels high and was still drawn with 770
 * triangles, together a third of everything in the picture. From that far a simpler version
 * is drawn; close by (a replay, a goal, the camera behind the player) the full one.
 */
function farFigures(levels: { mesh: THREE.InstancedMesh; lod: FigureLevels }[]): (camera: THREE.Camera, share: number) => void {
  const centre = new THREE.Vector3()
  return (camera, share) => {
    const cam = camera as THREE.PerspectiveCamera
    // Pixels per metre at 1 m, from the height of the screen (a sharper screen shows more).
    const rows = typeof innerHeight === 'number' ? innerHeight * Math.min(devicePixelRatio || 1, 2) * share : 1080
    const scale = rows / (2 * Math.tan(((cam.fov ?? 46) * Math.PI) / 360))
    for (const { mesh, lod } of levels) {
      const s = mesh.boundingSphere
      if (!s) continue
      centre.copy(s.center).applyMatrix4(mesh.matrixWorld)
      const pixels = scale / Math.max(1, centre.distanceTo(cam.position) - s.radius)
      let k = 0
      while (k < FAR_FIGURES.length && pixels < FAR_FIGURES[k].pixels) k++
      mesh.geometry.setDrawRange(...lod[k])
    }
  }
}

/** The club shirt's stripes: light blue and white pairs per metre across the body. */
const STRIPES = 9

/** Shoes: mostly dark, some white trainers (chosen by the spectator's phase). */
const SHOE_DARK = new THREE.Color(0x26262a)
const SHOE_WHITE = new THREE.Color(0xe6e6e2)

/**
 * The light the spectators throw on each other, as a share of their own colour. The stand is in
 * the shade, where all other light comes from the sky and the blue pitch: without this every face
 * and shirt turned blue-grey. In a packed stand the light bounces between warm skin and clothes.
 */
function crowdBounce(): THREE.Color {
  if (glowing()) return new THREE.Color(0, 0, 0)
  const k = WEATHER.night ? 0.05 : WEATHER.rain || WEATHER.cloudy ? 0.1 : 0.24
  return new THREE.Color().setRGB(k, k * 0.74, k * 0.5)
}

/**
 * A spectator's face, in metres from the nose tip (props.ts markFace): the eyes, the eyebrows and
 * the mouth as soft ovals [side, up, half width, half height]. Far off, where they are smaller than a pixel, they fade.
 */
const FACE = { eye: [0.031, 0.035, 0.0125, 0.0062], brow: [0.032, 0.0525, 0.0165, 0.0038], mouth: [0, -0.034, 0.023, 0.0042] }
const FACE_EYE = [0.035, 0.025, 0.02]
const glsl = (v: number[]) => v.map((x) => x.toFixed(5)).join()

/**
 * The spectators' material: each part (aPart.x: skin, shirt, forearm, trousers, shoes, hair) in
 * the spectator's own colour, darkened in the folds (aPart.y). Cheering fans lift their arms
 * (aCheer) and jump.
 */
function realCrowdMaterial(uniforms: CrowdUniforms, T: any): THREE.Material { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (T && GFX.gpu) {
    const m = new GFX.gpu.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0 })
    const part = T.attribute('aPart', 'vec4')
    const code = part.x.mul(8)
    const shirt = T.attribute('aShirt', 'vec3')
    const skin = T.attribute('aSkin', 'vec3')
    const misc = T.attribute('aMisc', 'vec4')
    const phase = misc.x
    const shoes = T.select(T.fract(phase.mul(3.7)).greaterThan(0.65), T.vec3(SHOE_WHITE.r, SHOE_WHITE.g, SHOE_WHITE.b), T.vec3(SHOE_DARK.r, SHOE_DARK.g, SHOE_DARK.b))
    const sleeve = T.mix(shirt, skin, misc.z)
    const c = T.select(code.lessThan(1), skin, T.select(code.lessThan(2), shirt, T.select(code.lessThan(3), sleeve, T.select(code.lessThan(4), shirt, T.select(code.lessThan(5), shoes, T.attribute('aHair', 'vec3'))))))
    // Chosen per vertex (a varying): per pixel the part number would blend between parts and
    // pick the wrong colours in between (a stripe where the hair meets the face).
    // The trousers apart, with a sharp waist where they are more than half: blended, the shirt ran
    // out into them over a hand's breadth.
    const legs = T.varying(T.select(code.greaterThanEqual(3).and(code.lessThan(4)), 1, 0))
    const legEdge = T.max(T.fwidth(legs), 0.02)
    const inLegs = T.smoothstep(T.float(0.5).sub(legEdge), T.float(0.5).add(legEdge), legs)
    const base = T.mix(T.varying(c.mul(part.y)), T.varying(T.attribute('aPants', 'vec3').mul(part.y)), inLegs)
    // The club shirt's white stripes, about 5.5 cm wide, across the body's width; blended to
    // their average where they get thinner than a pixel, so they never shimmer.
    const isShirt = code.greaterThanEqual(1).and(code.lessThan(2)).or(code.greaterThanEqual(3).and(code.lessThan(4)))
    const striped = T.varying(T.select(isShirt, misc.w, 0)).mul(inLegs.oneMinus())
    const ao = T.varying(part.y)
    const k = T.varying(T.positionGeometry.x).mul(STRIPES)
    const fw = T.fwidth(k)
    const tri = T.abs(T.fract(k).sub(0.5)).mul(2)
    const band = T.mix(T.smoothstep(T.float(0.5).sub(fw), T.float(0.5).add(fw), tri), 0.5, T.clamp(fw.mul(2).sub(0.5), 0, 1))
    let colour = T.mix(base, T.vec3(0.95, 0.95, 0.94).mul(ao), striped.mul(band))
    // The face (only on the skin: a varying again, the part itself would blend).
    const face = T.varying(T.vec3(part.z, part.w, T.select(code.lessThan(1), 1, 0)))
    const pixel = T.max(T.fwidth(face.y), 0.0005)
    const oval = ([x, y, w, h]: number[]) => {
      const d = T.length(T.vec2(T.abs(face.x).sub(x).div(pixel.add(w)), face.y.sub(y).div(pixel.add(h))))
      // Widened by a pixel for a soft edge, and as much fainter.
      return T.smoothstep(1, 0.55, d).mul(T.div(h, pixel.mul(0.7).add(h))).mul(face.z)
    }
    colour = T.mix(colour, base.mul(T.vec3(0.62, 0.34, 0.32)), oval(FACE.mouth))
    colour = T.mix(colour, T.varying(T.attribute('aHair', 'vec3')).mul(0.8), oval(FACE.brow).mul(0.85))
    colour = T.mix(colour, T.vec3(...FACE_EYE), oval(FACE.eye)).toVar()
    m.colorNode = colour
    const warm = crowdBounce()
    m.emissiveNode = colour.mul(T.vec3(warm.r, warm.g, warm.b))
    const cheering = T.abs(misc.y.sub(uniforms.uCheer)).lessThan(0.5)
    const wave = T.max(0, T.sin(T.float(uniforms.uTime).mul(T.select(cheering, 9, 1.6)).add(phase)))
    const lift = T.select(cheering, T.float(uniforms.uExcite).mul(T.float(0.8).add(wave.mul(0.2))), 0)
    const bob = wave.mul(T.select(cheering, T.float(0.22).mul(uniforms.uExcite), 0.012))
    m.positionNode = T.positionLocal.add(T.attribute('aCheer', 'vec3').mul(lift)).add(T.vec3(0, bob, 0))
    // Clothes hardly shine: the light can be worked out more simply (scenerycost.ts).
    m.userData.cloth = true
    return m
  }
  const m = std(0xffffff, 0.88)
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, { uShoeDark: { value: SHOE_DARK }, uShoeWhite: { value: SHOE_WHITE }, uBounce: { value: crowdBounce() } })
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aPart; attribute vec3 aCheer; attribute vec4 aMisc;
        attribute vec3 aShirt; attribute vec3 aPants; attribute vec3 aSkin; attribute vec3 aHair;
        uniform float uTime; uniform float uExcite; uniform float uCheer; uniform vec3 uShoeDark; uniform vec3 uShoeWhite;
        varying vec3 vCrowd; varying vec3 vStripe; varying vec3 vFace; varying vec3 vBrow; varying vec4 vLegs;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float code = aPart.x * 8.0;
          float aPhase = aMisc.x;
          vec3 shoes = fract(aPhase * 3.7) > 0.65 ? uShoeWhite : uShoeDark;
          vec3 c = code < 1.0 ? aSkin : code < 2.0 ? aShirt : code < 3.0 ? mix(aShirt, aSkin, aMisc.z) : code < 4.0 ? aShirt : code < 5.0 ? shoes : aHair;
          vCrowd = c * aPart.y;
          bool legs = code >= 3.0 && code < 4.0;
          vLegs = vec4(aPants * aPart.y, legs ? 1.0 : 0.0);
          vStripe = vec3((code >= 1.0 && code < 2.0) || legs ? aMisc.w : 0.0, aPart.y, position.x * ${STRIPES.toFixed(1)});
          vFace = vec3(aPart.zw, code < 1.0 ? 1.0 : 0.0);
          vBrow = aHair * 0.8;
          bool cheering = abs(aMisc.y - uCheer) < 0.5;
          float wave = max(0.0, sin(uTime * (cheering ? 9.0 : 1.6) + aPhase));
          float lift = cheering ? uExcite * (0.8 + 0.2 * wave) : 0.0;
          transformed += aCheer * lift;
          transformed.y += wave * (cheering ? 0.22 * uExcite : 0.012);
        }`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vCrowd; varying vec3 vStripe; varying vec3 vFace; varying vec3 vBrow; varying vec4 vLegs; uniform vec3 uBounce;
        float faceOval(vec4 o, float pixel) {
          float d = length(vec2((abs(vFace.x) - o.x) / (o.z + pixel), (vFace.y - o.y) / (o.w + pixel)));
          return (1.0 - smoothstep(0.55, 1.0, d)) * o.w / (o.w + 0.7 * pixel) * vFace.z;
        }`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * uBounce;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float fw = fwidth(vStripe.z);
          float tri = abs(fract(vStripe.z) - 0.5) * 2.0;
          float band = mix(smoothstep(0.5 - fw, 0.5 + fw, tri), 0.5, clamp(fw * 2.0 - 0.5, 0.0, 1.0));
          // A sharp waist (see the WebGPU version).
          float edge = max(fwidth(vLegs.a), 0.02);
          vec3 c = mix(mix(vCrowd, vec3(0.95, 0.95, 0.94) * vStripe.y, vStripe.x * band), vLegs.rgb, smoothstep(0.5 - edge, 0.5 + edge, vLegs.a));
          float pixel = max(fwidth(vFace.y), 0.0005);
          c = mix(c, vCrowd * vec3(0.62, 0.34, 0.32), faceOval(vec4(${glsl(FACE.mouth)}), pixel));
          c = mix(c, vBrow, faceOval(vec4(${glsl(FACE.brow)}), pixel) * 0.85);
          diffuseColor.rgb *= mix(c, vec3(${glsl(FACE_EYE)}), faceOval(vec4(${glsl(FACE.eye)}), pixel));
        }`,
      )
  }
  m.customProgramCacheKey = () => 'crowd-real-v4'
  return m
}
