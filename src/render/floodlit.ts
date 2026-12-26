import * as THREE from 'three'
import type { Match } from '../sim/match'
import { PITCH } from '../sim/pitch'
import { canvas2d } from './world-common'

/*
 * The look of a match under the floodlights (evening, and evening rain), all of it cheap: a few
 * camera-facing quads and one instanced mesh, no extra lights or render passes.
 *
 *  - Glare: a soft halo with a faint horizontal streak round each lamp head, as a TV camera sees
 *    floodlights (only when the lamps face the camera; larger in the rain, whose drops scatter it).
 *  - Glints: each mast's reflection in the watered turf, a soft streak on the turf where the mirror
 *    image of the lamp head lies seen from the camera (long and bright on a wet pitch).
 *  - Shadows: under the masts every player casts several faint shadows, one away from each of the
 *    nearest masts, as on photos of evening matches (decals on the turf, besides the real shadow).
 *  - Pools: the turf is lit a little brighter under the masts and fades towards the corners and
 *    the ends (multiplied into the pitch picture once, see `floodPools`).
 */

/** Where the masts stand (club.ts builds them there), and the height of their lamp heads. */
export const MASTS_NEAR = [-40, 0, 40]
export const MASTS_FAR = [-46, -7, 51]
export const MAST_Z_NEAR = -(PITCH.halfW + 6.8)
export const MAST_Z_FAR = PITCH.halfW + 70
export const HEAD_Y = 22.7

/** Lamp heads: position, and the direction the lamps point (down towards the pitch). */
interface Head {
  pos: THREE.Vector3
  aim: THREE.Vector3
}

function heads(): Head[] {
  const out: Head[] = []
  for (const x of MASTS_NEAR) out.push({ pos: new THREE.Vector3(x, HEAD_Y, MAST_Z_NEAR + 0.22), aim: new THREE.Vector3(0, -0.52, 0.85).normalize() })
  for (const x of MASTS_FAR) out.push({ pos: new THREE.Vector3(x, HEAD_Y, MAST_Z_FAR - 0.22), aim: new THREE.Vector3(0, -0.3, -0.95).normalize() })
  return out
}

/**
 * The lights that light the pitch, for its pools and the players' shadows: six masts, three on
 * each side line. (The far masts of the model stand far back, behind the camera of the far side;
 * the light on the pitch is spread as on a ground with masts on both side lines.)
 */
const POOL_MASTS: [number, number][] = [-40, 0, 40].flatMap((x) => [[x, MAST_Z_NEAR], [x, -MAST_Z_NEAR]] as [number, number][])

/** The lamps' colour (cool white LED). */
const LAMP = new THREE.Color(0xfff4e0)

function glareTexture(): THREE.CanvasTexture {
  const n = 256
  const [c, g] = canvas2d(n, n)
  const img = g.createImageData(n, n)
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = (x + 0.5) / n - 0.5
      const dy = (y + 0.5) / n - 0.5
      const r = Math.hypot(dx, dy) * 2
      // A blown-out core, a wide halo falling off softly to the edge, and a thin horizontal streak.
      const edge = Math.max(0, 1 - r)
      const core = Math.exp(-Math.pow(r / 0.1, 2))
      const halo = (0.32 * Math.exp(-Math.pow(r / 0.3, 2)) + 0.12 / (1 + Math.pow(r / 0.08, 2))) * edge
      const streak = 0.4 * Math.exp(-Math.pow(dy / 0.008, 2)) * Math.max(0, 1 - Math.abs(dx) * 2)
      const v = Math.min(1, core + halo + streak)
      const i = (y * n + x) * 4
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255
      img.data[i + 3] = Math.round(v * 255)
    }
  }
  g.putImageData(img, 0, 0)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** A soft ellipse for the glints (long along v). */
