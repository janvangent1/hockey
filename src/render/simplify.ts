import { coarseTriangles, type Figure } from './coarse'
import type { Answer, Ask } from './coarse.worker'

/*
 * Simpler versions of a figure, worked out on another processor core: on the page's own core it held
 * up the picture while loading. A device that cannot (an old browser, a blocked script) works them
 * out here, one figure at a time, so the game is the same everywhere.
 */

interface Job {
  figure: Figure
  cells: number[]
  done: (versions: ArrayLike<number>[]) => void
}

/** Asked for and not back yet. */
const jobs = new Map<number, Job>()
let lastId = 0
let worker: Worker | null = null
/** It did not work on this device: everything here from now on. */
let failed = typeof Worker === 'undefined'
let resting = 0
/** Without work for this long the worker is closed: it holds memory, which phones have little of. */
const REST_MS = 15000
/** No answer after this long: it is worked out here instead (the start check waits for it). */
const ANSWER_MS = 5000

/** Work out the versions of `figure` with these cell sizes (metres); `done` gets the triangles of each. */
export function simplify(figure: Figure, cells: number[], done: Job['done']): void {
  const id = ++lastId
  jobs.set(id, { figure, cells, done })
  if (failed) return here()
  try {
    clearTimeout(resting)
    worker ??= start()
    worker.postMessage({ id, ...figure, cells } satisfies Ask)
    setTimeout(() => jobs.has(id) && !failed && giveUp(), ANSWER_MS)
  } catch {
    giveUp()
  }
}

/** Whether figures are still being worked out. */
export function simplifying(): boolean {
  return jobs.size > 0
}

function start(): Worker {
  const w = new Worker(new URL('./coarse.worker.ts', import.meta.url), { type: 'module' })
  w.onmessage = ({ data }: MessageEvent<Answer>) => {
    finish(data.id, data.versions)
    if (!jobs.size) resting = window.setTimeout(close, REST_MS)
  }
  w.onerror = (e) => {
    e.preventDefault()
    giveUp()
  }
  w.onmessageerror = giveUp
  return w
}

function close(): void {
  worker?.terminate()
  worker = null
}

function giveUp(): void {
  failed = true
  close()
  here()
}

let working = false
/** On the page's own core: one figure, then room for a picture, then the next. */
function here(): void {
  if (working) return
  working = true
  const next = () => {
    const job = jobs.entries().next().value
    if (!job) {
      working = false
      return
    }
    const [id, { figure, cells }] = job
    finish(id, cells.map((cell) => coarseTriangles(figure, cell)))
    setTimeout(next, 16)
  }
  setTimeout(next, 0)
}

function finish(id: number, versions: ArrayLike<number>[]): void {
  const job = jobs.get(id)
  jobs.delete(id)
  job?.done(versions)
}
