/* eslint-disable @typescript-eslint/no-explicit-any */
import type * as THREE from 'three'
import { BloomNode } from 'three/examples/jsm/tsl/display/BloomNode.js'
import { dof } from 'three/examples/jsm/tsl/display/DepthOfFieldNode.js'
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js'
import { GFX } from './gfx'
import { LOOK, type PostChain, type PostConfig } from './post'

/*
 * The WebGPU picture chain (see post.ts): one scene pass, then (when on) depth of field and
 * bloom on the linear picture, then tone mapping and the grade together in the final pass, which
 * WebGPU draws anyway. Each combination of passes is built once and kept.
 */
export function makeGpuChain(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): PostChain {
  const gpu = GFX.gpu as any
  const T = GFX.tsl as any
  const r = renderer as any
  const pipeline = new gpu.RenderPipeline(r)
  pipeline.outputColorTransform = false

  const scenePass = T.pass(scene, camera)
  const focus = T.uniform(10)
  const range = T.uniform(LOOK.dof.range)
  const bokeh = T.uniform(LOOK.dof.bokeh)
  let bloomNode: any = null
  // Ambient occlusion: depth and normals from a lighter pass first (no MSAA, half size, no
  // see-through things), the occlusion at half size, and the scene drawn with it in its ambient light.
  let aoScene: any = null
  let aoNode: any = null
  const aoPass = () => {
    if (aoScene) return aoScene
    const pre = T.pass(scene, camera, { samples: 0 })
    pre.transparent = false
    pre.setResolutionScale(0.5)
    pre.setMRT(T.mrt({ output: T.normalView }))
    aoNode = ao(pre.getTextureNode('depth'), pre.getTextureNode(), camera)
    aoNode.resolutionScale = 0.5
    aoNode.samples.value = 12
    aoScene = T.pass(scene, camera)
    const occlusion = aoNode.getTextureNode().sample(T.screenUV).r
    aoScene.contextNode = T.builtinAOContext(T.mix(T.float(1), occlusion, T.float(LOOK.ao.strength)))
    return aoScene
  }

  const g = LOOK.grade
  const grade = T.Fn(([c0]: [any]) => {
    let c = c0.mul(g.gain - g.lift).add(g.lift)
    c = c.sub(g.pivot).mul(g.contrast).add(g.pivot)
    const l = T.dot(c, T.vec3(0.2126, 0.7152, 0.0722))
    const s = T.clamp(T.max(c.r, T.max(c.g, c.b)).sub(T.min(c.r, T.min(c.g, c.b))), 0, 1)
    c = T.mix(T.vec3(l), c, T.float(1).sub(s).mul(g.vibrance).add(g.saturation))
    return T.clamp(c, 0, 1)
  })

  const outputs = new Map<string, any>()
  let shown = ''
  const build = (c: PostConfig): any => {
    const source = c.ao ? aoPass() : scenePass
    let color: any = source.getTextureNode('output')
    if (c.dof) color = dof(color, source.getViewZNode(), focus, range, bokeh)
    if (c.bloom) {
      bloomNode ??= new BloomNode(scenePass.getTextureNode('output'), 1, 0, 1)
      // The glow comes from the plain scene: the same node serves every combination.
      color = color.add(bloomNode)
    }
    let out = T.renderOutput(color, r.toneMapping, r.outputColorSpace)
    if (c.grade) out = T.vec4(grade(out.rgb), out.a)
    return out
  }

  return {
    render(c: PostConfig, distance: number) {
      const key = [c.grade, !!c.bloom, c.dof, c.ao, r.toneMapping, r.outputColorSpace].join()
      if (key !== shown) {
        let out = outputs.get(key)
        if (!out) outputs.set(key, (out = build(c)))
        pipeline.outputNode = out
        pipeline.needsUpdate = true
        shown = key
      }
      if (c.bloom && bloomNode) {
        bloomNode.strength.value = c.bloom.strength
        bloomNode.radius.value = c.bloom.radius
        bloomNode.threshold.value = c.bloom.threshold
      }
      if (c.ao && aoNode) aoNode.radius.value = LOOK.ao.radius
      focus.value = distance
      range.value = LOOK.dof.range
      bokeh.value = LOOK.dof.bokeh
      pipeline.render()
    },
    dispose() {
      pipeline.dispose()
    },
  }
}
