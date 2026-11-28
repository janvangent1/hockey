import { clamp, hypot } from './math'
import { goalXOf, inCircle, intoField, PITCH } from './pitch'
import { attacksPositive, JOG, SPRINT } from './player'
import type { Player, TeamId } from './types'
import { otherTeam } from './types'
import { settingsFor, type Difficulty } from './difficulty'

/** Pass power that gives the original 14 m/s AI pass (see Match.strike). */
export const AI_PASS_POWER = 4 / 14

export interface AiSnapshot {
  players: Player[]
  ballX: number
  ballZ: number
  ballVx: number
  ballVz: number
  carrier: number | null
  controlled: number
  /** The second human's player in multiplayer, or -1. */
  controlled2: number
  team0AttacksPositive: boolean
  difficulty: Difficulty
  /** Players sitting out (indoor 6 against 6): never picked by the computer. */
  parked: Set<number>
  /** The team on the ball, or that touched it last while it is loose. */
  possession: TeamId
}

export interface Desire {
  x: number
  z: number
  sprint: boolean
  face: number | null
}

function dist(ax: number, az: number, bx: number, bz: number): number {
  return hypot(ax - bx, az - bz)
}

function closestOutfield(view: AiSnapshot, team: TeamId): Player | null {
  let best: Player | null = null
  let bestD = Infinity
  for (const p of view.players) {
    // Players steered by a human are never sent anywhere by the computer.
    if (p.team !== team || p.role === 'GK' || p.index === view.controlled || p.index === view.controlled2 || view.parked.has(p.index)) continue
    const d = dist(p.x, p.z, view.ballX, view.ballZ)
    if (d < bestD) {
      best = p
      bestD = d
    }
  }
  return best
}

export function pressersOf(view: AiSnapshot): Set<number> {
  const set = new Set<number>()
  if (view.carrier !== null) {
    const carrier = view.players[view.carrier]
    const chaser = closestOutfield(view, otherTeam(carrier.team))
    if (chaser) set.add(chaser.index)
  } else {
    const a = closestOutfield(view, 0)
    const b = closestOutfield(view, 1)
    if (a) set.add(a.index)
    if (b) set.add(b.index)
  }
  return set
}

function supportOf(view: AiSnapshot): Player | null {
  if (view.carrier === null) return null
  const carrier = view.players[view.carrier]
  let best: Player | null = null
  let bestD = Infinity
  for (const p of view.players) {
    if (p.team !== carrier.team || p.index === carrier.index || p.role === 'GK') continue
    if (p.index === view.controlled || p.index === view.controlled2 || view.parked.has(p.index)) continue
    const d = dist(p.x, p.z, carrier.x, carrier.z)
    if (d < bestD) {
      best = p
      bestD = d
    }
  }
  return best
}

