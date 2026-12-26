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
 * So that nothing can go stale, this class keeps its own, much cheaper check: once a frame it
 * compares what the skipped check would have looked at (matrix, material version, colours and
 * strengths, textures and their versions, geometry buffers) and the scene's environment and fog.
 * Whatever changed is drawn without `static` for that frame, which uploads the change; the frame
 * after, it is static again. Per material this is done once a frame, however many meshes share it.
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
    for (const e of this.meshes) {
      const changed = sceneChanged || this.meshChanged(e)
      e.mesh.static = !changed
    }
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
      if (seen.has(mesh) || !eligible(mesh)) return
      kept.push({ mesh, matrix: new Float64Array(16), material: null, geometry: null, attrs: [], versions: new Float64Array(0) })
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
    const m = mesh.matrixWorld.elements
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
      changed = true
    }
    if (this.materialChanged(material)) changed = true
    // The geometry and its buffers (an instanced mesh's matrices are one of them).
    const geometry = mesh.geometry
    if (geometry !== e.geometry) {
      e.geometry = geometry
      e.attrs = Object.values(geometry.attributes) as THREE.BufferAttribute[]
      const inst = mesh as THREE.InstancedMesh
      if (inst.isInstancedMesh) {
        e.attrs.push(inst.instanceMatrix)
        if (inst.instanceColor) e.attrs.push(inst.instanceColor)
      }
      e.versions = new Float64Array(e.attrs.length + 4).fill(-1)
      changed = true
    }
    const versions = e.versions
    const attrs = e.attrs
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i] as THREE.BufferAttribute & THREE.InterleavedBufferAttribute
      const ver = a.isInterleavedBufferAttribute ? a.data.version : a.version
      if (versions[i] !== ver) {
        versions[i] = ver
        changed = true
      }
    }
    const n = attrs.length
    const index = geometry.index
    if (this.differs(versions, n, index ? index.version : -2)) changed = true
    if (this.differs(versions, n + 1, geometry.drawRange.start)) changed = true
    if (this.differs(versions, n + 2, geometry.drawRange.count)) changed = true
    if (this.differs(versions, n + 3, (mesh as THREE.InstancedMesh).count ?? -1)) changed = true
    return changed
  }

  private differs(store: Float64Array, i: number, value: number): boolean {
    if (store[i] === value) return false
    store[i] = value
    return true
  }

  /**
   * Did the material change since the last frame (worked out once a frame per material)? Its
   * version and its textures' versions are looked at every frame; all its colours, strengths and
   * texture placements every `FULL_EVERY` frames, each material in its own frame (reading them
   * all every frame cost more than half of what `static` saves; they are set when the stadium is
   * built and practically never change, and a change then shows a few frames later).
   */
  private materialChanged(material: THREE.Material): boolean {
    let e = this.materials.get(material)
    if (!e) {
      e = { frame: -1, changed: true, slot: this.materials.size % FULL_EVERY, version: material.version, values: new Float64Array(MATERIAL_VALUES).fill(NaN), textures: [], textureVersions: [] }
      this.materials.set(material, e)
      this.readAll(material, e)
      e.frame = this.frame
      e.changed = true
      return true
    }
    if (e.frame === this.frame) return e.changed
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
    if (this.frame % FULL_EVERY === e.slot && this.readAll(material, e)) changed = true
    e.changed = changed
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
  matrix: Float64Array
  material: THREE.Material | null
  geometry: THREE.BufferGeometry | null
  attrs: THREE.BufferAttribute[]
  versions: Float64Array
}

interface MaterialEntry {
  frame: number
  changed: boolean
  /** The frame (of every FULL_EVERY) in which all its values are read. */
  slot: number
  version: number
  values: Float64Array
  textures: THREE.Texture[]
  textureVersions: number[]
}

const RESCAN_FRAMES = 60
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
  // Node code of its own: uniforms that change without the material noticing.
  for (const key in mat) if (key.endsWith('Node') && mat[key] != null) return false
  return true
}