function glintTexture(): THREE.CanvasTexture {
  const w = 64
  const h = 256
  const [c, g] = canvas2d(w, h)
  const img = g.createImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = ((x + 0.5) / w - 0.5) * 2
      const v = ((y + 0.5) / h - 0.5) * 2
      // Narrower and fainter at the camera's end (v < 0 after the turn), which perspective widens.
      const t = (v + 1) / 2
      const halfWidth = 0.35 + 0.65 * t
      const a = Math.exp(-3.2 * Math.pow(u / halfWidth, 2)) * Math.exp(-2.6 * v * v) * (1 - Math.abs(v)) * (0.4 + 0.6 * t)
      const i = (y * w + x) * 4
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255
      img.data[i + 3] = Math.round(Math.min(1, a * 1.15) * 255)
    }
  }
  g.putImageData(img, 0, 0)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** A player's shadow on the turf, from the feet (u = 0) to the head (u = 1). */
function shadowTexture(): THREE.CanvasTexture {
  const w = 128
  const h = 32
  const [c, g] = canvas2d(w, h)
  const img = g.createImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w
      const v = ((y + 0.5) / h - 0.5) * 2
      // Narrow at the feet, the width of the body above, fading out towards the head.
      const width = 0.4 + 0.6 * Math.min(1, u * 4)
      const across = Math.exp(-Math.pow(v / (0.6 * width), 2))
      const along = Math.min(1, u * 10) * Math.pow(1 - u, 0.5)
      const i = (y * w + x) * 4
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 0
      img.data[i + 3] = Math.round(across * along * 255)
    }
  }
  g.putImageData(img, 0, 0)
  return new THREE.CanvasTexture(c)
}

/** How strong each of a player's floodlight shadows is, strongest first. */
const SHADOW_OPACITY = [0.5, 0.4, 0.3, 0.24]
const PLAYER_H = 1.75
/** From this quality level, no glints and no floodlight shadows (they go with the real shadows' level). */
const OFF_LEVEL = 3

export class Floodlit {
  readonly object = new THREE.Group()
  private readonly heads = heads()
  private readonly glare: THREE.Sprite[] = []
  private readonly glints: THREE.Mesh[] = []
  private readonly shadows: THREE.InstancedMesh[] = []
  private readonly tmp = new THREE.Vector3()
  private readonly toCam = new THREE.Vector3()
  private readonly m4 = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly s = new THREE.Vector3()
  private readonly up = new THREE.Vector3(0, 1, 0)
  private detail = 0

