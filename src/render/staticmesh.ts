import * as THREE from 'three'

/**
 * Still scenery skips WebGPU three.js's per-object change check.
 *
 * For every object it draws, in every pass (main picture and shadow), WebGPU three.js compares the
 * object's matrix, its material's values and textures and its geometry's buffers with the last
 * frame, to know what to upload again. For the ground, the stands, the trees and the buildings
 * nothing ever changes, so that work (about 5% of a frame) is wasted. Objects marked `static` skip
 * it; their uniforms then stay as they were uploaded.
 *
 * So that nothing goes stale, this class keeps its own, much cheaper check: it compares what the
 * skipped check would have looked at (matrix, material version, colours and strengths, textures
 * and their versions, geometry buffers), each mesh every few frames (CHECK_EVERY; the colours
 * and strengths every FULL_EVERY), and the scene's environment and fog every frame. Whatever
 * changed is drawn without `static`, which uploads the change, until it has been still for a few
 * frames; a mesh that keeps changing (animated) is left to three. A change to still scenery
 * (a photo texture that arrived, say) so shows at most a few frames late; looking at everything
 * every frame cost about half of what `static` saves (scattered memory, a cache miss per object).
 *
 * Left out: skinned meshes (refreshed every frame anyway), materials with node code of their own
 * (their uniforms can change without the material noticing, e.g. a crowd's time), and meshes with
 * an onBeforeRender hook (they move themselves).
 */
export class StaticMeshes {
  private meshes: Entry[] = []
  private readonly materials = new Map<THREE.Material, MaterialEntry>()
  private readonly sceneState = new Float64Array(SCENE_VALUES)
  private sceneObjects: unknown[] = [null, null, null]
  private frame = 0
  /** Meshes that kept changing: never static. */
  private readonly volatile = new WeakSet<THREE.Object3D>()
  private scanIn = 0

  constructor(
    private readonly root: THREE.Object3D,
    private readonly scene: THREE.Scene,
  ) {}

  /** Once a frame, before drawing. */
  update(): void {
    this.frame++
    // New meshes come in after the stadium is built (baked shading, photo surfaces): look again now and then.
    if (--this.scanIn <= 0) {
      this.scanIn = RESCAN_FRAMES
      this.scan()
    }
    const sceneChanged = this.checkScene()
    const frame = this.frame
    const meshes = this.meshes
    let dropped = false
    for (let i = 0; i < meshes.length; i++) {
      const e = meshes[i]
      // Each mesh is looked at every CHECK_EVERY frames, in its own frame; one that just changed
      // every frame, until it has been still for HOT_FRAMES frames.
      if (sceneChanged) e.hot = Math.max(e.hot, 2)
      else if (e.hot === 0 && (frame + i) % CHECK_EVERY !== 0) continue
      if (this.meshChanged(e) || sceneChanged) {
        // Something it shows moved or changed: drawn with three's own checks until it is still.
        e.mesh.static = false
        e.hot = HOT_FRAMES
        // Changing again and again (animated): left to three for good.
        // (Trees and cars change when the view moves on, and are still again after that.)
        if (!e.mesh.userData.allInstances && ++e.changes >= VOLATILE_CHANGES && !sceneChanged) {
          this.volatile.add(e.mesh)
          dropped = true
        }
      } else if (e.hot > 0 && --e.hot === 0) e.mesh.static = true
      else if (e.hot === 0) e.mesh.static = true
    }
    if (dropped) this.meshes = meshes.filter((e) => !this.volatile.has(e.mesh))
  }

  /** Every mesh back to the normal checks (the stadium is taken down). */
  dispose(): void {
    for (const e of this.meshes) e.mesh.static = false
    this.meshes = []
    this.materials.clear()
  }

