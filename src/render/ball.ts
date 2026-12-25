import * as THREE from 'three'
import { canvas2d } from './world-common'

/*
 * The hockey ball: a hard white plastic ball with dimples (as the balls for water-based turf),
 * its size unchanged. The dimples are a small normal map made here: they catch the light close
 * up and vanish into a satin white from further away.
 */

/** A height field of round dimples on a staggered grid, turned into normals (256 x 128). */
function dimpleNormalMap(): THREE.CanvasTexture {
  const w = 256
  const h = 128
  // 44 dimples round the ball, 22 rows from pole to pole.
  const cols = 44
  const rows = 22
  const cw = w / cols
  const ch = h / rows
  const height = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const row = Math.floor(y / ch)
    // Toward the poles the texture is squeezed round the ball: the dimples are stretched back.
    const lat = (y / h - 0.5) * Math.PI
    const squeeze = Math.max(0.2, Math.cos(lat))
    for (let x = 0; x < w; x++) {
      const shift = row % 2 ? cw / 2 : 0
      const cx = (Math.floor((x - shift) / cw) + 0.5) * cw + shift
      const cy = (row + 0.5) * ch
      const dx = ((x - cx) / cw) * squeeze
      const dy = (y - cy) / ch
      const r = Math.hypot(dx, dy) / 0.42
      height[y * w + x] = r < 1 ? -Math.cos((r * Math.PI) / 2) : 0
    }
  }
  const [c, g] = canvas2d(w, h)
  const img = g.createImageData(w, h)
  const at = (x: number, y: number) => height[Math.min(h - 1, Math.max(0, y)) * w + ((x + w) % w)]
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 1.6
      const dy = (at(x, y + 1) - at(x, y - 1)) * 1.6
      const len = Math.hypot(dx, dy, 1)
      const i = (y * w + x) * 4
      img.data[i] = ((-dx / len) * 0.5 + 0.5) * 255
      img.data[i + 1] = ((dy / len) * 0.5 + 0.5) * 255
      img.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255
      img.data[i + 3] = 255
    }
  }
  g.putImageData(img, 0, 0)
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.anisotropy = 4
  return tex
}

export function ballMesh(radius: number): THREE.Mesh {
  return new THREE.Mesh(
    new THREE.SphereGeometry(radius, 24, 16),
    new THREE.MeshStandardMaterial({
      color: 0xf6f6f3,
      roughness: 0.36,
      normalMap: dimpleNormalMap(),
      normalScale: new THREE.Vector2(0.45, 0.45),
      // A touch of its own light: a white ball still reads as white in the shade, as on TV.
      emissive: BALL_EMISSIVE,
    }),
  )
}

/** A real hockey ball's radius (73 mm across): the drawn size up close (see actors.ts). */
export const BALL_R = 0.0365

/** The ball's own light outside the fluo hall (see actors.ts). */
export const BALL_EMISSIVE = 0x141414