  /**
   * `wet`: rain; the turf mirrors more and the drops scatter the glare. `night` false: a dark,
   * rainy day or dusk with the floodlights on; their glare is weaker against the daylit sky and
   * the daylight leaves no shadows of their own. `dusk`: the sky is still bright, but the lamp
   * heads stand out against it more than against a rain sky.
   */
  constructor(private readonly wet: boolean, private readonly night: boolean, players: number, private readonly dusk = false) {
    this.object.userData.dynamic = true
    const glare = new THREE.SpriteMaterial({
      map: glareTexture(),
      color: LAMP.clone().multiplyScalar(dusk ? 1.2 : !night ? 0.7 : wet ? 1.1 : 1.4),
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    })
    const glint = new THREE.MeshBasicMaterial({
      map: glintTexture(),
      // Dusk (neither wet nor night): the low sun outshines the lamps' reflection in the dry turf.
      color: LAMP.clone().multiplyScalar(!night ? (wet ? 0.22 : 0.1) : wet ? 0.36 : 0.15),
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    })
    const glintGeo = new THREE.PlaneGeometry(1, 1)
    glintGeo.rotateX(-Math.PI / 2)
    for (const _ of this.heads) {
      const s = new THREE.Sprite(glare.clone())
      s.frustumCulled = false
      s.renderOrder = 2
      this.glare.push(s)
      const m = new THREE.Mesh(glintGeo, glint.clone())
      m.frustumCulled = false
      m.renderOrder = 1
      m.userData.dynamic = true
      this.glints.push(m)
      this.object.add(s, m)
    }
    const shadowGeo = new THREE.PlaneGeometry(1, 1)
    shadowGeo.rotateX(-Math.PI / 2)
    shadowGeo.translate(0.5, 0, 0)
    const map = shadowTexture()
    for (const opacity of SHADOW_OPACITY) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x000000, map, transparent: true, opacity, depthWrite: false })
      const mesh = new THREE.InstancedMesh(shadowGeo, mat, Math.max(1, players))
      mesh.frustumCulled = false
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      mesh.visible = night
      this.shadows.push(mesh)
      this.object.add(mesh)
    }
  }

  setDetail(level: number): void {
    this.detail = level
    const on = level < OFF_LEVEL
    for (const m of this.glints) m.visible = on
    for (const m of this.shadows) m.visible = on && this.night
  }

  update(match: Match, camera: THREE.Camera): void {
    const cam = camera.position
    // Glare: in front of the lamp head (so its housings don't cut it), when the lamps face the camera.
    this.heads.forEach((h, i) => {
      const s = this.glare[i]
      this.toCam.subVectors(cam, h.pos)
      const dist = this.toCam.length()
      this.toCam.divideScalar(dist)
      const facing = THREE.MathUtils.smoothstep(this.toCam.dot(h.aim), -0.15, 0.55)
      s.visible = facing > 0.01
      if (!s.visible) return
      s.position.copy(h.pos).addScaledVector(this.toCam, 2)
      // Grows a little less than with distance, so far lamps still read as bright points.
      const size = (this.wet ? 15 : 11) * (this.night ? 1 : this.dusk ? 0.8 : 0.6) * Math.pow(dist / 60, 0.35)
      s.scale.set(size, size, 1)
      ;(s.material as THREE.SpriteMaterial).opacity = facing
    })
    if (this.detail >= OFF_LEVEL) return
    // Glints: where the camera sees the lamp head's mirror image in the turf.
    this.heads.forEach((h, i) => {
      const g = this.glints[i]
      const t = cam.y / (cam.y + h.pos.y)
      const px = cam.x + (h.pos.x - cam.x) * t
      const pz = cam.z + (h.pos.z - cam.z) * t
      // Only on the turf (pitch and run-off), fading out at its edge.
      const ex = Math.abs(px) - (PITCH.halfL + 5)
      const ez = Math.abs(pz) - (PITCH.halfW + 4.5)
      const inside = 1 - THREE.MathUtils.smoothstep(Math.max(ex, ez), -3, 0)
      // Light only reaches the turf in front of the lamps.
      this.tmp.set(px - h.pos.x, -h.pos.y, pz - h.pos.z).normalize()
      const lit = THREE.MathUtils.smoothstep(this.tmp.dot(h.aim), 0.2, 0.7)
      const dx = px - cam.x
      const dz = pz - cam.z
      const ground = Math.hypot(dx, dz)
      // A low view sees more of the reflection (Fresnel), a view from overhead little.
      const graze = ground / Math.hypot(ground, cam.y)
      const strength = inside * lit * (0.35 + 0.65 * graze * graze)
      g.visible = strength > 0.02 && ground > 1
      if (!g.visible) return
      // Long along the view: a rough, wet surface smears the mirror image from the mirror point
      // out towards the foot of the mast (as street lights in a wet road), little towards the camera.
      const len = (this.wet ? 20 : 13) * (0.6 + 0.4 * graze)
      const ahead = len * 0.35
      g.position.set(px + (dx / ground) * ahead, 0.03, pz + (dz / ground) * ahead)
      g.rotation.y = Math.atan2(dx, dz)
      g.scale.set(this.wet ? 2 : 2.6, 1, len)
      ;(g.material as THREE.MeshBasicMaterial).opacity = strength
    })
    if (!this.night) return
    // Shadows: away from the nearest masts, longer the farther the mast.
    const players = match.players
    const weights: [number, number, number][] = []
    for (let i = 0; i < players.length && i < this.shadows[0].count; i++) {
      const p = players[i]
      const hide = match.isParked(i)
      weights.length = 0
      if (!hide) {
        for (const [mx, mz] of POOL_MASTS) {
          const dx = p.x - mx
          const dz = p.z - mz
          const d2 = dx * dx + dz * dz
          weights.push([1 / (d2 + HEAD_Y * HEAD_Y), dx, dz])
        }
        weights.sort((a, b) => b[0] - a[0])
      }
      for (let k = 0; k < this.shadows.length; k++) {
        const w = weights[k]
        if (!w) {
          this.m4.makeScale(0, 0, 0)
        } else {
          const d = Math.hypot(w[1], w[2])
          const len = Math.min(9, Math.max(0.6, (d * PLAYER_H) / (HEAD_Y - PLAYER_H)))
          this.q.setFromAxisAngle(this.up, Math.atan2(-w[2], w[1]))
          this.s.set(len, 1, 0.75)
          this.tmp.set(p.x, 0.02 + k * 0.002, p.z)
          this.m4.compose(this.tmp, this.q, this.s)
        }
        this.shadows[k].setMatrixAt(i, this.m4)
      }
    }
    for (const m of this.shadows) m.instanceMatrix.needsUpdate = true
  }
}

