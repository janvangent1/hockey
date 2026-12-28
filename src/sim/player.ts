import { PITCH } from './pitch'
import { category, keeperReach } from './category'
import type { Player, Role, TeamId } from './types'
import { clamp, hypot } from './math'
import { OPPONENTS } from './teams'

export const JOG = 5.7
export const SPRINT = 8.3
/** Seconds of sprinting on a full tank. */
export const SPRINT_SECONDS = 4
/** Seconds to refill an empty tank while not sprinting. */
export const RECOVER_SECONDS = 7
/** How long an exhausted player stays slow. */
export const EXHAUSTED_SECONDS = 2.5
/** Running speed while exhausted: a bit slower than a normal jog. */
export const TIRED = JOG * 0.8

interface Slot {
  role: Role
  label: string
  depth: number
  lane: number
  number: number
}

/**
 * 8-a-side (U10 / U12): a goalkeeper, 3 defenders, 3 midfielders and 1 striker.
 * Lanes are wider than in 11-a-side so 7 outfield players still cover the width.
 */
const SHAPE_8: Slot[] = [
  { role: 'GK', label: 'K', depth: 0.045, lane: 0, number: 1 },
  { role: 'LB', label: 'LV', depth: 0.22, lane: -0.72, number: 2 },
  { role: 'LCB', label: 'CV', depth: 0.18, lane: 0, number: 3 },
  { role: 'RB', label: 'RV', depth: 0.22, lane: 0.72, number: 4 },
  { role: 'LM', label: 'LM', depth: 0.46, lane: -0.62, number: 5 },
  { role: 'CM', label: 'CM', depth: 0.42, lane: 0, number: 6 },
  { role: 'RM', label: 'RM', depth: 0.46, lane: 0.62, number: 7 },
  { role: 'ST', label: 'SP', depth: 0.72, lane: 0, number: 8 },
]

/** 11-a-side (senioren): a back four, three midfielders and three forwards. */
const SHAPE_11: Slot[] = [
  { role: 'GK', label: 'K', depth: 0.04, lane: 0, number: 1 },
  { role: 'LB', label: 'LV', depth: 0.2, lane: -0.78, number: 2 },
  { role: 'LCB', label: 'LCV', depth: 0.16, lane: -0.28, number: 3 },
  { role: 'RCB', label: 'RCV', depth: 0.16, lane: 0.28, number: 4 },
  { role: 'RB', label: 'RV', depth: 0.2, lane: 0.78, number: 5 },
  { role: 'LM', label: 'LM', depth: 0.42, lane: -0.72, number: 6 },
  { role: 'CM', label: 'CM', depth: 0.4, lane: 0, number: 7 },
  { role: 'RM', label: 'RM', depth: 0.42, lane: 0.72, number: 8 },
  { role: 'LW', label: 'LS', depth: 0.68, lane: -0.55, number: 9 },
  { role: 'ST', label: 'SP', depth: 0.74, lane: 0, number: 10 },
  { role: 'RW', label: 'RS', depth: 0.68, lane: 0.55, number: 11 },
]

/** The line-up of the category being played (8-a-side for the youth, 11-a-side for senioren). */
export function teamShape(): Slot[] {
  return category().outdoor.onField > 8 ? SHAPE_11 : SHAPE_8
}

/** Players per team, including those who sit out indoors. */
export function teamSize(): number {
  return teamShape().length
}

/**
 * The user's team (team 0) is always Gantoise, named per category (see category.ts). Each match
 * the line-up is shuffled (see squad.ts). Youth shirt numbers follow the squad's order; the first
 * teams wear their real numbers.
 */
export function gantoiseSquad(): string[] {
  return category().squad
}

/** Who wears a shirt: the parts of a Player that change when a substitute comes on. */
export interface Identity {
  name: string
  number: number
  skin: number
  line?: Player['line']
}

