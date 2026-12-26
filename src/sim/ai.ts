import { clamp, hypot } from './math'
import { goalXOf, inCircle, intoField, MODE, PITCH } from './pitch'
import { attacksPositive, JOG, SPRINT } from './player'
import type { Player, TeamId } from './types'
import { otherTeam } from './types'
import { levelOf, settingsFor, type Difficulty } from './difficulty'
import { FORMATIONS, isForward, STYLES, type Tactic } from './tactics'
import { turfDrag } from './weather'

/**
 * The computer players. Three questions per player per step:
 *  - where do I run (`desireFor`): to the ball, into space, into the team shape, goal-side of an attacker;
 *  - who goes for the ball (`pressersOf`);
 *  - on the ball: shoot, pass or keep dribbling (`chooseStrike`).
 * How clever the answers are depends on the level: `vision` (on the ball), `movement` (without the
 * ball) and `cover` (defending as a team), see difficulty.ts. At 0 the players behave as simply as
 * they always did; at 1 they read passing lanes, play into the run, run free and cover each other.
 */

/** Pass power that gives the original 14 m/s AI pass (see Match.strike). */
export const AI_PASS_POWER = 4 / 14

export interface AiSnapshot {
  players: Player[]
  ballX: number
  ballZ: number
  ballVx: number
  ballVz: number
  carrier: number | null
  /** Players steered by a human (one alone, up to four in multiplayer). */
  humans: readonly number[]
  /** "Mijn speler": the human who just asked for the ball (-1: nobody). */
  calling?: number
  team0AttacksPositive: boolean
  difficulty: Difficulty
  /** Players sitting out (indoor 6 against 6): never picked by the computer. */
  parked: Set<number>
  /** The team on the ball, or that touched it last while it is loose. */
  possession: TeamId
  /** Who played the ball last (-1 = nobody yet): they don't run after their own pass. */
  struckBy: number
  /** Each team's formation and playing style (see tactics.ts). */
  tactics: readonly [Tactic, Tactic]
  /**
   * The flank each team means to attack down, as a sign of z (0: no plan, straight through the
   * middle). Picked anew for every attack (see `pickFlank`), so the attacks vary.
   */
  flank?: readonly [number, number]
}

export interface Desire {
  x: number
  z: number
  sprint: boolean
  face: number | null
}

interface Point {
  x: number
  z: number
}

function dist(ax: number, az: number, bx: number, bz: number): number {
  return hypot(ax - bx, az - bz)
}

const computer = (view: AiSnapshot, p: Player): boolean => !view.humans.includes(p.index) && !view.parked.has(p.index)

/** Where a loose ball will be in `t` seconds (it slows down on the turf; less in the hall). */
function ballAt(view: AiSnapshot, t: number): Point {
  const k = turfDrag()
  const f = (1 - Math.exp(-k * t)) / k
  return { x: clamp(view.ballX + view.ballVx * f, -PITCH.halfL, PITCH.halfL), z: clamp(view.ballZ + view.ballVz * f, -PITCH.halfW, PITCH.halfW) }
}

/* ---------------------------------------------------------------- who goes for the ball */

interface Chase extends Point {
  index: number
}

const chaseCache = new WeakMap<AiSnapshot, Map<number, Chase>>()

/**
 * The player of each team that goes for the ball, and where. On a carrier: the nearest opponent.
 * A loose ball: the player who can get to its path first runs to that point, so a pass is met by
 * its receiver and can be cut out by a defender who reads it. A defending team with little
 * `cover` just sends whoever is nearest to where the ball is now.
 */
function chasers(view: AiSnapshot): Map<number, Chase> {
  const cached = chaseCache.get(view)
  if (cached) return cached
  const out = new Map<number, Chase>()
  chaseCache.set(view, out)
  const lead: Point = { x: view.ballX + view.ballVx * 0.18, z: view.ballZ + view.ballVz * 0.18 }
  const nearest = (team: TeamId): Player | null => {
    let best: Player | null = null
    let bestD = Infinity
    for (const p of view.players) {
      if (p.team !== team || p.role === 'GK' || !computer(view, p)) continue
      const d = dist(p.x, p.z, view.ballX, view.ballZ)
      if (d < bestD) {
        best = p
        bestD = d
      }
    }
    return best
  }
  if (view.carrier !== null) {
    const team = otherTeam(view.players[view.carrier].team)
    const p = nearest(team)
    if (p) out.set(p.index, { index: p.index, ...lead })
    // Pressing high: a second player closes the carrier down from the other side.
    if (p && STYLES[view.tactics[team].style].doublePress) {
      let second: Player | null = null
      let bestD = 14
      for (const q of view.players) {
        if (q === p || q.team !== team || q.role === 'GK' || !computer(view, q)) continue
        const d = dist(q.x, q.z, view.ballX, view.ballZ)
        if (d < bestD) {
          second = q
          bestD = d
        }
      }
      if (second) out.set(second.index, { index: second.index, ...lead })
    }
    return out
  }
  const moving = hypot(view.ballVx, view.ballVz) > 3
  for (const team of [0, 1] as TeamId[]) {
    const level = settingsFor(team, view.difficulty)
    if (!moving || (team !== view.possession && level.cover < 0.3)) {
      const p = nearest(team)
      if (p) out.set(p.index, { index: p.index, ...lead })
      continue
    }
    let best: Chase | null = null
    let bestT = Infinity
    for (const p of view.players) {
      if (p.team !== team || p.role === 'GK' || !computer(view, p)) continue
      // A pass on its way: the passer leaves it for a team-mate.
      if (p.index === view.struckBy && hypot(view.ballVx, view.ballVz) > 6) continue
      let at = ballAt(view, 3)
      const run = SPRINT * levelOf(p, view.difficulty).speed
      let time = 3 + dist(p.x, p.z, at.x, at.z) / run
      for (let t = 0; t <= 3; t += 0.15) {
        const b = ballAt(view, t)
        if (dist(p.x, p.z, b.x, b.z) - 0.9 <= run * t) {
          at = b
          time = t
          break
        }
      }
      if (time < bestT) {
        bestT = time
        best = { index: p.index, x: at.x, z: at.z }
      }
    }
    if (best) out.set(best.index, best)
  }
  return out
}

