import * as THREE from 'three'
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js'
import { GFX } from './gfx'
import { PITCH } from '../sim/pitch'

/*
 * The light from the sky and its reflections (scene.environment, image-based lighting): what
 * lights the shadow side of the players, gives the kits, the skin and the turf their soft shading
 * and puts the sky in the windows and on the wet turf.
 *
 * - day: a real outdoor sky, a CC0 HDRI from Poly Haven (public/models/env/light/sky.hdr, made by
 *   tools/blender/env_light.py) with its sun taken out (the sun is the scene's DirectionalLight)
 *   and its ground turned into the blue of the pitch. Until it has loaded, a sky made here stands in.
 * - rain: a bright, even overcast; evening: a dark sky with the floodlights; the hall: a white
 *   membrane with rows of lamps. These are small scenes made here, so nothing more is downloaded.
 *
 * Each environment is made once (prefiltered for every roughness by PMREM) and kept: switching
 * weather or venue only swaps the texture. Costs nothing per frame beyond what the old studio
 * environment cost.
 */

export type EnvKind = 'day' | 'rain' | 'night' | 'hall' | 'glow'

type Renderer = THREE.WebGLRenderer
interface Pmrem {
  fromScene(scene: THREE.Scene, sigma?: number, near?: number, far?: number): THREE.WebGLRenderTarget
  fromEquirectangular(tex: THREE.Texture): THREE.WebGLRenderTarget
  dispose(): void
}

let renderer: Renderer | null = null
let wanted: { scene: THREE.Scene; kind: EnvKind } | null = null
const made = new Map<string, THREE.Texture>()
let hdr: Promise<THREE.Texture | null> | null = null

/** Called by the renderer's owner (post.ts) once it can draw. */
export function initEnvironment(r: Renderer): void {
  renderer = r
  if (wanted) useEnvironment(wanted.scene, wanted.kind)
}

/** Light the scene with this environment (now, or as soon as the renderer is ready). */
export function useEnvironment(scene: THREE.Scene, kind: EnvKind): void {
  wanted = { scene, kind }
  if (!renderer) return
  if (kind !== 'day') {
    scene.environment = make(kind, () => roomScene(kind))
    return
  }
  // The real sky once loaded; the made one until then.
  scene.environment = made.get('hdr') ?? make('day', () => roomScene('day'))
  if (made.has('hdr')) return
  hdr ??= loadSky()
  void hdr.then((tex) => {
    if (tex && wanted?.kind === 'day' && wanted.scene === scene) scene.environment = tex
  })
}

function pmrem(): Pmrem {
  if (GFX.webgpu && GFX.gpu) return new GFX.gpu.PMREMGenerator(renderer as never) as unknown as Pmrem
  return new THREE.PMREMGenerator(renderer as Renderer) as unknown as Pmrem
}

function make(key: string, build: () => THREE.Scene): THREE.Texture {
  let tex = made.get(key)
  if (tex) return tex
  const gen = pmrem()
  const scene = build()
  tex = gen.fromScene(scene, 0.02, 0.1, 1000).texture
  // (WebGPU's generator keeps its own resources for the textures it made: not disposed.)
  if (!GFX.webgpu) gen.dispose()
  scene.traverse((o) => {
    const m = o as THREE.Mesh
    if (m.isMesh) {
      m.geometry.dispose()
      ;(m.material as THREE.Material).dispose()
    }
  })
  made.set(key, tex)
  return tex
}

async function loadSky(): Promise<THREE.Texture | null> {
  try {
    const src = await new HDRLoader().loadAsync(`${import.meta.env.BASE_URL}models/env/light/sky.hdr`)
    src.mapping = THREE.EquirectangularReflectionMapping
    const gen = pmrem()
    const tex = gen.fromEquirectangular(src).texture
    if (!GFX.webgpu) {
      gen.dispose()
      src.dispose()
    }
    made.set('hdr', tex)
    return tex
  } catch (err) {
    console.warn('Sky light could not be loaded, keeping the made one.', err)
    return null
  }
}

/** Linear RGB times a strength. */
type Rgb = [number, number, number]
const rgb = (hex: number, k = 1): Rgb => {
  const c = new THREE.Color(hex)
  return [c.r * k, c.g * k, c.b * k]
}

/**
 * A room for the environment: a ball with a colour gradient from the ground (below) through the
 * horizon to the top, and bright panels for lamps. Radiance in the same units as sky.hdr (a mean
 * sky of about 1).
 */
