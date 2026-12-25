import * as THREE from 'three'

/*
 * A composite field-hockey stick, as the top players use: a satin black carbon shaft with a low
 * bow, a white grip wrapped in a spiral down the top 30 cm, a midi hook, and a brand-free graphic
 * in the team's colour (a slanted band on the lower shaft and the toe) with a thin white line.
 *
 * One mesh, its colours per vertex, so a stick still costs one draw call. Each colour gets its
 * geometry once and every stick of that team shares it.
 *
 * Frame (as the rig expects, rig.ts): the grip end at the origin, the shaft down -Y to the heel
 * at -len, the hook curving forward (+X) and up to the toe; the head lies in the XY plane, its
 * faces toward ±Z. The sole sits about 6.5 cm below the heel, as with the older stick.
 */

const RING = 16
const LEN_STEPS = 72
const HEAD_STEPS = 26
/**
 * The head's centre line (a midi hook): a bend at the heel, a short flat sole, and the toe bending
 * up past the vertical. Radii and length in metres.
 */
const HEEL_R = 0.045
const SOLE = 0.03
const TOE_R = 0.032
/** How far the toe bends round past pointing straight up (radians). */
const TOE_END = 0.35
/** The bow (the shaft's curve, legal up to 25 mm): its largest offset, toward -Z, low on the shaft. */
const BOW = 0.02
const BOW_AT = 0.68
const GRIP = 0.3

const CARBON = new THREE.Color(0x17181a)
const GRIP_WHITE = new THREE.Color(0xe9e9e6)
const GRIP_LINE = new THREE.Color(0x9c9c98)
const WHITE = new THREE.Color(0xf2f2f2)

const cache = new Map<string, THREE.BufferGeometry>()
let material: THREE.MeshStandardMaterial | null = null

/** The stick's material: one for all sticks (satin carbon; the colours are in the vertices). */
export function stickMaterial(): THREE.MeshStandardMaterial {
  material ??= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.48, metalness: 0 })
  return material
}

/** The stick for a team colour (`accent`), `len` long from the grip end to the heel. */
export function stickGeometry(accent: number, len: number): THREE.BufferGeometry {
  const key = `${accent}-${len}`
  let g = cache.get(key)
  if (!g) {
    g = build(new THREE.Color(accent), len)
    cache.set(key, g)
  }
  return g
}

/**
 * The stick for the fluo hall (glow.ts): the same stick in three groups for three materials, the
 * dark carbon (0), the white grip and pinstripe (1) and the team's band and toe (2), so the tape
 * and the stickers can glow under the blacklight while the shaft stays dark.
 */
export function glowStickGeometry(accent: number, len: number): THREE.BufferGeometry {
  const key = `glow-${accent}-${len}`
  let g = cache.get(key)
  if (!g) {
    g = build(new THREE.Color(accent), len)
    const col = g.attributes.color
    const idx = g.index as THREE.BufferAttribute
    const glow = new THREE.Color(accent)
    const region = (v: number): number => {
      const r = col.getX(v)
      const gg = col.getY(v)
      const b = col.getZ(v)
      if (Math.abs(r - glow.r) + Math.abs(gg - glow.g) + Math.abs(b - glow.b) < 1e-4) return 2
      return r > 0.3 && gg > 0.3 && b > 0.3 ? 1 : 0
    }
    const lists: number[][] = [[], [], []]
    for (let t = 0; t < idx.count; t += 3) lists[region(idx.getX(t))].push(idx.getX(t), idx.getX(t + 1), idx.getX(t + 2))
    g.setIndex(lists.flat())
    let start = 0
    lists.forEach((l, i) => {
      g?.addGroup(start, l.length, i)
      start += l.length
    })
    cache.set(key, g)
  }
  return g
}

interface Frame {
  p: THREE.Vector3
  /** In-plane normal (pointing away from the hook's bend) and the face normal. */
  n: THREE.Vector3
  b: THREE.Vector3
  /** Half size in the plane and across it (face to face). */
  w: number
  t: number
  /** Distance from the grip end along the stick. */
  d: number
}