  private scan(): void {
    const seen = new Set<THREE.Object3D>()
    const kept: Entry[] = []
    for (const e of this.meshes) {
      if (e.mesh.parent && isUnder(e.mesh, this.root)) {
        kept.push(e)
        seen.add(e.mesh)
      } else e.mesh.static = false
    }
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (seen.has(mesh) || this.volatile.has(mesh) || !eligible(mesh)) return
      kept.push({ mesh, hot: HOT_FRAMES, changes: -1, elements: mesh.matrixWorld.elements, instanced: (mesh as THREE.InstancedMesh).isInstancedMesh === true, matrix: new Float64Array(16), material: null, materialEntry: null, materialStamp: -1, geometry: null, buffers: [], versions: new Float64Array(0) })
    })
    this.meshes = kept
    // Materials no mesh uses any more.
    const used = new Set(kept.map((e) => e.mesh.material as THREE.Material))
    for (const m of this.materials.keys()) if (!used.has(m)) this.materials.delete(m)
  }

  private checkScene(): boolean {
    const s = this.scene
    const fog = s.fog as (THREE.Fog & THREE.FogExp2) | null
    const objects = [s.environment, s.fog, s.background]
    let changed = false
    for (let i = 0; i < objects.length; i++) {
      if (objects[i] !== this.sceneObjects[i]) changed = true
    }
    this.sceneObjects = objects
    const v = this.sceneState
    const values = [
      s.environmentIntensity,
      s.backgroundIntensity,
      s.backgroundBlurriness,
      fog ? fog.color.r : -1,
      fog ? fog.color.g : -1,
      fog ? fog.color.b : -1,
      fog?.density ?? -1,
      fog?.near ?? -1,
      fog?.far ?? -1,
    ]
    for (let i = 0; i < SCENE_VALUES; i++) {
      if (v[i] !== values[i]) {
        v[i] = values[i]
        changed = true
      }
    }
    return changed
  }

  private meshChanged(e: Entry): boolean {
    const mesh = e.mesh
    let changed = false
    // The matrix (still scenery doesn't move, but if anything moves it, it must be drawn there).
    const m = e.elements
    const stored = e.matrix
    for (let i = 0; i < 16; i++) {
      if (stored[i] !== m[i]) {
        stored[i] = m[i]
        changed = true
      }
    }
    const material = mesh.material as THREE.Material
    if (material !== e.material) {
      e.material = material
      e.materialEntry = this.materialEntry(material)
      changed = true
    }
    // Shared materials are looked at once a frame; each mesh notes which state it last saw.
    const me = e.materialEntry as MaterialEntry
    this.materialChanged(material, me)
    if (e.materialStamp !== me.stamp) {
      e.materialStamp = me.stamp
      changed = true
    }
    // The geometry and its buffers (an instanced mesh's matrices are one of them).
    const geometry = mesh.geometry
    if (geometry !== e.geometry) {
      e.geometry = geometry
      const buffers: Versioned[] = []
      const add = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
        const v = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (a as THREE.InterleavedBufferAttribute).data : (a as THREE.BufferAttribute)
        if (!buffers.includes(v)) buffers.push(v)
      }
      for (const a of Object.values(geometry.attributes)) add(a as THREE.BufferAttribute)
      if (geometry.index) add(geometry.index)
      const inst = mesh as THREE.InstancedMesh
      if (inst.isInstancedMesh) {
        add(inst.instanceMatrix)
        if (inst.instanceColor) add(inst.instanceColor)
      }
      e.buffers = buffers
      e.versions = new Float64Array(buffers.length + 3).fill(-1)
      changed = true
    }
    const versions = e.versions
    const buffers = e.buffers
    const n = buffers.length
    for (let i = 0; i < n; i++) {
      const ver = buffers[i].version
      if (versions[i] !== ver) {
        versions[i] = ver
        changed = true
      }
    }
    const range = geometry.drawRange
    if (this.differs(versions, n, range.start)) changed = true
    if (this.differs(versions, n + 1, range.count)) changed = true
    if (e.instanced && this.differs(versions, n + 2, (mesh as THREE.InstancedMesh).count)) changed = true
    return changed
  }

  private differs(store: Float64Array, i: number, value: number): boolean {
    if (store[i] === value) return false
    store[i] = value
    return true
  }

  private materialEntry(material: THREE.Material): MaterialEntry {
    let e = this.materials.get(material)
    if (!e) {
      e = { frame: -1, stamp: 0, lastFull: this.frame, version: material.version, values: new Float64Array(MATERIAL_VALUES).fill(NaN), textures: [], textureVersions: [] }
      this.materials.set(material, e)
      this.readAll(material, e)
    }
    return e
  }

  /**
   * Did the material change since it was last looked at (worked out at most once a frame)? Its
   * version and its textures' versions every time; all its colours, strengths and texture
   * placements at most every FULL_EVERY frames.
   */
  private materialChanged(material: THREE.Material, e: MaterialEntry): boolean {
    if (e.frame === this.frame) return false
    e.frame = this.frame
    let changed = false
    if (material.version !== e.version) {
      e.version = material.version
      changed = true
    }
    const textures = e.textures
    for (let i = 0; i < textures.length; i++) {
      if (textures[i].version !== e.textureVersions[i]) {
        e.textureVersions[i] = textures[i].version
        changed = true
      }
    }
    if (this.frame - e.lastFull >= FULL_EVERY) {
      e.lastFull = this.frame
      if (this.readAll(material, e)) changed = true
    }
    if (changed) e.stamp++
    return changed
  }

  /** Read every value of the material that its drawing depends on; true when one differs. */
  private readAll(material: THREE.Material, e: MaterialEntry): boolean {
    const mat = material as unknown as Record<string, unknown>
    const v = e.values
    let changed = false
    let k = 0
    const textures: THREE.Texture[] = []
    const vals = this.scratch
    let n = 0
    vals[n++] = material.opacity
    vals[n++] = material.alphaTest
    for (const name of NUMBERS) {
      const x = mat[name]
      vals[n++] = typeof x === 'number' ? x : -1
    }
    for (const name of COLORS) {
      const c = mat[name] as THREE.Color | undefined
      vals[n++] = c ? c.r : -1
      vals[n++] = c ? c.g : -1
      vals[n++] = c ? c.b : -1
    }
    for (const name of TEXTURES) {
      const t = mat[name] as THREE.Texture | null | undefined
      if (t) textures.push(t)
      vals[n++] = t ? t.id : -1
      vals[n++] = t ? t.offset.x : 0
      vals[n++] = t ? t.offset.y : 0
      vals[n++] = t ? t.repeat.x : 0
      vals[n++] = t ? t.repeat.y : 0
      vals[n++] = t ? t.rotation : 0
    }
    for (; k < n; k++) {
      if (v[k] !== vals[k]) {
        v[k] = vals[k]
        changed = true
      }
    }
    if (changed) {
      e.textures = textures
      e.textureVersions = textures.map((t) => t.version)
    }
    return changed
  }
  private readonly scratch = new Float64Array(MATERIAL_VALUES_MAX)
}

