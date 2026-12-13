import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

const shared = new Map<string, THREE.MeshStandardMaterial>()

/**
 * Merge the child meshes of a group into one mesh, keeping each part's colour as vertex
 * colours. A stick or a shoe made of 4-5 parts then costs one draw call instead of five.
 * Only meshes with plain (untextured) standard materials are merged; others stay as they are.
 * Parts that give their own light (fluo, see glow.ts) can't keep that as a vertex colour: those
 * with the same material are merged into one mesh of their own, with that material.
 */
export function mergeParts(group: THREE.Object3D, roughness = 0.5): THREE.Mesh | null {
  group.updateMatrix()
  const geos: THREE.BufferGeometry[] = []
  const merged: THREE.Mesh[] = []
  let cast = false
  const glowing = new Map<THREE.Material, THREE.Mesh[]>()
  for (const child of [...group.children]) {
    const m = child as THREE.Mesh
    const mat = m.material as THREE.MeshStandardMaterial | undefined
    if (!m.isMesh || !mat || Array.isArray(mat) || mat.map || mat.transparent || (mat as THREE.MeshStandardMaterial).wireframe) continue
    if (mat.emissiveIntensity > 0 && mat.emissive && mat.emissive.getHex() !== 0) {
      glowing.set(mat, [...(glowing.get(mat) ?? []), m])
      continue
    }
    m.updateMatrix()
    const g = (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()).applyMatrix4(m.matrix)
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal'].includes(name)) g.deleteAttribute(name)
    const count = g.attributes.position.count
    const colors = new Float32Array(count * 3)
    const c = mat.color
    for (let i = 0; i < count; i++) {
      colors[i * 3] = c.r
      colors[i * 3 + 1] = c.g
      colors[i * 3 + 2] = c.b
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    geos.push(g)
    merged.push(m)
    cast ||= m.castShadow
  }
  for (const [mat, meshes] of glowing) {
    if (meshes.length < 2) continue
    const parts = meshes.map((m) => {
      m.updateMatrix()
      const g = (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()).applyMatrix4(m.matrix)
      for (const name of Object.keys(g.attributes)) if (!['position', 'normal'].includes(name)) g.deleteAttribute(name)
      return g
    })
    const geo = mergeGeometries(parts, false)
    if (!geo) continue
    for (const m of meshes) group.remove(m)
    const mesh = new THREE.Mesh(geo, mat)
    mesh.castShadow = meshes.some((m) => m.castShadow)
    group.add(mesh)
  }
  if (geos.length < 2) return null
  const geo = mergeGeometries(geos, false)
  if (!geo) return null
  for (const m of merged) group.remove(m)
  const key = `vc-${roughness}`
  let material = shared.get(key)
  if (!material) {
    material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness })
    shared.set(key, material)
  }
  const mesh = new THREE.Mesh(geo, material)
  mesh.castShadow = cast
  group.add(mesh)
  return mesh
}