export function pressersOf(view: AiSnapshot): Set<number> {
  return new Set(chasers(view).keys())
}

/* ---------------------------------------------------------------- the plan of an attack */

/** Wider than this from the middle (in metres) is the flank: the outer two thirds of the field. */
const flankLine = (): number => PITCH.halfW / 3

/**
 * The flank a team attacks down, chosen when it wins the ball (and again after a while): often
 * the side the ball is on (down the line), sometimes the far side (switch the play), sometimes no
 * plan at all (through the middle). A sign of z, or 0.
 */
export function pickFlank(ballZ: number): number {
  const r = Math.random()
  if (r < 0.25) return 0
  const near = Math.abs(ballZ) > 4 ? Math.sign(ballZ) : Math.random() < 0.5 ? 1 : -1
  return r < 0.65 ? near : -near
}

/** The flank the team of `p` attacks down (sign of z), or 0. */
const flankOf = (p: Player, view: AiSnapshot): number => (view.possession === p.team ? (view.flank?.[p.team] ?? 0) : 0)

const WIDE_ROLES: readonly Player['role'][] = ['LB', 'RB', 'LM', 'RM', 'LW', 'RW']

/** A wide player: a full-back, a wide midfielder or a winger, on the side of `sign` (z). */
function wideOn(p: Player, view: AiSnapshot, sign: number): boolean {
  if (!sign || Math.abs(p.lane) < 0.4 || !WIDE_ROLES.includes(p.role)) return false
  const leftSign = attacksPositive(p.team, view.team0AttacksPositive) ? 1 : -1
  return Math.sign(p.lane * leftSign) === sign
}

/* ---------------------------------------------------------------- goalkeeper and dribbling */

function goalkeeperPoint(p: Player, view: AiSnapshot): Point {
  const defendsPositive = !attacksPositive(p.team, view.team0AttacksPositive)
  const goalX = goalXOf(defendsPositive)
  const into = intoField(defendsPositive)
  const side = defendsPositive ? goalX - view.ballX : view.ballX - goalX
  let depth = 3.1
  if (inCircle(view.ballX, view.ballZ, defendsPositive)) {
    depth = clamp(side * 0.42, 0.7, 5.2)
  }
  return {
    x: goalX + into * depth,
    z: clamp(view.ballZ * 0.62, -4.2, 4.2),
  }
}

/**
 * Where the carrier dribbles: towards goal, round opponents in the way. With vision the carrier
 * looks at several directions and takes the one with room, instead of only side-stepping the
 * first opponent straight ahead. When the attack goes down a flank, the carrier heads there on a
 * diagonal, and on that flank carries the ball straight up the line until near the circle.
 */
function dribblePoint(p: Player, view: AiSnapshot): { x: number; z: number; face: number } {
  const attacksPos = attacksPositive(p.team, view.team0AttacksPositive)
  const goalX = goalXOf(attacksPos)
  const vision = levelOf(p, view.difficulty).vision
  let dx = goalX - p.x
  let dz = -p.z * 0.25
  const plan = flankOf(p, view)
  if (plan && Math.abs(dx) > PITCH.circleR + 4) dz = p.z * plan > flankLine() ? 0 : plan * Math.abs(dx) * 0.4
  const len = hypot(dx, dz) || 1
  dx /= len
  dz /= len
  if (vision >= 0.3) {
    const base = Math.atan2(dz, dx)
    let bestA = base
    let bestScore = -Infinity
    for (const turn of [0, 0.45, -0.45, 0.9, -0.9, 1.4, -1.4]) {
      const a = base + turn
      const ux = Math.cos(a)
      const uz = Math.sin(a)
      // How far this way is free of opponents (up to 7 m).
      let free = 7
      for (const opp of view.players) {
        if (opp.team === p.team || view.parked.has(opp.index)) continue
        const ox = opp.x - p.x
        const oz = opp.z - p.z
        const along = ox * ux + oz * uz
        if (along < 0 || along > 7) continue
        if (Math.abs(ox * -uz + oz * ux) < 1.5) free = Math.min(free, along)
      }
      const tx = p.x + ux * 5
      const tz = p.z + uz * 5
      const off = Math.abs(tx) > PITCH.halfL - 1 || Math.abs(tz) > PITCH.halfW - 1.5 ? 2 : 0
      const score = Math.cos(turn) * 1.6 + (free / 7) * 3 * vision - off
      if (score > bestScore) {
        bestScore = score
        bestA = a
      }
    }
    return { x: p.x + Math.cos(bestA) * 6, z: p.z + Math.sin(bestA) * 6, face: bestA }
  }
  let nearest = Infinity
  let pushX = 0
  let pushZ = 0
  for (const opp of view.players) {
    if (opp.team === p.team) continue
    const ox = opp.x - p.x
    const oz = opp.z - p.z
    const along = ox * dx + oz * dz
    if (along < 0 || along > 4.5) continue
    const lat = ox * -dz + oz * dx
    if (Math.abs(lat) < 1.35 && along < nearest) {
      nearest = along
      const away = lat >= 0 ? 1 : -1
      pushX = -dz * away
      pushZ = dx * away
    }
  }
  dx += pushX * 1.15
  dz += pushZ * 1.15
  const n = hypot(dx, dz) || 1
  return { x: p.x + (dx / n) * 6, z: p.z + (dz / n) * 6, face: Math.atan2(dz, dx) }
}

