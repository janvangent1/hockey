/* eslint-disable @typescript-eslint/no-explicit-any */
import type * as THREE from 'three'
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js'
import { GFX } from './gfx'
import { MODE } from '../sim/pitch'
import { gradeFor, LOOK, type PostChain, type PostConfig } from './post'

/*
 * The WebGPU picture chain (see post.ts): one scene pass (with the renderer's MSAA), then (when
 * on) depth of field and bloom on the linear picture, then tone mapping and the grade together in
 * the final pass, which WebGPU draws anyway. Each combination of passes is built once and kept.
 */
export function makeGpuChain(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): PostChain {
  const gpu = GFX.gpu as any
  const T = GFX.tsl as any
  const r = renderer as any
  const scenePass = T.pass(scene, camera)
  // Labelled linear sRGB, as the renderer's own output target is (both hold the linear picture,
  // so nothing is drawn differently): three keys its programs on the target's colour space too,
  // so with "no colour space" here every program the background preparation (compileAsync, which
  // draws into the renderer's target) had made was not used, and the whole stadium was made again
  // at once on the first picture through this pass (some 60 programs, 3-4 s of standstill).
  scenePass.renderTarget.texture.colorSpace = gpu.LinearSRGBColorSpace
  const focus = T.uniform(10)
  const range = T.uniform(LOOK.dof.range)
  const bokeh = T.uniform(LOOK.dof.bokeh)
  let bloomNode: any = null
  /** The picture's size in pixels, for the blur's steps (see `makeFarBlur`). */
  const blurSize = T.uniform(new gpu.Vector2(1, 1))
  let farBlur: ((color: any) => any) | null = null

  const g = LOOK.grade
  // Outdoors and the hall differ: set for each picture, so one program serves both.
  const lift = T.uniform(g.lift)
  const saturation = T.uniform(g.saturation)
  const vibrance = T.uniform(g.vibrance)
  const tint = T.uniform(new gpu.Vector3(...g.tint))
  const grade = T.Fn(([c0]: [any]) => {
    let c = c0.mul(T.float(g.gain).sub(lift)).add(lift)
    c = c.sub(g.pivot).mul(g.contrast).add(g.pivot)
    const l = T.dot(c, T.vec3(0.2126, 0.7152, 0.0722))
    const s = T.clamp(T.max(c.r, T.max(c.g, c.b)).sub(T.min(c.r, T.min(c.g, c.b))), 0, 1)
    c = T.mix(T.vec3(l), c, T.float(1).sub(s).mul(vibrance).add(saturation))
    return T.clamp(c.mul(tint), 0, 1)
  })

  const drawing = new gpu.Vector2()
  // One pipeline per combination, each with its own final material: switching between them (on
  // at a goal, off after the replay) then needs no new program.
  const pipelines = new Map<string, any>()
  const build = (c: PostConfig): any => {
    let color: any = scenePass.getTextureNode('output')
    if (c.scale < 1) color = sharpUpscale(T, color)
    if (c.dof) {
      // Only the background goes soft: things in front of the focus count as in focus (a TV
      // camera's foreground is rarely blurred, and the near blur softened the pitch lines).
      farBlur ??= makeFarBlur(scenePass, focus, range, bokeh, blurSize)
      color = farBlur(color)
    }
    if (c.bloom) {
      // The glow comes from the plain scene: the same node serves every combination.
      bloomNode ??= bloom(scenePass.getTextureNode('output'), 1, 0, 1)
      color = color.add(bloomNode)
    }
    let out = T.renderOutput(color, r.toneMapping, r.outputColorSpace)
    if (c.grade) out = T.vec4(grade(out.rgb), out.a)
    return out
  }

  return {
    render(c: PostConfig, distance: number) {
      const key = [c.grade, !!c.bloom, c.dof, c.scale < 1, r.toneMapping, r.outputColorSpace].join()
      let pipeline = pipelines.get(key)
      if (!pipeline) {
        pipeline = new gpu.RenderPipeline(r, build(c))
        pipeline.outputColorTransform = false
        pipelines.set(key, pipeline)
      }
      // The scene at part of the screen's resolution; the final pass draws every pixel of it.
      if (scenePass.getResolutionScale() !== c.scale) scenePass.setResolutionScale(c.scale)
      if (c.bloom && bloomNode) {
        bloomNode.strength.value = c.bloom.strength
        bloomNode.radius.value = c.bloom.radius
        bloomNode.threshold.value = c.bloom.threshold
      }
      const now = gradeFor(MODE.indoor)
      lift.value = now.lift
      saturation.value = now.saturation
      vibrance.value = now.vibrance
      tint.value.set(...now.tint)
      focus.value = distance
      range.value = LOOK.dof.range
      // The blur is counted in pixels: the same share of the picture on any screen.
      bokeh.value = (LOOK.dof.bokeh * r.getDrawingBufferSize(drawing).y) / 1080
      blurSize.value.set(1 / drawing.x, 1 / drawing.y)
      blurScale = Math.min(0.5, BLUR_ROWS / Math.max(1, drawing.y))
      pipeline.render()
    },
    dispose() {
      for (const p of pipelines.values()) p.dispose()
      pipelines.clear()
    },
  }
}


