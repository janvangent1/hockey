import { coarseTriangles, type Figure } from './coarse'

/** Works out simpler figures on another processor core (see simplify.ts). */
export interface Ask extends Figure {
  id: number
  cells: number[]
}
export interface Answer {
  id: number
  versions: Uint32Array[]
}

self.onmessage = ({ data }: MessageEvent<Ask>) => {
  const answer: Answer = { id: data.id, versions: data.cells.map((cell) => Uint32Array.from(coarseTriangles(data, cell))) }
  self.postMessage(answer, { transfer: answer.versions.map((v) => v.buffer) })
}
