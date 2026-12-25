import * as THREE from 'three'
import { initEnvironment } from './envlight'
import { GpuTimer } from './gputimer'
import { isTouchDevice } from '../input/touch'

/**
 * Rendering: straight to the screen (no post-processing passes, which were too heavy),
 * with an environment map of the sky (envlight.ts) so materials get believable ambient light
 * and reflections at almost no cost.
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
    // Which environment and how strong: chosen by the world for its venue and weather (buildWorld).
    void ready.then(() => initEnvironment(renderer))
  }

  /** How long the graphics card works on each picture (for the automatic quality). */
  readonly gpu: GpuTimer

  render(): void {
    this.gpu.begin()
    this.renderer.render(this.scene, this.camera)
    this.gpu.end()
  }
}
