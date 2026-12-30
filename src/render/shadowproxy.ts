import * as THREE from 'three'
import { PIECES_KEY } from './piecemerge'

/** userData flag of the pieces that cast their own shadow close up (instead of the stand-in). */
export const OWN_SHADOW = 'ownShadow'

/*
 * Shadow stand-ins for the full-detail players. A realistic player casts its shadow with five to
 * seven skinned pieces (body, shirt, shorts, socks, hair, glove; a keeper's pads and helmet), and
 * the shadow pass draws each of them again: with 24 players that was about 150 extra draws a frame,
 * a quarter of the frame's work on the processor. Away from the camera the shadow is cast instead
 * by one mesh: the same pieces of the low-poly model (realbody.ts loadRealLod, made from the same
 * build: same skeleton, bind pose and mesh names) merged into one geometry and bound to the
 * player's own skeleton, so it follows every pose for free. It is on a layer of its own that only
 * the sun's shadow camera draws (world.ts), never the picture itself. Up close the real pieces cast
 * their own shadow, so close-ups keep their exact shadows; from further away the difference
 * between the two silhouettes is far below one shadow-map texel.
 */

/** The layer only the sun's shadow camera draws (besides the default layer 0). */
export const SHADOW_LAYER = 1

/** Players nearer the camera than this (m) cast their shadow with their own pieces. */
const NEAR = 20
/** ...and switch back to the stand-in beyond this (a gap, so they don't switch back and forth). */
const FAR = 22

/** Never drawn in colour (only the shadow pass sees the layer, with its own depth material). */
const material = new THREE.MeshBasicMaterial()
/** The merged geometry per low-poly model and set of pieces (shared by every player with them). */
const geometries = new Map<string, THREE.BufferGeometry | null>()

export class ShadowProxy {
  private on = false

  private constructor(
    private readonly mesh: THREE.SkinnedMesh,
    private readonly pieces: THREE.Mesh[],
  ) {}

  /**
   * The stand-in for a dressed full-detail body (`body`: its root object), from the low-poly model
   * `lod` (the template's scene, for the same kind and the keeper or not). Null when the pieces
   * can't be matched (then the body keeps casting its own shadow).
   */
  static make(body: THREE.Object3D, lod: THREE.Object3D): ShadowProxy | null {
    const pieces: THREE.SkinnedMesh[] = []
    body.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh
      if (mesh.isSkinnedMesh && mesh.castShadow && mesh.visible && mesh.layers.mask === 1) pieces.push(mesh)
    })
    const base = pieces[0]
    if (!base || pieces.length < 2) return null
    const lodMeshes = new Map<string, THREE.SkinnedMesh>()
    lod.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh
      if (mesh.isSkinnedMesh) lodMeshes.set(mesh.name, mesh)
    })
    // Every piece in the same frame as the first (as lodmerge.ts merges them), with its low-poly twin.
    const twins: THREE.SkinnedMesh[] = []
    for (const p of pieces) {
      // (Pieces merged into one mesh, piecemerge.ts, keep their names.)
      for (const name of (p.userData[PIECES_KEY] as string[] | undefined) ?? [p.name]) {
        const twin = lodMeshes.get(name)
        if (!twin || !sameFrame(base, p) || !near(twin.bindMatrix, p.bindMatrix) || !near(twin.matrix, p.matrix)) return null
        twins.push(twin)
      }
    }
    const key = `${lod.uuid}:${twins.map((t) => t.name).join(',')}`
    let geometry = geometries.get(key)
    if (geometry === undefined) {
      geometry = merge(twins.map((t) => t.geometry))
      geometries.set(key, geometry)
    }
    if (!geometry) return null
    const mesh = new THREE.SkinnedMesh(geometry, material)
    mesh.name = 'shadow_proxy'
    mesh.position.copy(base.position)
    mesh.quaternion.copy(base.quaternion)
    mesh.scale.copy(base.scale)
    mesh.bindMode = base.bindMode
    mesh.bind(base.skeleton, base.bindMatrix)
    mesh.layers.set(SHADOW_LAYER)
    mesh.castShadow = true
    mesh.receiveShadow = false
    // The figure's sphere (cull.ts) for culling against the shadow camera.
    if (base.boundingSphere) {
      mesh.boundingSphere = base.boundingSphere.clone()
      mesh.frustumCulled = base.frustumCulled
    } else mesh.frustumCulled = false
    mesh.visible = false
    base.parent?.add(mesh)
    // Close up these cast the shadow themselves (stage.ts prepares that shadow pass too).
    for (const p of pieces) p.userData[OWN_SHADOW] = true
    return new ShadowProxy(mesh, pieces)
  }

  /** Cast the shadow with the stand-in or the real pieces, for this squared distance from the camera (m²). */
  update(d2: number): void {
    const on = d2 > (this.on ? NEAR * NEAR : FAR * FAR)
    if (on === this.on) return
    this.on = on
    this.mesh.visible = on
    for (const p of this.pieces) p.castShadow = !on
  }
}

function sameFrame(a: THREE.SkinnedMesh, b: THREE.SkinnedMesh): boolean {
  return a.parent === b.parent && a.skeleton === b.skeleton && a.bindMode === b.bindMode && a.matrix.equals(b.matrix) && a.bindMatrix.equals(b.bindMatrix)
}

/** The same matrix up to rounding (the two models are separate exports of one build). */
function near(a: THREE.Matrix4, b: THREE.Matrix4): boolean {
  return a.elements.every((v, i) => Math.abs(v - b.elements[i]) < 1e-4)
}

/** Positions, normals and skin weights of the pieces as one indexed geometry (null if a piece lacks them). */
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  let vertices = 0
  let indices = 0
  for (const g of parts) {
    const a = g.attributes
    if (!g.index || !a.position || !a.skinIndex || !a.skinWeight) return null
    vertices += a.position.count
    indices += g.index.count
  }
  const position = new Float32Array(vertices * 3)
  const normal = new Float32Array(vertices * 3)
  const skinIndex = new Uint16Array(vertices * 4)
  const skinWeight = new Float32Array(vertices * 4)
  const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices)
  let v0 = 0
  let i0 = 0
  for (const g of parts) {
    const a = g.attributes
    const n = a.position.count
    for (let i = 0; i < n; i++) {
      const v = v0 + i
      position[v * 3] = a.position.getX(i)
      position[v * 3 + 1] = a.position.getY(i)
      position[v * 3 + 2] = a.position.getZ(i)
      if (a.normal) {
        normal[v * 3] = a.normal.getX(i)
        normal[v * 3 + 1] = a.normal.getY(i)
        normal[v * 3 + 2] = a.normal.getZ(i)
      }
      for (let k = 0; k < 4; k++) {
        skinIndex[v * 4 + k] = a.skinIndex.getComponent(i, k)
        skinWeight[v * 4 + k] = a.skinWeight.getComponent(i, k)
      }
    }
    const idx = g.index as THREE.BufferAttribute
    for (let i = 0; i < idx.count; i++) index[i0 + i] = idx.getX(i) + v0
    v0 += n
    i0 += idx.count
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4))
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4))
  geo.setIndex(new THREE.BufferAttribute(index, 1))
  geo.computeBoundingSphere()
  return geo
}
