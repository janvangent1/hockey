import { TV_LOOK } from './look'
import * as THREE from 'three'
import { initEnvironment } from './envlight'
import { GFX } from './gfx'
import { GpuTimer } from './gputimer'
import { glowing } from './glow'
import { BLOOM_LEVEL, DOF_LEVEL } from './quality'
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
 *    costs nothing measurable: WebGPU already draws through one final pass (tone mapping), and
 *    the grade is folded into it; WebGL grades in each material's last line instead of a pass.
 *  - bloom (WebGPU): bright lights spill a soft glow, per venue: the floodlights at night and the
 *    fluo edition (dark hall, everything glowing). Off by day: the sun needs none. It goes first
 *    on the quality ladder (BLOOM_LEVEL).
 *  - depth of field (WebGPU): only in replays, the goal celebration and the line-up, where the
 *    camera is close; the background goes soft as with a TV camera's long lens. Never during
 *    play, and off from DOF_LEVEL.
 *  - anti-aliasing: the scene pass draws with the renderer's own MSAA (4x), as without passes.
 *
 * Tried and left out, too costly for what they gave:
 *  - ambient occlusion (GTAO): it needs the scene drawn a second time (depth and normals), which
 *    cost about a third of the frame rate, and in an open stadium with real shadows it was hardly
 *    visible (a little darkening at the players' feet).
 *  - bloom on WebGL: it needs the whole picture drawn into a texture first (three's
 *    EffectComposer), which tone maps everything at the end, also the sky and the lamps that are
 *    drawn without tone mapping on purpose: the evening sky came out washed grey. WebGL is the
 *    fallback for tablets and older browsers, where the cost matters most anyway.
 *
 * The soft darkening towards the screen edges (vignette) is plain CSS over the canvas (main.ts).
 *
 * For trying things out: ?grade=0, ?bloom=0|1, ?dof=0|1 force a part off or on (depth of field
 * still only in the close cameras).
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
    /** Red, green and blue times this, last (daylight on camera is a little warm). */
    tint: [1, 1, 1] as [number, number, number],
  },
  /** What the look of real footage changes in the grade, outdoors (look.ts). */
  outdoor: (TV_LOOK ? { lift: 0.025, saturation: 0.8, vibrance: 0.06, tint: [1.07, 1.05, 0.97] } : {}) as Partial<Grade>,
  /** Bloom per venue; null: none. */
  bloom: {
    day: null,
    rain: null,
    night: { strength: 0.35, radius: 0.45, threshold: 1.6 },
    hall: null,
    fluo: { strength: 0.85, radius: 0.55, threshold: 0.3 },
  } as Record<Venue, BloomLook | null>,
  /**
   * Depth of field, behind the focus only: how far (m) behind it things go fully soft, and how
   * big the blur gets (in pixels of a 1080-line picture). Mild: a TV camera stands far off with a
   * long lens, so the boards behind the play stay legible and the stands and far side go soft.
   */
  dof: { range: 30, bokeh: 1.0 },
}

/** Bloom for compiling ahead in daylight: only the lamps are this bright, so nothing shows. */
const WARM_BLOOM: BloomLook = { strength: 0.35, radius: 0.45, threshold: 1.6 }

/** The parts of the grade that differ between outdoors and the hall. */
export type Grade = { lift: number; saturation: number; vibrance: number; tint: [number, number, number] }

/** The grade for outdoors or for the hall. */
export function gradeFor(indoor: boolean): typeof LOOK.grade {
  return indoor ? LOOK.grade : { ...LOOK.grade, ...LOOK.outdoor }
}

/**
 * WebGL grades in every material, whose programs outlive a change of venue: they tell the hall by
 * its exposure, the one number all of them get, a hair (invisibly) above the outdoor one.
 */
const HALL_EXPOSURE = 1.0005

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
  /** The scene's resolution as a share of the screen's; under 1 it is enlarged and sharpened (WebGPU). */
  scale: number
}

/** Which passes a quality level, venue and camera allow (before the address's overrides). */
export function postConfig(level: number, venue: Venue, closeCamera: boolean, webgpu: boolean): PostConfig {
  return {
    grade: true,
    bloom: webgpu && level <= BLOOM_LEVEL ? LOOK.bloom[venue] : null,
    dof: webgpu && closeCamera && level <= DOF_LEVEL,
    scale: 1,
  }
}