/**
 * How much the outer reads of the enlarging count (1 = plain Catmull-Rom). A little more brings
 * back the crispness that drawing at 80% takes away: lines, numbers and faces.
 */
const SHARPEN = 1.6

/**
 * Enlarge a picture drawn at a lower resolution with a Catmull-Rom filter in five reads (its
 * corners left out), sharpened, and kept near the range of the reads so that no halos appear. The
 * browser's own stretching of a smaller canvas, used before, blurs. About 1.5 ms on a built-in Intel
 * chip at 1920x1080 (AMD's FSR 1 took 8), against 4 to 5 ms gained by drawing at 80%.
 */
function sharpUpscale(T: any, tex: any): any {
  return T.Fn(() => {
    const size = T.vec2(T.textureSize(tex, 0))
    const at = T.uv().mul(size)
    const c = at.sub(0.5).floor().add(0.5).toVar()
    const f = at.sub(c).toVar()
    const w0 = f.mul(f.mul(f.mul(-0.5).add(1)).sub(0.5)).toVar()
    const w1 = f.mul(f).mul(f.mul(1.5).sub(2.5)).add(1)
    const w2 = f.mul(f.mul(f.mul(-1.5).add(2)).add(0.5))
    const w3 = f.mul(f).mul(f.mul(0.5).sub(0.5)).toVar()
    // The two middle texels of each row in one read, between them.
    const mid = w1.add(w2).toVar()
    const pm = c.add(w2.div(mid)).div(size).toVar()
    const p0 = c.sub(1).div(size).toVar()
    const p3 = c.add(2).div(size).toVar()
    // Very bright spots (the sun in a helmet, lamps) would throw rings: capped.
    const read = (x: any, y: any) => T.min(tex.sample(T.vec2(x, y)).level(0).rgb, T.vec3(4))
    const m = read(pm.x, pm.y).toVar()
    const l = read(p0.x, pm.y).toVar()
    const r = read(p3.x, pm.y).toVar()
    const u = read(pm.x, p0.y).toVar()
    const d = read(pm.x, p3.y).toVar()
    const wm = mid.x.mul(mid.y)
    const wl = w0.x.mul(mid.y).mul(SHARPEN)
    const wr = w3.x.mul(mid.y).mul(SHARPEN)
    const wu = mid.x.mul(w0.y).mul(SHARPEN)
    const wd = mid.x.mul(w3.y).mul(SHARPEN)
    const sum = m.mul(wm).add(l.mul(wl)).add(r.mul(wr)).add(u.mul(wu)).add(d.mul(wd))
    const v = sum.div(wm.add(wl).add(wr).add(wu).add(wd))
    const lo = T.min(m, T.min(T.min(l, r), T.min(u, d)))
    const hi = T.max(m, T.max(T.max(l, r), T.max(u, d)))
    return T.vec4(T.clamp(v, lo.mul(0.9), hi.mul(1.1)), 1)
  })()
}

