import * as THREE from 'three'
import { registerNet } from './goalfx'
import { canvas2d, mulberry32, std } from './world-common'
import { fractalNoise } from './sky'

/*
 * The realistic versions of the smaller things round the ground: the goal nets, the floodlight
 * masts, the dugouts, fences, houses and the buildings across the water, and the water itself.
 * They are built when the realistic scenery is on (`realProps()` in props.ts, quality levels below
 * 3); otherwise club.ts and world.ts build the older, simpler ones. Everything here is static and
 * merged per material (mergeStatic), so the extra detail costs vertices, hardly any draw calls.
 */

// ------------------------------------------------------------------ goal nets

/** Metres per repeat of the net picture (4 meshes of 4.5 cm, as on real hockey goals). */
const NET_TILE = 0.18

let netTexture: THREE.CanvasTexture | null = null

/**
 * Knotted white netting with see-through holes: thin cord in the alpha. The mipmaps average it, so
 * from a few metres on it reads as a light haze, as real netting does, not as a wire grid.
 */
function netPicture(): THREE.CanvasTexture {
  if (netTexture) return netTexture
  const S = 128
  const [c, g] = canvas2d(S, S)
  g.clearRect(0, 0, S, S)
  g.strokeStyle = 'rgba(255,255,255,0.8)'
  g.lineWidth = 1.7
  const cell = S / 4
  g.beginPath()
  for (let k = 0; k <= 4; k++) {
    g.moveTo(k * cell, 0)
    g.lineTo(k * cell, S)
    g.moveTo(0, k * cell)
    g.lineTo(S, k * cell)
  }
  g.stroke()
  // Knots where the strings cross.
  g.fillStyle = 'rgba(255,255,255,1)'
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) g.fillRect(i * cell - 1.6, j * cell - 1.6, 3.2, 3.2)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 8
  netTexture = tex
  return tex
}

/**
 * The net of a hockey goal as see-through netting instead of lines: the back from the back-board
 * up, the roof sloping from the crossbar to the back, and the sides above the side-boards. In the
 * goal's frame: the goal line at x = 0, the back at x = sign * depth, posts at z = +-post. From
 * afar the strings blend into a light haze, as real netting does (lines flickered instead).
 */
export function goalNet(sign: number, post: number, height: number, depth: number, backH: number, board: number): THREE.Mesh {
  const pos: number[] = []
  const uv: number[] = []
  const index: number[] = []
  /**
   * A panel a-b-c-d (a grid of `nu` x `nv` cells, so it can bulge when the ball hits it; goalfx.ts)
   * with texture coordinates in metres.
   */
  const panel = (p: number[][], t: number[][], nu: number, nv: number, sag: number[] = [0, 0, 0]) => {
    const first = pos.length / 3
    for (let j = 0; j <= nv; j++) {
      const v = j / nv
      for (let i = 0; i <= nu; i++) {
        const u = i / nu
        // Bilinear between the corners (a b at the bottom, d c at the top).
        // The netting hangs a little loose: it sags between the edges where it is tied.
        const loose = Math.sin(Math.PI * u) * Math.sin(Math.PI * v)
        for (let k = 0; k < 3; k++) pos.push((p[0][k] * (1 - u) + p[1][k] * u) * (1 - v) + (p[3][k] * (1 - u) + p[2][k] * u) * v + sag[k] * loose)
        for (let k = 0; k < 2; k++) uv.push(((t[0][k] * (1 - u) + t[1][k] * u) * (1 - v) + (t[3][k] * (1 - u) + t[2][k] * u) * v) / NET_TILE)
      }
    }
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = first + j * (nu + 1) + i
        index.push(a, a + 1, a + nu + 2, a, a + nu + 2, a + nu + 1)
      }
    }
  }
  const bx = sign * depth
  // About 15 cm cells.
  const nz = Math.ceil((2 * post) / 0.15)
  const nd = Math.ceil(depth / 0.15)
  // Back.
  panel([[bx, board, -post], [bx, board, post], [bx, backH, post], [bx, backH, -post]], [[-post, board], [post, board], [post, backH], [-post, backH]], nz, Math.ceil((backH - board) / 0.15), [sign * 0.06, -0.03, 0])
  // Roof, from the crossbar down to the top of the back.
  const slope = Math.hypot(depth, height - backH)
  panel([[0, height, -post], [0, height, post], [bx, backH, post], [bx, backH, -post]], [[-post, 0], [post, 0], [post, slope], [-post, slope]], nz, nd, [0, -0.08, 0])
  // Sides: from the side-board up to the roof line (a panel with a sloping top).
  for (const z of [-post, post]) {
    panel([[0, board, z], [bx, board, z], [bx, backH, z], [0, height, z]], [[0, board], [depth, board], [depth, backH], [0, height]], nd, Math.ceil((height - board) / 0.15), [0, -0.02, Math.sign(z) * 0.03])
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geo.setIndex(index)
  geo.computeVertexNormals()
  const mat = new THREE.MeshStandardMaterial({
    color: 0xeeeeea,
    map: netPicture(),
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    roughness: 0.9,
  })
  const mesh = new THREE.Mesh(geo, mat)
  registerNet(sign, mesh, depth, height, post)
  return mesh
}

