import * as THREE from 'three'
import { GFX } from './gfx'
import { mulberry32, type Venue } from './world-common'

/*
 * The sky: a dome round the camera with the colour running from the horizon up, a soft glow round
 * the sun and, outdoors by day, a layer of clouds. The clouds are a tiling noise picture made once
 * (a few hundred kB of texture, no download) laid on a flat ceiling high above the ground: seen
 * from below they shrink and crowd together towards the horizon like real clouds and fade into the
 * haze there. They drift slowly with the wind. Per pixel this is two texture reads, about as cheap
 * as the plain gradient was, so it stays at every quality level.
 *
 * `skyEnvironment` paints the same sky into a small panorama, for water to reflect.
 */

/** Size of the cloud picture (pixels, square, tiles in both directions). */
const N = 512
/** Cloud ceiling units per repeat of the picture (the ceiling is 1 unit above the camera). */
const SPAN = 3.5
/** How far the clouds drift (ceiling units per second). */
const WIND: [number, number] = [0.0035, 0.0012]

export interface SkyLook {
  /** Share of the sky covered (0..1). */
  cover: number
  /** Colour of the lit, thin parts and of the shaded undersides. */
  lit: number
  shade: number
  /** Strength of the glow round the sun (none at night: the "sun" is the floodlights). */
  glow?: number
  /** Colour of that glow (a pale yellow by default, orange for a low sun). */
  glowColor?: number
  /** Sharpness of the glow (a higher power: a smaller glow). */
  glowPower?: number
}

/**
 * The clouds for the weather: fair-weather cumulus by day, a low grey deck in the rain. At night
 * the clouds are dim, lit from below by the town and the floodlights (a dull grey-violet).
 */
export function skyLook(rain: boolean, night = false, dusk = false, cloudy = false): SkyLook {
  // A low sun: few clouds, their sunny sides warm, their shaded sides a grey violet; a wide orange glow.
  // Dry overcast: a thick grey deck with some shape in it (lighter and darker patches), not rain's even veil.
  if (cloudy) return { cover: 0.85, lit: 0xeceef1, shade: 0xb1b7bf }
  if (dusk) return { cover: 0.3, lit: 0xffe5cc, shade: 0xb0a8b6, glow: 0.9, glowColor: 0xffa04a, glowPower: 3 }
  if (night) return rain ? { cover: 0.9, lit: 0x9397a2, shade: 0x6c7281, glow: 0 } : { cover: 0.45, lit: 0x83889a, shade: 0x535d78, glow: 0 }
  return rain ? { cover: 0.85, lit: 0xd5d8dd, shade: 0xa9afb7 } : { cover: 0.36, lit: 0xffffff, shade: 0xa9b4c2 }
}

/**
 * Tiling value noise with smooth steps, several octaves (fractal), 0..1. `period` is the number of
 * lattice cells across the picture for the first octave.
 */
export function fractalNoise(size: number, period: number, octaves: number, seed: number): Float32Array {
  const rand = mulberry32(seed)
  const out = new Float32Array(size * size)
  let amp = 1
  let total = 0
  for (let o = 0; o < octaves; o++) {
    const p = period << o
    const lattice = new Float32Array(p * p)
    for (let i = 0; i < lattice.length; i++) lattice[i] = rand()
    const cell = size / p
    for (let y = 0; y < size; y++) {
      const fy = y / cell
      const y0 = Math.floor(fy)
      let ty = fy - y0
      ty = ty * ty * (3 - 2 * ty)
      const r0 = (y0 % p) * p
      const r1 = ((y0 + 1) % p) * p
      for (let x = 0; x < size; x++) {
        const fx = x / cell
        const x0 = Math.floor(fx)
        let tx = fx - x0
        tx = tx * tx * (3 - 2 * tx)
        const c0 = x0 % p
        const c1 = (x0 + 1) % p
        const a = lattice[r0 + c0] + (lattice[r0 + c1] - lattice[r0 + c0]) * tx
        const b = lattice[r1 + c0] + (lattice[r1 + c1] - lattice[r1 + c0]) * tx
        out[y * size + x] += (a + (b - a) * ty) * amp
      }
    }
    total += amp
    amp *= 0.5
  }
  for (let i = 0; i < out.length; i++) out[i] /= total
  return out
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * The cloud picture: red is how much cloud (0 clear sky, 1 thick), green how much light it gets
 * (thin edges and the side towards the sun bright, thick cores grey from below).
 */
interface CloudMap {
  texture: THREE.DataTexture
  cover: Float32Array
  light: Float32Array
}
const cloudCache = new Map<string, CloudMap>()

function cloudMap(look: SkyLook, sunDir: THREE.Vector3): CloudMap {
  const key = `${look.cover}|${sunDir.x.toFixed(2)}|${sunDir.z.toFixed(2)}`
  const known = cloudCache.get(key)
  if (known) return known
  const n = fractalNoise(N, 4, 7, 77)
  // The noise is bunched round 0.5: find the level that leaves `cover` of the sky clouded.
  const sorted = Float32Array.from(n).sort()
  const level = sorted[Math.floor((1 - look.cover) * (sorted.length - 1))]
  const cover = new Float32Array(N * N)
  for (let i = 0; i < n.length; i++) cover[i] = smooth(level, level + 0.1, n[i])
  // Light: thick parts are grey from below; the side towards the sun (a few pixels that way has
  // less cloud) catches more light.
  const sx = Math.round(-sunDir.x * 6)
  const sz = Math.round(-sunDir.z * 6)
  const light = new Float32Array(N * N)
  const data = new Uint8Array(N * N * 4)
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x
      const j = ((y + sz + N) % N) * N + ((x + sx + N) % N)
      const thick = smooth(level, level + 0.3, n[i])
      const towardSun = cover[j] - cover[i]
      light[i] = Math.min(1, Math.max(0, 1 - 0.75 * thick - 1.4 * towardSun))
      data[i * 4] = Math.round(cover[i] * 255)
      data[i * 4 + 1] = Math.round(light[i] * 255)
      data[i * 4 + 2] = 0
      data[i * 4 + 3] = 255
    }
  }
  const texture = new THREE.DataTexture(data, N, N, THREE.RGBAFormat)
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.anisotropy = 4
  texture.needsUpdate = true
  const map = { texture, cover, light }
  cloudCache.set(key, map)
  return map
}

