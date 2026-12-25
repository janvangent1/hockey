import * as THREE from 'three'
import { GFX } from './gfx'
import { MODE, PITCH } from '../sim/pitch'
import { type Venue, mulberry32, canvas2d, noisePattern } from './world-common'

/* The playing surface (lines, circles and the turf texture) and the sky. */

export function pitchTexture(v: Venue): THREE.CanvasTexture {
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
  ctx.strokeStyle = v.lines ?? 'rgba(255,255,255,0.96)'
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
export function turfNormalMap(): THREE.CanvasTexture {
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