/** ?grade=0 / ?bloom=1 ...: null when the address doesn't say. */
function forced(name: string): boolean | null {
  const v = new URLSearchParams(location.search).get(name)
  return v === null ? null : v !== '0'
}
const FORCE = { grade: forced('grade'), bloom: forced('bloom'), dof: forced('dof') }

/** The grade in GLSL, the same as `grade` in post-gpu.ts. Display values (0..1) in and out. */
export function gradeGlsl(exposure: number): string {
  const f = (n: number) => n.toFixed(5)
  const g = LOOK.grade
  const [hall, out] = [gradeFor(true), gradeFor(false)]
  const pick = (get: (g: typeof LOOK.grade) => string) => `( hall ? ${get(hall)} : ${get(out)} )`
  return /* glsl */ `
vec3 broadcastGrade( vec3 c ) {
  bool hall = toneMappingExposure > ${(exposure * (1 + (HALL_EXPOSURE - 1) / 2)).toFixed(6)};
  float lift = ${pick((g) => f(g.lift))};
  c = c * ( ${f(g.gain)} - lift ) + lift;
  c = ( c - ${f(g.pivot)} ) * ${f(g.contrast)} + ${f(g.pivot)};
  float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
  float s = max( c.r, max( c.g, c.b ) ) - min( c.r, min( c.g, c.b ) );
  c = mix( vec3( l ), c, ${pick((g) => f(g.saturation))} + ${pick((g) => f(g.vibrance))} * ( 1.0 - clamp( s, 0.0, 1.0 ) ) );
  return clamp( c * ${pick((g) => `vec3( ${g.tint.map(f).join(', ')} )`)}, 0.0, 1.0 );
}
`
}

/** WebGL: every material grades its own pixels as its last step, when it draws to the screen with tone mapping. */
function gradeWebglMaterials(exposure: number): void {
  const chunk = THREE.ShaderChunk as unknown as Record<string, string>
  if (chunk.colorspace_fragment.includes('broadcastGrade')) return
  chunk.colorspace_pars_fragment += `\n#ifdef TONE_MAPPING\n${gradeGlsl(exposure)}\n#endif\n`
  chunk.colorspace_fragment += `\n#ifdef TONE_MAPPING\ngl_FragColor.rgb = broadcastGrade( gl_FragColor.rgb );\n#endif\n`
}

/** The WebGPU way of drawing the picture with effects (post-gpu.ts). */
export interface PostChain {
  /** Draw a picture with this configuration; `focus` is the distance to keep sharp (m). */
  render(config: PostConfig, focus: number): void
  dispose(): void
}

/**
 * WebGPU three.js draws a picture with tone mapping into an output target of its own (canvas-sized,
 * half-float colour and depth, with the MSAA samples: 245 MB at 3440x1440) and then onto the
 * screen. The chain draws the scene into its own pass and tone-maps in its final pass, so that
 * target is only made by the first pictures before the chain has loaded, and by preparing programs
 * (renderer.compileAsync), and was then kept for good: freed here (whenever it turns up while the
 * chain draws and nothing is being prepared; a cheap check of a map). Preparing into the chain's
 * own scene target instead drew into a texture the same pass read (a WebGPU validation error).
 */
function freeOutputTarget(renderer: THREE.WebGLRenderer): void {
  const r = renderer as unknown as { _frameBufferTargets?: Map<unknown, THREE.RenderTarget>; _quadCache?: Map<unknown, { quad: { material: THREE.Material } }> }
  const targets = r._frameBufferTargets
  if (!targets || targets.size === 0) return
  for (const [key, target] of targets) {
    target.dispose()
    targets.delete(key)
    const quad = r._quadCache?.get(target)
    if (quad) {
      quad.quad.material.dispose()
      r._quadCache?.delete(target)
    }
  }
}

/**
 * Draws each picture: straight to the screen when no pass is needed, otherwise through a chain
 * of passes. The scene's environment map (envlight.ts, chosen by the world for its venue and
 * weather) gives materials believable ambient light and reflections at almost no cost.
 */