/* ---------------------------------------------------------------- where to run */

export function desireFor(p: Player, view: AiSnapshot, pressing: Set<number>): Desire {
  if (p.role === 'GK') {
    const g = goalkeeperPoint(p, view)
    // A keeper stays square to the ball, as wide as possible: stepping sideways or backwards to
    // the spot rather than turning round to run there.
    const face = Math.atan2(view.ballZ - p.z, view.ballX - p.x)
    return { x: g.x, z: g.z, sprint: dist(p.x, p.z, view.ballX, view.ballZ) < 18, face }
  }

  if (view.carrier === p.index) {
    const d = dribblePoint(p, view)
    return { x: d.x, z: d.z, sprint: true, face: d.face }
  }

  const chase = chasers(view).get(p.index)
  if (chase && pressing.has(p.index)) {
    // Stop short of the ball so the stick (0.82 m in front of the body) lands on it,
    // instead of running the body onto the ball and overreaching with the stick.
    const dx = chase.x - p.x
    const dz = chase.z - p.z
    const d = hypot(dx, dz) || 1
    const stop = Math.min(0.7, d)
    return {
      x: chase.x - (dx / d) * stop,
      z: chase.z - (dz / d) * stop,
      sprint: true,
      face: Math.atan2(view.ballZ - p.z, view.ballX - p.x),
    }
  }

  if (view.possession === p.team) {
    const spot = attackSpot(p, view)
    const far = dist(p.x, p.z, spot.x, spot.z)
    return { x: spot.x, z: spot.z, sprint: far > (spot.run ? 3.5 : 8), face: null }
  }

  // Defending. First the cover behind the player who goes for the ball, then the markers, then the shape.
  const cover = coverOf(view, p.team, pressing)
  if (cover && cover.index === p.index) {
    return { x: cover.x, z: cover.z, sprint: dist(p.x, p.z, cover.x, cover.z) > 4, face: null }
  }
  const target = markTargets(view, pressing).get(p.index)
  if (target) {
    const level = levelOf(p, view.difficulty)
    const goalX = goalXOf(!attacksPositive(p.team, view.team0AttacksPositive))
    const gx = goalX - target.x
    const gz = -target.z
    const gl = hypot(gx, gz) || 1
    // Between the attacker and the goal. Far from goal a clever defender also steps towards the
    // ball, into the passing lane; close to goal they stay tight and goal-side.
    let mx = target.x + (gx / gl) * 2.2
    let mz = target.z + (gz / gl) * 2.2
    const lean = 0.08 + 0.22 * level.cover * clamp((gl - 14) / 20, 0, 1)
    mx += (view.ballX - mx) * lean
    mz += (view.ballZ - mz) * lean
    return { x: mx, z: mz, sprint: dist(p.x, p.z, mx, mz) > 5, face: null }
  }
  const spot = shapePoint(p, view, false)
  const far = dist(p.x, p.z, spot.x, spot.z)
  return { x: spot.x, z: spot.z, sprint: far > 8, face: null }
}

/** How far up and down the field each role may go (0 = own back line, 1 = the other one). */
const DEPTH_RANGE: Partial<Record<Player['role'], [number, number]>> = {
  LB: [0.08, 0.62],
  RB: [0.08, 0.62],
  LCB: [0.06, 0.5],
  RCB: [0.06, 0.5],
  LM: [0.1, 0.86],
  RM: [0.1, 0.86],
  LW: [0.14, 0.88],
  RW: [0.14, 0.88],
  CM: [0.1, 0.8],
  ST: [0.36, 0.88],
}

/**
 * Where a player stands in the team shape. Without the ball the team pulls together (shorter and
 * narrower) between the ball and its own goal, moving up and down with the ball and shifting to its
 * side. With the ball the team moves up ahead of it, long and wide: the forwards stay high, the
 * midfield joins in ahead of the ball, the defenders step up behind. The playing style moves all
 * of it up (pressing, attacking) or back (defending deep).
 *
 * The forwards never all drop back: without the ball the striker (and in an attacking formation
 * the second forward) waits near the halfway line for the counter-attack, furthest up on the
 * counter, least when defending deep.
 */
