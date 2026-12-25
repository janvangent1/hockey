import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { GFX } from './gfx'
import { GpuTimer } from './gputimer'
import { glowing } from './glow'
import { BLOOM_LEVEL, DOF_LEVEL, ULTRA_LEVEL } from './quality'
import { MODE } from '../sim/pitch'
import { WEATHER } from '../sim/weather'
import { isTouchDevice } from '../input/touch'

/*
 * The finishing touches on the picture, to look like a TV broadcast of a match. All the numbers
 * are in LOOK below, in one place.
 *
 *  - colour grade: a light "broadcast camera" grade on the finished picture, after tone mapping:
 *    blacks a touch lifted (as on compressed video), whites a touch brighter, a little contrast in
 *    the mid-tones and more colour in the dull colours only (the blue turf stays as it is). It
 *    costs nothing extra: WebGPU already draws through one final pass (tone mapping), and the
 *    grade is folded into it; WebGL grades in each material's last line instead of a pass.
 *  - bloom: bright lights spill a soft glow, per venue: the floodlights at night and the fluo
 *    edition (dark hall, everything glowing). Off by day: the sun needs none. A costly pass, so
 *    it goes first on the quality ladder (BLOOM_LEVEL).
 *  - depth of field: only in replays, the goal celebration and the line-up, where the camera is
 *    close; the background goes soft as with a TV camera's long lens. Off during play (WebGPU).
 *  - ambient occlusion (GTAO): the darkening where things meet (players' feet, the foot of the
 *    stands). Only at ultra, on strong computers (WebGPU).
 *  - anti-aliasing: 4x MSAA as before (the renderer's own), plus alpha to coverage on cut-out
 *    textures (leaves, hair, crowd cards) so their edges are smoothed too (world.ts and others).
 *
 * The soft darkening towards the screen edges (vignette) is plain CSS over the canvas (main.ts).
 *
 * For trying things out: ?grade=0, ?bloom=0|1, ?dof=0|1, ?ao=0|1 force a part off or on.
 */

/** A bloom setting: how strong, how wide (0..1) and from which brightness (linear, before tone mapping). */
export interface BloomLook {
  strength: number
  radius: number
  threshold: number
}

export type Venue = 'day' | 'rain' | 'night' | 'hall' | 'fluo'

export const LOOK = {
  grade: {
    /** Blacks lifted to this (0..1 of the screen): compressed broadcast video never has pure black. */
    lift: 0.012,
    /** Whites times this. */
    gain: 1.03,
    /** Contrast around `pivot` (1 = none). */
    contrast: 1.04,
    pivot: 0.42,
    /** Colour: all colours times `saturation`, dull ones up to `vibrance` more. */
    saturation: 1.0,
    vibrance: 0.1,
  },
  /** Bloom per venue; null: none. */
  bloom: {
    day: null,
    rain: null,
    night: { strength: 0.35, radius: 0.45, threshold: 1.6 },
    hall: null,
    fluo: { strength: 0.85, radius: 0.55, threshold: 0.3 },
  } as Record<Venue, BloomLook | null>,
  /** Depth of field: how far (m) from the focus things stay sharp, and how big the blur gets. */
  dof: { range: 7, bokeh: 1.4 },
  /** Ambient occlusion strength (0..1), ultra only. */
  ao: { strength: 0.7, radius: 0.6 },
}

/** The venue now on screen (decides on bloom). */
export function currentVenue(): Venue {
  if (MODE.indoor) return glowing() ? 'fluo' : 'hall'
  if (WEATHER.night) return 'night'
  return WEATHER.rain ? 'rain' : 'day'
}

/** What the post-processing does in a picture. */
export interface PostConfig {
  grade: boolean
  bloom: BloomLook | null
  dof: boolean
  ao: boolean
}

/** Which passes a quality level, venue and camera allow (before the address's overrides). */
export function postConfig(level: number, venue: Venue, closeCamera: boolean, webgpu: boolean): PostConfig {
  return {
    grade: true,
    bloom: level <= BLOOM_LEVEL ? LOOK.bloom[venue] : null,
    dof: webgpu && closeCamera && level <= DOF_LEVEL,
    ao: webgpu && level <= ULTRA_LEVEL,
  }
}

/** ?grade=0 / ?bloom=1 ...: null when the address doesn't say. */
function forced(name: string): boolean | null {
  const v = new URLSearchParams(location.search).get(name)
  return v === null ? null : v !== '0'
}
const FORCE = { grade: forced('grade'), bloom: forced('bloom'), dof: forced('dof'), ao: forced('ao') }

