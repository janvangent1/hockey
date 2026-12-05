/*
 * The legs while running: how long and how often the strides are for a speed, and where each foot
 * is in its cycle. Used by the players, the umpires and the tennis and padel players.
 */

/** Longest distance a foot travels under the body while it is on the ground (m). */
const MAX_REACH = 0.9

/** Stride settings for a running speed: how often the legs cycle and how far each foot travels. */
export interface Stride {
  /** Leg cycles per second (two steps per cycle). */
  rate: number
  /** Share of the cycle a foot is on the ground: over half when walking, about a quarter sprinting. */
  duty: number
  /** Distance the foot travels backwards under the body while on the ground. */
  reach: number
  /** Highest point of the foot in the swing (a heel kick when running). */
  lift: number
}

export function strideFor(speed: number, out: Stride): Stride {
  out.duty = speed < 2 ? 0.6 : speed < 4.5 ? 0.6 - ((speed - 2) / 2.5) * 0.24 : Math.max(0.26, 0.36 - ((speed - 4.5) / 3.5) * 0.1)
  // Quick enough that the planted foot never has to slide; a calm rhythm at walking pace.
  out.rate = Math.max(0.8 + speed * 0.2, (speed * out.duty) / MAX_REACH)
  out.reach = (speed * out.duty) / out.rate
  out.lift = Math.min(0.42, 0.07 + speed * 0.042) * Math.min(1, speed / 1.2)
  return out
}

/** One foot in its step cycle: offset along the direction of travel, height and toe pitch. */
export interface FootPhase {
  along: number
  up: number
  /** Toe angle in radians: positive is toes up (heel strike), negative is heel up (push-off). */
  pitch: number
  /** 0..1: how much this foot carries the body right now (lowers the hips). */
  load: number
}

/**
 * u is the leg's phase (0..1). On the ground the foot moves back under the body at exactly the
 * running speed, so it stays planted on the turf; then it swings forward, rising behind the body
 * first (heel kick) and reaching forward to land heel first.
 */
export function footPhase(u: number, st: Stride, out: FootPhase): FootPhase {
  if (u < st.duty) {
    const s = u / st.duty
    out.along = st.reach * (0.42 - s)
    out.up = s > 0.75 ? 0.05 * ((s - 0.75) / 0.25) ** 2 : 0
    out.pitch = s < 0.15 ? 0.22 * (1 - s / 0.15) : s > 0.7 ? -0.55 * ((s - 0.7) / 0.3) : 0
    out.load = Math.sin(Math.PI * s)
  } else {
    const s = (u - st.duty) / (1 - st.duty)
    const e = s * s * (3 - 2 * s)
    out.along = st.reach * (-0.58 + e)
    out.up = st.lift * Math.sin(Math.PI * Math.pow(s, 0.75))
    out.pitch = s < 0.5 ? -0.55 * (1 - s * 2) : 0.22 * ((s - 0.5) * 2)
    out.load = 0
  }
  return out
}

/** A stride to fill in with `strideFor`. */
export function newStride(): Stride {
  return { rate: 0, duty: 0, reach: 0, lift: 0 }
}

/** Two feet to fill in with `footPhase`. */
export function newFeet(): [FootPhase, FootPhase] {
  return [
    { along: 0, up: 0, pitch: 0, load: 0 },
    { along: 0, up: 0, pitch: 0, load: 0 },
  ]
}

/** Phase of the cycle for one leg (the right leg half a cycle behind the left). */
export function legPhase(gait: number, leg: number): number {
  const u = gait / (Math.PI * 2) + (leg === 0 ? 0 : 0.5)
  return u - Math.floor(u)
}
