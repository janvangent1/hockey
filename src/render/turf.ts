import * as THREE from 'three'
import { GFX } from './gfx'
import { MODE, PITCH } from '../sim/pitch'
import { type Venue, mulberry32, canvas2d, noisePattern } from './world-common'
import { glowing } from './glow'

/* The playing surface (lines, circles and the turf texture) and the sky. */

export function pitchTexture(v: Venue): THREE.CanvasTexture {
  const width = 4096
  const height = Math.round((width * PITCH.width) / PITCH.length)
  const [canvas, ctx] = canvas2d(width, height)

  // Outdoors: bands across the pitch (the turf's rolls); indoors one colour.
  const bands = MODE.indoor ? 1 : 16
  for (let i = 0; i < bands; i++) {
    ctx.fillStyle = i % 2 === 0 ? v.turfA : v.turfB
    ctx.fillRect(Math.floor((i * width) / bands), 0, Math.ceil(width / bands) + 1, height)
  }
  // Indoors (with the lights on): the seams of the floor's sheets and the scuffs of a season.
  if (MODE.indoor && !glowing()) hallFloor(ctx, width, height)
  // A fine grain so the surface isn't flat.
  ctx.globalAlpha = 0.06
  ctx.globalCompositeOperation = 'overlay'
  ctx.fillStyle = noisePattern(ctx, 3)
  ctx.fillRect(0, 0, width, height)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  if (!MODE.indoor) wear(ctx, width, height)

  const xOf = (x: number) => ((x + PITCH.halfL) / PITCH.length) * width
  const yOf = (z: number) => ((PITCH.halfW - z) / PITCH.width) * height
  const ppm = width / PITCH.length
  // Outdoors the paint has worn a little: a speckled white rather than a perfect one.
  const paint = MODE.indoor ? (v.lines ?? 'rgba(255,255,255,0.96)') : wornPaint(ctx)
  ctx.strokeStyle = paint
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

  ctx.fillStyle = MODE.indoor ? 'rgba(255,255,255,0.96)' : paint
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

/**
 * Where a turf is played on most it is a shade lighter (the pile lies flatter), and the watering
 * leaves faint darker patches: large soft blotches of a few per cent, densest in the circles.
 */
function wear(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const rand = mulberry32(23)
  const ppm = width / PITCH.length
  const blotch = (x: number, y: number, r: number, light: boolean, alpha: number) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    const c = light ? '255,255,255' : '0,10,40'
    g.addColorStop(0, `rgba(${c},${alpha})`)
    g.addColorStop(1, `rgba(${c},0)`)
    ctx.fillStyle = g
    ctx.fillRect(x - r, y - r, r * 2, r * 2)
  }
  ctx.globalCompositeOperation = 'soft-light'
  for (let i = 0; i < 160; i++) blotch(rand() * width, rand() * height, (2 + rand() * 7) * ppm, rand() < 0.5, 0.03 + rand() * 0.03)
  // The circles and the centre see the most play.
  for (const gx of [0, width]) {
    for (let i = 0; i < 40; i++) {
      const a = (rand() - 0.5) * Math.PI
      const d = rand() * PITCH.circleR * ppm
      const x = gx === 0 ? Math.cos(a) * d : width - Math.cos(a) * d
      blotch(x, height / 2 + Math.sin(a) * d, (1.5 + rand() * 3) * ppm, true, 0.035 + rand() * 0.03)
    }
  }
  for (let i = 0; i < 12; i++) blotch(width / 2 + (rand() - 0.5) * 8 * ppm, height / 2 + (rand() - 0.5) * 8 * ppm, (1.5 + rand() * 2.5) * ppm, true, 0.06)
  ctx.globalCompositeOperation = 'source-over'
}

/**
 * The synthetic floor of a sports hall: sheets 2 m wide with faint seams, and the marks of play,
 * as in photos of indoor matches: pale streaks where balls and shoes rubbed, and a few dark ones
 * from rubber soles, most of them round the circles and the middle.
 */
function hallFloor(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const rand = mulberry32(41)
  const ppm = width / PITCH.length
  ctx.strokeStyle = 'rgba(0,10,40,0.1)'
  ctx.lineWidth = 2
  ctx.beginPath()
  for (let y = 0; y < height; y += 2 * ppm) {
    ctx.moveTo(0, y)
    ctx.lineTo(width, y)
  }
  ctx.stroke()
  ctx.lineCap = 'round'
  // Where the marks gather: mostly the circles, then the middle.
  const spot = (): [number, number] => {
    const r = rand()
    const cx = r < 0.35 ? 0.08 * width : r < 0.7 ? 0.92 * width : rand() * width
    const spread = r < 0.7 ? 0.12 * width : 0.25 * width
    return [cx + (rand() - 0.5) * spread, height / 2 + (rand() - 0.5) * height * 0.9]
  }
  for (let i = 0; i < 1400; i++) {
    const [x, y] = spot()
    const dark = rand() < 0.18
    const len = (0.2 + rand() * 0.9) * ppm
    const a = rand() * Math.PI * 2
    const bend = (rand() - 0.5) * len * 0.4
    ctx.strokeStyle = dark ? `rgba(20,25,40,${0.08 + rand() * 0.12})` : `rgba(225,235,245,${0.04 + rand() * 0.08})`
    ctx.lineWidth = (dark ? 0.012 : 0.02 + rand() * 0.03) * ppm
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.quadraticCurveTo(x + Math.cos(a) * len * 0.5 - Math.sin(a) * bend, y + Math.sin(a) * len * 0.5 + Math.cos(a) * bend, x + Math.cos(a) * len, y + Math.sin(a) * len)
    ctx.stroke()
  }
}

