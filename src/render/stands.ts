import * as THREE from 'three'
import { GFX } from './gfx'
import { PITCH } from '../sim/pitch'
import { css } from '../sim/teams'
import { type Venue, NORTH, OPP, mulberry32, std, canvas2d, type Updatable, type Fan } from './world-common'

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
    const shirt = rand() < 0.55 ? (f.team === 0 ? NORTH : OPP.shirt) : neutral[Math.floor(rand() * neutral.length)]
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
