import * as THREE from 'three'
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { mulberry32 } from './world-common'

/*
 * Cars round the club. The realistic ones (tools/blender/make_cars.py: a hatchback, an estate and a
 * small SUV, each near and far) are drawn as instanced meshes, three per shape (paint in each car's
 * colour, glass, and the rest in their own vertex colours), so a few hundred cars cost a handful of
 * draw calls. Without them (not loaded yet, a low quality level, ?simpel) the older box cars are
 * built instead, and merged with the rest of the scenery.
 */

/** One version of a car shape: three geometries, each drawn with its own material. */
export interface CarParts {
  paint: THREE.BufferGeometry
  glass: THREE.BufferGeometry
  rest: THREE.BufferGeometry
}

export interface CarShape {
  name: string
  near: CarParts
  far: CarParts
}

/** Load cars.glb: the parts of each shape and version, the trim, tyres, rims and lights as one. */
export async function loadCars(loader: GLTFLoader, url: string): Promise<CarShape[]> {
  const gltf = await loader.loadAsync(url)
  const found = new Map<string, Map<string, THREE.BufferGeometry[]>>()
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh
    const m = /^car_([a-z]+)_(near|far)_([a-z]+)$/.exec(mesh.name)
    if (!mesh.isMesh || !m) return
    const key = `${m[1]}|${m[2]}`
    const parts = found.get(key) ?? new Map<string, THREE.BufferGeometry[]>()
    const part = m[3] === 'paint' || m[3] === 'glass' ? m[3] : 'rest'
    parts.set(part, [...(parts.get(part) ?? []), carGeometry(mesh.geometry)])
    found.set(key, parts)
  })
  const version = (name: string, lod: string): CarParts => {
    const parts = found.get(`${name}|${lod}`)
    const get = (part: string) => {
      const list = parts?.get(part)
      const g = list && (list.length === 1 ? list[0] : mergeGeometries(list, false))
      if (!g) throw new Error(`cars.glb: no ${part} for ${name} ${lod}`)
      g.computeBoundingSphere()
      return g
    }
    return { paint: get('paint'), glass: get('glass'), rest: get('rest') }
  }
  const names = [...new Set([...found.keys()].map((k) => k.split('|')[0]))].sort()
  if (!names.length) throw new Error('cars.glb has no cars')
  return names.map((name) => ({ name, near: version(name, 'near'), far: version(name, 'far') }))
}

/** Position, normal and the vertex colour as plain rgb floats (the same layout for every part). */
function carGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', src.attributes.position)
  g.setAttribute('normal', src.attributes.normal)
  const c = src.attributes.color
  const n = src.attributes.position.count
  const rgb = new Float32Array(n * 3).fill(1)
  if (c) for (let i = 0; i < n; i++) rgb.set([c.getX(i), c.getY(i), c.getZ(i)], i * 3)
  g.setAttribute('color', new THREE.BufferAttribute(rgb, 3))
  g.setIndex(src.index ? Array.from(src.index.array) : null)
  return g
}

/**
 * Paint colours of the cars (sRGB) and how often each is seen. As on the aerial photos of the club
 * and the European sales figures: mostly black, greys and white, some blue, little red.
 */
export const CAR_PAINTS = [0xe9e9e6, 0x17181b, 0x8d939a, 0x34507a, 0x8e2a28, 0x4b5057, 0xb9bdc1, 0x1f2a40]
const PAINT_SHARE = [0.2, 0.24, 0.12, 0.03, 0.02, 0.18, 0.14, 0.07]

/** A paint (index in CAR_PAINTS) for a random number in [0, 1), the common colours more often. */
export function carPaint(r: number): number {
  for (let i = 0; i < PAINT_SHARE.length; i++) {
    r -= PAINT_SHARE[i]
    if (r < 0) return i
  }
  return 0
}

/** How often each shape is seen. */
const SHAPE_SHARE: Record<string, number> = { hatch: 0.38, estate: 0.27, suv: 0.28, van: 0.07 }

interface Spot {
  shape: number
  far: boolean
  matrix: THREE.Matrix4
  paint: number
}

/** A car that drives: move `obj` (position, rotation) and call `CarLot.sync` every frame. */
export interface MovingCar {
  obj: THREE.Object3D
}

/**
 * Places the cars: the realistic ones when `shapes` is given, else the older box cars made by
 * `old`. Call `finish` once all are placed.
 */
export class CarLot {
  private readonly spots = new Map<THREE.Object3D, Spot[]>()
  private readonly moving: { parent: THREE.Object3D; obj: THREE.Object3D; spot: Spot }[] = []
  private readonly drivers: { mesh: THREE.InstancedMesh; cars: { obj: THREE.Object3D; index: number }[] }[] = []
  // Own random numbers, so the rest of the scenery comes out the same with either kind of car.
  private readonly rand = mulberry32(77)
  private materials: { paint: THREE.Material; glass: THREE.Material; rest: THREE.Material } | null = null

  constructor(
    private readonly shapes: CarShape[] | null,
    private readonly old: (paint: number) => THREE.Group,
  ) {}