export function shapePoint(p: Player, view: AiSnapshot, attacking: boolean): { x: number; z: number } {
  const attacksPos = attacksPositive(p.team, view.team0AttacksPositive)
  const defX = attacksPos ? -PITCH.halfL : PITCH.halfL
  const span = -2 * defX
  const ballDepth = clamp((view.ballX - defX) / span, 0, 1)
  const [lo, hi] = DEPTH_RANGE[p.role] ?? [0.05, 0.9]
  const spread = attacking ? 0.85 : 0.6
  const style = STYLES[view.tactics[p.team].style]
  // A forward: the striker or a winger, or a midfielder the formation put up front.
  const forward = isForward(p.role) || p.depth >= 0.6
  let depth: number
  if (attacking) {
    // In possession the shape sits ahead of the ball, further up with an attacking style or formation.
    const push = style.attackShift + FORMATIONS[view.tactics[p.team].formation].push
    depth = ballDepth + 0.02 + push + (p.depth - 0.45) * spread
    if (forward) depth = Math.max(depth, 0.55 + push, ballDepth + 0.1)
    else if (p.depth >= 0.3) depth = Math.max(depth, ballDepth + 0.04)
    else depth = Math.max(depth, ballDepth - 0.28)
  } else {
    depth = ballDepth + (p.depth - 0.45) * spread + style.defendShift
    // Someone stays up for the counter-attack.
    if (forward) depth = Math.max(depth, style.forwardsStayHigh ? 0.55 : style.defendShift < 0 ? 0.4 : 0.47)
  }
  depth = clamp(depth, lo, hi)
  const leftSign = attacksPos ? 1 : -1
  const width = PITCH.halfW - 4.2
  // In possession the wide players go wider still, to stretch the other team.
  const lane = attacking && Math.abs(p.lane) >= 0.45 ? Math.sign(p.lane) * Math.min(0.92, Math.abs(p.lane) * 1.2) : p.lane
  const z = lane * leftSign * width * (attacking ? 1 : 0.72) + view.ballZ * (attacking ? 0.25 : 0.4)
  return { x: defX + span * depth, z: clamp(z, -PITCH.halfW + 2, PITCH.halfW - 2) }
}

const supportCache = new WeakMap<AiSnapshot, Player[]>()

/**
 * The two team-mates nearest the ball (not the one on it or going for it): they offer for a short
 * pass. Midfielders and defenders do that; the forwards stay up front as the long option (only
 * when nobody else is there do they come short).
 */
function supporters(view: AiSnapshot): Player[] {
  const cached = supportCache.get(view)
  if (cached) return cached
  const team = view.possession
  const going = chasers(view)
  const near = (a: Player, b: Player) => dist(a.x, a.z, view.ballX, view.ballZ) - dist(b.x, b.z, view.ballX, view.ballZ)
  const free = view.players.filter((p) => p.team === team && p.role !== 'GK' && p.index !== view.carrier && !going.has(p.index) && computer(view, p))
  const forward = (p: Player) => isForward(p.role) || p.depth >= 0.6
  const list = [...free.filter((p) => !forward(p)).sort(near), ...free.filter(forward).sort(near)].slice(0, 2)
  supportCache.set(view, list)
  return list
}

/**
 * Where to be while the team has the ball. Starting from the place in the team shape, a player
 * with `movement` moves to where a pass can reach them: the two nearest offer left and right of
 * the ball, the striker waits in front of goal, and near the circle the far-side midfielder runs
 * to the far post while the centre takes the top of the circle. `run` = worth sprinting for.
 */