/** The glow's colour as plain numbers (as written, like the rest of the sky's sum). */
function glowColour(look: SkyLook): [number, number, number] {
  if (look.glowColor === undefined) return [1, 0.95, 0.85]
  const c = new THREE.Color().setHex(look.glowColor, THREE.LinearSRGBColorSpace)
  return [c.r, c.g, c.b]
}

function sunDirection(v: Venue): THREE.Vector3 {
  return new THREE.Vector3(...v.sunPos).normalize()
}

/**
 * The colour of the sky in direction `d` (unit vector), the same sum as the shaders below, for
 * the panorama. `clouds` null: no clouds.
 */
function skyColour(v: Venue, d: THREE.Vector3, sun: THREE.Vector3, clouds: CloudMap | null, look: SkyLook, out: THREE.Color): THREE.Color {
  const h = d.y
  const top = new THREE.Color(v.skyTop)
  out.set(v.skyHorizon).lerp(top, Math.pow(Math.min(1, Math.max(0, h)), 0.55))
  const s = Math.max(0, d.dot(sun))
  const glow = Math.pow(s, look.glowPower ?? 8) * 0.12 * (look.glow ?? 1)
  const gc = glowColour(look)
  out.r += glow * gc[0]
  out.g += glow * gc[1]
  out.b += glow * gc[2]
  if (clouds && h > 0) {
    const u = ((d.x / (h + 0.12)) / SPAN) % 1
    const w = ((d.z / (h + 0.12)) / SPAN) % 1
    const px = Math.floor((u + 1) * N) % N
    const py = Math.floor((w + 1) * N) % N
    const i = py * N + px
    const c = clouds.cover[i] * smooth(0, 0.2, h)
    const lit = new THREE.Color(look.shade).lerp(new THREE.Color(look.lit), clouds.light[i])
    lit.lerp(new THREE.Color(v.skyHorizon), 1 - smooth(0, 0.35, h))
    out.lerp(lit, c)
  }
  return out
}

/**
 * The sky dome, kept round the camera: it always lies inside the camera's far plane (400 m); fixed
 * at the centre of the pitch, a camera more than 40 m away cut a piece out of it and the pale
 * background showed as a "mountain". With `clouds` (outdoors by day) the cloud layer of the
 * module comment, else the plain gradient as before.
 */