// ------------------------------------------------------------------ floodlight masts

/**
 * A floodlight mast as at hockey clubs: a slim, tapering round steel pole and on top a frame with
 * two rows of LED floodlights, each a flat dark housing tipped down towards the pitch with its
 * bright face. `facing`: +1 when the pitch lies at +z of the mast, -1 at -z. Built at the origin.
 */
export function floodlightMast(facing: number, lampMat: THREE.Material, metal: THREE.Material, housing: THREE.Material): THREE.Group {
  const g = new THREE.Group()
  const H = 22
  // Pole in two sections, wider at the foot, on a concrete base.
  const low = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.24, H * 0.55, 10), metal)
  low.position.y = (H * 0.55) / 2
  const high = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.16, H * 0.47, 10), metal)
  high.position.y = H * 0.55 + (H * 0.47) / 2 - 0.1
  const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 0.5, 10), std(0xa9a7a1, 0.95))
  foot.position.y = 0.25
  g.add(low, high, foot)
  // Head frame: a cross bar with the lamps hung below and above it.
  const bar = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.12, 0.12), metal)
  bar.position.set(0, H + 0.1, 0)
  const bar2 = bar.clone()
  bar2.position.y = H + 1.05
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.3, 0.1), metal)
  post.position.y = H + 0.6
  g.add(bar, bar2, post)
  // Lamps: flat boxes, face towards the pitch and tipped down.
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 4; c++) {
      const lamp = new THREE.Group()
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.42, 0.16), housing)
      const fins = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.36, 0.1), housing)
      fins.position.z = -0.12
      const face = new THREE.Mesh(new THREE.PlaneGeometry(0.54, 0.34), lampMat)
      face.position.z = 0.085
      lamp.add(box, fins, face)
      lamp.position.set(-1.2 + c * 0.8, H + 0.35 + r * 0.6, facing * 0.22)
      lamp.rotation.y = facing > 0 ? 0 : Math.PI
      // Tipped down towards the pitch, the outer ones turned in a little.
      lamp.rotateX(0.55)
      lamp.rotateY(-(c - 1.5) * 0.08)
      g.add(lamp)
    }
  }
  return g
}

/**
 * A street light as along the Noorderlaan (photos of the Watersportbaan): a grey, tapering pole
 * 9 m high whose top bends out in a long curve over the road (local -x), and a flat LED head with
 * its light face underneath.
 */
export function streetLight(pole: THREE.Material, face: THREE.Material): THREE.Group {
  const g = new THREE.Group()
  const H = 9
  const p = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.11, H, 8), pole)
  p.position.y = H / 2
  g.add(p)
  // The bend: a quarter circle of radius 1.6 m from the top of the pole, in short pieces.
  const R = 1.6
  let last = new THREE.Vector3(0, H, 0)
  for (let k = 1; k <= 5; k++) {
    const a = (k / 5) * (Math.PI / 2) * 0.85
    const next = new THREE.Vector3(-(R - R * Math.cos(a)), H + R * Math.sin(a) * 0.55, 0)
    const len = last.distanceTo(next)
    const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, len + 0.03, 6), pole)
    seg.position.copy(last).add(next).multiplyScalar(0.5)
    seg.rotation.z = Math.atan2(-(next.x - last.x), next.y - last.y)
    g.add(seg)
    last = next
  }
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.1, 0.3), pole)
  head.position.set(last.x - 0.3, last.y - 0.02, 0)
  const light = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.02, 0.22), face)
  light.position.set(last.x - 0.3, last.y - 0.08, 0)
  g.add(head, light)
  return g
}