function attackSpot(p: Player, view: AiSnapshot): Point & { run: boolean } {
  const base = shapePoint(p, view, true)
  const level = levelOf(p, view.difficulty)
  const m = level.movement
  const attacksPos = attacksPositive(p.team, view.team0AttacksPositive)
  const goalX = goalXOf(attacksPos)
  const into = intoField(attacksPos)
  const fwd = -into
  const origin: Point = view.carrier !== null ? view.players[view.carrier] : { x: view.ballX, z: view.ballZ }
  const toGoal = Math.abs(goalX - origin.x)
  const plan = flankOf(p, view)
  let smart: Point | null = null

  const sup = supporters(view)
  const k = sup.indexOf(p)
  if (k >= 0) {
    // Beside and a bit ahead of the ball, one on each side (the first on the side of the attack's
    // flank); on the inside near the side-line.
    let side = k === 0 ? (plan || (p.z >= origin.z ? 1 : -1)) : sup[0].z >= origin.z ? -1 : 1
    if (Math.abs(origin.z + side * 7) > PITCH.halfW - 2) side = -side
    if (k === 0 || toGoal < PITCH.circleR * 2.4) {
      smart = { x: origin.x + fwd * (m >= 0.5 ? 4 : 5.5), z: origin.z + side * (m >= 0.5 ? 7 : 6) }
      // An opponent in the way of that pass: drop back level with the ball, out of their shadow.
      if (m >= 0.5 && laneMargin(view, origin, smart.x, smart.z, p.team) < 0.8) smart.x = origin.x - fwd * 2
    } else {
      // The second one offers further up, on the diagonal: a pass forward to build the attack.
      smart = { x: origin.x + fwd * (m >= 0.5 ? 10 : 7), z: clamp(origin.z + side * 9, -PITCH.halfW + 2, PITCH.halfW - 2) }
    }
  } else if (m >= 0.2) {
    const R = PITCH.circleR
    const farSide = origin.z >= 0 ? -1 : 1
    if (p.role === 'ST') {
      // Up front, a pass away: well ahead of the ball while it is far from goal (not lost among
      // the defenders in front of it), in front of goal a little to the far side as it gets closer.
      const ahead = clamp(toGoal * 0.45, 8, 18)
      const x = Math.abs(goalX - (origin.x + fwd * ahead)) < R * 0.4 ? goalX + into * R * 0.4 : origin.x + fwd * ahead
      smart = { x, z: toGoal < R * 2.4 ? farSide * PITCH.post * (toGoal < R * 2 ? 1.2 : 0.6) : base.z * 0.6 + farSide * 3 }
    } else if (toGoal < R * 2.4 && (p.role === 'LM' || p.role === 'RM' || p.role === 'LW' || p.role === 'RW')) {
      // Near the circle: the far-side midfielder runs to the far post; the near one stays wide.
      const mySide = base.z >= origin.z ? 1 : -1
      if (mySide === farSide) smart = { x: goalX + into * R * 0.35, z: farSide * PITCH.post * 2.1 }
    } else if (toGoal < R * 2.4 && p.role === 'CM') {
      // Top of the circle: the cut-back and the rebound.
      smart = { x: goalX + into * (R + 1.5), z: origin.z * 0.35 }
    } else if (toGoal >= R * 2.4 && wideOn(p, view, plan)) {
      // The attack goes down this flank: up the line, wide, for the ball down the line (a
      // full-back overlaps, level with the ball).
      const ahead = isForward(p.role) ? 14 : p.role === 'LM' || p.role === 'RM' ? 10 : 3
      smart = { x: origin.x + fwd * ahead, z: plan * (PITCH.halfW - 2.5) }
    } else if (p.depth >= 0.3 && toGoal >= R * 2.4) {
      // Building up: midfielders and forwards who don't offer short run past the ball, on their
      // own side of the field, so there is someone to pass forward to.
      smart = { x: origin.x + fwd * (isForward(p.role) || p.depth >= 0.6 ? 14 : 8), z: base.z }
    }
  }
  // Building up: a runner hidden behind a defender (in the lane of the pass) steps aside, to the
  // side with more room, so the ball can reach them. Only for players who read the game.
  if (smart && k !== 0 && m >= 0.5 && toGoal >= PITCH.circleR * 2.4 && laneMargin(view, origin, smart.x, smart.z, p.team) < 1) {
    const tries = [4, -4, 7, -7].map((dz) => ({ x: smart!.x, z: clamp(smart!.z + dz, -PITCH.halfW + 2, PITCH.halfW - 2) }))
    const best = tries.reduce((a, b) => (laneMargin(view, origin, b.x, b.z, p.team) > laneMargin(view, origin, a.x, a.z, p.team) ? b : a))
    if (laneMargin(view, origin, best.x, best.z, p.team) >= 1) smart = best
  }
  const spot = smart ? { x: base.x + (smart.x - base.x) * Math.min(1, m * 1.1), z: base.z + (smart.z - base.z) * Math.min(1, m * 1.1) } : base
  getOpen(p, spot, view)
  return { x: spot.x, z: spot.z, run: smart !== null && m >= 0.5 }
}

/** With the ball: move away from a close marker and don't stand on top of a team-mate. */
function getOpen(p: Player, spot: { x: number; z: number }, view: AiSnapshot): void {
  for (const q of view.players) {
    if (q === p || view.parked.has(q.index) || q.role === 'GK') continue
    const dx = spot.x - q.x
    const dz = spot.z - q.z
    const d = hypot(dx, dz)
    const room = q.team === p.team ? 6 : 3.5
    if (d >= room) continue
    const push = (room - d) * (q.team === p.team ? 0.5 : 0.9)
    const ux = d > 0.05 ? dx / d : 0
    const uz = d > 0.05 ? dz / d : p.lane >= 0 ? 1 : -1
    spot.x += ux * push
    spot.z += uz * push
  }
  spot.x = clamp(spot.x, -PITCH.halfL + 2, PITCH.halfL - 2)
  spot.z = clamp(spot.z, -PITCH.halfW + 2, PITCH.halfW - 2)
}

/* ---------------------------------------------------------------- defending as a team */

const coverCache = new WeakMap<AiSnapshot, (Chase | null)[]>()

/**
 * The second defender: a few metres behind the player who goes for the ball, on the line between
 * the ball and the own goal. Who gets past the first one runs into the second. Needs `cover`.
 */
function coverOf(view: AiSnapshot, team: TeamId, pressing: Set<number>): Chase | null {
  let cached = coverCache.get(view)
  if (!cached) {
    cached = [null, null]
    coverCache.set(view, cached)
    for (const t of [0, 1] as TeamId[]) {
      if (t === view.possession || settingsFor(t, view.difficulty).cover < 0.3) continue
      const goalX = goalXOf(!attacksPositive(t, view.team0AttacksPositive))
      const gx = goalX - view.ballX
      const gz = -view.ballZ
      const gl = hypot(gx, gz) || 1
      const back = Math.min(5, gl * 0.5)
      const at: Point = { x: view.ballX + (gx / gl) * back, z: view.ballZ + (gz / gl) * back }
      let best: Player | null = null
      let bestD = 22
      for (const q of view.players) {
        if (q.team !== t || q.role === 'GK' || q.role === 'ST' || pressing.has(q.index) || !computer(view, q)) continue
        const d = dist(q.x, q.z, at.x, at.z)
        if (d < bestD) {
          bestD = d
          best = q
        }
      }
      if (best) cached[t] = { index: best.index, x: at.x, z: at.z }
    }
  }
  return cached[team]
}

const markCache = new WeakMap<AiSnapshot, Map<number, Player>>()

