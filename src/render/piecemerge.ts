import * as THREE from 'three'
import { GFX } from './gfx'
import { OWN_MATERIALS } from './realbody'
import { aoNode, INSIDE, litColor, litEmissive } from './playerlight'

/*
 * The plain pieces of a full-detail realistic player as one mesh (WebGPU).
 *
 * A field player's glove and socks, and a keeper's pads, kickers, blocker, glove and helmet, are
 * each a skinned mesh with a plain standard material of its own: a colour, a roughness, maybe a
 * metal look and the fluo glow, no textures. On WebGPU every skinned mesh costs about 13 µs of the
 * processor's time per pass, so these 2 (field player) to 9 (keeper) draws are merged into one or
 * two (one per face side: single- or double-sided). Each vertex carries its piece's colour, glow,
 * roughness and metalness, and the material reads them: the same values into the same standard
 * lighting, so the same picture. The rain's wet look (wetness.ts changes the material's colour and
 * roughness) is applied per piece in the material, exactly as it was to each piece.
 *
 * Textured pieces (shoes, hair), the kit and the skin (node materials) stay as they are.
 * WebGL draws each piece more cheaply and keeps the separate pieces.
 */

/** The merged meshes keep the names of their pieces here (the shadow stand-in matches them by name). */
export const PIECES_KEY = 'pieces'

/** The merged geometry per set of pieces and their looks (shared by players dressed alike). */
const geometries = new Map<string, THREE.BufferGeometry>()

/** How a piece looks: colour (linear), glow (linear, times its strength), roughness, metalness. */
type Look = [number, number, number, number, number, number, number, number]

/** Merge the plain skinned pieces of a dressed full-detail body under `root`, leaving out `keep`. */
export function mergePlainPieces(root: THREE.Object3D, keep: Set<THREE.Object3D>): void {
  if (!GFX.webgpu || !GFX.gpu || !GFX.tsl) return
  const groups = new Map<THREE.Side, { mesh: THREE.SkinnedMesh; look: Look }[]>()
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh || keep.has(mesh) || !mesh.visible || mesh.layers.mask !== 1) return
    const look = plainLook(mesh.material)
    if (!look || !mergeable(mesh.geometry)) return
    const side = (mesh.material as THREE.Material).side
    const list = groups.get(side) ?? []
    if (list.length && !sameFrame(list[0].mesh, mesh)) return
    list.push({ mesh, look })
    groups.set(side, list)
  })
  for (const [side, pieces] of groups) {
    if (pieces.length < 2) continue
    const base = pieces[0].mesh
    const key = `${side}|${pieces.map((p) => `${p.mesh.geometry.uuid}:${p.look.join(',')}`).join('|')}`
    let geometry = geometries.get(key)
    if (!geometry) {
      geometry = mergeGeometry(pieces.map((p) => p.mesh.geometry), pieces.map((p) => p.look))
      geometries.set(key, geometry)
    }
    const merged = new THREE.SkinnedMesh(geometry, material(side))
    merged.name = `pieces_${side}`
    merged.userData[PIECES_KEY] = pieces.map((p) => p.mesh.name)
    merged.position.copy(base.position)
    merged.quaternion.copy(base.quaternion)
    merged.scale.copy(base.scale)
    merged.bindMode = base.bindMode
    merged.bind(base.skeleton, base.bindMatrix)
    merged.frustumCulled = base.frustumCulled
    merged.castShadow = pieces.some((p) => p.mesh.castShadow)
    merged.receiveShadow = pieces.some((p) => p.mesh.receiveShadow)
    base.parent?.add(merged)
    for (const { mesh } of pieces) mesh.removeFromParent()
  }
}

/** A plain standard material's look, or null when it has more than plain values. */
function plainLook(material: THREE.Material | THREE.Material[]): Look | null {
  if (Array.isArray(material)) return null
  const m = material as THREE.MeshStandardMaterial & { isNodeMaterial?: boolean }
  if (m.type !== 'MeshStandardMaterial' || m.isNodeMaterial) return null
  if (m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) return null
  // A darker inside (a skirt, playerlight.ts INSIDE): drawn on its own.
  if (m.userData[INSIDE] !== undefined) return null
  const d = DEFAULTS
  // Anything but colour, glow, roughness and metalness must be as on a new material.
  if (m.map || m.normalMap || m.bumpMap || m.roughnessMap || m.metalnessMap || m.emissiveMap || m.alphaMap || m.aoMap || m.lightMap || m.envMap || m.displacementMap) return null
  if (m.transparent || m.opacity !== 1 || m.alphaTest !== 0 || m.alphaToCoverage || m.vertexColors || m.flatShading || m.wireframe) return null
  if (m.envMapIntensity !== d.envMapIntensity || m.fog !== d.fog || !m.depthWrite || !m.depthTest || !m.colorWrite || m.blending !== d.blending || m.polygonOffset || !m.toneMapped || m.dithering) return null
  if (m.shadowSide !== d.shadowSide || m.clippingPlanes !== d.clippingPlanes || m.premultipliedAlpha) return null
  const e = m.emissiveIntensity
  return [m.color.r, m.color.g, m.color.b, m.emissive.r * e, m.emissive.g * e, m.emissive.b * e, m.roughness, m.metalness]
}
const DEFAULTS = new THREE.MeshStandardMaterial()