/**
 * The floodlights' pools on the pitch picture (a canvas texture): brighter in front of each mast,
 * fading by up to a quarter towards the corners and the ends. Multiplied in once. `strength` < 1
 * for daylight that fills in between the pools (dusk).
 */
export function floodPools(texture: THREE.CanvasTexture, strength = 1): void {
  const canvas = texture.image as HTMLCanvasElement
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const W = 128
  const H = Math.round((W * PITCH.width) / PITCH.length)
  const [small, g] = canvas2d(W, H)
  const img = g.createImageData(W, H)
  const values = new Float32Array(W * H)
  let max = 0
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const px = ((x + 0.5) / W - 0.5) * PITCH.length
      const pz = (0.5 - (y + 0.5) / H) * PITCH.width
      // Each mast lights an oval spot reaching well into the pitch, plus a general wash.
      let e = 0
      for (const [mx, mz] of POOL_MASTS) {
        const cz = mz * 0.45
        const dx = (px - mx) / 30
        const dz = (pz - cz) / 26
        e += Math.exp(-(dx * dx + dz * dz))
      }
      const ux = px / PITCH.halfL
      const uz = pz / PITCH.halfW
      e = 0.55 * e + 1.0 - 0.35 * Math.pow(Math.abs(ux), 3) - 0.15 * uz * uz
      values[y * W + x] = e
      max = Math.max(max, e)
    }
  }
  for (let i = 0; i < values.length; i++) {
    const v = Math.round(255 * (1 - strength * (1 - Math.max(0.6, values[i] / max))))
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v
    img.data[i * 4 + 3] = 255
  }
  g.putImageData(img, 0, 0)
  ctx.save()
  ctx.globalCompositeOperation = 'multiply'
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(small, 0, 0, canvas.width, canvas.height)
  ctx.restore()
  texture.needsUpdate = true
}

/**
 * Lit windows for the evening: the glass gets a warm glow from the rooms behind it, pane by pane
 * (most lit, some dark, a few brighter), as the clubhouse and the offices round the ground at night.
 */
export function litWindows(glass: THREE.MeshStandardMaterial, intensity = 1.4): void {
  const cols = 8
  const rows = 2
  const px = 16
  const [c, g] = canvas2d(cols * px, rows * px)
  let seed = 7
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  g.fillStyle = '#000'
  g.fillRect(0, 0, c.width, c.height)
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const r = rand()
      if (r < 0.25) continue
      const v = r > 0.9 ? 255 : 120 + Math.round(rand() * 90)
      g.fillStyle = `rgb(${v},${Math.round(v * 0.86)},${Math.round(v * 0.66)})`
      g.fillRect(x * px + 2, y * px + 2, px - 4, px - 4)
    }
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  glass.emissive = new THREE.Color(0xffd9a6)
  glass.emissiveMap = tex
  glass.emissiveIntensity = intensity
  glass.envMapIntensity = 0.8
}
