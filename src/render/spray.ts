import * as THREE from 'three'

const SPRAY = 260

export class Spray {
  readonly mesh: THREE.InstancedMesh
  private pos: THREE.Vector3[] = []
  private vel: THREE.Vector3[] = []
  private life = new Float32Array(SPRAY)
  private next = 0
  private dummy = new THREE.Object3D()

  constructor(scene: THREE.Scene) {
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.035, 0.035, 0.035), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), SPRAY)
    this.mesh.frustumCulled = false
    for (let i = 0; i < SPRAY; i++) {
      this.pos.push(new THREE.Vector3())
      this.vel.push(new THREE.Vector3())
      this.dummy.scale.setScalar(0)
      this.dummy.updateMatrix()
      this.mesh.setMatrixAt(i, this.dummy.matrix)
    }
    const color = new THREE.Color()
    for (let i = 0; i < SPRAY; i++) this.mesh.setColorAt(i, color.setHex(i % 3 === 0 ? 0xcfe8c0 : 0xffffff))
    scene.add(this.mesh)
  }

  burst(at: THREE.Vector3, dirX: number, dirZ: number, count: number, strength: number): void {
    for (let n = 0; n < count; n++) {
      const i = this.next
      this.next = (this.next + 1) % SPRAY
      this.pos[i].copy(at)
      this.pos[i].y = 0.05
      const a = Math.random() * Math.PI * 2
      const spread = 0.8 + Math.random() * 1.6
      this.vel[i].set(Math.cos(a) * spread + dirX * strength * Math.random(), 1.2 + Math.random() * 2.4 * (0.5 + strength * 0.3), Math.sin(a) * spread + dirZ * strength * Math.random())
      this.life[i] = 0.35 + Math.random() * 0.35
    }
  }

  update(dt: number): void {
    for (let i = 0; i < SPRAY; i++) {
      if (this.life[i] <= 0) continue
      this.life[i] -= dt
      const v = this.vel[i]
      v.y -= 9 * dt
      this.pos[i].addScaledVector(v, dt)
      if (this.pos[i].y < 0.02) {
        this.pos[i].y = 0.02
        v.multiplyScalar(0.4)
      }
      this.dummy.position.copy(this.pos[i])
      this.dummy.scale.setScalar(this.life[i] > 0 ? Math.min(1, this.life[i] * 4) : 0)
      this.dummy.updateMatrix()
      this.mesh.setMatrixAt(i, this.dummy.matrix)
    }
    this.mesh.instanceMatrix.needsUpdate = true
  }
}