function gradientBall(ground: Rgb, horizon: Rgb, top: Rgb): THREE.Mesh {
  const geo = new THREE.SphereGeometry(100, 48, 24)
  const pos = geo.attributes.position
  const col = new Float32Array(pos.count * 3)
  for (let i = 0; i < pos.count; i++) {
    const h = pos.getY(i) / 100
    let c: number[]
    if (h < 0) {
      // From the horizon down to the ground within a few degrees, as a real horizon.
      const t = Math.min(1, -h / 0.12)
      c = horizon.map((v, k) => v + (ground[k] - v) * t)
    } else {
      const t = Math.pow(h, 0.6)
      c = horizon.map((v, k) => v + (top[k] - v) * t)
    }
    col.set(c, i * 3)
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }))
}

function lamp(scene: THREE.Scene, color: Rgb, w: number, h: number, d: number, x: number, y: number, z: number, lookAt?: THREE.Vector3): void {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ color: new THREE.Color(...color) }))
  m.position.set(x, y, z)
  if (lookAt) m.lookAt(lookAt)
  scene.add(m)
}

function roomScene(kind: EnvKind): THREE.Scene {
  const scene = new THREE.Scene()
  const turf = rgb(0x1e60d4)
  if (kind === 'day') {
    // A clear sky over the blue pitch: a stand-in for sky.hdr while that loads.
    scene.add(gradientBall(turf.map((v) => v * 0.55) as Rgb, rgb(0xdfe9f2, 1.25), rgb(0x5d8fd8, 0.95)))
  } else if (kind === 'rain') {
    // Overcast: the light comes evenly from a bright grey sky, brightest overhead; the wet turf
    // below is dark.
    scene.add(gradientBall(rgb(0x24375a, 0.35), rgb(0xb9c2cc, 0.8), rgb(0xe8edf2, 1.25)))
    // The trees, stands and buildings round the ground, a dark band low above the horizon: the
    // wet turf mirrors them at a low angle instead of an even bright sky.
    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(90, 90, 12, 48, 1, true),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(...rgb(0x56645a, 0.22)), side: THREE.BackSide }),
    )
    band.position.y = 5
    scene.add(band)
  } else if (kind === 'night') {
    // A dark sky with a little town glow at the horizon, the floodlit turf below, and the
    // floodlights themselves: they put their highlights on the ball, the turf and the kits.
    scene.add(gradientBall(rgb(0x1e60d4, 0.06), rgb(0x2a2a30, 0.03), rgb(0x0a1430, 0.008)))
    const target = new THREE.Vector3(0, 0, 0)
    for (const x of [-40, 0, 40]) lamp(scene, rgb(0xfff6dc, 250), 4, 2, 0.3, x, 22, -(PITCH.halfW + 6.8), target)
    for (const x of [-46, -7, 51]) lamp(scene, rgb(0xfff6dc, 250), 4, 2, 0.3, x, 22, PITCH.halfW + 70, target)
  } else if (kind === 'glow') {
    // The hall in the dark: only the ring of blacklight tubes round the membrane (hall.ts) gives
    // light, a violet that shows as soft streaks in the satin floor and on the kits.
    scene.add(gradientBall(rgb(0x0e0b22, 0.01), rgb(0x1a1240, 0.02), rgb(0x0b0922, 0.01)))
    const a = PITCH.halfL + 12
    const c = PITCH.halfW + 10
    const n = 28
    for (let i = 0; i < n; i++) {
      const t = (i / n) * Math.PI * 2
      const m = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.25, 0.25), new THREE.MeshBasicMaterial({ color: new THREE.Color(...rgb(0xb48cff, 6)) }))
      m.position.set(Math.cos(t) * a * 0.93, 3.2, Math.sin(t) * c * 0.93)
      m.rotation.y = -t + Math.PI / 2
      scene.add(m)
    }
  } else {
    // The air dome: a white membrane lit from inside, rows of lamps under its roof, the light
    // floor round the blue pitch.
    const floor = rgb(0xcfc8b8, 0.35)
    scene.add(gradientBall(floor, rgb(0xe8ecef, 0.75), rgb(0xf4f6f8, 1.0)))
    const pitch = new THREE.Mesh(new THREE.PlaneGeometry(PITCH.length, PITCH.width), new THREE.MeshBasicMaterial({ color: new THREE.Color(...rgb(0x356ea8, 0.3)) }))
    pitch.rotation.x = -Math.PI / 2
    pitch.position.y = -1
    scene.add(pitch)
    for (const z of [-8, 0, 8]) for (let x = -20; x <= 20; x += 8) lamp(scene, rgb(0xfffaf0, 14), 3.2, 0.12, 0.5, x, 11, z)
  }
  return scene
}