/**
 * The depth of field blurs at half the picture's resolution on a 1080p screen (540 rows) and at
 * no more rows than that on larger ones: a soft background needs no more, and the softness is
 * then the same share of the picture on any screen.
 */
const BLUR_ROWS = 540
let blurScale = 0.5

/**
 * Depth of field for the background only (a TV camera's foreground is rarely blurred, and the near
 * blur softened the pitch lines): the far half of three.js's DepthOfFieldNode, with the same
 * disc-shaped blur of 64 samples and the 16-sample widening, both at the reduced resolution, and
 * the blend into the sharp picture done in the final pass. three.js's own one also ran a near
 * field nobody saw, and four passes over the whole picture (its blur map, a blur of that map, the
 * blend): about 6 ms of the card per picture in a replay at ultra on a 3440x1440 screen (6.9
 * million pixels drawn).
 */
function makeFarBlur(scenePass: any, focus: any, range: any, bokeh: any, invSize: any): (color: any) => any {
  const T = GFX.tsl as any
  // Vogel's method, as three.js's: 80 points evenly spread over a disc, every fifth one for the widening.
  const GOLDEN_ANGLE = 2.39996323
  const SAMPLES = 80
  const points64: unknown[] = []
  const points16: unknown[] = []
  const Vector2 = (GFX.gpu as any).Vector2
  for (let i = 0; i < SAMPLES; i++) {
    const theta = i * GOLDEN_ANGLE
    const rr = Math.sqrt(i) / Math.sqrt(SAMPLES)
    ;(i % 5 === 0 ? points16 : points64).push(new Vector2(rr * Math.cos(theta), rr * Math.sin(theta)))
  }
  const kernel64 = T.uniformArray(points64)
  const kernel16 = T.uniformArray(points16)
  const beauty = scenePass.getTextureNode('output')
  // How out of focus the background is here: 0 at the focus and in front of it, 1 from `range` behind.
  const farCoC = T.Fn(() => smooth(T, scenePass.getViewZNode().negate().sub(focus), range))
  const disc = T.Fn(() => {
    const at = T.uv()
    const coc = farCoC()
    const step = invSize.mul(bokeh).mul(coc)
    const acc = T.vec3(0).toVar()
    T.Loop(64, ({ i }: { i: any }) => {
      acc.addAssign(beauty.sample(at.add(step.mul(kernel64.element(i)))).rgb)
    })
    return T.vec4(acc.div(64), coc)
  })
  const blurred = T.rtt(disc(), null, null, { resolutionScale: blurScale })
  const widen = T.Fn(() => {
    const at = T.uv()
    const col = blurred.sample(at).toVar()
    const most = col.rgb.toVar()
    const step = invSize.mul(bokeh).mul(col.a)
    T.Loop(16, ({ i }: { i: any }) => {
      most.assign(T.max(blurred.sample(at.add(step.mul(kernel16.element(i)))).rgb, most))
    })
    return T.vec4(most, col.a)
  })
  const far = T.rtt(widen(), null, null, { resolutionScale: blurScale })
  // Each frame: the resolution follows the screen (only changes with it).
  const follow = (n: any) => {
    const update = n.updateBefore.bind(n)
    n.updateBefore = (frame: unknown) => {
      if (n.getResolutionScale() !== blurScale) n.setResolutionScale(blurScale)
      return update(frame)
    }
  }
  follow(blurred)
  follow(far)
  return (color: any) => {
    const f = far.sample(T.uv())
    return T.vec4(T.mix(color.rgb, f.rgb, T.min(f.a, 0.5).mul(2)), color.a)
  }
}

/** smoothstep(0, range, max(d, 0)), as three.js's blur map (behind the focus only). */
function smooth(T: any, d: any, range: any): any {
  return T.smoothstep(0, range, T.max(d, 0))
}