// ------------------------------------------------------------------ dugouts

/** The two dugouts on the far side-line: their centres along the pitch (x), and their width. */
export const DUGOUT_XS = [-9, 9]
export const DUGOUT_WIDTH = 6
/** The fence on the far side-line: this far past the side-line (z). */
export const FAR_FENCE = 5.2
/** The dugouts' centre (z), from the middle of the pitch; `halfW` is half the pitch's width. */
export const dugoutZ = (halfW: number): number => halfW + FAR_FENCE - 1.5

/** Where the bucket seats of a dugout are, across it (local x). The seat pans are 0.48 m high, 0.22 m behind the centre. */
export function dugoutSeats(width: number): number[] {
  const n = Math.floor((width - 0.4) / 0.55)
  return Array.from({ length: n }, (_, i) => -((n - 1) * 0.55) / 2 + i * 0.55)
}

/**
 * A dugout as along hockey pitches: a curved shell of clear polycarbonate on a dark aluminium
 * frame, open to the pitch, with a row of blue bucket seats. Local -z is the back (away from the
 * pitch), +z the open side.
 */
export function dugout(width: number, frame: THREE.Material, shell: THREE.Material, seat: THREE.Material): THREE.Group {
  const g = new THREE.Group()
  const depth = 1.5
  const height = 2.15
  // Profile: up the back, curving over to the front edge (a quarter ellipse), as one bent sheet.
  const steps = 10
  const pts: THREE.Vector2[] = []
  for (let k = 0; k <= steps; k++) {
    const a = (k / steps) * (Math.PI / 2)
    pts.push(new THREE.Vector2(-depth / 2 + depth * (1 - Math.cos(a)), 0.25 + (height - 0.25) * Math.sin(a)))
  }
  // Sheet: extruded along x as a strip of quads.
  const pos: number[] = []
  for (let k = 0; k < steps; k++) {
    const [p, q] = [pts[k], pts[k + 1]]
    const a = [-width / 2, p.y, p.x]
    const b = [width / 2, p.y, p.x]
    const c = [width / 2, q.y, q.x]
    const d = [-width / 2, q.y, q.x]
    pos.push(...a, ...b, ...c, ...a, ...c, ...d)
  }
  // The flat back below the curve.
  pos.push(-width / 2, 0, -depth / 2, width / 2, 0, -depth / 2, width / 2, 0.25, -depth / 2, -width / 2, 0, -depth / 2, width / 2, 0.25, -depth / 2, -width / 2, 0.25, -depth / 2)
  const sheetGeo = new THREE.BufferGeometry()
  sheetGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  sheetGeo.computeVertexNormals()
  g.add(new THREE.Mesh(sheetGeo, shell))
  // Side panels (closed ends), same curve.
  const side = new THREE.Shape()
  side.moveTo(-depth / 2, 0)
  side.lineTo(depth / 2, 0)
  side.lineTo(depth / 2, 0.3)
  for (let k = steps; k >= 0; k--) side.lineTo(pts[k].x, pts[k].y)
  side.lineTo(-depth / 2, 0)
  const sideGeo = new THREE.ShapeGeometry(side)
  sideGeo.rotateY(-Math.PI / 2)
  for (const sx of [-1, 1]) {
    const m = new THREE.Mesh(sideGeo, shell)
    m.position.x = (sx * width) / 2
    g.add(m)
  }
  // Frame: bent ribs at the ends and every ~1.5 m, and a rail along the front edge and the foot.
  const ribs = Math.max(2, Math.round(width / 1.5) + 1)
  for (let r = 0; r < ribs; r++) {
    const x = -width / 2 + (r * width) / (ribs - 1)
    for (let k = 0; k < steps; k++) {
      const [p, q] = [pts[k], pts[k + 1]]
      const len = p.distanceTo(q)
      const seg = new THREE.Mesh(new THREE.BoxGeometry(0.05, len + 0.02, 0.05), frame)
      seg.position.set(x, (p.y + q.y) / 2, (p.x + q.x) / 2)
      seg.rotation.x = Math.atan2(q.x - p.x, q.y - p.y)
      g.add(seg)
    }
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.27, 0.05), frame)
    leg.position.set(x, 0.13, -depth / 2)
    g.add(leg)
  }
  const front = new THREE.Mesh(new THREE.BoxGeometry(width + 0.05, 0.06, 0.06), frame)
  front.position.set(0, height, depth / 2)
  const foot = new THREE.Mesh(new THREE.BoxGeometry(width + 0.05, 0.05, 0.05), frame)
  foot.position.set(0, 0.03, -depth / 2)
  g.add(front, foot)
  // Bucket seats on a low beam, at the back.
  const beam = new THREE.Mesh(new THREE.BoxGeometry(width - 0.4, 0.08, 0.08), frame)
  beam.position.set(0, 0.36, -0.25)
  g.add(beam)
  for (const x of dugoutSeats(width)) {
    const pan = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.06, 0.4), seat)
    pan.position.set(x, 0.45, -0.22)
    pan.rotation.x = -0.08
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.42, 0.05), seat)
    back.position.set(x, 0.7, -0.44)
    back.rotation.x = -0.18
    g.add(pan, back)
  }
  return g
}

