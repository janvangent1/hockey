/* eslint-disable @typescript-eslint/no-explicit-any */
import * as THREE from 'three'
import { GFX } from './gfx'
import { followSurface } from './surfaces'

/*
 * The stadium drawn with less work, for the same picture. Measured on a built-in Intel chip at
 * 1920x1080 in the zoomed-out match view, these three took about a quarter off the drawing time:
 *
 * - The order (`drawOrder`): what stands in front is drawn first, so the card skips the pixels
 *   behind it. three.js sorts by each object's origin, and the merged stadium meshes all have
 *   theirs in the middle of the pitch: the lawn, the run-off and the pitch were drawn in full,
 *   and then the stands and the players over them.
 * - Matte lighting (`mattify`, WebGPU): walls, roofs, trees and the lawn are rough. The full
 *   physically based lighting works out a highlight for them, per pixel, that nobody can see.
 *   They get plain diffuse light from the sun, and the sky's light worked out per vertex.
 * - Shadows only where they can fall (`shadowReceivers`): the shadow map covers the pitch and
 *   the few metres round it, but every wall and tree looked itself up in it for each pixel.
 */

/** Drawing order of the opaque stadium; the players and the ball (0) come first. */
const ORDER = { scenery: 5, ground: 20, sky: 60 }

/** A flat sheet at least this large (m²) is ground. */
const GROUND_AREA = 3000

/** The size of a mesh in its own axes (a rotated plane is still flat). */
function extent(mesh: THREE.Mesh): { flat: boolean; area: number } {
  const g = mesh.geometry
  if (!g.boundingBox) g.computeBoundingBox()
  const b = g.boundingBox as THREE.Box3
  const s = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z].sort((p, q) => p - q)
  return { flat: s[0] < 0.1, area: s[1] * s[2] }
}

function isGround(mesh: THREE.Mesh): boolean {
  if ((mesh as THREE.InstancedMesh).isInstancedMesh) return false
  const { flat, area } = extent(mesh)
  return flat && area > GROUND_AREA
}

function isSky(mesh: THREE.Mesh): boolean {
  return mesh.geometry.type === 'SphereGeometry' && !!mesh.material && (mesh.material as THREE.Material).side === THREE.BackSide
}

/** Every plain opaque mesh under `root`: near things first, then the ground, the sky last. */
export function drawOrder(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || !mesh.geometry || Array.isArray(mesh.material) || mesh.material.transparent) return
    // One that asks for a place of its own keeps it.
    if (mesh.renderOrder !== 0) return
    if (isSky(mesh)) mesh.renderOrder = ORDER.sky
    else if (isGround(mesh)) {
      // The highest sheet first: the pitch, the run-off under it, the lawn under that.
      const top = new THREE.Box3().copy(mesh.geometry.boundingBox as THREE.Box3).applyMatrix4(mesh.matrixWorld).max.y
      mesh.renderOrder = ORDER.ground - top * 10
    } else mesh.renderOrder = ORDER.scenery
  })
}

/** Only the ground, and what stands at the pitch (`keepShadow`: the goals), looks up shadows. */
export function shadowReceivers(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || !mesh.receiveShadow || mesh.castShadow || mesh.userData.keepShadow) return
    if (!isGround(mesh)) mesh.receiveShadow = false
  })
}

/** The light a matte surface takes from the environment: follows the scene (see `follow`). */
interface SkyLight {
  strength: any
  /** The light falling on the front of a face, and on its back (the inside of the hall's dome). */
  front: any
  back: any
  sources: any[]
}

const FIELDS = ['map', 'alphaMap', 'alphaTest', 'transparent', 'opacity', 'side', 'shadowSide', 'vertexColors', 'aoMap', 'aoMapIntensity', 'depthWrite', 'depthTest', 'emissiveMap', 'emissiveIntensity', 'alphaToCoverage', 'fog', 'forceSinglePass', 'polygonOffset', 'polygonOffsetFactor', 'polygonOffsetUnits', 'lightMap', 'lightMapIntensity', 'flatShading', 'wireframe', 'visible'] as const

/** How much of the sky a rough surface mirrors, over and above its colour (about 4% less what it hides). */
const GLOSS = 0.035