  /**
   * A parked car at (x, z), its nose turned `rot` from +x (as Object3D.rotation.y), in paint
   * `paint` (index in CAR_PAINTS). `far`: the cheap version (across the water).
   */
  add(parent: THREE.Object3D, x: number, z: number, rot: number, paint: number, far = false): void {
    if (!this.shapes) {
      const c = this.old(paint)
      c.rotation.y = rot
      c.position.set(x, 0, z)
      parent.add(c)
      return
    }
    const spot = this.spot(x, z, rot + (this.rand() - 0.5) * 0.05, paint, far)
    const list = this.spots.get(parent) ?? []
    list.push(spot)
    this.spots.set(parent, list)
  }

  /** A car that drives (moved by the caller, see MovingCar). */
  addMoving(parent: THREE.Object3D, x: number, z: number, rot: number, paint: number): MovingCar {
    if (!this.shapes) {
      const c = this.old(paint)
      c.rotation.y = rot
      c.position.set(x, 0, z)
      c.traverse((o) => (o.userData.dynamic = true))
      parent.add(c)
      return { obj: c }
    }
    const obj = new THREE.Object3D()
    obj.position.set(x, 0, z)
    obj.rotation.y = rot
    this.moving.push({ parent, obj, spot: this.spot(x, z, rot, paint, false) })
    return { obj }
  }

  /** Make the instanced meshes (realistic cars only). */
  finish(): void {
    const shapes = this.shapes
    if (!shapes) return
    for (const [parent, spots] of this.spots) {
      for (let s = 0; s < shapes.length; s++) {
        for (const far of [false, true]) {
          const mine = spots.filter((p) => p.shape === s && p.far === far)
          if (!mine.length) continue
          for (const mesh of this.meshes(far ? shapes[s].far : shapes[s].near, mine)) {
            mesh.computeBoundingSphere()
            parent.add(mesh)
          }
        }
      }
    }
    for (let s = 0; s < shapes.length; s++) {
      const mine = this.moving.filter((m) => m.spot.shape === s)
      if (!mine.length) continue
      for (const mesh of this.meshes(shapes[s].near, mine.map((m) => m.spot))) {
        // Moved every frame, never merged; `sync` keeps the sphere round them, for the culling.
        mesh.computeBoundingSphere()
        mesh.userData.dynamic = true
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
        mine[0].parent.add(mesh)
        this.drivers.push({ mesh, cars: mine.map((m, index) => ({ obj: m.obj, index })) })
      }
    }
  }

  /** Copy the moving cars' places into their instances (realistic cars; the old ones move themselves). */
  sync(): void {
    for (const d of this.drivers) {
      for (const c of d.cars) {
        c.obj.updateMatrix()
        d.mesh.setMatrixAt(c.index, c.obj.matrix)
      }
      d.mesh.instanceMatrix.needsUpdate = true
      d.mesh.computeBoundingSphere()
    }
  }

  private spot(x: number, z: number, rot: number, paint: number, far: boolean): Spot {
    const shapes = this.shapes!
    const weights = shapes.map((s) => SHAPE_SHARE[s.name] ?? 0.2)
    let r = this.rand() * weights.reduce((a, b) => a + b, 0)
    let shape = 0
    while (shape < shapes.length - 1 && r >= weights[shape]) r -= weights[shape++]
    // Vans are mostly white.
    if (shapes[shape].name === 'van' && this.rand() < 0.7) paint = 0
    const matrix = new THREE.Matrix4().compose(
      new THREE.Vector3(x, 0, z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot),
      new THREE.Vector3(1, 1, 1),
    )
    return { shape, far, matrix, paint }
  }

  private meshes(parts: CarParts, spots: Spot[]): THREE.InstancedMesh[] {
    this.materials ??= {
      // The colour of each car comes from its instance colour (times the paint's vertex shading).
      paint: Object.assign(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, metalness: 0.35, vertexColors: true, envMapIntensity: 1.6 }), { name: 'car-paint' }),
      // Tinted glass that shows the sky (the scene's environment is kept dim for the rest).
      glass: Object.assign(new THREE.MeshStandardMaterial({ color: 0x1c242d, roughness: 0.1, metalness: 0.4, envMapIntensity: 3 }), { name: 'car-glass' }),
      rest: Object.assign(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.65, metalness: 0.1, vertexColors: true }), { name: 'car-rest' }),
    }
    const colour = new THREE.Color()
    const out: THREE.InstancedMesh[] = []
    for (const part of ['paint', 'glass', 'rest'] as const) {
      // A copy: the world frees its geometries when it is rebuilt, the loaded ones are kept.
      const mesh = new THREE.InstancedMesh(parts[part].clone(), this.materials[part], spots.length)
      spots.forEach((s, i) => {
        mesh.setMatrixAt(i, s.matrix)
        if (part === 'paint') mesh.setColorAt(i, colour.setHex(CAR_PAINTS[s.paint % CAR_PAINTS.length]))
      })
      // No shadows from cars (the shadow pass is kept for the goals and the players).
      mesh.castShadow = false
      mesh.receiveShadow = false
      mesh.name = `cars-${part}`
      out.push(mesh)
    }
    return out
  }
}
