import { clamp, hypot } from './math'
import { goalXOf, inCircle, intoField } from './pitch'
import { attacksPositive, formationPoint, JOG, SPRINT } from './player'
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
  team0AttacksPositive: boolean
  difficulty: Difficulty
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

function closestOutfield(view: AiSnapshot, team: TeamId, skip: number): Player | null {
  let best: Player | null = null
  let bestD = Infinity
  for (const p of view.players) {
    if (p.team !== team || p.role === 'GK' || p.index === skip) continue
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
    const chaser = closestOutfield(view, otherTeam(carrier.team), view.controlled)
    if (chaser) set.add(chaser.index)
  } else {
    const a = closestOutfield(view, 0, view.controlled)
    const b = closestOutfield(view, 1, -1)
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
    if (p.index === view.controlled) continue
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
    return {
      x: carrier.x + forward * 5.5,
      z: carrier.z + side * 6,
      sprint: false,
      face: null,
    }
  }

  const spot = formationPoint(p, view.ballX, view.team0AttacksPositive)
  if (view.carrier !== null && view.players[view.carrier].team === p.team && (p.role === 'LW' || p.role === 'RW' || p.role === 'ST')) {
    const attacksPos = attacksPositive(p.team, view.team0AttacksPositive)
    spot.x += (attacksPos ? 1 : -1) * 3.5
  }
  const far = dist(p.x, p.z, spot.x, spot.z)
  return { x: spot.x, z: spot.z, sprint: far > 8, face: null }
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
    if (opp.team === p.team) continue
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
    if (mate.team !== p.team || mate.index === p.index || mate.role === 'GK') continue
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