// ------------------------------------------------------------------ chain-link fences

let meshTexture: THREE.CanvasTexture | null = null

/** Diamond wire mesh, as on tennis-court fences: coated green-black wire, holes see-through. */
export function wireMeshPicture(): THREE.CanvasTexture {
  if (meshTexture) return meshTexture
  const S = 64
  const [c, g] = canvas2d(S, S)
  g.clearRect(0, 0, S, S)
  g.strokeStyle = 'rgba(32,52,40,1)'
  g.lineWidth = 3.2
  g.beginPath()
  g.moveTo(0, S / 2)
  g.lineTo(S / 2, 0)
  g.lineTo(S, S / 2)
  g.lineTo(S / 2, S)
  g.closePath()
  g.moveTo(-2, -2)
  g.stroke()
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 8
  meshTexture = tex
  return tex
}

/** Metres per repeat of the wire mesh picture (two diamonds across). */
const WIRE_TILE = 0.14

/** The see-through wire mesh of a fence, shared by every fence panel. */
export function wireMeshMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ map: wireMeshPicture(), transparent: true, side: THREE.DoubleSide, depthWrite: false, roughness: 0.7, metalness: 0.2 })
}

/**
 * A panel of wire mesh from (x0, z0) to (x1, z1), `h` high, from the ground up, with texture
 * coordinates in metres so the diamonds keep their size. From afar it becomes a light, dark haze
 * through which the courts still show, as real fencing does.
 */
export function wirePanel(x0: number, z0: number, x1: number, z1: number, h: number, mat: THREE.Material, tile: [number, number] = [WIRE_TILE, WIRE_TILE], y0 = 0): THREE.Mesh {
  const len = Math.hypot(x1 - x0, z1 - z0)
  const geo = new THREE.PlaneGeometry(len, h)
  const uv = geo.attributes.uv as THREE.BufferAttribute
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * len) / tile[0], (uv.getY(i) * h) / tile[1])
  const m = new THREE.Mesh(geo, mat)
  m.position.set((x0 + x1) / 2, y0 + h / 2, (z0 + z1) / 2)
  m.rotation.y = -Math.atan2(z1 - z0, x1 - x0)
  return m
}

let weldedTexture: THREE.CanvasTexture | null = null

/** Metres per repeat of the welded mesh picture: two 5 cm meshes across, one 20 cm mesh up. */
export const WELDED_TILE: [number, number] = [0.1, 0.2]

/**
 * Black welded mesh, as the panel fences round the Gantoise pitch (photo from the terrace):
 * thin vertical wires every 5 cm, horizontal ones every 20 cm.
 */
export function weldedMeshMaterial(): THREE.MeshStandardMaterial {
  if (!weldedTexture) {
    const S = 64
    const [c, g] = canvas2d(S, S)
    g.clearRect(0, 0, S, S)
    g.fillStyle = 'rgba(22,24,27,1)'
    g.fillRect(0, 0, 4, S)
    g.fillRect(S / 2, 0, 4, S)
    g.fillRect(0, 0, S, 3)
    weldedTexture = new THREE.CanvasTexture(c)
    weldedTexture.colorSpace = THREE.SRGBColorSpace
    weldedTexture.wrapS = THREE.RepeatWrapping
    weldedTexture.wrapT = THREE.RepeatWrapping
    weldedTexture.anisotropy = 8
  }
  return new THREE.MeshStandardMaterial({ map: weldedTexture, transparent: true, side: THREE.DoubleSide, depthWrite: false, roughness: 0.6, metalness: 0.3 })
}

