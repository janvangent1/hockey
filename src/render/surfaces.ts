import * as THREE from 'three'
import { isTouchDevice } from '../input/touch'

/*
 * Real surfaces for the club grounds: CC0 photo textures from Poly Haven (concrete, timber
 * cladding, precast walls, asphalt, grass), made small by tools/blender/env_textures.py and kept
 * in public/models/env/tex/ (sources in public/models/env/CREDITS.md).
 *
 * The textures are laid in world space: `mergeStatic` gives every face of a mesh with such a
 * material texture coordinates from its position, `tile` metres per repeat, so a long wall and a
 * small block show boards and pores of the same size without a material per box.
 *
 * A material starts with its plain colour and gets the texture when it has arrived, so nothing
 * waits for the download. Tablets and phones skip the normal maps (a texture read per pixel less).
 */

export type SurfaceName = 'concrete' | 'wall' | 'cladding' | 'asphalt' | 'lawn'

const BASE = `${import.meta.env.BASE_URL}models/env/tex/`
const loader = new THREE.TextureLoader()
const cache = new Map<string, Promise<THREE.Texture>>()

/**
 * The average colour of a photo (linear), measured once on a 16 px copy. The material's tint is
 * divided by it, so the photo keeps its detail but averages out to the colour the code asks for.
 */
function averageColour(tex: THREE.Texture): THREE.Color {
  const known = tex.userData.average as THREE.Color | undefined
  if (known) return known
  const avg = new THREE.Color(0.5, 0.5, 0.5)
  try {
    const c = document.createElement('canvas')
    c.width = c.height = 16
    const g = c.getContext('2d', { willReadFrequently: true })
    if (g) {
      g.drawImage(tex.image as CanvasImageSource, 0, 0, 16, 16)
      const d = g.getImageData(0, 0, 16, 16).data
      let r = 0
      let gr = 0
      let b = 0
      for (let i = 0; i < d.length; i += 4) {
        // Averaged in linear light, as the renderer mixes colours.
        const px = new THREE.Color().setRGB(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, THREE.SRGBColorSpace)
        r += px.r
        gr += px.g
        b += px.b
      }
      const n = d.length / 4
      avg.setRGB(Math.max(0.02, r / n), Math.max(0.02, gr / n), Math.max(0.02, b / n))
    }
  } catch {
    // No canvas (or a tainted one): the middle grey above.
  }
  tex.userData.average = avg
  return avg
}

function load(file: string, colour: boolean): Promise<THREE.Texture> {
  let p = cache.get(file)
  if (!p) {
    p = loader.loadAsync(BASE + file).then((tex) => {
      tex.wrapS = THREE.RepeatWrapping
      tex.wrapT = THREE.RepeatWrapping
      tex.anisotropy = 4
      if (colour) tex.colorSpace = THREE.SRGBColorSpace
      return tex
    })
    // A missing file only costs the detail: the plain colour stays.
    p.catch(() => cache.delete(file))
    cache.set(file, p)
  }
  return p
}

/** Copies of a surface (baked or cheaper versions) that must get its textures when they arrive. */
const followers = new WeakMap<THREE.Material, THREE.Material[]>()

/** Let `copy` (a clone of `source`) get the textures `source` is still waiting for. */
export function followSurface(source: THREE.Material, copy: THREE.Material): void {
  const list = followers.get(source) ?? []
  list.push(copy)
  followers.set(source, list)
}

function each(mat: THREE.Material, fn: (m: THREE.Material) => void): void {
  fn(mat)
  for (const f of followers.get(mat) ?? []) each(f, fn)
}

/** Normal maps on computers only (see the module comment). */
const NORMALS = !isTouchDevice()

export interface SurfaceOptions {
  /** The colour the surface averages out to: plain until the photo has arrived, then its mean. */
  color?: number
  /** A colour map of its own (drawn in code) instead of the photo; the photo's normal map stays. */
  map?: THREE.Texture
  roughness?: number
  /** Metres per repeat of the texture. */
  tile: number
  normalScale?: number
}

/** A standard material with a world-space photo texture (see the module comment). */
export function surface(name: SurfaceName, o: SurfaceOptions): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: o.color ?? 0xffffff, roughness: o.roughness ?? 0.9 })
  mat.name = name
  mat.userData.tile = o.tile
  // Until the photo is there the colour shows plain; with the photo, tint / photo average, so
  // the surface still averages out to that colour (see averageColour).
  const target = mat.color.clone()
  if (o.map) {
    o.map.wrapS = THREE.RepeatWrapping
    o.map.wrapT = THREE.RepeatWrapping
    mat.map = o.map
  }
  if (!o.map) void load(`${name}.webp`, true)
    .then((tex) => {
      const avg = averageColour(tex)
      each(mat, (m) => {
        const c = m as THREE.MeshStandardMaterial
        c.color.setRGB(target.r / avg.r, target.g / avg.g, target.b / avg.b)
        c.map = tex
        c.needsUpdate = true
      })
    })
    .catch(() => {})
  if (NORMALS) {
    void load(`${name}_n.webp`, false)
      .then((tex) => {
        each(mat, (m) => {
          // Only the full and the matte versions (scenerycost.ts): the cheapest ones stay without.
          const c = m as THREE.MeshStandardMaterial
          if (!c.isMeshStandardMaterial && !c.userData.matte) return
          c.normalMap = tex
          c.normalScale.setScalar(o.normalScale ?? 1)
          c.needsUpdate = true
        })
      })
      .catch(() => {})
  }
  return mat
}

/**
 * Texture coordinates from position: each face takes the two world axes it is most parallel to
 * (a box projection), `tile` metres per repeat. Walls read u along their length and v upwards, so
 * vertical boards stay vertical. Works on non-indexed geometry with normals (as in mergeStatic).
 */
export function worldUV(g: THREE.BufferGeometry, tile: number): void {
  const pos = g.attributes.position
  const nor = g.attributes.normal
  const uv = new Float32Array(pos.count * 2)
  for (let i = 0; i < pos.count; i += 3) {
    // One projection per triangle (from its first normal), so a face never tears across axes.
    const nx = Math.abs(nor.getX(i))
    const ny = Math.abs(nor.getY(i))
    const nz = Math.abs(nor.getZ(i))
    for (let k = i; k < Math.min(i + 3, pos.count); k++) {
      const x = pos.getX(k)
      const y = pos.getY(k)
      const z = pos.getZ(k)
      let u: number
      let v: number
      if (ny >= nx && ny >= nz) {
        u = x
        v = z
      } else if (nx >= nz) {
        u = z
        v = y
      } else {
        u = x
        v = y
      }
      uv[k * 2] = u / tile
      uv[k * 2 + 1] = v / tile
    }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
}