export function skyDome(v: Venue, clouds: SkyLook | null): THREE.Mesh {
  const geo = new THREE.SphereGeometry(360, 48, 24)
  const sun = sunDirection(v)
  const map = clouds ? cloudMap(clouds, sun) : null
  const look = clouds ?? skyLook(false)
  const follow = (mesh: THREE.Mesh, tick?: (t: number) => void): THREE.Mesh => {
    mesh.frustumCulled = false
    // Not merged into the static ground (mergeStatic): it moves.
    mesh.userData.dynamic = true
    mesh.onBeforeRender = (_r, _s, camera) => {
      mesh.position.setFromMatrixPosition(camera.matrixWorld)
      mesh.updateMatrixWorld()
      tick?.(performance.now() / 1000)
    }
    return mesh
  }
  if (GFX.webgpu && GFX.gpu && GFX.tsl) {
    // WebGPU: the same sum as nodes. The GLSL version writes its mix to the screen as it is;
    // here the renderer converts colours for the screen, so the mix is converted back first.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const T = GFX.tsl as any
    const m = new GFX.gpu.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false })
    m.toneMapped = false
    const d = T.normalize(T.positionLocal)
    const h = d.y
    let col = T.mix(T.uniform(new THREE.Color(v.skyHorizon)), T.uniform(new THREE.Color(v.skyTop)), T.pow(T.clamp(h, 0, 1), 0.55))
    const s = T.max(T.dot(d, T.uniform(sun)), 0)
    col = col.add(T.vec3(...glowColour(look)).mul(T.pow(s, look.glowPower ?? 8).mul(0.12 * (look.glow ?? 1))))
    if (map) {
      const drift = T.vec2(WIND[0], WIND[1]).mul(T.time)
      const uv = d.xz.div(T.max(h, 0).add(0.12)).div(SPAN).add(drift)
      const tex = T.texture(map.texture, uv)
      const cover = tex.r.mul(T.smoothstep(0, 0.2, h))
      let cloud = T.mix(T.uniform(new THREE.Color(look.shade)), T.uniform(new THREE.Color(look.lit)), tex.g)
      cloud = T.mix(T.uniform(new THREE.Color(v.skyHorizon)), cloud, T.smoothstep(0, 0.35, h))
      col = T.mix(col, cloud, cover)
    }
    m.colorNode = T.sRGBTransferEOTF(col)
    return follow(new THREE.Mesh(geo, m))
  }
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    defines: map ? { CLOUDS: 1 } : {},
    uniforms: {
      top: { value: new THREE.Color(v.skyTop) },
      horizon: { value: new THREE.Color(v.skyHorizon) },
      sunDir: { value: sun },
      clouds: { value: map?.texture ?? null },
      drift: { value: new THREE.Vector2() },
      lit: { value: new THREE.Color(look.lit) },
      shade: { value: new THREE.Color(look.shade) },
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
      uniform vec3 sunDir;
      uniform sampler2D clouds;
      uniform vec2 drift;
      uniform vec3 lit;
      uniform vec3 shade;
      varying vec3 vPos;
      void main() {
        vec3 d = normalize(vPos);
        float h = d.y;
        vec3 col = mix(horizon, top, pow(clamp(h, 0.0, 1.0), 0.55));
        float s = max(dot(d, sunDir), 0.0);
        col += vec3(${glowColour(look).map((c) => c.toFixed(3)).join(', ')}) * pow(s, ${(look.glowPower ?? 8).toFixed(1)}) * ${(0.12 * (look.glow ?? 1)).toFixed(3)};
        #ifdef CLOUDS
          vec2 uv = d.xz / (max(h, 0.0) + 0.12) / ${SPAN.toFixed(1)} + drift;
          vec4 tex = texture2D(clouds, uv);
          float cover = tex.r * smoothstep(0.0, 0.2, h);
          vec3 cloud = mix(shade, lit, tex.g);
          cloud = mix(horizon, cloud, smoothstep(0.0, 0.35, h));
          col = mix(col, cloud, cover);
        #endif
        gl_FragColor = vec4(col, 1.0);
      }`,
  })
  const drift = mat.uniforms.drift.value as THREE.Vector2
  return follow(new THREE.Mesh(geo, mat), map ? (t) => drift.set(WIND[0] * t, WIND[1] * t) : undefined)
}

/**
 * The sky as a small panorama (equirectangular), for water and glass to reflect. The clouds stand
 * still in it: in ripples nobody sees them drift. `treeline`: up to this height (sine of the angle
 * above the horizon) the panorama shows a dark band, the trees and buildings round the water.
 */
export function skyEnvironment(v: Venue, clouds: SkyLook | null, treeline = 0): THREE.DataTexture {
  const W = 256
  const H = 128
  const sun = sunDirection(v)
  const map = clouds ? cloudMap(clouds, sun) : null
  const look = clouds ?? skyLook(false)
  const data = new Uint16Array(W * H * 4)
  const d = new THREE.Vector3()
  const c = new THREE.Color()
  for (let y = 0; y < H; y++) {
    const lat = (0.5 - (y + 0.5) / H) * Math.PI
    for (let x = 0; x < W; x++) {
      const lon = ((x + 0.5) / W) * Math.PI * 2 - Math.PI
      // three.js equirect layout: u = atan(z, x) / 2pi + 0.5, v = asin(y) / pi + 0.5.
      d.set(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon))
      if (d.y < treeline) {
        // Below the horizon, and with `treeline` the far bank's trees and buildings low above
        // it: dark green-grey, fading into the sky at its top.
        c.setRGB(0.05, 0.065, 0.055)
        if (d.y > 0) c.lerp(skyColour(v, d, sun, map, look, new THREE.Color()).convertSRGBToLinear(), Math.pow(d.y / treeline, 3) * 0.6)
      } else {
        // The GLSL sky writes its sum to the screen as it is (as if it were sRGB): match that.
        skyColour(v, d, sun, map, look, c).convertSRGBToLinear()
      }
      const i = ((H - 1 - y) * W + x) * 4
      data[i] = THREE.DataUtils.toHalfFloat(c.r)
      data[i + 1] = THREE.DataUtils.toHalfFloat(c.g)
      data[i + 2] = THREE.DataUtils.toHalfFloat(c.b)
      data[i + 3] = THREE.DataUtils.toHalfFloat(1)
    }
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.HalfFloatType)
  tex.mapping = THREE.EquirectangularReflectionMapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}
