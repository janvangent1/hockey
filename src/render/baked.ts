import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { followSurface } from './surfaces'
import { GFX } from './gfx'

/*
 * Baked shading for the club buildings: soft shadow in corners, under overhangs and at the foot of
 * walls (ambient occlusion), worked out once in Blender and shipped as a texture. In the game it is
 * one extra texture read per pixel: no shadow pass, nothing computed per frame.
 *
 * The buildings cast no real-time shadows (too costly), so plain ambient occlusion, which only
 * dims the sky light, would hardly show next to the sun. The file therefore holds 1 - occlusion
 * and is used as a light map with negative strength: it takes the same amount of light away under
 * a canopy whether the sun shines there or not. A light map is supported by the WebGL and WebGPU
 * renderers and by the cheap (Lambert) materials alike, without shader changes.
 *
 * The buildings are still made in code (club.ts). A group marked `userData.bake = '<id>'` is merged
 * on its own; its large opaque parts are exported (dev only, `exportBakeGroups`), Blender lays out
 * a second set of texture coordinates and bakes the occlusion (tools/blender/bake_ao.py), and the
 * result comes back as public/models/env/<id>.glb (the same geometry with those coordinates),
 * <id>_shade.webp (the shading) and <id>.json (the signature of the geometry it was baked from).
 *
 * At load, the baked meshes take the place of the merged ones, with the game's own materials plus
 * the shading. Only when the signature still matches: change a building in club.ts and the baked
 * file no longer fits, so the plain version stays until it is baked again (npm run bake:env).
 */

const BASE = `${import.meta.env.BASE_URL}models/env/`

/** Parts thinner than this (average triangle area, m²) are left out: rails, mullions, steps. */
const MIN_AREA = 0.05