/**
 * The matte versions of one stadium's materials. `apply` swaps them in under an object (again
 * after new meshes arrive: baked.ts); `follow` keeps the sky's light up to date, once a frame.
 * Does nothing on WebGL, whose cheap material takes no light from the environment.
 */
export class MatteScenery {
  private readonly made = new Map<THREE.Material, THREE.Material | null>()
  private light: SkyLight | null = null
  /** Asked for before the environment was there (it needs the renderer): done as soon as it is. */
  private readonly waiting = new Set<THREE.Object3D>()

  /** `keep`: materials that must match a shining neighbour (the run-off next to the pitch). */
  constructor(
    private readonly scene: THREE.Scene,
    private readonly keep: THREE.Material[] = [],
  ) {}

  apply(root: THREE.Object3D): void {
    if (!GFX.webgpu) return
    if (!this.scene.environment) {
      this.waiting.add(root)
      return
    }
    const visit = (o: THREE.Object3D): void => {
      // Its baked version is still being fetched, and is made from the materials as they are.
      if (o.userData.bakePending) return
      const mesh = o as THREE.Mesh
      if (mesh.isMesh && mesh.userData.crowd && !Array.isArray(mesh.material) && mesh.material.userData.cloth) {
        let m = this.made.get(mesh.material)
        if (m === undefined) this.made.set(mesh.material, (m = this.matteCloth(mesh.material)))
        if (m) mesh.material = m
      } else if (mesh.isMesh && !mesh.userData.crowd && !Array.isArray(mesh.material)) {
        let m = this.made.get(mesh.material)
        if (m === undefined) this.made.set(mesh.material, (m = this.matte(mesh.material)))
        if (m) mesh.material = m
      }
      for (const c of o.children) visit(c)
    }
    visit(root)
  }

  /** Once a frame: the scene's environment may have changed (the real sky arrives later). */
  follow(): void {
    if (this.waiting.size && this.scene.environment) {
      for (const o of this.waiting) this.apply(o)
      this.waiting.clear()
    }
    const l = this.light
    if (!l) return
    for (const s of l.sources) if (this.scene.environment && s.value !== this.scene.environment) s.value = this.scene.environment
    l.strength.value = this.scene.environmentIntensity
  }

  private sky(): SkyLight {
    if (this.light) return this.light
    const T = GFX.tsl as any
    const strength = T.uniform(this.scene.environmentIntensity)
    // Fully blurred (roughness 1): the light from the half of the sky each vertex faces.
    const facing = (normal: any) => T.pmremTexture(this.scene.environment, normal, T.float(1))
    const sources = [facing(T.normalWorldGeometry), facing(T.normalWorldGeometry.negate())]
    const [front, back] = sources.map((s) => T.varying(s.rgb).mul(strength))
    this.light = { sources, strength, front, back }
    return this.light
  }

  /** The spectators' own material (stands.ts): its colours and movement, with the plain light. */
  private matteCloth(material: THREE.Material): THREE.Material {
    const from = material as any
    const m = new (GFX.gpu as any).MeshLambertNodeMaterial()
    const { front } = this.sky()
    m.colorNode = from.colorNode
    m.positionNode = from.positionNode
    m.emissiveNode = from.emissiveNode.add(from.colorNode.mul(front)).add(front.mul(GLOSS))
    m.name = from.name
    m.userData = { ...from.userData, matte: true }
    return m
  }