// ------------------------------------------------------------------ facades

/** Window patterns for the facades across the water (see `facadeMaterial`). */
export type FacadeKind = 'ribbon' | 'grid' | 'hall' | 'school' | 'offices'

const facadeCache = new Map<string, THREE.CanvasTexture>()

/**
 * One storey and one bay of a facade (3.5 m high, `bay` m wide) as a picture that repeats: wall
 * colour, glass, frames and a sill. Laid on the walls with texture coordinates in metres.
 */
function facadePicture(kind: FacadeKind, wall: number): THREE.CanvasTexture {
  const key = `${kind}|${wall}`
  const known = facadeCache.get(key)
  if (known) return known
  const W = 128
  const H = 128
  const [c, g] = canvas2d(W, H)
  const wallCol = new THREE.Color(wall)
  g.fillStyle = `#${wallCol.getHexString()}`
  g.fillRect(0, 0, W, H)
  // Faint vertical streaks and panel joints, so the wall isn't a flat colour.
  const rand = mulberry32(wall & 0xffff)
  for (let i = 0; i < 40; i++) {
    g.fillStyle = `rgba(0,0,0,${0.015 + rand() * 0.03})`
    g.fillRect(rand() * W, 0, 1 + rand() * 3, H)
  }
  const glass = (x: number, y: number, w: number, h: number) => {
    const grad = g.createLinearGradient(0, y, 0, y + h)
    grad.addColorStop(0, '#4f6577')
    grad.addColorStop(0.6, '#2c3a47')
    grad.addColorStop(1, '#3a4b59')
    g.fillStyle = grad
    g.fillRect(x, y, w, h)
  }
  const frame = (x: number, y: number, w: number, h: number, col: string, t = 3) => {
    g.strokeStyle = col
    g.lineWidth = t
    g.strokeRect(x + t / 2, y + t / 2, w - t, h - t)
  }
  if (kind === 'ribbon') {
    // A band of glass along the whole storey, mullions every bay.
    glass(0, 30, W, 62)
    g.fillStyle = '#26292d'
    g.fillRect(0, 30, 4, 62)
    g.fillRect(W / 2 - 2, 30, 4, 62)
    g.fillRect(0, 90, W, 4)
  } else if (kind === 'grid' || kind === 'offices') {
    // Two windows per bay with dark frames and light sills.
    for (const x of [10, 74]) {
      glass(x, 28, 44, 64)
      frame(x, 28, 44, 64, kind === 'offices' ? '#e8e8e4' : '#2b2e33')
      g.fillStyle = 'rgba(255,255,255,0.7)'
      g.fillRect(x - 3, 92, 50, 4)
    }
  } else if (kind === 'hall') {
    // A closed sports hall as Sport Vlaanderen's (photo): blank panels of washed concrete with
    // a fine gravel speckle, a joint at each panel's edge, a dark band at the roof edge.
    for (let i = 0; i < 900; i++) {
      g.fillStyle = rand() < 0.5 ? 'rgba(0,0,0,0.07)' : 'rgba(255,255,255,0.08)'
      g.fillRect(rand() * W, rand() * H, 1.5, 1.5)
    }
    g.fillStyle = 'rgba(0,0,0,0.22)'
    g.fillRect(0, 0, 2, H)
    g.fillRect(0, 0, W, 4)
  } else {
    // School: tall windows with white frames, a cross bar.
    for (const x of [16, 80]) {
      glass(x, 20, 32, 78)
      frame(x, 20, 32, 78, '#f4f4f0', 4)
      g.fillStyle = '#f4f4f0'
      g.fillRect(x, 52, 32, 3)
      g.fillRect(x + 15, 20, 3, 78)
    }
  }
  // Each picture is one storey: the floor edge as a light band at the bottom.
  if (kind !== 'hall') {
    g.fillStyle = 'rgba(255,255,255,0.18)'
    g.fillRect(0, H - 6, W, 6)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 4
  facadeCache.set(key, tex)
  return tex
}

/** Storey height and bay width of the facade pictures (metres). */
export const STOREY = 3.5
export const BAY = 3

/** A facade material: the picture repeats every bay along and every storey up (see `facadeBox`). */
export function facadeMaterial(kind: FacadeKind, wall: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ map: facadePicture(kind, wall), roughness: 0.75, metalness: 0.05 })
}