/** The merged parts of a baked group that get shading: opaque, plain-mesh, large enough. */
export function bakeParts(group: THREE.Object3D): THREE.Mesh[] {
  const parts: THREE.Mesh[] = []
  for (const c of group.children) {
    const m = c as THREE.Mesh
    if (!m.isMesh || Array.isArray(m.material) || (m as THREE.InstancedMesh).isInstancedMesh) continue
    const mat = m.material as THREE.Material
    if (mat.transparent || !(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) continue
    const pos = m.geometry.attributes.position
    if (!pos || m.geometry.index) continue
    if (area(m.geometry) / (pos.count / 3) < MIN_AREA) continue
    parts.push(m)
  }
  return parts
}

function area(g: THREE.BufferGeometry): number {
  const p = g.attributes.position
  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const c = new THREE.Vector3()
  let sum = 0
  for (let i = 0; i + 2 < p.count; i += 3) {
    a.fromBufferAttribute(p, i)
    b.fromBufferAttribute(p, i + 1).sub(a)
    c.fromBufferAttribute(p, i + 2).sub(a)
    sum += b.cross(c).length() / 2
  }
  return sum
}

/** What the baked file must match: per part its index, vertex count and rounded bounds. */
export function bakeSignature(parts: THREE.Mesh[], group: THREE.Object3D): string {
  const text = parts
    .map((m) => {
      const g = m.geometry
      g.computeBoundingBox()
      const b = g.boundingBox as THREE.Box3
      const r = (v: number) => v.toFixed(1)
      return `${group.children.indexOf(m)}:${g.attributes.position.count}:${r(b.min.x)},${r(b.min.y)},${r(b.min.z)},${r(b.max.x)},${r(b.max.y)},${r(b.max.z)}`
    })
    .join('|')
  // FNV-1a, enough to tell one layout from another.
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

const loader = new GLTFLoader()
const textures = new THREE.TextureLoader()

/**
 * Put the baked version of a group in place when its files fit (see the module comment). Fails
 * quietly: without the files, or with a stale bake, the plain merged meshes simply stay.
 * `strength`: how much light (irradiance) a fully enclosed corner loses, set by the venue's light.
 */
export async function applyBake(group: THREE.Group, id: string, strength: number): Promise<boolean> {
  const parts = bakeParts(group)
  if (!parts.length) return false
  const sig = bakeSignature(parts, group)
  try {
    const meta = (await (await fetch(`${BASE}${id}.json`, { cache: 'no-cache' })).json()) as { signature?: string }
    if (meta.signature !== sig) {
      if (import.meta.env.DEV) console.warn(`Baked shading for "${id}" is out of date (bake again: npm run bake:env).`)
      return false
    }
    const [gltf, shade] = await Promise.all([loader.loadAsync(`${BASE}${id}.glb`), textures.loadAsync(`${BASE}${id}_shade.webp`)])
    if (!group.parent) return false // the world was rebuilt meanwhile
    shade.flipY = false
    shade.channel = 1
    const byIndex = new Map<number, THREE.Mesh>()
    for (const m of parts) byIndex.set(group.children.indexOf(m), m)
    const baked: THREE.Mesh[] = []
    // The bake stands in world space (all buildings together); the group keeps local geometry.
    group.updateMatrixWorld(true)
    const toLocal = group.matrixWorld.clone().invert()
    const rel = new THREE.Matrix4()
    gltf.scene.updateMatrixWorld(true)
    gltf.scene.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      const name = (mesh.material as THREE.Material).name
      const index = Number(/^bake_(\d+)$/.exec(name)?.[1] ?? NaN)
      const live = byIndex.get(index)
      if (!live || !mesh.geometry.attributes.uv1) return
      // The game's material (its photo texture, colour and roughness), plus the baked shading.
      const source = live.material as THREE.MeshStandardMaterial
      const mat = source.clone()
      followSurface(source, mat)
      // Not on the cheap material under WebGPU (see setDetail in world.ts): it would turn black.
      mat.lightMap = GFX.webgpu && !mat.isMeshStandardMaterial ? null : shade
      mat.lightMapIntensity = -strength
      const geo = mesh.geometry.clone().applyMatrix4(rel.multiplyMatrices(toLocal, mesh.matrixWorld))
      const out = new THREE.Mesh(geo, mat)
      out.receiveShadow = true
      out.name = `baked ${id} ${index}`
      baked.push(out)
      byIndex.delete(index)
    })
    // All parts must be there, or none: a half-baked building would show seams.
    if (byIndex.size) return false
    for (const m of parts) group.remove(m)
    for (const m of baked) group.add(m)
    return true
  } catch {
    return false
  }
}

/**
 * Dev only: the large opaque parts of every baked group as GLB files for Blender (base64), with the
 * signature they must keep. Used by tools/bake-export.mjs through the headless browser.
 */
export async function exportBakeGroups(root: THREE.Object3D): Promise<Record<string, { glb: string; signature: string }>> {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
  const exporter = new GLTFExporter()
  const out: Record<string, { glb: string; signature: string }> = {}
  const groups: THREE.Group[] = []
  root.traverse((o) => {
    if (typeof o.userData.bake === 'string') groups.push(o as THREE.Group)
  })
  for (const group of groups) {
    const parts = bakeParts(group)
    const scene = new THREE.Scene()
    group.updateMatrixWorld(true)
    for (const m of parts) {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', m.geometry.attributes.position)
      g.setAttribute('normal', m.geometry.attributes.normal)
      g.setAttribute('uv', m.geometry.attributes.uv)
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ name: `bake_${group.children.indexOf(m)}` }))
      mesh.name = `bake_${group.children.indexOf(m)}`
      // Placed where the group stands, so Blender sees all buildings together.
      group.matrixWorld.decompose(mesh.position, mesh.quaternion, mesh.scale)
      scene.add(mesh)
    }
    const glb = (await exporter.parseAsync(scene, { binary: true })) as ArrayBuffer
    let bin = ''
    const bytes = new Uint8Array(glb)
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    out[group.userData.bake as string] = { glb: btoa(bin), signature: bakeSignature(parts, group) }
  }
  return out
}