  private matte(material: THREE.Material): THREE.Material | null {
    const std = material as THREE.MeshStandardMaterial
    const own = material as unknown as { isNodeMaterial?: boolean }
    if (this.keep.includes(material)) return null
    if (!std.isMeshStandardMaterial || own.isNodeMaterial || (std as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) return null
    // Anything that shines (paint, glass, steel, the turf, a wet floor) keeps the full lighting,
    // and so does a material with code or an environment strength of its own.
    if (std.roughness < 0.6 || std.metalness > 0.1 || std.roughnessMap || std.metalnessMap || std.envMap || std.envMapIntensity !== 1) return null
    if (std.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) return null
    const T = GFX.tsl as any
    const m = new (GFX.gpu as any).MeshLambertNodeMaterial()
    for (const f of FIELDS) m[f] = (std as any)[f]
    // The relief still shows in the sun's light.
    m.normalMap = std.normalMap
    m.normalScale.copy(std.normalScale)
    m.color.copy(std.color)
    m.emissive.copy(std.emissive)
    m.name = std.name
    m.userData = { ...std.userData, matte: true }
    const { front, back } = this.sky()
    const irradiance = std.side === THREE.BackSide ? back : std.side === THREE.DoubleSide ? T.select(T.frontFacing, front, back) : front
    m.emissiveNode = T.materialEmissive.add(T.diffuseColor.rgb.mul(irradiance)).add(irradiance.mul(GLOSS))
    // Its photo may still be on its way (surfaces.ts).
    followSurface(std, m)
    return m
  }
}

/**
 * How many instances a buffer has room for: 128, 1024 (the most three.js reads as a uniform buffer),
 * or the number itself above that.
 */
export function instanceRoom(count: number): number {
  return count <= 128 ? 128 : count <= 1024 ? 1024 : count
}

/**
 * WebGPU three.js writes the size of a mesh's instance buffer into its program: every block of the
 * crowd, every kind of tree and car had a program of its own, 15 of them for the crowd alone, and
 * making programs is most of the loading time. With the buffers rounded up to a few sizes they
 * share one. The number drawn (`count`) stays the same.
 */
export function shareInstancePrograms(root: THREE.Object3D): void {
  if (!GFX.webgpu) return
  root.traverse((o) => {
    const mesh = o as THREE.InstancedMesh
    if (!mesh.isInstancedMesh) return
    const own = mesh.instanceMatrix
    const room = instanceRoom(own.count)
    if (room === own.count) return
    const array = new Float32Array(room * 16)
    array.set(own.array as Float32Array)
    mesh.instanceMatrix = new THREE.InstancedBufferAttribute(array, 16)
    mesh.instanceMatrix.setUsage(own.usage)
  })
}

/** Slack round each tree and car (m): the picture may be drawn from a camera a frame further on. */
const CULL_SLACK = 1.5

interface CulledMesh {
  mesh: THREE.InstancedMesh
  total: number
  /** Every instance as placed: matrices, colours (none for some) and world spheres (x, y, z, r). */
  matrices: Float32Array
  colors: Float32Array | null
  spheres: Float32Array
  /** Which are drawn now (1), and the same being worked out. */
  shown: Uint8Array
  next: Uint8Array
}

/**
 * Trees and cars that are off screen are not drawn. They are instanced over the whole ground, so
 * three.js draws all of them as soon as one is in view: in the match view 98% of some 750 trees
 * and 92% of the cars were worked out for nothing. Once a frame each one's sphere is held against
 * the view (some 1100, a few hundredths of a millisecond); only when the set changes are the
 * visible ones put in front and sent to the card. Meshes with a buffer of their own per frame
 * (moving cars, the crowd) are left alone.
 */
export class InstanceCuller {
  private readonly items: CulledMesh[] = []
  private readonly frustum = new THREE.Frustum()
  private readonly view = new THREE.Matrix4()
  private readonly sphere = new THREE.Sphere()

  constructor(root: THREE.Object3D) {
    root.updateMatrixWorld(true)
    const m = new THREE.Matrix4()
    root.traverse((o) => {
      const mesh = o as THREE.InstancedMesh
      if (!mesh.isInstancedMesh || mesh.userData.dynamic || !/^(trees_|cars-)/.test(mesh.name)) return
      const geometry = mesh.geometry
      if (!geometry.boundingSphere) geometry.computeBoundingSphere()
      const total = mesh.count
      const spheres = new Float32Array(total * 4)
      for (let i = 0; i < total; i++) {
        mesh.getMatrixAt(i, m)
        this.sphere.copy(geometry.boundingSphere as THREE.Sphere).applyMatrix4(m.premultiply(mesh.matrixWorld))
        spheres.set([this.sphere.center.x, this.sphere.center.y, this.sphere.center.z, this.sphere.radius + CULL_SLACK], i * 4)
      }
      const matrices = (mesh.instanceMatrix.array as Float32Array).slice(0, total * 16)
      // The whole set, for the shadows on the ground (groundshade.ts) whatever is drawn just then.
      mesh.userData.allInstances = matrices
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      mesh.instanceColor?.setUsage(THREE.DynamicDrawUsage)
      this.items.push({ mesh, total, matrices, colors: mesh.instanceColor ? Float32Array.from(mesh.instanceColor.array as Float32Array) : null, spheres, shown: new Uint8Array(total).fill(1), next: new Uint8Array(total) })
    })
  }

