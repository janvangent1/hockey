import { PITCH } from './pitch'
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
 * 8-a-side (U10 / U12 hockey): a goalkeeper, 3 defenders, 3 midfielders and 1 striker.
 * Lanes are wider than in 11-a-side so 7 outfield players still cover the width.
 */
const SHAPE: Slot[] = [
  { role: 'GK', label: 'K', depth: 0.045, lane: 0, number: 1 },
  { role: 'LB', label: 'LV', depth: 0.22, lane: -0.72, number: 2 },
  { role: 'LCB', label: 'CV', depth: 0.18, lane: 0, number: 3 },
  { role: 'RB', label: 'RV', depth: 0.22, lane: 0.72, number: 4 },
  { role: 'LM', label: 'LM', depth: 0.46, lane: -0.62, number: 5 },
  { role: 'CM', label: 'CM', depth: 0.42, lane: 0, number: 6 },
  { role: 'RM', label: 'RM', depth: 0.46, lane: 0.62, number: 7 },
  { role: 'ST', label: 'SP', depth: 0.72, lane: 0, number: 8 },
]

/** Players per team. */
export const TEAM_SIZE = SHAPE.length

/**
 * The user's team (team 0) is always Gantoise: a squad of 10.
 * The first 8 start (the first name is the goalkeeper); the last 2 start on the bench.
 * Shirt numbers follow this order (1..10).
 */
export const GANTOISE_SQUAD = ['Jeroom', 'Cas', 'Victor', 'Walt', 'Gustave', 'Kasper', 'Raphaël', 'Leo', 'Aster', 'Alexandre']

/** Who wears a shirt: the parts of a Player that change when a substitute comes on. */
export interface Identity {
  name: string
  number: number
  skin: number
}

export function squadIdentity(i: number): Identity {
  return { name: GANTOISE_SQUAD[i], number: i + 1, skin: (i * 3 + 1) % 5 }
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
  const players: Player[] = []
  SHAPE.forEach((slot, i) => {
    const p = makePlayer(i, 0, slot, GANTOISE_SQUAD[i])
    Object.assign(p, squadIdentity(i))
    players.push(p)
  })
  SHAPE.forEach((slot, i) => players.push(makePlayer(TEAM_SIZE + i, 1, slot, OPPONENTS.leeuwen.names[i])))
  return players
}

export function attacksPositive(team: TeamId, team0AttacksPositive: boolean): boolean {
  return team === 0 ? team0AttacksPositive : !team0AttacksPositive
}

/** Formation slot. depth 0 is the team's own goal line. lane -1 is that team's left. */
export function formationPoint(
  p: Player,
  ballX: number,
  team0AttacksPositive: boolean,
): { x: number; z: number } {
  const attacksPos = attacksPositive(p.team, team0AttacksPositive)
  const defX = attacksPos ? -PITCH.halfL : PITCH.halfL
  const attX = -defX
  const span = attX - defX
  const ballDepth = clamp((ballX - defX) / span, 0, 1)
  const depth = clamp(p.depth + ballDepth * 0.16, 0.03, 0.9)
  const x = defX + span * depth
  const leftSign = attacksPos ? 1 : -1
  const z = p.lane * leftSign * (PITCH.halfW - 4.2)
  return { x, z }
}

export function stickPoint(p: Player): { x: number; z: number } {
  return {
    x: p.x + Math.cos(p.facing) * 0.82,
    z: p.z + Math.sin(p.facing) * 0.82,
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
  const inner = goalX + (defendsPositive ? -1 : 1) * PITCH.area23
  const minX = Math.min(goalX - 0.3, inner)
  const maxX = Math.max(goalX - 0.3, inner)
  p.x = clamp(p.x, minX, maxX)
  p.z = clamp(p.z, -PITCH.halfW + 0.45, PITCH.halfW - 0.45)
}