/**
 * Man-marking for the defending team: the attackers nearest to goal are picked up first, each by
 * the closest free defender whose place in the shape is not too far away. How keen the computer
 * is on marking depends on the difficulty (the easy opponent hardly marks).
 */
function markTargets(view: AiSnapshot, pressing: Set<number>): Map<number, Player> {
  const cached = markCache.get(view)
  if (cached) return cached
  const marks = new Map<number, Player>()
  markCache.set(view, marks)
  const team = otherTeam(view.possession)
  const reach = 16 * settingsFor(team, view.difficulty).marking * STYLES[view.tactics[team].style].marking
  if (reach <= 0) return marks
  const goalX = goalXOf(!attacksPositive(team, view.team0AttacksPositive))
  const cover = coverOf(view, team, pressing)
  const free = view.players.filter(
    // The striker stays up front as an outlet for the counter-attack.
    (q) => q.team === team && q.role !== 'GK' && q.role !== 'ST' && !pressing.has(q.index) && q.index !== cover?.index && computer(view, q),
  )
  const spots = new Map(free.map((q) => [q.index, shapePoint(q, view, false)]))
  const threats = view.players
    .filter((q) => q.team !== team && q.role !== 'GK' && !view.parked.has(q.index) && q.index !== view.carrier && Math.abs(q.x - goalX) < 50)
    .sort((a, b) => dist(a.x, a.z, goalX, 0) - dist(b.x, b.z, goalX, 0))
  for (const t of threats) {
    let best: Player | null = null
    let bestD = reach
    for (const q of free) {
      if (marks.has(q.index)) continue
      const s = spots.get(q.index)!
      const d = dist(s.x, s.z, t.x, t.z)
      if (d < bestD) {
        bestD = d
        best = q
      }
    }
    if (best) marks.set(best.index, t)
  }
  return marks
}

/* ---------------------------------------------------------------- on the ball */

export interface StrikeChoice {
  dirX: number
  dirZ: number
  power: number
  shot: boolean
  /** How far the ball is lifted (as `Match.strike`); unset: the match decides. */
  lift?: number
}

/** Distance from a point to the nearest opponent (at most 12). */
function spaceAt(view: AiSnapshot, team: TeamId, x: number, z: number): number {
  let best = 12
  for (const opp of view.players) {
    if (opp.team === team || view.parked.has(opp.index)) continue
    best = Math.min(best, dist(opp.x, opp.z, x, z))
  }
  return best
}

/**
 * How open the line from `from` to a point is: the room (in metres) the nearest opponent would
 * still have to cover to get a stick on the ball. Opponents further along the line count as
 * closer, because they have more time to step in. Below about 1 the pass is likely cut out.
 */
function laneMargin(view: AiSnapshot, from: Point, tx: number, tz: number, team: TeamId): number {
  const dx = tx - from.x
  const dz = tz - from.z
  const d = hypot(dx, dz) || 1
  const ux = dx / d
  const uz = dz / d
  let margin = 12
  for (const opp of view.players) {
    if (opp.team === team || view.parked.has(opp.index)) continue
    const ox = opp.x - from.x
    const oz = opp.z - from.z
    const along = ox * ux + oz * uz
    if (along < 0.6 || along > d + 1.5) continue
    margin = Math.min(margin, Math.abs(ox * -uz + oz * ux) - along * 0.36)
  }
  return margin
}

/** Pass power for a distance: hard enough to get there, soft enough to take. */
function passPower(d: number): number {
  const speed = clamp(MODE.indoor ? 8 + d * 0.75 : 8.5 + d * 0.9, 12, 24)
  return (speed - 10) / 14
}

interface Option extends Point {
  score: number
  /** The team-mate the pass is for. */
  mate: number
}

/**
 * The best pass on offer and how good it is. Each team-mate is tried at their feet, where they
 * will be when the ball arrives (into the run), and, for a clever passer, in the space ahead of
 * them. A pass scores by the ground it gains, the room the receiver has and how open the lane is;
 * a pass into the circle is worth extra. With little vision the lane is misjudged and weighs less.
 */
