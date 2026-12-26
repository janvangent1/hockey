import * as THREE from 'three'

/**
 * Many copies of the same mesh that move every frame (the players' sticks, their contact shadows),
 * drawn as one instanced mesh per geometry and material instead of one draw call each: the
 * renderer's cost on the processor goes by the number of objects it draws, in every pass. Each
 * frame: `begin`, one `add` per copy with its world matrix, then `end`.
 */
export class InstanceBatch {
  private readonly batches = new Map<string, { mesh: THREE.InstancedMesh; n: number }>()

  constructor(
    private readonly parent: THREE.Object3D,
    private readonly setup: (mesh: THREE.InstancedMesh) => void = () => {},
  ) {}

  begin(): void {
    for (const b of this.batches.values()) b.n = 0
  }

  add(geometry: THREE.BufferGeometry, material: THREE.Material, matrix: THREE.Matrix4): void {
    const key = `${geometry.id}:${material.id}`
    let b = this.batches.get(key)
    if (!b || b.n >= b.mesh.instanceMatrix.count) {
      const mesh = new THREE.InstancedMesh(geometry, material, Math.max(32, b ? b.mesh.instanceMatrix.count * 2 : 0))
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      // The copies move each frame: no bounding sphere to keep up to date, the batch is always drawn.
      mesh.frustumCulled = false
      this.setup(mesh)
      if (b) {
        // More copies than room: a bigger batch, with the copies so far.
        for (let i = 0; i < b.n; i++) {
          b.mesh.getMatrixAt(i, _m)
          mesh.setMatrixAt(i, _m)
        }
        this.parent.remove(b.mesh)
        b.mesh.dispose()
        b = { mesh, n: b.n }
      } else b = { mesh, n: 0 }
      this.parent.add(mesh)
      this.batches.set(key, b)
    }
    b.mesh.setMatrixAt(b.n++, matrix)
  }

  end(): void {
    for (const b of this.batches.values()) {
      b.mesh.count = b.n
      b.mesh.visible = b.n > 0
      if (b.n > 0) b.mesh.instanceMatrix.needsUpdate = true
    }
  }
}

const _m = new THREE.Matrix4()
