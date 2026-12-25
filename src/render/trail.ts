import * as THREE from 'three'

/*
 * The streak behind a fast ball, as the motion blur of a broadcast camera: one thin ribbon facing
 * the camera through the ball's last positions, as wide as the drawn ball at its head and tapering
 * and fading to nothing. One mesh and one draw (it used to be a row of separate spheres).
 */

const POINTS = 10

let fadeTexture: THREE.CanvasTexture | null = null

/** Alpha along the streak (bright at the ball, fading back) and across it (soft round edges). */
function fadePicture(): THREE.CanvasTexture {
  if (fadeTexture) return fadeTexture
  const W = 64
  const H = 16
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const g = c.getContext('2d') as CanvasRenderingContext2D
  const img = g.createImageData(W, H)
  for (let y = 0; y < H; y++) {
    const across = 1 - Math.abs((y + 0.5) / H - 0.5) * 2
    for (let x = 0; x < W; x++) {
      const along = 1 - x / (W - 1)
      const a = Math.round(255 * along * along * Math.sqrt(across))
      img.data.set([a, a, a, 255], (y * W + x) * 4)
    }
  }
  g.putImageData(img, 0, 0)
  fadeTexture = new THREE.CanvasTexture(c)
  return fadeTexture
}

export class BallTrail {
  readonly mesh: THREE.Mesh
  private readonly hist: THREE.Vector3[] = []
  private readonly pos: Float32Array
  private readonly side = new THREE.Vector3()
  private readonly along = new THREE.Vector3()
  private readonly view = new THREE.Vector3()

  constructor() {
    for (let i = 0; i < POINTS; i++) this.hist.push(new THREE.Vector3())
    this.pos = new Float32Array(POINTS * 2 * 3)
    const uv = new Float32Array(POINTS * 2 * 2)
    const index: number[] = []
    for (let i = 0; i < POINTS; i++) {
      const u = i / (POINTS - 1)
      uv.set([u, 0, u, 1], i * 4)
      if (i < POINTS - 1) {
        const a = i * 2
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
      }
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage))
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    geo.setIndex(index)
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, alphaMap: fadePicture(), transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })
    this.mesh = new THREE.Mesh(geo, mat)
    this.mesh.frustumCulled = false
    this.mesh.visible = false
  }

  get material(): THREE.MeshBasicMaterial {
    return this.mesh.material as THREE.MeshBasicMaterial
  }

  /** Every frame: the drawn ball, whether it is fast enough for a streak, its drawn radius, the camera. */
  update(ball: THREE.Vector3, fast: boolean, radius: number, cam: THREE.Vector3): void {
    const h = this.hist
    if (!fast) {
      // Start the next streak from the ball itself, so it grows out of it.
      for (const p of h) p.copy(ball)
      this.mesh.visible = false
      return
    }
    for (let i = POINTS - 1; i > 0; i--) h[i].copy(h[i - 1])
    h[0].copy(ball)
    this.mesh.visible = true
    for (let i = 0; i < POINTS; i++) {
      const a = h[Math.max(0, i - 1)]
      const b = h[Math.min(POINTS - 1, i + 1)]
      this.along.subVectors(a, b)
      this.view.subVectors(cam, h[i])
      this.side.crossVectors(this.along, this.view)
      const len = this.side.length()
      if (len < 1e-6) this.side.set(0, radius, 0)
      else this.side.multiplyScalar((radius * (1 - (0.7 * i) / (POINTS - 1))) / len)
      const o = i * 6
      this.pos[o] = h[i].x + this.side.x
      this.pos[o + 1] = h[i].y + this.side.y
      this.pos[o + 2] = h[i].z + this.side.z
      this.pos[o + 3] = h[i].x - this.side.x
      this.pos[o + 4] = h[i].y - this.side.y
      this.pos[o + 5] = h[i].z - this.side.z
    }
    ;(this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true
  }
}