function sameFrame(a: THREE.SkinnedMesh, b: THREE.SkinnedMesh): boolean {
  return a.parent === b.parent && a.skeleton === b.skeleton && a.bindMode === b.bindMode && a.matrix.equals(b.matrix) && a.bindMatrix.equals(b.bindMatrix)
}

function mergeable(g: THREE.BufferGeometry): boolean {
  const a = g.attributes
  return !!g.index && !!a.position && !!a.normal && !!a.skinIndex && !!a.skinWeight && Object.keys(g.morphAttributes).length === 0
}

/** One geometry of the pieces; each vertex has its piece's look in `pieceLook` (8 numbers). */
function mergeGeometry(parts: THREE.BufferGeometry[], looks: Look[]): THREE.BufferGeometry {
  let vertices = 0
  let indices = 0
  for (const g of parts) {
    vertices += g.attributes.position.count
    indices += (g.index as THREE.BufferAttribute).count
  }
  const position = new Float32Array(vertices * 3)
  const normal = new Float32Array(vertices * 3)
  const skinIndex = new Uint16Array(vertices * 4)
  const skinWeight = new Float32Array(vertices * 4)
  const look = new Float32Array(vertices * 8)
  const ao = new Float32Array(vertices).fill(1)
  const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices)
  let v0 = 0
  let i0 = 0
  parts.forEach((g, k) => {
    const a = g.attributes
    const n = a.position.count
    for (let i = 0; i < n; i++) {
      const v = v0 + i
      position[v * 3] = a.position.getX(i)
      position[v * 3 + 1] = a.position.getY(i)
      position[v * 3 + 2] = a.position.getZ(i)
      normal[v * 3] = a.normal.getX(i)
      normal[v * 3 + 1] = a.normal.getY(i)
      normal[v * 3 + 2] = a.normal.getZ(i)
      for (let c = 0; c < 4; c++) {
        skinIndex[v * 4 + c] = a.skinIndex.getComponent(i, c)
        skinWeight[v * 4 + c] = a.skinWeight.getComponent(i, c)
      }
      look.set(looks[k], v * 8)
      if (a._ao) ao[v] = a._ao.getX(i)
    }
    const idx = g.index as THREE.BufferAttribute
    for (let i = 0; i < idx.count; i++) index[i0 + i] = idx.getX(i) + v0
    v0 += n
    i0 += idx.count
  })
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4))
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4))
  // One vertex buffer for the looks (WebGPU allows 8 per mesh).
  const buf = new THREE.InterleavedBuffer(look, 8)
  geo.setAttribute('pieceColor', new THREE.InterleavedBufferAttribute(buf, 3, 0))
  geo.setAttribute('pieceGlow', new THREE.InterleavedBufferAttribute(buf, 3, 3))
  geo.setAttribute('piecePbr', new THREE.InterleavedBufferAttribute(buf, 2, 6))
  geo.setAttribute('_ao', new THREE.BufferAttribute(ao, 1))
  geo.setIndex(new THREE.BufferAttribute(index, 1))
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return geo
}

/**
 * The standard material reading each vertex's look. Its own colour (white) and roughness (1) are
 * only there for the rain (wetness.ts): it multiplies the colour by 0.85 and sets the roughness to
 * max(0.24, 0.6 × roughness), which this applies to each piece's own roughness, as it did per piece.
 * A new material per body, as each piece had its own (wetness.ts keeps the dry values per material).
 */
function material(side: THREE.Side): THREE.Material {
  const gpu = GFX.gpu as NonNullable<typeof GFX.gpu>
  const m = new gpu.MeshStandardNodeMaterial({ side, color: 0xffffff, roughness: 1, metalness: 0 })
  // The same nodes for every body: WebGPU three.js keys a program on its nodes' identities, so
  // nodes made per body built the programs again for every new player (see realbody.ts kitNodes).
  graph ??= pieceNodes()
  m.colorNode = graph.color
  m.roughnessNode = graph.roughness
  m.metalnessNode = graph.metalness
  m.emissiveNode = graph.emissive
  m.aoNode = aoNode()
  OWN_MATERIALS.add(m)
  return m
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let graph: { color: any; roughness: any; metalness: any; emissive: any } | null = null
function pieceNodes(): NonNullable<typeof graph> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const T = GFX.tsl as any
  const pbr = T.attribute('piecePbr', 'vec2')
  // Dry: the material's roughness is 1 and each piece keeps its own. Wet: as wetness.ts does per
  // material, max(0.24, roughness × 0.6), with 0.6 from the material's (wet) roughness.
  const wet = pbr.x.mul(T.materialRoughness)
  return {
    color: litColor(T.attribute('pieceColor', 'vec3').mul(T.materialColor)),
    roughness: T.select(T.materialRoughness.lessThan(1), T.max(0.24, wet), pbr.x),
    metalness: pbr.y,
    emissive: litEmissive(T.attribute('pieceGlow', 'vec3')),
  }
}
