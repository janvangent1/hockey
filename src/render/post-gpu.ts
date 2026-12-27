/* eslint-disable @typescript-eslint/no-explicit-any */
import type * as THREE from 'three'
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js'
import { dof } from 'three/examples/jsm/tsl/display/DepthOfFieldNode.js'
import { GFX } from './gfx'
import { LOOK, type PostChain, type PostConfig } from './post'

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

  const g = LOOK.grade
  const grade = T.Fn(([c0]: [any]) => {
    let c = c0.mul(g.gain - g.lift).add(g.lift)
    c = c.sub(g.pivot).mul(g.contrast).add(g.pivot)
    const l = T.dot(c, T.vec3(0.2126, 0.7152, 0.0722))
    const s = T.clamp(T.max(c.r, T.max(c.g, c.b)).sub(T.min(c.r, T.min(c.g, c.b))), 0, 1)
    c = T.mix(T.vec3(l), c, T.float(1).sub(s).mul(g.vibrance).add(g.saturation))
    return T.clamp(c, 0, 1)
  })

  const drawing = new gpu.Vector2()
  // One pipeline per combination, each with its own final material: switching between them (on
  // at a goal, off after the replay) then needs no new program.
  const pipelines = new Map<string, any>()
  const build = (c: PostConfig): any => {
    let color: any = scenePass.getTextureNode('output')
    if (c.dof) {
      // Only the background goes soft: things in front of the focus count as in focus (a TV
      // camera's foreground is rarely blurred, and the near blur softened the pitch lines).
      const viewZ = T.min(scenePass.getViewZNode(), focus.negate())
      color = dof(color, viewZ, focus, range, bokeh)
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
      const key = [c.grade, !!c.bloom, c.dof, r.toneMapping, r.outputColorSpace].join()
      let pipeline = pipelines.get(key)
      if (!pipeline) {
        pipeline = new gpu.RenderPipeline(r, build(c))
        pipeline.outputColorTransform = false
        pipelines.set(key, pipeline)
      }
      if (c.bloom && bloomNode) {
        bloomNode.strength.value = c.bloom.strength
        bloomNode.radius.value = c.bloom.radius
        bloomNode.threshold.value = c.bloom.threshold
      }
      focus.value = distance
      range.value = LOOK.dof.range
      // The blur is counted in pixels: the same share of the picture on any screen.
      bokeh.value = (LOOK.dof.bokeh * r.getDrawingBufferSize(drawing).y) / 1080
      pipeline.render()
    },
    dispose() {
      for (const p of pipelines.values()) p.dispose()
      pipelines.clear()
    },
  }
}