function bestPass(p: Player, view: AiSnapshot, minDist: number, maxDist: number): Option | null {
  const vision = levelOf(p, view.difficulty).vision
  const attacksPos = attacksPositive(p.team, view.team0AttacksPositive)
  const fwd = attacksPos ? 1 : -1
  const plan = flankOf(p, view)
  const wideZ = flankLine()
  const goalX = goalXOf(attacksPos)
  let best: Option | null = null
  for (const mate of view.players) {
    if (mate.team !== p.team || mate.index === p.index || mate.role === 'GK' || view.parked.has(mate.index)) continue
    const d0 = dist(mate.x, mate.z, p.x, p.z)
    if (d0 < minDist || d0 > maxDist) continue
    const travel = d0 / (10 + passPower(d0) * 14) / 0.8
    const spots: Point[] = [{ x: mate.x + mate.vx * travel * vision * 0.9, z: mate.z + mate.vz * travel * vision * 0.9 }]
    const wide = Math.abs(mate.z) > wideZ
    if (vision >= 0.5 && (mate.x - p.x) * fwd > -3) {
      // Into the space ahead of a team-mate who is level or further up; on the flank, down the line.
      spots.push({ x: mate.x + fwd * 5.5, z: wide ? mate.z : mate.z * 0.92 })
      if (wide && Math.abs(goalX - mate.x) > PITCH.circleR + 6) spots.push({ x: mate.x + fwd * 9, z: Math.sign(mate.z) * Math.min(PITCH.halfW - 2.5, Math.abs(mate.z) + 1) })
    }
    for (const s of spots) {
      if (Math.abs(s.x) > PITCH.halfL - 1.5 || Math.abs(s.z) > PITCH.halfW - 1.5) continue
      const d = dist(s.x, s.z, p.x, p.z)
      const gain = (s.x - p.x) * fwd
      const room = Math.min(8, spaceAt(view, p.team, s.x, s.z))
      const margin = laneMargin(view, p, s.x, s.z, p.team) + (Math.random() - 0.5) * (1 - vision) * 4
      let score = gain * 0.09 + room * 0.14 - d * 0.012
      if (inCircle(s.x, s.z, attacksPos)) score += 1 + (9 - Math.min(9, Math.abs(s.z))) * 0.05
      if (margin < 1.2) score -= (1.2 - margin) * (0.5 + 1.3 * vision)
      if (room < 2) score -= 0.6
      // The plan of the attack: a pass out to its flank, and (for a player who sees it) a switch
      // of play to a team-mate with room on the other side.
      if (plan && s.z * plan > wideZ && gain > -4) score += 0.2 + 0.3 * vision
      if (vision >= 0.5 && Math.abs(s.z - p.z) > PITCH.halfW * 0.6 && room >= 5 && gain > -6) score += 0.45 * vision
      // Never across the front of the own goal.
      if (inCircle(s.x, s.z, !attacksPos)) score -= 1.5
      if (!best || score > best.score) best = { x: s.x, z: s.z, score, mate: mate.index }
    }
  }
  return best
}

function passTo(p: Player, o: Point, level: Difficulty): StrikeChoice {
  const dx = o.x - p.x
  const dz = o.z - p.z
  const n = hypot(dx, dz) || 1
  return wobble({ dirX: dx / n, dirZ: dz / n, power: level.vision >= 0.3 ? passPower(n) : AI_PASS_POWER, shot: false }, level.passError)
}

/**
 * "Mijn speler" with the ball: the team-mate who is free for a pass (the one the computer would
 * pass to), or -1 when nobody is really free.
 */
export function openMate(p: Player, view: AiSnapshot): number {
  const option = bestPass(p, view, 4, 30)
  return option && option.score > 0.5 ? option.mate : -1
}

/** "Mijn speler" asked for the ball: a pass to them if the lane is not shut. */
function passToCaller(p: Player, view: AiSnapshot, level: Difficulty): StrikeChoice | null {
  const index = view.calling ?? -1
  if (index < 0 || index === p.index) return null
  const caller = view.players[index]
  if (!caller || caller.team !== p.team) return null
  const d = dist(caller.x, caller.z, p.x, p.z)
  if (d < 3 || d > 35) return null
  // Into their run, a little.
  const lead = (d / 18) * 0.6
  const spot = { x: caller.x + caller.vx * lead, z: caller.z + caller.vz * lead }
  return laneMargin(view, p, spot.x, spot.z, p.team) > 0.4 ? passTo(p, spot, level) : null
}

/** A shot, a pass worth playing, or null while the carrier keeps dribbling. */
/**
 * `cornerFlick`: the striker on the ball from their own penalty corner. Real teams go for the drag
 * flick there: no passing, step into the circle (null until inside) and shoot.
 */