/** The grade in GLSL, the same as `gradeNode` in post-gpu.ts. Display values (0..1) in and out. */
export function gradeGlsl(): string {
  const g = LOOK.grade
  const f = (n: number) => n.toFixed(5)
  return /* glsl */ `
vec3 broadcastGrade( vec3 c ) {
  c = c * ${f(g.gain - g.lift)} + ${f(g.lift)};
  c = ( c - ${f(g.pivot)} ) * ${f(g.contrast)} + ${f(g.pivot)};
  float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
  float s = max( c.r, max( c.g, c.b ) ) - min( c.r, min( c.g, c.b ) );
  c = mix( vec3( l ), c, ${f(g.saturation)} + ${f(g.vibrance)} * ( 1.0 - clamp( s, 0.0, 1.0 ) ) );
  return clamp( c, 0.0, 1.0 );
}
`
}

/**
 * WebGL: every material grades its own pixels as its last step, when it draws to the screen with
 * tone mapping (pictures drawn into a texture first, as for bloom, are graded in the final pass).
 */
function gradeWebglMaterials(): void {
  const chunk = THREE.ShaderChunk as unknown as Record<string, string>
  if (chunk.colorspace_fragment.includes('broadcastGrade')) return
  chunk.colorspace_pars_fragment += `\n#ifdef TONE_MAPPING\n${gradeGlsl()}\n#endif\n`
  chunk.colorspace_fragment += `\n#ifdef TONE_MAPPING\ngl_FragColor.rgb = broadcastGrade( gl_FragColor.rgb );\n#endif\n`
}

/** One way of drawing the picture with effects (post-gpu.ts, post-gl.ts). */
export interface PostChain {
  /** Draw a picture with this configuration; `focus` is the distance to keep sharp (m). */
  render(config: PostConfig, focus: number): void
  dispose(): void
}

/**
 * Draws each picture: straight to the screen when no pass is needed, otherwise through a chain
 * of passes. Also gives the scene its soft studio environment map (believable ambient light and
 * reflections at almost no cost).
 */
export class Post {
  /** The quality level (render/quality.ts): the costly passes switch off first. */
  level = 0
  /** Distance to keep sharp in a close camera (replay, celebration), or null during play. */
  focus: number | null = null
  private chain: PostChain | null = null
  private chainLoading = false
  private readonly grade: boolean
  /** The configuration of the last picture (shown under F, and for the checks). */
  config: PostConfig = { grade: true, bloom: null, dof: false, ao: false }

  /** `ready`: resolves when the renderer can draw (WebGPU starts up in the background). */
  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
    ready: Promise<unknown> = Promise.resolve(),
  ) {
    // Only computers measure the card: it decides on ultra, which tablets and phones never get.
    this.gpu = new GpuTimer(renderer, !isTouchDevice())
    this.grade = FORCE.grade ?? true
    // (How strong: set by the world, see buildWorld: 0.2, almost none in the dark fluo hall.)
    if (GFX.webgpu && GFX.gpu) {
      const gpu = GFX.gpu
      void ready.then(() => {
        const pmrem = new gpu.PMREMGenerator(renderer as unknown as InstanceType<typeof gpu.WebGPURenderer>)
        scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
      })
      return
    }
    if (this.grade) gradeWebglMaterials()
    const pmrem = new THREE.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    pmrem.dispose()
  }

  /** How long the graphics card works on each picture (for the automatic quality). */
  readonly gpu: GpuTimer

  /** One line for the F overlay: which passes are on. */
  get summary(): string {
    const c = this.config
    const on = [c.grade && 'grade', c.bloom && 'bloom', c.dof && 'dof', c.ao && 'ao'].filter(Boolean)
    return on.length ? on.join('+') : 'geen'
  }

  render(): void {
    const webgpu = GFX.webgpu
    const c = postConfig(this.level, currentVenue(), this.focus !== null, webgpu)
    c.grade = this.grade
    if (FORCE.bloom !== null) c.bloom = FORCE.bloom ? (LOOK.bloom[currentVenue()] ?? LOOK.bloom.night) : null
    if (FORCE.dof !== null) c.dof = webgpu && FORCE.dof
    if (FORCE.ao !== null) c.ao = webgpu && FORCE.ao
    this.config = c
    // WebGL draws straight to the screen unless a pass is needed (the grade is in the materials);
    // WebGPU always has its final pass, the chain only replaces it.
    const needsChain = webgpu ? c.grade || !!c.bloom || c.dof || c.ao : !!c.bloom
    this.gpu.begin()
    if (needsChain && this.chain) this.chain.render(c, this.focus ?? 10)
    else {
      if (needsChain) this.loadChain()
      this.renderer.render(this.scene, this.camera)
    }
    this.gpu.end()
  }

  /** The passes are a separate download, fetched the first time one is needed. */
  private loadChain(): void {
    if (this.chainLoading) return
    this.chainLoading = true
    const made: Promise<PostChain> = GFX.webgpu
      ? import('./post-gpu').then((m) => m.makeGpuChain(this.renderer, this.scene, this.camera))
      : import('./post-gl').then((m) => m.makeGlChain(this.renderer, this.scene, this.camera, this.grade))
    made.then(
      (chain) => {
        this.chain = chain
      },
      (err) => console.error('Post-processing could not be loaded, drawing without it.', err),
    )
  }
}
