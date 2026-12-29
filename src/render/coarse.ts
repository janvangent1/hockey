/*
 * A simpler version of a figure for a distance. Only plain arrays, no three.js: this also runs on
 * another processor core (coarse.worker.ts).
 */

/** The figure: three coordinates per vertex, which part each vertex belongs to, and its triangles. */
export interface Figure {
  position: ArrayLike<number>
  part: ArrayLike<number>
  index: ArrayLike<number>
}

/**
 * Vertices of the same part within `cell` metres become one, and the triangles that fall away with
 * that are left out. Returned as triangles on the figure's own vertices, so the cheer and the
 * colours work as they are.
 */
export function coarseTriangles({ position, part, index }: Figure, cell: number): number[] {
  const count = part.length
  const cells = new Map<string, { sum: [number, number, number]; members: number[] }>()
  const keys: string[] = []
  for (let i = 0; i < count; i++) {
    const p = [position[i * 3], position[i * 3 + 1], position[i * 3 + 2]]
    const key = `${Math.floor(part[i] * 8)}|${p.map((v) => Math.floor(v / cell)).join()}`
    keys.push(key)
    let c = cells.get(key)
    if (!c) cells.set(key, (c = { sum: [0, 0, 0], members: [] }))
    for (let k = 0; k < 3; k++) c.sum[k] += p[k]
    c.members.push(i)
  }
  // Each cell's vertex nearest its middle stands for all of them.
  const chosen = new Map<string, number>()
  for (const [key, c] of cells) {
    const mid = c.sum.map((v) => v / c.members.length)
    let best = c.members[0]
    let least = Infinity
    for (const i of c.members) {
      const d = (position[i * 3] - mid[0]) ** 2 + (position[i * 3 + 1] - mid[1]) ** 2 + (position[i * 3 + 2] - mid[2]) ** 2
      if (d < least) {
        least = d
        best = i
      }
    }
    chosen.set(key, best)
  }
  const out: number[] = []
  const seen = new Set<string>()
  for (let i = 0; i < index.length; i += 3) {
    const t = [0, 1, 2].map((k) => chosen.get(keys[index[i + k]]) as number)
    if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue
    // The same triangle once (turned round, it is the other side and stays).
    const first = t.indexOf(Math.min(...t))
    const id = [t[first], t[(first + 1) % 3], t[(first + 2) % 3]].join()
    if (seen.has(id)) continue
    seen.add(id)
    out.push(...t)
  }
  return out
}
