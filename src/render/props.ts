import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { LITE_LEVEL } from './quality'
import { loadTrees, type TreeKit } from './trees'
import { loadCars, type CarShape } from './cars'

/*
 * The realistic scenery made in Blender: spectators (tools/blender/make_crowd.py), trees
 * (tools/blender/make_trees.py, see trees.ts), cars (tools/blender/make_cars.py, see cars.ts),
 * and more to come in this file's loader. Each kind is drawn as instanced meshes, so hundreds of
 * them cost a few draw calls. They load after the players; until then, at quality levels from LITE_LEVEL on and
 * with ?simpel, the older, simpler versions are built instead (the stadium is built again when
 * that changes, see main.ts).
 */

/** One spectator figure: frozen in its pose, with the cheer (arms up) as an offset per vertex. */
export interface CrowdFigure {
  geometry: THREE.BufferGeometry
  kind: 'male' | 'female'
  /** A child of about eleven. */
  kid: boolean
  pose: 'sit' | 'stand'
}

export interface Props {
  crowd: CrowdFigure[]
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

/** Load the realistic scenery (once). */
export async function loadProps(): Promise<void> {
  if (loaded) return
  const base = `${import.meta.env.BASE_URL}models/env/`
  const loader = new GLTFLoader()
  const [crowd, trees, cars] = await Promise.all([loader.loadAsync(`${base}crowd.glb`), loadTrees(loader, base), loadCars(loader, `${base}cars.glb`)])
  const figures: CrowdFigure[] = []
  crowd.scene.traverse((o) => {
    const mesh = o as THREE.Mesh
    // crowd_<male|female|kid|kidgirl>[_long]_<sit|sit2|stand>
    const m = /^crowd_(male|female|kid|kidgirl)(?:_long)?_(sit|stand)/.exec(mesh.name)
    if (!mesh.isMesh || !m) return
    const kid = m[1].startsWith('kid')
    const kind = m[1] === 'female' || m[1] === 'kidgirl' ? 'female' : 'male'
    figures.push({ geometry: crowdGeometry(mesh.geometry), kind, kid, pose: m[2] as 'sit' | 'stand' })
  })
  if (!figures.length) throw new Error('crowd.glb has no figures')
  loaded = { crowd: figures, trees, cars }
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
  g.computeBoundingSphere()
  return g
}