/** White paint with the wear of a season: most of it solid, some grains thinner, a few gone. */
function wornPaint(ctx: CanvasRenderingContext2D): CanvasPattern {
  const n = 256
  const [c, g] = canvas2d(n, n)
  const img = g.createImageData(n, n)
  const rand = mulberry32(5)
  for (let i = 0; i < img.data.length; i += 4) {
    const r = rand()
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 250
    img.data[i + 3] = r < 0.04 ? 60 : r < 0.2 ? 200 : 245
  }
  g.putImageData(img, 0, 0)
  const pattern = ctx.createPattern(c, 'repeat')
  if (!pattern) throw new Error('pattern')
  return pattern
}

/**
 * A tileable normal map of the turf's fibres: thousands of short strands, most of them lying the
 * same way as on a real pile, drawn as a height field and turned into normals. 512 px over 2 m.
 */
export function turfNormalMap(): THREE.CanvasTexture {
  const n = 512
  const rand = mulberry32(11)
  const [, hg] = canvas2d(n, n)
  hg.fillStyle = '#808080'
  hg.fillRect(0, 0, n, n)
  hg.lineCap = 'round'
  for (let i = 0; i < 9000; i++) {
    const x = rand() * n
    const y = rand() * n
    const a = 0.6 + (rand() - 0.5) * 1.4
    const len = 3 + rand() * 6
    const v = Math.floor(70 + rand() * 120)
    hg.strokeStyle = `rgb(${v},${v},${v})`
    hg.lineWidth = 1 + rand() * 1.2
    // Drawn nine times over the edges, so the tile repeats without a seam.
    for (const ox of [-n, 0, n]) {
      for (const oy of [-n, 0, n]) {
        const sx = x + ox
        const sy = y + oy
        if (sx < -12 || sx > n + 12 || sy < -12 || sy > n + 12) continue
        hg.beginPath()
        hg.moveTo(sx, sy)
        hg.lineTo(sx + Math.cos(a) * len, sy + Math.sin(a) * len)
        hg.stroke()
      }
    }
  }
  const src = hg.getImageData(0, 0, n, n).data
  const h = new Float32Array(n * n)
  for (let i = 0; i < h.length; i++) h[i] = src[i * 4] / 255
  const [c, g] = canvas2d(n, n)
  const img = g.createImageData(n, n)
  const at = (x: number, y: number) => h[((y + n) % n) * n + ((x + n) % n)]
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 2.5
      const dy = (at(x, y + 1) - at(x, y - 1)) * 2.5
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
  tex.repeat.set(PITCH.length / 1.25, PITCH.width / 1.25)
  tex.anisotropy = 8
  return tex
}

/**
 * Where the turf is still wet from the sprinklers it shines more: a roughness map of soft patches
 * some 10 m across (green channel, 0.7 to 1, multiplied with the material's roughness).
 */
export function turfSheenMap(): THREE.CanvasTexture {
  const n = 128
  const cells = 8
  const rand = mulberry32(31)
  const grid = Array.from({ length: cells * cells }, () => rand())
  const value = (x: number, y: number) => {
    const fx = (x / n) * cells
    const fy = (y / n) * cells
    const x0 = Math.floor(fx)
    const y0 = Math.floor(fy)
    const tx = fx - x0
    const ty = fy - y0
    const sx = tx * tx * (3 - 2 * tx)
    const sy = ty * ty * (3 - 2 * ty)
    const at = (i: number, j: number) => grid[(((j % cells) + cells) % cells) * cells + (((i % cells) + cells) % cells)]
    const top = at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx
    const bottom = at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx
    return top * (1 - sy) + bottom * sy
  }
  const [c, g] = canvas2d(n, n)
  const img = g.createImageData(n, n)
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const r = Math.round((0.7 + 0.3 * value(x, y)) * 255)
      const i = (y * n + x) * 4
      img.data[i] = img.data[i + 1] = img.data[i + 2] = r
      img.data[i + 3] = 255
    }
  }
  g.putImageData(img, 0, 0)
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(PITCH.length / 64, PITCH.width / 64)
  return tex
}

/**
 * The sky: a gradient on the inside of a ball round the camera. It moves with the camera, so it
 * always lies inside the camera's far plane (400 m); fixed at the centre of the pitch, a camera
 * more than 40 m away cut a piece out of it and the pale background showed as a "mountain".
 */
export function skyDome(v: Venue): THREE.Mesh {
  const geo = new THREE.SphereGeometry(360, 32, 16)
  const follow = (mesh: THREE.Mesh): THREE.Mesh => {
    mesh.frustumCulled = false
    // Not merged into the static ground (mergeStatic): it moves.
    mesh.userData.dynamic = true
    mesh.onBeforeRender = (_r, _s, camera) => {
      mesh.position.setFromMatrixPosition(camera.matrixWorld)
      mesh.updateMatrixWorld()
    }
    return mesh
  }
  if (GFX.webgpu && GFX.gpu && GFX.tsl) {
    // WebGPU: the same gradient as nodes. The GLSL version writes its mix to the screen as it is;
    // here the renderer converts colours for the screen, so the mix is converted back first.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const T = GFX.tsl as any
    const m = new GFX.gpu.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false })
    m.toneMapped = false
    const h = T.normalize(T.positionLocal).y
    m.colorNode = T.sRGBTransferEOTF(T.mix(T.uniform(new THREE.Color(v.skyHorizon)), T.uniform(new THREE.Color(v.skyTop)), T.pow(T.clamp(h, 0, 1), 0.55)))
    return follow(new THREE.Mesh(geo, m))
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
        vPos = position;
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
  return follow(new THREE.Mesh(geo, mat))
}