interface Entry {
  mesh: THREE.Mesh
  /** Frames left of looking at it every frame (after a change); 0: every CHECK_EVERY frames. */
  hot: number
  /** How often it changed since it was found (the first look counts as one, hence -1 at the start). */
  changes: number
  /** The mesh's matrixWorld numbers (the same array for the mesh's life), and their last values. */
  elements: number[]
  instanced: boolean
  matrix: Float64Array
  material: THREE.Material | null
  materialEntry: MaterialEntry | null
  /** The material's `stamp` when this mesh last looked. */
  materialStamp: number
  geometry: THREE.BufferGeometry | null
  /** The geometry's buffers (attributes, index, instance matrices), and their last versions. */
  buffers: Versioned[]
  versions: Float64Array
}

interface Versioned {
  version: number
}

interface MaterialEntry {
  frame: number
  /** Counts the changes seen. */
  stamp: number
  /** The frame in which all its values were last read. */
  lastFull: number
  version: number
  values: Float64Array
  textures: THREE.Texture[]
  textureVersions: number[]
}

const RESCAN_FRAMES = 60
/** A still mesh is looked at every this many frames: a change shows at most this many frames late. */
const CHECK_EVERY = 4
/** After a change, looked at every frame (and not static) until still for this many frames. */
const HOT_FRAMES = 8
/** A mesh that changed this often is animated: left to three's own checks. */
const VOLATILE_CHANGES = 4
const SCENE_VALUES = 9
const NUMBERS = ['roughness', 'metalness', 'emissiveIntensity', 'envMapIntensity', 'lightMapIntensity', 'aoMapIntensity', 'bumpScale', 'displacementScale', 'displacementBias', 'reflectivity', 'refractionRatio', 'size', 'rotation']
const COLORS = ['color', 'emissive', 'specular', 'sheenColor']
const TEXTURES = ['map', 'lightMap', 'aoMap', 'emissiveMap', 'normalMap', 'bumpMap', 'roughnessMap', 'metalnessMap', 'alphaMap', 'envMap', 'displacementMap', 'specularMap']
const MATERIAL_VALUES = 2 + NUMBERS.length + COLORS.length * 3 + TEXTURES.length * 6
const MATERIAL_VALUES_MAX = MATERIAL_VALUES
const FULL_EVERY = 8

function isUnder(o: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === root) return true
  return false
}

/** A plain mesh whose drawing depends only on what `meshChanged` looks at. */
function eligible(mesh: THREE.Mesh): boolean {
  if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh || mesh.userData.dynamic) return false
  if (Array.isArray(mesh.material) || !mesh.material) return false
  // An own onBeforeRender (sky, droplets, ...) moves or changes the mesh just before drawing.
  if (mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) return false
  const mat = mesh.material as unknown as Record<string, unknown> & THREE.Material
  if ((mat as unknown as THREE.ShaderMaterial).isShaderMaterial) return false
  if (mat.onBeforeRender !== THREE.Material.prototype.onBeforeRender) return false
  // The matte scenery (scenerycost.ts): its only node takes the scene's environment, watched above.
  if (mat.userData.matte) return true
  // Node code of its own: uniforms that change without the material noticing.
  for (const key in mat) if (key.endsWith('Node') && mat[key] != null) return false
  return true
}
