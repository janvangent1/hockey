import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { GFX } from './gfx'
import { GpuTimer } from './gputimer'
import { isTouchDevice } from '../input/touch'

/**
 * Rendering: straight to the screen (no post-processing passes, which were too heavy),
 * with a soft studio environment map so materials get believable ambient light and
 * reflections at almost no cost.
 */
export class Post {
  /** `ready`: resolves when the renderer can draw (WebGPU starts up in the background). */
  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
    ready: Promise<unknown> = Promise.resolve(),
  ) {
    // Only computers measure the card: it decides on ultra, which tablets and phones never get.
    this.gpu = new GpuTimer(renderer, !isTouchDevice())
    // (How strong: set by the world, see buildWorld: 0.2, almost none in the dark fluo hall.)
    if (GFX.webgpu && GFX.gpu) {
      const gpu = GFX.gpu
      void ready.then(() => {
        const pmrem = new gpu.PMREMGenerator(renderer as unknown as InstanceType<typeof gpu.WebGPURenderer>)
        scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
      })
      return
    }
    const pmrem = new THREE.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    pmrem.dispose()
  }

  /** How long the graphics card works on each picture (for the automatic quality). */
  readonly gpu: GpuTimer

  render(): void {
    this.gpu.begin()
    this.renderer.render(this.scene, this.camera)
    this.gpu.end()
  }
}