export function chooseStrike(p: Player, view: AiSnapshot, mustRelease = false, cornerFlick = false): StrikeChoice | null {
  const level = levelOf(p, view.difficulty)
  const vision = level.vision
  const attacksPos = attacksPositive(p.team, view.team0AttacksPositive)
  const goalX = goalXOf(attacksPos)
  const inAttCircle = inCircle(p.x, p.z, attacksPos)
  const side = Math.abs(goalX - p.x)
  const pressure = spaceAt(view, p.team, p.x, p.z)
  // The flick may go as soon as the ball (on the stick, in front) is in the circle.
  if (cornerFlick && !inCircle(view.ballX, view.ballZ, attacksPos)) return null
  // A clear chance in the circle goes first; otherwise the player who asked gets it.
  if (!cornerFlick && !(inAttCircle && side < 12 && Math.abs(p.z) < 6)) {
    const called = passToCaller(p, view, level)
    if (called) return called
  }

  if (cornerFlick || (inAttCircle && side < 16 && Math.abs(p.z) < 9)) {
    // A poor chance: from a narrow angle, or with a defender right in the line of the shot.
    const narrow = Math.abs(p.z) > 2.5 + side * 0.8
    let blocked = false
    for (const opp of view.players) {
      if (opp.team === p.team || opp.role === 'GK' || view.parked.has(opp.index)) continue
      const ox = opp.x - p.x
      const oz = opp.z - p.z
      const gl = hypot(goalX - p.x, -p.z) || 1
      const along = (ox * (goalX - p.x) + oz * -p.z) / gl
      if (along > 0.5 && along < 4 && Math.abs((ox * p.z + oz * (goalX - p.x)) / gl) < 0.9) blocked = true
    }
    if (!cornerFlick && vision >= 0.5 && (narrow || blocked)) {
      // Someone better placed in the circle? Play the cut-back. Otherwise work a better position first.
      const cut = bestPass(p, view, 2.5, 16)
      if (cut && cut.score > 1.3 && inCircle(cut.x, cut.z, attacksPos)) return passTo(p, cut, level)
      if (side > 5 && pressure > 2 && !mustRelease) return null
    }
    // Aim for the corner away from the keeper (with vision), off by this level's error.
    const keeper = view.players.find((q) => q.team !== p.team && q.role === 'GK')
    const corner = keeper && Math.abs(keeper.z) > 0.25 ? -Math.sign(keeper.z) : p.z >= 0 ? -1 : 1
    const aim = vision >= 0.3 ? corner * PITCH.post * 0.72 * vision : -p.z * 0.15 + p.z
    const error = (Math.random() * 2 - 1) * level.shotError
    const dx = goalX - p.x
    const dz = aim + error - p.z
    const n = hypot(dx, dz) || 1
    // A drag flick goes up: about 1.1 to 1.7 m by the time it reaches the goal line.
    const lift = cornerFlick ? 0.45 + Math.random() * 0.3 : undefined
    return { dirX: dx / n, dirZ: dz / n, power: level.shotPower, shot: true, lift }
  }

  const pressed = pressure < 2.8
  const pass = bestPass(p, view, 4, vision >= 0.5 ? 30 : 24)
  // Unpressed: only a pass that really helps. Pressed, or when the ball has to go: any decent one.
  const need = mustRelease || pressed ? 0.25 : 1.05 - 0.15 * vision
  if (pass && pass.score > need) return passTo(p, pass, level)

  if (!mustRelease) {
    // Under real pressure near the own goal with nothing on: get it away, up the line.
    const ownGoalDist = Math.abs(-goalX - p.x)
    if (vision >= 0.3 && pressure < 1.8 && ownGoalDist < PITCH.area23) {
      const out = p.z >= 0 ? 1 : -1
      const n = hypot(1, 0.7)
      return wobble({ dirX: ((attacksPos ? 1 : -1) * 1) / n, dirZ: (out * 0.7) / n, power: 0.8, shot: false }, level.passError)
    }
    return null
  }

  // A restart has to be played, but nobody is properly free (e.g. the centre pass: the whole team
  // is in its own half). Play it safe to the freest team-mate, backwards if needed, instead of
  // hitting it blindly forward to the other team.
  let safe: Player | null = null
  let safeScore = -Infinity
  for (const mate of view.players) {
    if (mate.team !== p.team || mate.index === p.index || mate.role === 'GK' || view.parked.has(mate.index)) continue
    const dx = mate.x - p.x
    const dz = mate.z - p.z
    const d = hypot(dx, dz)
    if (d < 3 || d > 32) continue
    const free = spaceAt(view, p.team, mate.x, mate.z)
    if (free < 3) continue
    const forward = (attacksPos ? dx : -dx) / (d || 1)
    const score = free * 0.5 + forward - d * 0.03
    if (score > safeScore) {
      safeScore = score
      safe = mate
    }
  }
  if (safe) return passTo(p, safe, level)

  const dx = goalX - p.x
  const dz = -p.z * 0.2
  const n = hypot(dx, dz) || 1
  return wobble({ dirX: dx / n, dirZ: dz / n, power: AI_PASS_POWER, shot: false }, level.passError)
}

/**
 * A restart that is built up calmly (the centre pass, the 15 m hit from in front of the own goal):
 * to the team-mate with the most room and a clear lane, sideways or backwards if need be, as real
 * teams do. With the opponents marking at a restart, the usual forward-looking choice too often
 * went straight to a marker. Null when nobody is properly free (then the usual choice decides).
 */
export function buildUpPass(p: Player, view: AiSnapshot): StrikeChoice | null {
  const level = levelOf(p, view.difficulty)
  const fwd = attacksPositive(p.team, view.team0AttacksPositive) ? 1 : -1
  let best: Player | null = null
  let bestScore = -Infinity
  for (const mate of view.players) {
    if (mate.team !== p.team || mate.index === p.index || mate.role === 'GK' || view.parked.has(mate.index)) continue
    const d = dist(mate.x, mate.z, p.x, p.z)
    if (d < 5 || d > 30) continue
    const room = Math.min(8, spaceAt(view, p.team, mate.x, mate.z))
    const lane = laneMargin(view, p, mate.x, mate.z, p.team)
    // Well clear: the markers close in while the pass is on its way.
    if (room < 4 || lane < 2.5) continue
    // Never across the front of the own goal.
    if (inCircle(mate.x, mate.z, fwd < 0)) continue
    // Backwards is safest (at a centre pass the other team may not yet cross the centre line).
    const back = (mate.x - p.x) * fwd < -2
    const score = room * 0.5 + Math.min(5, lane) * 0.6 + (back ? 1 : 0) - d * 0.02
    if (score > bestScore) {
      bestScore = score
      best = mate
    }
  }
  return best ? passTo(p, best, level) : null
}

/** Rotate a pass by a random angle up to maxError radians. */
function wobble(choice: StrikeChoice, maxError: number): StrikeChoice {
  if (maxError <= 0) return choice
  const a = (Math.random() * 2 - 1) * maxError
  const c = Math.cos(a)
  const s = Math.sin(a)
  return { ...choice, dirX: choice.dirX * c - choice.dirZ * s, dirZ: choice.dirX * s + choice.dirZ * c }
}

export function aiSpeed(sprint: boolean): number {
  return sprint ? SPRINT : JOG
}