/**
 * A box for a building: walls with texture coordinates in metres (one repeat per bay and storey),
 * so the windows keep their size on any building; `storey`: metres per repeat upwards. Base at
 * y = 0.
 */
export function facadeBox(w: number, h: number, d: number, mat: THREE.Material, storey = STOREY): THREE.Mesh {
  const geo = new THREE.BoxGeometry(w, h, d)
  const uv = geo.attributes.uv as THREE.BufferAttribute
  const nor = geo.attributes.normal as THREE.BufferAttribute
  const pos = geo.attributes.position as THREE.BufferAttribute
  for (let i = 0; i < uv.count; i++) {
    const nx = Math.abs(nor.getX(i))
    const along = nx > 0.5 ? pos.getZ(i) + d / 2 : pos.getX(i) + w / 2
    uv.setXY(i, along / BAY, (pos.getY(i) + h / 2) / storey)
  }
  geo.translate(0, h / 2, 0)
  return new THREE.Mesh(geo, mat)
}

// ------------------------------------------------------------------ houses

const houseCache = new Map<string, THREE.CanvasTexture>()

/** Red-brick or rendered walls with stretcher bond, for the houses (metres per repeat: 2). */
function wallPicture(colour: number, brick: boolean): THREE.CanvasTexture {
  const key = `${colour}|${brick}`
  const known = houseCache.get(key)
  if (known) return known
  const S = 128
  const [c, g] = canvas2d(S, S)
  const base = new THREE.Color(colour)
  g.fillStyle = `#${base.getHexString()}`
  g.fillRect(0, 0, S, S)
  const rand = mulberry32(colour & 0xffff)
  if (brick) {
    // Bricks 21 x 6.5 cm with 1 cm joints: 2 m is 9.5 by 26 courses; drawn 8 by 24 to tile.
    const bw = S / 8
    const bh = S / 24
    for (let row = 0; row < 24; row++) {
      for (let k = -1; k < 9; k++) {
        const x = k * bw + (row % 2 ? bw / 2 : 0)
        const shade = 0.82 + rand() * 0.3
        const col = base.clone().multiplyScalar(shade)
        g.fillStyle = `#${col.getHexString()}`
        g.fillRect(x + 0.6, row * bh + 0.6, bw - 1.2, bh - 1.2)
      }
    }
    g.fillStyle = 'rgba(205,200,190,0.0)'
  } else {
    for (let i = 0; i < 300; i++) {
      g.fillStyle = `rgba(0,0,0,${rand() * 0.04})`
      g.fillRect(rand() * S, rand() * S, 2 + rand() * 6, 2 + rand() * 6)
    }
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 4
  houseCache.set(key, tex)
  return tex
}

/** Rows of roof tiles (metres per repeat: 2). */
function tilePicture(colour: number): THREE.CanvasTexture {
  const key = `tiles|${colour}`
  const known = houseCache.get(key)
  if (known) return known
  const S = 128
  const [c, g] = canvas2d(S, S)
  const base = new THREE.Color(colour)
  g.fillStyle = `#${base.getHexString()}`
  g.fillRect(0, 0, S, S)
  const rand = mulberry32(colour & 0xffff)
  const rows = 6
  const rh = S / rows
  for (let r = 0; r < rows; r++) {
    for (let k = -1; k < 8; k++) {
      const x = k * (S / 7) + (r % 2 ? S / 14 : 0)
      const col = base.clone().multiplyScalar(0.8 + rand() * 0.35)
      g.fillStyle = `#${col.getHexString()}`
      g.fillRect(x + 1, r * rh + 1, S / 7 - 2, rh - 2)
    }
    // Shadow under each row's lower edge.
    g.fillStyle = 'rgba(0,0,0,0.35)'
    g.fillRect(0, r * rh + rh - 3, S, 3)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 4
  houseCache.set(key, tex)
  return tex
}

/** Texture coordinates of a geometry in metres, box-projected, `tile` metres per repeat. */
function metreUV(geo: THREE.BufferGeometry, tile: number): void {
  const pos = geo.attributes.position
  const nor = geo.attributes.normal
  const uv = new Float32Array(pos.count * 2)
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(nor.getX(i))
    const ny = Math.abs(nor.getY(i))
    const nz = Math.abs(nor.getZ(i))
    let u: number
    let v: number
    if (ny > nx && ny > nz) {
      u = pos.getX(i)
      v = pos.getZ(i)
    } else if (nx > nz) {
      u = pos.getZ(i)
      v = pos.getY(i)
    } else {
      u = pos.getX(i)
      v = pos.getY(i)
    }
    uv[i * 2] = u / tile
    uv[i * 2 + 1] = v / tile
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
}

type HouseMaterials = Record<'wallMat' | 'roofMat' | 'trim' | 'glass' | 'sill' | 'door', THREE.Material>
const houseMats = new Map<string, HouseMaterials>()

/** The materials of a house style, shared by all houses of that style (one draw call each). */
function houseMaterials(s: HouseStyle): HouseMaterials {
  const key = `${s.wall}|${s.roof}|${s.brick}|${s.whiteTrim}`
  let m = houseMats.get(key)
  if (!m) {
    m = {
      wallMat: new THREE.MeshStandardMaterial({ map: wallPicture(s.wall, s.brick), roughness: 0.92 }),
      roofMat: new THREE.MeshStandardMaterial({ map: tilePicture(s.roof), roughness: 0.85 }),
      trim: std(s.whiteTrim ? 0xf2f2ee : 0x3a3d42, 0.6),
      glass: new THREE.MeshStandardMaterial({ color: 0x33414d, roughness: 0.08, metalness: 0.4, envMapIntensity: 1.5 }),
      sill: std(0xd9d6cf, 0.8),
      door: std(0x2d3a4a, 0.6),
    }
    houseMats.set(key, m)
  }
  return m
}

export interface HouseStyle {
  wall: number
  roof: number
  brick: boolean
  /** White window frames and trim (else dark grey). */
  whiteTrim: boolean
}

/**
 * A Flemish terraced or detached house: brick or rendered walls, a tiled gable roof with a little
 * overhang, a chimney, windows with frames and sills on the front and the back, and a door.
 * `w` across the front, `d` deep, `h` to the eaves. Local +z faces the pitch.
 */
export function realHouse(w: number, d: number, h: number, s: HouseStyle, rand: () => number): THREE.Group {
  const g = new THREE.Group()
  const { wallMat, roofMat, trim, glass, sill, door } = houseMaterials(s)
  const bodyGeo = new THREE.BoxGeometry(w, h, d)
  bodyGeo.translate(0, h / 2, 0)
  metreUV(bodyGeo, 2)
  g.add(new THREE.Mesh(bodyGeo, wallMat))
  // Gable ends: triangles in the wall material.
  const rise = Math.min(w * 0.5, 4.8)
  const gable = new THREE.Shape()
  gable.moveTo(-w / 2, 0)
  gable.lineTo(w / 2, 0)
  gable.lineTo(0, rise)
  gable.closePath()
  const gableGeo = new THREE.ExtrudeGeometry(gable, { depth: d, bevelEnabled: false })
  gableGeo.translate(0, h, -d / 2)
  metreUV(gableGeo, 2)
  g.add(new THREE.Mesh(gableGeo, wallMat))
  // Roof: two tiled slopes with an overhang, ridge along z.
  const half = w / 2 + 0.35
  const slopeLen = Math.hypot(half, rise + 0.25)
  const angle = Math.atan2(rise + 0.25, half)
  for (const side of [-1, 1]) {
    const geo = new THREE.BoxGeometry(slopeLen, 0.12, d + 0.5)
    // Tiles run along the slope: texture u along z, v down the slope.
    const uv = geo.attributes.uv as THREE.BufferAttribute
    const pos = geo.attributes.position as THREE.BufferAttribute
    for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getZ(i) / 2, pos.getX(i) / 2)
    const m = new THREE.Mesh(geo, roofMat)
    m.position.set((side * slopeLen * Math.cos(angle)) / 2, h - 0.25 + (rise + 0.25) / 2 + 0.06, 0)
    m.rotation.z = -side * angle
    g.add(m)
  }
  // Chimney.
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.6, 0.6), wallMat)
  chimney.position.set(w * (rand() < 0.5 ? -0.22 : 0.22), h + rise * 0.6 + 0.4, -d * 0.2)
  g.add(chimney)
  // Windows front and back, a door at the front.
  const floors = h > 5 ? [h * 0.2, h * 0.64] : [h * 0.35]
  for (const face of [1, -1]) {
    const z = (face * d) / 2
    const cols = w > 7 ? [-w / 3, 0, w / 3] : [-w / 4, w / 4]
    floors.forEach((y, f) => {
      for (const [ci, x] of cols.entries()) {
        // The door takes the middle (or first) place on the ground floor at the front.
        const isDoor = face > 0 && f === 0 && ci === (cols.length === 3 ? 1 : 0)
        const ww = isDoor ? 1.0 : 1.2
        const wh = isDoor ? 2.2 : 1.45
        const wy = isDoor ? 1.1 : y + wh / 2
        const fr = new THREE.Mesh(new THREE.BoxGeometry(ww + 0.12, wh + 0.12, 0.08), trim)
        fr.position.set(x, wy, z + face * 0.03)
        const pane = new THREE.Mesh(new THREE.BoxGeometry(ww - 0.06, wh - 0.06, 0.08), isDoor ? door : glass)
        pane.position.set(x, wy, z + face * 0.06)
        g.add(fr, pane)
        if (!isDoor) {
          const cross = new THREE.Mesh(new THREE.BoxGeometry(0.06, wh - 0.06, 0.1), trim)
          cross.position.set(x, wy, z + face * 0.07)
          const sl = new THREE.Mesh(new THREE.BoxGeometry(ww + 0.24, 0.07, 0.18), sill)
          sl.position.set(x, wy - wh / 2 - 0.06, z + face * 0.08)
          g.add(cross, sl)
        }
      }
    })
  }
  return g
}