function goalkeeperPoint(p: Player, view: AiSnapshot): { x: number; z: number } {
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

function dribblePoint(p: Player, view: AiSnapshot): { x: number; z: number; face: number } {
  const attacksPos = attacksPositive(p.team, view.team0AttacksPositive)
  const goalX = goalXOf(attacksPos)
  let dx = goalX - p.x
  let dz = -p.z * 0.25
  const len = hypot(dx, dz) || 1
  dx /= len
  dz /= len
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

export function desireFor(p: Player, view: AiSnapshot, pressing: Set<number>): Desire {
  if (p.role === 'GK') {
    const g = goalkeeperPoint(p, view)
    return { x: g.x, z: g.z, sprint: dist(p.x, p.z, view.ballX, view.ballZ) < 18, face: null }
  }

  if (view.carrier === p.index) {
    const d = dribblePoint(p, view)
    return { x: d.x, z: d.z, sprint: true, face: d.face }
  }

  if (pressing.has(p.index)) {
    const leadX = view.ballX + view.ballVx * 0.18
    const leadZ = view.ballZ + view.ballVz * 0.18
    // Stop short of the ball so the stick (0.82 m in front of the body) lands on it,
    // instead of running the body onto the ball and overreaching with the stick.
    const dx = leadX - p.x
    const dz = leadZ - p.z
    const d = hypot(dx, dz) || 1
    const stop = Math.min(0.7, d)
    return {
      x: leadX - (dx / d) * stop,
      z: leadZ - (dz / d) * stop,
      sprint: true,
      face: Math.atan2(dz, dx),
    }
  }

  const support = supportOf(view)
  if (support && support.index === p.index && view.carrier !== null) {
    const carrier = view.players[view.carrier]
    const attacksPos = attacksPositive(p.team, view.team0AttacksPositive)
    const forward = attacksPos ? 1 : -1
    const side = p.lane >= 0 ? 1 : -1
    // Beside and a bit ahead of the carrier; on the inside when the carrier is near the side-line.
    const sz = Math.abs(carrier.z + side * 6) > PITCH.halfW - 2 ? -side : side
    return {
      x: clamp(carrier.x + forward * 5.5, -PITCH.halfL + 2, PITCH.halfL - 2),
      z: carrier.z + sz * 6,
      sprint: false,
      face: null,
    }
  }

  const attacking = view.possession === p.team
  const spot = shapePoint(p, view, attacking)
  if (!attacking) {
    // Defending: pick up a free attacker in this player's area and stand goal-side of them.
    const target = markTargets(view, pressing).get(p.index)
    if (target) {
      const goalX = goalXOf(!attacksPositive(p.team, view.team0AttacksPositive))
      const gx = goalX - target.x
      const gz = -target.z
      const gl = hypot(gx, gz) || 1
      // Between the attacker and the goal, leaning a little towards the ball.
      let mx = target.x + (gx / gl) * 2.2
      let mz = target.z + (gz / gl) * 2.2
      mx += (view.ballX - mx) * 0.08
      mz += (view.ballZ - mz) * 0.08
      return { x: mx, z: mz, sprint: dist(p.x, p.z, mx, mz) > 5, face: null }
    }
  } else {
    getOpen(p, spot, view)
  }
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
 * Where a player stands in the team shape. The whole team moves up and down with the ball and
 * shifts towards the ball side; with the ball the shape is long and wide, without it the team
 * pulls together (shorter and narrower) between the ball and its own goal.
 */
export function shapePoint(p: Player, view: AiSnapshot, attacking: boolean): { x: number; z: number } {
  const attacksPos = attacksPositive(p.team, view.team0AttacksPositive)
  const defX = attacksPos ? -PITCH.halfL : PITCH.halfL
  const span = -2 * defX
  const ballDepth = clamp((view.ballX - defX) / span, 0, 1)
  const [lo, hi] = DEPTH_RANGE[p.role] ?? [0.05, 0.9]
  const spread = attacking ? 0.85 : 0.6
  const depth = clamp(ballDepth + (p.depth - 0.45) * spread, lo, hi)
  const leftSign = attacksPos ? 1 : -1
  const width = PITCH.halfW - 4.2
  const z = p.lane * leftSign * width * (attacking ? 1 : 0.72) + view.ballZ * (attacking ? 0.25 : 0.4)
  return { x: defX + span * depth, z: clamp(z, -PITCH.halfW + 2, PITCH.halfW - 2) }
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
  const reach = 16 * settingsFor(team, view.difficulty).marking
  if (reach <= 0) return marks
  const goalX = goalXOf(!attacksPositive(team, view.team0AttacksPositive))
  const free = view.players.filter(
    // The striker stays up front as an outlet for the counter-attack.
    (q) => q.team === team && q.role !== 'GK' && q.role !== 'ST' && !view.parked.has(q.index) && !pressing.has(q.index) && q.index !== view.controlled && q.index !== view.controlled2,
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

export interface StrikeChoice {
  dirX: number
  dirZ: number
  power: number
  shot: boolean
}

function openness(view: AiSnapshot, p: Player): number {
  let best = 12
  for (const opp of view.players) {
    if (opp.team === p.team || view.parked.has(opp.index)) continue
    best = Math.min(best, dist(opp.x, opp.z, p.x, p.z))
  }
  return best
}

/** A shot, a pass worth playing, or null while the carrier keeps dribbling. */
export function chooseStrike(p: Player, view: AiSnapshot, mustRelease = false): StrikeChoice | null {
  const level = settingsFor(p.team, view.difficulty)
  const attacksPos = attacksPositive(p.team, view.team0AttacksPositive)
  const goalX = goalXOf(attacksPos)
  const inAttCircle = inCircle(p.x, p.z, attacksPos)
  const side = Math.abs(goalX - p.x)
  if (inAttCircle && side < 16 && Math.abs(p.z) < 9) {
    const error = Math.sin(p.index * 12.3 + p.x) * level.shotError
    const dx = goalX - p.x
    const dz = error - p.z * 0.15
    const n = hypot(dx, dz) || 1
    return { dirX: dx / n, dirZ: dz / n, power: level.shotPower, shot: true }
  }

  let pressure = Infinity
  for (const opp of view.players) {
    if (opp.team === p.team) continue
    pressure = Math.min(pressure, dist(opp.x, opp.z, p.x, p.z))
  }

  let best: Player | null = null
  let bestScore = -Infinity
  for (const mate of view.players) {
    if (mate.team !== p.team || mate.index === p.index || mate.role === 'GK' || view.parked.has(mate.index)) continue
    const dx = mate.x - p.x
    const dz = mate.z - p.z
    const d = hypot(dx, dz)
    if (d < 4 || d > 24) continue
    const forward = (attacksPos ? dx : -dx) / (d || 1)
    const score = forward * 2 + openness(view, mate) * 0.35 - d * 0.03
    if (score > bestScore) {
      bestScore = score
      best = mate
    }
  }
  const pressed = pressure < 2.5
  if (best && (bestScore > 1.05 || (pressed && bestScore > 0.15) || (mustRelease && bestScore > 0.15))) {
    const dx = best.x - p.x
    const dz = best.z - p.z
    const n = hypot(dx, dz) || 1
    return wobble({ dirX: dx / n, dirZ: dz / n, power: AI_PASS_POWER, shot: false }, level.passError)
  }
  if (!mustRelease) return null

  // A restart has to be played, but nobody ahead is free (e.g. the centre pass: the whole team is
  // in its own half). Play it safe to the freest team-mate, backwards if needed, instead of
  // hitting it blindly forward to the other team.
  let safe: Player | null = null
  let safeScore = -Infinity
  for (const mate of view.players) {
    if (mate.team !== p.team || mate.index === p.index || mate.role === 'GK' || view.parked.has(mate.index)) continue
    const dx = mate.x - p.x
    const dz = mate.z - p.z
    const d = hypot(dx, dz)
    if (d < 3 || d > 32) continue
    const free = openness(view, mate)
    if (free < 3) continue
    const forward = (attacksPos ? dx : -dx) / (d || 1)
    const score = free * 0.5 + forward - d * 0.03
    if (score > safeScore) {
      safeScore = score
      safe = mate
    }
  }
  if (safe) {
    const dx = safe.x - p.x
    const dz = safe.z - p.z
    const n = hypot(dx, dz) || 1
    return wobble({ dirX: dx / n, dirZ: dz / n, power: AI_PASS_POWER, shot: false }, level.passError)
  }

  const dx = goalX - p.x
  const dz = -p.z * 0.2
  const n = hypot(dx, dz) || 1
  return wobble({ dirX: dx / n, dirZ: dz / n, power: AI_PASS_POWER, shot: false }, level.passError)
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
