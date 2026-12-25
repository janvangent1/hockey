import * as THREE from 'three'
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

/*
 * The realistic broad-leaved trees made in Blender (tools/blender/make_trees.py): a lime, a plane,
 * an oak and a Lombardy poplar, each as a near version (about 1000 triangles, round the pitch)
 * and a far version (about 170, across the canal). Club.ts plants placeholders where the trees
 * stand (`treeMarker`); `instanceTrees` then turns all of them into one instanced mesh per
 * species, version and material: a few dozen draw calls for some 700 trees.
 */

export const TREE_SPECIES = ['lime', 'plane', 'oak', 'poplar'] as const
export type TreeSpecies = (typeof TREE_SPECIES)[number]

interface TreeModel {
  bark: THREE.BufferGeometry
  leaves: THREE.BufferGeometry
}

export interface TreeKit {
  near: Record<TreeSpecies, TreeModel>
  far: Record<TreeSpecies, TreeModel>
  barkMap: THREE.Texture
  leafMap: THREE.Texture
}

/** Load trees.glb: the geometries and the two textures. */
export async function loadTrees(loader: GLTFLoader, base: string): Promise<TreeKit> {
  const gltf = await loader.loadAsync(`${base}trees.glb`)
  const found = new Map<string, THREE.Mesh>()
  gltf.scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) found.set(o.name, o as THREE.Mesh)
  })
  const get = (name: string): THREE.Mesh => {
    const m = found.get(name)
    if (!m) throw new Error(`trees.glb has no ${name}`)
    return m
  }
  const models = (far: boolean) =>
    Object.fromEntries(
      TREE_SPECIES.map((s) => {
        const v = far ? `${s}_far` : s
        return [s, { bark: get(`tree_${v}_bark`).geometry, leaves: twoSided(get(`tree_${v}_leaves`).geometry) }]
      }),
    ) as Record<TreeSpecies, TreeModel>
  const mapOf = (name: string): THREE.Texture => {
    const map = (get(name).material as THREE.MeshStandardMaterial).map
    if (!map) throw new Error(`trees.glb: ${name} has no texture`)
    return map
  }
  return { near: models(false), far: models(true), barkMap: mapOf('tree_lime_bark'), leafMap: coverageMips(mapOf('tree_lime_leaves'), LEAF_ALPHA_TEST) }
}

/** Leaves are drawn where the texture's alpha is above this. */
const LEAF_ALPHA_TEST = 0.5

/**
 * The leaf texture with mipmaps that keep the leaves' coverage. Plain mipmaps average the alpha,
 * so at a distance most of a sprig falls under the alpha test and the crowns thin out into a
 * few sticks; here the alpha of each smaller level is raised until as large a share of every
 * sprig (atlas quarter) passes the test as at full size (I. Castaño, "Computing alpha mipmaps").
 */
function coverageMips(src: THREE.Texture, threshold: number): THREE.Texture {
  const image = src.image as CanvasImageSource & { width: number; height: number }
  let w = image.width
  let h = image.height
  const first = document.createElement('canvas')
  first.width = w
  first.height = h
  const g = first.getContext('2d', { willReadFrequently: true })
  if (!g || w !== h || w & (w - 1)) return src
  g.drawImage(image, 0, 0)
  let data = Float32Array.from(g.getImageData(0, 0, w, h).data, (v) => v / 255)
  const cut = threshold
  /** Share of each quarter's pixels whose alpha (times `scale`) passes the test. */
  const coverage = (d: Float32Array, size: number, scale: number): number[] => {
    const out = [0, 0, 0, 0]
    const half = size / 2
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (d[(y * size + x) * 4 + 3] * scale > cut) out[(y >= half ? 2 : 0) + (x >= half ? 1 : 0)]++
      }
    }
    return out.map((n) => n / (half * half))
  }
  const target = coverage(data, w, 1)
  const mips: HTMLCanvasElement[] = [first]
  while (w > 1) {
    // Halve: the average of each 2 x 2 block.
    const nw = w >> 1
    const next = new Float32Array(nw * nw * 4)
    for (let y = 0; y < nw; y++) {
      for (let x = 0; x < nw; x++) {
        for (let c = 0; c < 4; c++) {
          const at = (yy: number, xx: number) => data[(yy * w + xx) * 4 + c]
          next[(y * nw + x) * 4 + c] = (at(2 * y, 2 * x) + at(2 * y, 2 * x + 1) + at(2 * y + 1, 2 * x) + at(2 * y + 1, 2 * x + 1)) / 4
        }
      }
    }
    data = next
    w = nw
    h = nw
    // Per quarter, the alpha scale (1 to 4) that brings its coverage back: found by halving.
    const scales = [1, 1, 1, 1]
    if (w >= 4) {
      for (let q = 0; q < 4; q++) {
        let lo = 1
        let hi = 4
        for (let k = 0; k < 10; k++) {
          const mid = (lo + hi) / 2
          if (coverage(data, w, mid)[q] < target[q]) lo = mid
          else hi = mid
        }
        scales[q] = (lo + hi) / 2
      }
    }
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const cg = c.getContext('2d')!
    const img = cg.createImageData(w, h)
    const half = w / 2
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        const q = w >= 4 ? (y >= half ? 2 : 0) + (x >= half ? 1 : 0) : 0
        img.data[i] = data[i] * 255
        img.data[i + 1] = data[i + 1] * 255
        img.data[i + 2] = data[i + 2] * 255
        img.data[i + 3] = Math.min(1, data[i + 3] * scales[q]) * 255
      }
    }
    cg.putImageData(img, 0, 0)
    mips.push(c)
  }
  const tex = new THREE.Texture(first)
  tex.mipmaps = mips
  tex.generateMipmaps = false
  tex.flipY = src.flipY
  tex.colorSpace = src.colorSpace
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}