function build(accent: THREE.Color, len: number): THREE.BufferGeometry {
  const frames: Frame[] = []
  const faceN = new THREE.Vector3(0, 0, 1)
  // The shaft: down -Y with the bow toward -Z, a little thicker under the grip's wrap, and
  // widening a little toward the head (in the plane), as on a real stick.
  for (let i = 0; i <= LEN_STEPS; i++) {
    const u = i / LEN_STEPS
    const bow = u < BOW_AT ? Math.sin((u / BOW_AT) * Math.PI * 0.5) : Math.cos(((u - BOW_AT) / (1 - BOW_AT)) * Math.PI * 0.5)
    const grip = u * len < GRIP ? 0.0022 : 0
    frames.push({
      p: new THREE.Vector3(0, -u * len, -BOW * bow * bow),
      n: new THREE.Vector3(-1, 0, 0),
      b: faceN,
      w: 0.0175 + 0.0025 * Math.max(0, (u - 0.6) / 0.4) + grip,
      t: 0.0125 + grip,
      d: u * len,
    })
  }
  // The hook: round from the heel, forward along the flat sole and up into the toe.
  const heelLen = HEEL_R * Math.PI * 0.5
  const toeLen = TOE_R * (Math.PI * 0.5 + TOE_END)
  const headLen = heelLen + SOLE + toeLen
  for (let i = 1; i <= HEAD_STEPS; i++) {
    const f = i / HEAD_STEPS
    const s = f * headLen
    const p = new THREE.Vector3()
    const n = new THREE.Vector3()
    if (s < heelLen) {
      const a = Math.PI + s / HEEL_R
      n.set(Math.cos(a), Math.sin(a), 0)
      p.set(HEEL_R, -len, 0).addScaledVector(n, HEEL_R)
    } else if (s < heelLen + SOLE) {
      n.set(0, -1, 0)
      p.set(HEEL_R + (s - heelLen), -len - HEEL_R, 0)
    } else {
      const a = Math.PI * 1.5 + (s - heelLen - SOLE) / TOE_R
      n.set(Math.cos(a), Math.sin(a), 0)
      p.set(HEEL_R + SOLE, -len - HEEL_R + TOE_R, 0).addScaledVector(n, TOE_R)
    }
    // Deepest along the sole, thinning into the rounded toe.
    const w = 0.0175 + 0.002 * Math.sin(Math.min(1, f * 1.6) * Math.PI) - 0.004 * Math.max(0, (f - 0.75) / 0.25)
    frames.push({ p, n, b: faceN, w, t: 0.0118, d: len + s })
  }

  const rows = frames.length
  const count = rows * (RING + 1) + 2
  const pos = new Float32Array(count * 3)
  const col = new Float32Array(count * 3)
  const tmp = new THREE.Vector3()
  const colour = new THREE.Color()
  let v = 0
  const put = (p: THREE.Vector3, c: THREE.Color) => {
    pos.set([p.x, p.y, p.z], v * 3)
    col.set([c.r, c.g, c.b], v * 3)
    return v++
  }
  for (const f of frames) {
    for (let k = 0; k <= RING; k++) {
      const ang = (k / RING) * Math.PI * 2
      const cs = Math.cos(ang)
      const sn = Math.sin(ang)
      // A rounded rectangle (superellipse): flat faces with rounded edges.
      const x = Math.sign(cs) * Math.pow(Math.abs(cs), 0.55) * f.w
      const y = Math.sign(sn) * Math.pow(Math.abs(sn), 0.55) * f.t
      tmp.copy(f.p).addScaledVector(f.n, x).addScaledVector(f.b, y)
      put(tmp, paint(colour, f.d, ang, len, headLen, accent))
    }
  }
  // Caps: the grip end and the toe.
  const capTop = put(tmp.copy(frames[0].p).setY(0.004), CARBON)
  const last = frames[rows - 1]
  const capToe = put(tmp.set(-Math.sin(Math.PI * 2 + TOE_END), Math.cos(Math.PI * 2 + TOE_END), 0).multiplyScalar(0.012).add(last.p), paint(colour, last.d, 0, len, headLen, accent))

  // Each ring turns from the in-plane normal toward the face normal, against the direction the
  // rows run in: this order makes every face point outward.
  const index: number[] = []
  const at = (r: number, k: number) => r * (RING + 1) + k
  for (let r = 0; r < rows - 1; r++) {
    for (let k = 0; k < RING; k++) index.push(at(r, k), at(r + 1, k), at(r, k + 1), at(r, k + 1), at(r + 1, k), at(r + 1, k + 1))
  }
  for (let k = 0; k < RING; k++) {
    index.push(capTop, at(0, k), at(0, k + 1))
    index.push(capToe, at(rows - 1, k + 1), at(rows - 1, k))
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('color', new THREE.BufferAttribute(col, 3))
  g.setIndex(index)
  g.computeVertexNormals()
  g.computeBoundingSphere()
  return g
}

/**
 * The colours: `d` is the distance from the grip end along the stick (beyond `len` in the hook),
 * `ang` the angle round the shaft.
 */
function paint(out: THREE.Color, d: number, ang: number, len: number, headLen: number, accent: THREE.Color): THREE.Color {
  if (d < 0.006) return out.copy(CARBON)
  if (d < GRIP) {
    // The wrap: a darker line spiralling down, 3.5 cm a turn.
    const turn = (((d / 0.035 + ang / (Math.PI * 2)) % 1) + 1) % 1
    return out.copy(turn < 0.12 ? GRIP_LINE : GRIP_WHITE)
  }
  // The finishing tape round the end of the grip.
  if (d < GRIP + 0.012) return out.copy(CARBON)
  // A slanted band in the team's colour on the lower shaft, with a white pinstripe below it.
  const at = d / len + 0.035 * Math.sin(ang)
  if (at > 0.6 && at < 0.78) return out.copy(accent)
  if (at >= 0.79 && at < 0.8) return out.copy(WHITE)
  // The toe in the team's colour.
  if (d > len + headLen * 0.62) return out.copy(accent)
  return out.copy(CARBON)
}