export class Post {
  /** The quality level (render/quality.ts): the costly passes switch off first. */
  level = 0
  /** Draw the scene at this share of the screen's resolution (WebGPU; see `PostConfig.scale`). */
  scale = 1
  /** Distance to keep sharp in a close camera (replay, celebration), or null during play. */
  focus: number | null = null
  /**
   * A menu is open: a good moment to compile the passes not used yet. Switching on depth of field
   * for the first time took a quarter of a second, which froze the picture right at the goal.
   */
  idle = false
  /** Combinations of passes still to compile (bloom, depth of field), one per menu frame. */
  private toWarm: Array<[bloom: boolean, dof: boolean]> = [
    [true, false],
    [false, true],
    [true, true],
  ]
  private chain: PostChain | null = null
  private chainLoading = false
  private readonly grade: boolean
  /** The exposure as set by the game (see HALL_EXPOSURE). */
  private readonly exposure: number
  /** The configuration of the last picture (shown under F, and for the checks). */
  config: PostConfig = { grade: true, bloom: null, dof: false, scale: 1 }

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
    this.exposure = renderer.toneMappingExposure
    if (!GFX.webgpu && this.grade) gradeWebglMaterials(this.exposure)
    // Which environment and how strong: chosen by the world for its venue and weather (buildWorld).
    void ready.then(() => {
      initEnvironment(renderer)
      // The chain at once (WebGPU always draws through it, see render): the first pictures then
      // go the same way as all later ones, and no program is made twice.
      if (GFX.webgpu) this.loadChain()
    })
  }

  /** How long the graphics card works on each picture (for the automatic quality). */
  readonly gpu: GpuTimer

  /** One line for the F overlay: which passes are on. */
  get summary(): string {
    const c = this.config
    const on = [c.grade && 'grade', c.bloom && 'bloom', c.dof && 'dof', c.scale < 1 && `${Math.round(c.scale * 100)}% resolutie`].filter(Boolean)
    return on.length ? on.join('+') : 'geen'
  }

  render(): void {
    const webgpu = GFX.webgpu
    const c = postConfig(this.level, currentVenue(), this.focus !== null, webgpu)
    c.grade = this.grade
    if (webgpu) c.scale = this.scale
    else this.renderer.toneMappingExposure = this.exposure * (MODE.indoor ? HALL_EXPOSURE : 1)
    if (FORCE.bloom !== null) c.bloom = webgpu && FORCE.bloom ? (LOOK.bloom[currentVenue()] ?? LOOK.bloom.night) : null
    if (FORCE.dof !== null) c.dof = webgpu && this.focus !== null && FORCE.dof
    this.config = c
    // WebGL always draws straight to the screen (the grade is in the materials). WebGPU always
    // has its final pass (tone mapping); the chain only replaces it.
    const needsChain = webgpu && (c.grade || !!c.bloom || c.dof || c.scale < 1)
    this.gpu.begin()
    const warm = this.chain && this.idle && c.grade && this.level <= Math.min(BLOOM_LEVEL, DOF_LEVEL) ? this.toWarm.pop() : undefined
    // One frame behind the menu with the extra passes: their programs are ready when needed.
    if (warm) this.chain!.render({ ...c, bloom: warm[0] ? (c.bloom ?? WARM_BLOOM) : null, dof: warm[1] }, this.focus ?? 10)
    else if (needsChain && this.chain) this.chain.render(c, this.focus ?? 10)
    else {
      if (needsChain) this.loadChain()
      this.renderer.render(this.scene, this.camera)
    }
    this.gpu.end()
    if (this.chain && needsChain && this.canFreeOutput()) freeOutputTarget(this.renderer)
  }

  /** May the renderer's output target go now (not while programs are prepared into it, main.ts)? */
  canFreeOutput: () => boolean = () => true

  /** The passes are a separate download, fetched the first time one is needed. */
  private loadChain(): void {
    if (this.chainLoading) return
    this.chainLoading = true
    import('./post-gpu')
      .then((m) => {
        this.chain = m.makeGpuChain(this.renderer, this.scene, this.camera)
      })
      .catch((err) => console.error('Post-processing could not be loaded, drawing without it.', err))
  }
}
