import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { LITE_LEVEL } from './quality'
import { loadTrees, type TreeKit } from './trees'
import { loadCars, type CarShape } from './cars'

/*
 * The realistic scenery made in Blender: spectators (tools/blender/make_crowd.py), the people
 * along the side-line (tools/blender/make_sideline.py, see sideline.ts), trees
 * (tools/blender/make_trees.py, see trees.ts), cars (tools/blender/make_cars.py, see cars.ts),
 * and more to come in this file's loader. Each kind is drawn as instanced meshes, so hundreds of
 * them cost a few draw calls. They load after the players; until then, at quality levels from LITE_LEVEL on and
 * with ?simpel, the older, simpler versions are built instead (the stadium is built again when
 * that changes, see stage.ts).
 */

/** One spectator figure: frozen in its pose, with the cheer (arms up) as an offset per vertex. */
export interface CrowdFigure {
  geometry: THREE.BufferGeometry
  kind: 'male' | 'female'
  /** A child of about eleven. */
  kid: boolean
  pose: 'sit' | 'stand'
}

/** One person along the side-line (tools/blender/make_sideline.py): the same make as the spectators. */
export interface SideFigure {
  geometry: THREE.BufferGeometry
  body: 'male' | 'female' | 'kid' | 'kidgirl'
  pose: 'sit' | 'stand' | 'fold' | 'hips' | 'table' | 'kneel'
}

export interface Props {
  crowd: CrowdFigure[]
  sideline: SideFigure[]
  trees: TreeKit
  cars: CarShape[]
}

let loaded: Props | null = null
let level = 0

/** The quality level the next stadium is built for. */
export function setPropsLevel(l: number): void {
  level = l
}

/** The realistic scenery, when it has loaded and the quality level allows it; else null. */
export function realProps(): Props | null {
  return level < LITE_LEVEL ? loaded : null
}

/** Load the realistic scenery (once); `onProgress` gets 0..1 as its files arrive. */
export async function loadProps(onProgress?: (fraction: number) => void): Promise<void> {
  if (loaded) return
  const base = `${import.meta.env.BASE_URL}models/env/`
  const manager = new THREE.LoadingManager()
  manager.onProgress = (_url, done, total) => onProgress?.(total > 0 ? done / total : 0)
  const loader = new GLTFLoader(manager)
  const [crowd, side, trees, cars] = await Promise.all([
    loader.loadAsync(`${base}crowd.glb`),
    loader.loadAsync(`${base}sideline.glb`),
    loadTrees(loader, base),
    loadCars(loader, `${base}cars.glb`),
  ])
  const figures: CrowdFigure[] = []
  crowd.scene.traverse((o) => {
    const mesh = o as THREE.Mesh
    // crowd_<male|female|kid|kidgirl>[_long]_<sit|sit2|stand>
    const m = /^crowd_(male|female|kid|kidgirl)(?:_long)?_(sit|stand)/.exec(mesh.name)
    if (!mesh.isMesh || !m) return
    const kid = m[1].startsWith('kid')
    const kind = m[1] === 'female' || m[1] === 'kidgirl' ? 'female' : 'male'
    const geometry = crowdGeometry(mesh.geometry)
    if (geometry.index) markFace(geometry)
    figures.push({ geometry, kind, kid, pose: m[2] as 'sit' | 'stand' })
  })
  if (!figures.length) throw new Error('crowd.glb has no figures')
  const sideline: SideFigure[] = []
  side.scene.traverse((o) => {
    const mesh = o as THREE.Mesh
    // side_<male|female|kid|kidgirl>[_long]_<pose>
    const m = /^side_(male|female|kid|kidgirl)(?:_long)?_(sit|stand|fold|hips|table|kneel)/.exec(mesh.name)
    if (!mesh.isMesh || !m) return
    const geometry = crowdGeometry(mesh.geometry)
    if (geometry.index) markFace(geometry)
    sideline.push({ geometry, body: m[1] as SideFigure['body'], pose: m[2] as SideFigure['pose'] })
  })
  loaded = { crowd: figures, sideline, trees, cars }
}

