import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

/** 'mooi' = full effects; 'snel' = plain rendering for slower computers. */
export type Quality = 'mooi' | 'snel'

export const QUALITY_LABEL: Record<Quality, { label: string; blurb: string }> = {
  mooi: { label: 'Mooi', blurb: 'Zachte schaduwen, reflecties, gloed' },
  snel: { label: 'Snel', blurb: 'Voor een tragere computer' },
}

/**
 * Rendering pipeline.
 * - Image-based lighting from a soft studio environment, so every material gets
 *   believable ambient light and reflections.
 * - GTAO ambient occlusion: contact shadows where things meet (feet on turf, arms on bodies).
 * - Bloom on very bright things only (floodlights).
 * - 4x MSAA on the off-screen buffer, then tone mapping and sRGB in the output pass.
 */
export class Post {
  private readonly composer: EffectComposer
  private readonly gtao: GTAOPass
  private readonly bloom: UnrealBloomPass
  private quality: Quality = 'mooi'

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
  ) {
    const pmrem = new THREE.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    pmrem.dispose()

    const size = renderer.getDrawingBufferSize(new THREE.Vector2())
    const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 })
    this.composer = new EffectComposer(renderer, target)
    this.composer.addPass(new RenderPass(scene, camera))
    this.gtao = new GTAOPass(scene, camera, size.x, size.y)
    this.gtao.blendIntensity = 0.85
    this.gtao.updateGtaoMaterial({ radius: 0.55, distanceExponent: 1.4, thickness: 1.2, scale: 1, samples: 16 })
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 })
    this.composer.addPass(this.gtao)
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.45, 0.55, 2.4)
    this.composer.addPass(this.bloom)
    this.composer.addPass(new OutputPass())
    this.setQuality('mooi')
  }

  setQuality(q: Quality): void {
    this.quality = q
    // Image-based light is cheap, so it stays on; it is a little stronger with AO darkening corners.
    this.scene.environmentIntensity = q === 'mooi' ? 0.22 : 0.18
  }

  setSize(width: number, height: number): void {
    const ratio = this.renderer.getPixelRatio()
    this.composer.setPixelRatio(ratio)
    this.composer.setSize(width, height)
  }

  render(): void {
    if (this.quality === 'mooi') this.composer.render()
    else this.renderer.render(this.scene, this.camera)
  }
}