export function squadIdentity(i: number): Identity {
  const m = category().members[i]
  return { name: m.name, number: m.number, skin: (i * 3 + 1) % 5, line: m.line }
}

export const HOME_NAME = 'Gantoise'
export const HOME_SHORT = 'GAN'

function makePlayer(index: number, team: TeamId, slot: Slot, name: string): Player {
  return {
    index,
    team,
    role: slot.role,
    label: slot.label,
    number: slot.number,
    name,
    depth: slot.depth,
    lane: slot.lane,
    x: 0,
    z: 0,
    vx: 0,
    vz: 0,
    facing: team === 0 ? 0 : Math.PI,
    think: 0,
    retrap: 0,
    skin: slot.number % 5,
    hasBall: false,
    stamina: 1,
    exhausted: 0,
  }
}

export function createRoster(): Player[] {
  const shape = teamShape()
  const size = shape.length
  const players: Player[] = []
  shape.forEach((slot, i) => {
    const p = makePlayer(i, 0, slot, gantoiseSquad()[i])
    Object.assign(p, squadIdentity(i))
    players.push(p)
  })
  shape.forEach((slot, i) => players.push(makePlayer(size + i, 1, slot, OPPONENTS.leeuwen.names[i])))
  return players
}

export function attacksPositive(team: TeamId, team0AttacksPositive: boolean): boolean {
  return team === 0 ? team0AttacksPositive : !team0AttacksPositive
}

/** How far in front of a player the stick plays the ball (m). */
export const STICK_REACH = 0.82

export function stickPoint(p: Player): { x: number; z: number } {
  return {
    x: p.x + Math.cos(p.facing) * STICK_REACH,
    z: p.z + Math.sin(p.facing) * STICK_REACH,
  }
}

export function accelerate(p: Player, targetVx: number, targetVz: number, dt: number): void {
  const ax = targetVx - p.vx
  const az = targetVz - p.vz
  const a = hypot(ax, az)
  const max = 30 * dt
  if (a > max && a > 0) {
    p.vx += (ax / a) * max
    p.vz += (az / a) * max
  } else {
    p.vx = targetVx
    p.vz = targetVz
  }
  p.x += p.vx * dt
  p.z += p.vz * dt
}

export function turnToward(p: Player, angle: number, dt: number): void {
  let d = angle - p.facing
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  const max = 11 * dt
  if (d > max) d = max
  if (d < -max) d = -max
  p.facing += d
}

export function clampOutfield(p: Player): void {
  p.x = clamp(p.x, -PITCH.halfL + 0.45, PITCH.halfL - 0.45)
  p.z = clamp(p.z, -PITCH.halfW + 0.45, PITCH.halfW - 0.45)
}

export function clampGoalkeeper(p: Player, team0AttacksPositive: boolean): void {
  const defendsPositive = !attacksPositive(p.team, team0AttacksPositive)
  const goalX = defendsPositive ? PITCH.halfL : -PITCH.halfL
  // The keeper may not leave the circle plus the margin the rules allow (U10 field: the 5 m dotted line).
  const reach = keeperReach()
  const inner = goalX + (defendsPositive ? -1 : 1) * reach
  const minX = Math.min(goalX - 0.3, inner)
  const maxX = Math.max(goalX - 0.3, inner)
  p.x = clamp(p.x, minX, maxX)
  p.z = clamp(p.z, -PITCH.halfW + 0.45, PITCH.halfW - 0.45)
  // The circle is every point within circleR of the goal mouth; the keeper's area is that shape
  // `reach` wide, so it follows the arc out to the sides as well, not just straight ahead.
  const mouthZ = clamp(p.z, -PITCH.post, PITCH.post)
  const dx = p.x - goalX
  const dz = p.z - mouthZ
  const d = hypot(dx, dz)
  if (d > reach) {
    p.x = goalX + (dx / d) * reach
    p.z = mouthZ + (dz / d) * reach
    p.x = clamp(p.x, minX, maxX)
  }
}
