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
    figures.push({ geometry: crowdGeometry(mesh.geometry), kind, kid, pose: m[2] as 'sit' | 'stand' })
  })
  if (!figures.length) throw new Error('crowd.glb has no figures')
  const sideline: SideFigure[] = []
  side.scene.traverse((o) => {
    const mesh = o as THREE.Mesh
    // side_<male|female|kid|kidgirl>[_long]_<pose>
    const m = /^side_(male|female|kid|kidgirl)(?:_long)?_(sit|stand|fold|hips|table|kneel)/.exec(mesh.name)
    if (!mesh.isMesh || !m) return
    sideline.push({ geometry: crowdGeometry(mesh.geometry), body: m[1] as SideFigure['body'], pose: m[2] as SideFigure['pose'] })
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
  g.computeBoundingSphere()
  return g
}
