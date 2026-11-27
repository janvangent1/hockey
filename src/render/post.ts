import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

/**
 * Rendering: straight to the screen (no post-processing passes, which were too heavy),
 * with a soft studio environment map so materials get believable ambient light and
 * reflections at almost no cost.
 */
export class Post {
  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
  ) {
    const pmrem = new THREE.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environmentIntensity = 0.2
    pmrem.dispose()
  }

  render(): void {
    this.renderer.render(this.scene, this.camera)
  }
}
