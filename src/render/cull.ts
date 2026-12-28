import * as THREE from 'three'

/**
 * Frustum culling for posed figures (players, umpires). A skinned mesh is drawn where its bones put
 * it, not where its geometry sits at rest, so the bodies used to have culling switched off: every
 * player was drawn in every pass, also off screen and outside the shadow's view. Instead each
 * skinned piece gets one generous sphere round the figure's root, which holds any pose the game
 * gives it (a keeper's dive keeps the hips within 0.7 m of the root, the body within 2 m of them).
 */

/** Centre of the sphere above the root (m) and its radius (m). */
export const FIGURE_CENTER_Y = 1
export const FIGURE_RADIUS = 2.2
const CENTER_Y = FIGURE_CENTER_Y
const RADIUS = FIGURE_RADIUS

const _rel = new THREE.Matrix4()
const _inv = new THREE.Matrix4()

/**
 * Give every skinned mesh under `root` (a figure's model, posed through `root`'s frame) a bounding
 * sphere that holds the whole figure, and switch frustum culling on for them.
 */
export function cullAsFigure(root: THREE.Object3D): void {
  root.updateMatrixWorld(true)
  _inv.copy(root.matrixWorld).invert()
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh) return
    // The sphere in the mesh's own frame: three moves it with the mesh's world matrix.
    _rel.multiplyMatrices(_inv, mesh.matrixWorld).invert()
    const scale = _rel.getMaxScaleOnAxis()
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, CENTER_Y, 0).applyMatrix4(_rel), RADIUS * scale)
    mesh.frustumCulled = true
  })
}

/**
 * While `root` is hidden, three.js leaves its matrices alone. It recomputes the world matrix of
 * every object in the scene each frame, hidden or not: for a figure that is about 65 bones. A
 * figure off camera (Actors.pose) is hidden and not posed, so that work is wasted; its matrices
 * are brought up to date again in the frame it is shown.
 */
export function skipMatricesWhileHidden(root: THREE.Object3D): void {
  const update = root.updateMatrixWorld
  root.updateMatrixWorld = function (this: THREE.Object3D, force?: boolean) {
    if (this.visible) update.call(this, force)
  }
}