/**
 * The leaf cards with a back face: every triangle again, the other way round, on the same
 * vertices. Drawn one-sided, both faces then keep the normal bent outward from the crown (a
 * double-sided material turns it inward on the back face, and the crown goes dark in patches).
 */
function twoSided(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  for (const name of ['position', 'normal', 'uv', 'color']) {
    const a = src.getAttribute(name)
    if (a) g.setAttribute(name, a)
  }
  const index = src.index ? Array.from(src.index.array as ArrayLike<number>) : [...Array(src.attributes.position.count).keys()]
  const both = new Uint32Array(index.length * 2)
  both.set(index)
  for (let i = 0; i < index.length; i += 3) {
    both[index.length + i] = index[i]
    both[index.length + i + 1] = index[i + 2]
    both[index.length + i + 2] = index[i + 1]
  }
  g.setIndex(new THREE.BufferAttribute(both, 1))
  g.computeBoundingSphere()
  return g
}

/** What a placeholder stands for. */
interface TreeSpot {
  species: TreeSpecies
  far: boolean
  /** Leaf colour of this tree: multiplies the texture. */
  tint: THREE.Color
}

/**
 * A placeholder for one tree, to be positioned, turned and scaled like any object and added to
 * the stadium; `instanceTrees` replaces it. `stretch`: height over width (about 1).
 */
export function treeMarker(species: TreeSpecies, far: boolean, tint: THREE.Color, stretch = 1): THREE.Object3D {
  const o = new THREE.Object3D()
  o.userData.tree = { species, far, tint } satisfies TreeSpot
  o.userData.stretch = stretch
  return o
}

/** Replace every tree placeholder under `root` by instanced meshes. */
export function instanceTrees(root: THREE.Group, kit: TreeKit): void {
  root.updateMatrixWorld(true)
  const toLocal = root.matrixWorld.clone().invert()
  const groups = new Map<string, { spot: TreeSpot; matrices: THREE.Matrix4[]; tints: THREE.Color[] }>()
  const markers: THREE.Object3D[] = []
  const stretch = new THREE.Matrix4()
  root.traverse((o) => {
    const spot = o.userData.tree as TreeSpot | undefined
    if (!spot) return
    markers.push(o)
    const key = `${spot.species}|${spot.far}`
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { spot, matrices: [], tints: [] }))
    const s = o.userData.stretch as number
    stretch.makeScale(1 / Math.sqrt(s), s, 1 / Math.sqrt(s))
    g.matrices.push(new THREE.Matrix4().multiplyMatrices(toLocal, o.matrixWorld).multiply(stretch))
    g.tints.push(spot.tint)
  })
  for (const m of markers) m.parent?.remove(m)
  if (!groups.size) return

  // Fresh copies of the textures for every stadium: disposing the stadium disposes them.
  const barkMap = kit.barkMap.clone()
  const leafMap = kit.leafMap.clone()
  leafMap.anisotropy = 4
  const bark = new THREE.MeshStandardMaterial({ map: barkMap, vertexColors: true, roughness: 0.95 })
  bark.name = 'treeBark'
  const leaves = new THREE.MeshStandardMaterial({ map: leafMap, vertexColors: true, roughness: 0.8, alphaTest: LEAF_ALPHA_TEST })
  leaves.name = 'treeLeaves'
  for (const { spot, matrices, tints } of groups.values()) {
    const model = (spot.far ? kit.far : kit.near)[spot.species]
    for (const [geometry, material] of [[model.bark, bark], [model.leaves, leaves]] as const) {
      const mesh = new THREE.InstancedMesh(geometry, material, matrices.length)
      matrices.forEach((m, i) => mesh.setMatrixAt(i, m))
      if (material === leaves) tints.forEach((c, i) => mesh.setColorAt(i, c))
      mesh.computeBoundingSphere()
      mesh.name = `trees_${spot.species}${spot.far ? '_far' : ''}_${material === leaves ? 'leaves' : 'bark'}`
      // Scenery: no real-time shadows (world.ts keeps them for the goals only).
      mesh.castShadow = false
      mesh.receiveShadow = false
      root.add(mesh)
    }
  }
}