// ------------------------------------------------------------------ water

let rippleTexture: THREE.DataTexture | null = null

/**
 * Small wind ripples as a tiling normal map: noise stretched across the wind, its slopes turned
 * into normals. Made once (256 px, no download).
 */
function ripples(): THREE.DataTexture {
  if (rippleTexture) return rippleTexture
  const N = 256
  const h = fractalNoise(N, 8, 4, 31)
  const data = new Uint8Array(N * N * 4)
  const at = (x: number, y: number) => h[((y + N) % N) * N + ((x + N) % N)]
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      // Steeper across the wind (x) than along it: ripples in long rows.
      const dx = (at(x + 1, y) - at(x - 1, y)) * 9
      const dy = (at(x, y + 1) - at(x, y - 1)) * 4
      const l = Math.hypot(dx, dy, 1)
      const i = (y * N + x) * 4
      data[i] = Math.round((-dx / l) * 127 + 128)
      data[i + 1] = Math.round((-dy / l) * 127 + 128)
      data[i + 2] = Math.round((1 / l) * 127 + 128)
      data[i + 3] = 255
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 8
  tex.needsUpdate = true
  rippleTexture = tex
  return tex
}

/**
 * The canal's water: dark, murky green at your feet, mirroring the sky (`sky`, a panorama from
 * sky.ts) more and more towards the far bank, as water does (the material's Fresnel), broken up by
 * small ripples that drift with the wind. One plane, its ripples moved by a texture offset before
 * each picture: no extra drawing work beyond the reflection itself.
 */
export function canalWater(width: number, length: number, sky: THREE.Texture | null): THREE.Mesh {
  const normal = ripples().clone()
  normal.repeat.set(width / 14, length / 14)
  normal.needsUpdate = true
  const mat = new THREE.MeshStandardMaterial({
    color: 0x22281f,
    roughness: 0.1,
    metalness: 0,
    normalMap: normal,
    normalScale: new THREE.Vector2(0.14, 0.14),
    envMap: sky,
    envMapIntensity: 0.8,
  })
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, length), mat)
  mesh.rotation.x = -Math.PI / 2
  // Not merged with the static ground: its ripples move.
  mesh.userData.dynamic = true
  mesh.onBeforeRender = () => {
    const t = performance.now() / 1000
    normal.offset.set(t * 0.012, t * 0.03)
  }
  return mesh
}
