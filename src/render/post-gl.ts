import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { gradeGlsl, type PostChain, type PostConfig } from './post'

/*
 * The WebGL picture chain (see post.ts), only used for bloom: WebGL otherwise draws straight to
 * the screen with the grade in the materials. The scene goes into a multisampled picture (so the
 * edges stay smooth), the bloom is added, and the last pass does tone mapping, the colour space
 * and the grade in one go.
 */
export function makeGlChain(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, grade: boolean): PostChain {
  const size = renderer.getDrawingBufferSize(new THREE.Vector2())
  const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 })
  const composer = new EffectComposer(renderer, target)
  composer.addPass(new RenderPass(scene, camera))
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 1, 0, 1)
  composer.addPass(bloom)
  const output = new OutputPass()
  if (grade) {
    const m = output.material
    m.fragmentShader = m.fragmentShader
      .replace('void main() {', `${gradeGlsl()}\nvoid main() {`)
      .replace(/}\s*$/, '\tgl_FragColor.rgb = broadcastGrade( gl_FragColor.rgb );\n}')
  }
  composer.addPass(output)
  const seen = new THREE.Vector2()
  return {
    render(c: PostConfig) {
      renderer.getDrawingBufferSize(size)
      if (!size.equals(seen)) {
        seen.copy(size)
        // The composer works in drawing-buffer pixels: pixel ratio 1 against the real size.
        composer.setPixelRatio(1)
        composer.setSize(size.x, size.y)
      }
      if (c.bloom) {
        bloom.strength = c.bloom.strength
        bloom.radius = c.bloom.radius
        bloom.threshold = c.bloom.threshold
      }
      composer.render()
    },
    dispose() {
      composer.dispose()
      target.dispose()
    },
  }
}