/**
 * The figure's geometry as the crowd shader wants it: the part and the occlusion (vertex colour)
 * as `aPart`, the cheer (the morph target, relative) as `aCheer`.
 */
function crowdGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', src.attributes.position)
  g.setAttribute('normal', src.attributes.normal)
  g.setAttribute('aPart', src.attributes.color)
  const cheer = src.morphAttributes.position?.[0]
  g.setAttribute('aCheer', cheer ?? new THREE.BufferAttribute(new Float32Array(src.attributes.position.count * 3), 3))
  if (src.index) g.setIndex(src.index)
  const out = g.index ? cutShoes(g) : g
  out.computeBoundingSphere()
  return out
}

/** Part codes of make_crowd.py (PARTS). */
const SKIN = 0
const SHOES = 4
/** A man's nose tip is this far below his crown (m); other heads in proportion. */
const NOSE_BELOW_TOP = 0.151

/**
 * A clean edge between the shoe and the leg: a triangle with corners in two parts blends their
 * colours, and those from the ankle up are long (white trainers turned the whole lower leg white).
 * Those triangles belong to the leg; the corners on the edge are there once for each part.
 */
function cutShoes(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const index = (g.index as THREE.BufferAttribute).array
  const part = g.attributes.aPart
  const codeOf = (v: number) => Math.floor(part.getX(v) * 8)
  /** The new vertices: which old one, and the part it belongs to. */
  const from: number[] = []
  const codes: number[] = []
  const known = new Map<number, number>()
  const out: number[] = []
  for (let i = 0; i < index.length; i += 3) {
    const t = [index[i], index[i + 1], index[i + 2]]
    const leg = t.map(codeOf).find((c) => c !== SHOES)
    for (const v of t) {
      const code = codeOf(v) === SHOES && leg !== undefined ? leg : codeOf(v)
      const key = v * 8 + code
      let at = known.get(key)
      if (at === undefined) {
        at = from.push(v) - 1
        codes.push(code)
        known.set(key, at)
      }
      out.push(at)
    }
  }
  const cut = new THREE.BufferGeometry()
  for (const name of Object.keys(g.attributes)) {
    const a = g.attributes[name]
    const size = a.itemSize
    const data = new Float32Array(from.length * size)
    from.forEach((v, i) => {
      for (let k = 0; k < size; k++) data[i * size + k] = a.getComponent(v, k)
      if (name === 'aPart') data[i * size] = (codes[i] + 0.5) / 8
    })
    cut.setAttribute(name, new THREE.BufferAttribute(data, size))
  }
  cut.setIndex(out)
  return cut
}

/**
 * Where each vertex is seen from the nose tip (aPart.z to the side, .w up, in metres on a man's
 * head): there the shader draws the eyes, eyebrows and mouth (crowdface.ts). The back of the head is
 * moved aside, so no face shows there.
 */
function markFace(g: THREE.BufferGeometry): void {
  const p = g.attributes.position
  const part = g.attributes.aPart as THREE.BufferAttribute
  let top = -Infinity
  for (let i = 0; i < p.count; i++) top = Math.max(top, p.getY(i))
  let nose = -1
  for (let i = 0; i < p.count; i++) {
    const own = Math.floor(part.getX(i) * 8) === SKIN && p.getY(i) > top - 0.2 && Math.abs(p.getX(i)) < 0.03
    if (own && (nose < 0 || p.getZ(i) > p.getZ(nose))) nose = i
  }
  const scale = nose < 0 ? 1 : NOSE_BELOW_TOP / (top - p.getY(nose))
  for (let i = 0; i < p.count; i++) {
    if (nose < 0) {
      part.setZ(i, 9)
      continue
    }
    const x = p.getX(i) * scale
    part.setZ(i, p.getZ(i) > p.getZ(nose) - 0.11 ? x : x < 0 ? x - 0.2 : x + 0.2)
    part.setW(i, (p.getY(i) - p.getY(nose)) * scale)
  }
}