  /** Once a frame, with the camera the picture is drawn from. */
  update(camera: THREE.Camera): void {
    camera.updateMatrixWorld()
    this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.view, camera.coordinateSystem)
    // The six planes as plain numbers: this runs over every tree each frame.
    const planes = this.frustum.planes
    for (const item of this.items) {
      const { spheres, shown, next, total } = item
      let changed = false
      for (let i = 0; i < total; i++) {
        const at = i * 4
        const x = spheres[at]
        const y = spheres[at + 1]
        const z = spheres[at + 2]
        const r = -spheres[at + 3]
        let seen = 1
        for (let k = 0; k < 6; k++) {
          const p = planes[k]
          if (p.normal.x * x + p.normal.y * y + p.normal.z * z + p.constant < r) {
            seen = 0
            break
          }
        }
        next[i] = seen
        if (seen !== shown[i]) changed = true
      }
      if (changed) this.pack(item)
    }
  }

  /** Put the visible instances in front, in their own order. */
  private pack(item: CulledMesh): void {
    const { mesh, matrices, colors, next, total } = item
    const to = mesh.instanceMatrix.array as Float32Array
    const toColor = mesh.instanceColor?.array as Float32Array | undefined
    let n = 0
    for (let i = 0; i < total; i++) {
      if (!next[i]) continue
      for (let k = 0; k < 16; k++) to[n * 16 + k] = matrices[i * 16 + k]
      if (colors && toColor) for (let k = 0; k < 3; k++) toColor[n * 3 + k] = colors[i * 3 + k]
      n++
    }
    item.next = item.shown
    item.shown = next
    mesh.count = n
    mesh.visible = n > 0
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    // Sent to the card this frame, also when it stood still (staticmesh.ts).
    mesh.static = false
  }
}

/**
 * A simpler version of a figure for a distance: vertices of the same part within `cell` metres
 * become one, and the triangles that fall away with that are left out. Returned as triangles on
 * the figure's own vertices, so the cheer and the colours work as they are.
 */
export function coarseIndex(g: THREE.BufferGeometry, part: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, cell: number): number[] {
  const pos = g.attributes.position
  const cells = new Map<string, { sum: [number, number, number]; members: number[] }>()
  const keys: string[] = []
  for (let i = 0; i < pos.count; i++) {
    const p: [number, number, number] = [pos.getX(i), pos.getY(i), pos.getZ(i)]
    const key = `${Math.floor(part.getX(i) * 8)}|${p.map((v) => Math.floor(v / cell)).join()}`
    keys.push(key)
    let c = cells.get(key)
    if (!c) cells.set(key, (c = { sum: [0, 0, 0], members: [] }))
    p.forEach((v, k) => (c.sum[k] += v))
    c.members.push(i)
  }
  // Each cell's vertex nearest its middle stands for all of them.
  const chosen = new Map<string, number>()
  for (const [key, c] of cells) {
    const mid = c.sum.map((v) => v / c.members.length)
    let best = c.members[0]
    let least = Infinity
    for (const i of c.members) {
      const d = (pos.getX(i) - mid[0]) ** 2 + (pos.getY(i) - mid[1]) ** 2 + (pos.getZ(i) - mid[2]) ** 2
      if (d < least) {
        least = d
        best = i
      }
    }
    chosen.set(key, best)
  }
  const index = g.index ? Array.from(g.index.array as ArrayLike<number>) : [...Array(pos.count).keys()]
  const out: number[] = []
  const seen = new Set<string>()
  for (let i = 0; i < index.length; i += 3) {
    const t = [0, 1, 2].map((k) => chosen.get(keys[index[i + k]]) as number)
    if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue
    // The same triangle once (turned round, it is the other side and stays).
    const first = t.indexOf(Math.min(...t))
    const id = [t[first], t[(first + 1) % 3], t[(first + 2) % 3]].join()
    if (seen.has(id)) continue
    seen.add(id)
    out.push(...t)
  }
  return out
}
