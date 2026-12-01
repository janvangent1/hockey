import { clamp } from './math'
import { goalXOf, inAttackingHalf, inCircle, inDefensive23, intoField, MODE, PITCH } from './pitch'
import { rules } from './category'
import type { Restart, TeamId } from './types'
import { otherTeam } from './types'

export interface Flight {
  prevX: number
  prevY: number
  prevZ: number
  x: number
  y: number
  z: number
}

export type BallEvent =
  | { type: 'goal'; team: TeamId }
  | { type: 'restart'; restart: Restart }

function attacksPos(team: TeamId, team0AttacksPositive: boolean): boolean {
  return team === 0 ? team0AttacksPositive : !team0AttacksPositive
}

/**
 * Where an attacking free hit may not go straight into the circle: the ball must first roll
 * `PITCH.freeDist` or be touched by another player. Per the rules in force: within the attacking
 * 23 m zone (U10 field, 5 m) or on the whole attacking half (U10 hall, 3 m).
 */
export function circleRestricted(x: number, z: number, attackGoal: boolean): boolean {
  return rules().circleRestriction === 'half' ? inAttackingHalf(x, attackGoal) : inDefensive23(x, z, attackGoal)
}

export function centerRestart(team: TeamId): Restart {
  return { team, kind: 'center', x: 0, z: 0, restrictCircle: false }
}

export function freeHit(team: TeamId, x: number, z: number, team0AttacksPositive: boolean): Restart {
  let px = clamp(x, -PITCH.halfL + 0.8, PITCH.halfL - 0.8)
  let pz = clamp(z, -PITCH.halfW + 0.8, PITCH.halfW - 0.8)
  const attackGoal = attacksPos(team, team0AttacksPositive)
  if (inCircle(px, pz, attackGoal)) {
    const goalX = goalXOf(attackGoal)
    px = goalX + intoField(attackGoal) * (PITCH.circleR + 0.55)
    pz = clamp(pz, -PITCH.halfW + 1, PITCH.halfW - 1)
  }
  return {
    team,
    kind: 'free',
    x: px,
    z: pz,
    restrictCircle: circleRestricted(px, pz, attackGoal),
  }
}

/** Penalty stroke: the ball on the penalty spot in front of the goal. */
export function penaltyStroke(team: TeamId, goalPositive: boolean): Restart {
  const goalX = goalXOf(goalPositive)
  return { team, kind: 'stroke', x: goalX + intoField(goalPositive) * PITCH.penaltySpot, z: 0, restrictCircle: false }
}

export function penaltyCorner(team: TeamId, goalPositive: boolean, sideZ: number): Restart {
  const goalX = goalXOf(goalPositive)
  const side = sideZ === 0 ? 1 : Math.sign(sideZ)
  const z = clamp(side * (PITCH.post + PITCH.cornerMark), -PITCH.halfW + 1.2, PITCH.halfW - 1.2)
  return {
    team,
    kind: 'corner',
    x: goalX + intoField(goalPositive) * 0.45,
    z,
    restrictCircle: false,
  }
}

function defenceHit(team: TeamId, goalPositive: boolean, zAt: number, metres: 15 | 23): Restart {
  const goalX = goalXOf(goalPositive)
  return {
    team,
    kind: metres === 15 ? 'back15' : 'back23',
    x: goalX + intoField(goalPositive) * metres,
    z: clamp(zAt, -PITCH.halfW + 2, PITCH.halfW - 2),
    restrictCircle: false,
  }
}

/**
 * Long corner (current FIH rules): the defenders put the ball over their own back-line
 * unintentionally, so the attackers restart on the 23 m line, in line with where it went out.
 */
export function longCorner(team: TeamId, goalPositive: boolean, zAt: number): Restart {
  const goalX = goalXOf(goalPositive)
  return {
    team,
    kind: 'longcorner',
    x: goalX + intoField(goalPositive) * PITCH.area23,
    z: clamp(zAt, -PITCH.halfW + 1, PITCH.halfW - 1),
    restrictCircle: true,
  }
}

/**
 * Restart for a foul: a foul by a defender inside their own circle gives a penalty corner, or a
 * penalty stroke when it was deliberate or stopped a probable goal (where the category's rules
 * have one: U10 indoor has no stroke). Anywhere else it is a free hit where the foul happened.
 */
export function restartForFoul(
  fouler: TeamId,
  x: number,
  z: number,
  team0AttacksPositive: boolean,
  deliberate = false,
): Restart {
  const foulerAttacksPos = attacksPos(fouler, team0AttacksPositive)
  const victim = otherTeam(fouler)
  for (const goalPositive of [true, false]) {
    if (inCircle(x, z, goalPositive) && foulerAttacksPos !== goalPositive) {
      return deliberate && rules().penaltyStroke ? penaltyStroke(victim, goalPositive) : penaltyCorner(victim, goalPositive, z)
    }
  }
  return freeHit(victim, x, z, team0AttacksPositive)
}

/**
 * Goal or restart when the ball leaves the pitch.
 * A goal counts only if an attacker had played the ball inside that circle
 * and it had not left the circle since.
 */
export function evaluateBallOut(
  flight: Flight,
  lastTouch: TeamId,
  /** The defenders hit the ball over their own back-line on purpose (U10: penalty corner). */
  deliberateByDefender: boolean,
  eligiblePos: boolean,
  eligibleNeg: boolean,
  team0AttacksPositive: boolean,
): BallEvent | null {
  const { prevX, prevY, prevZ, x, y, z } = flight
  const crossedPos = prevX <= PITCH.halfL && x > PITCH.halfL
  const crossedNeg = prevX >= -PITCH.halfL && x < -PITCH.halfL
  if (crossedPos || crossedNeg) {
    const goalPositive = crossedPos
    const goalX = goalXOf(goalPositive)
    const dx = x - prevX
    const t = Math.abs(dx) < 1e-6 ? 1 : (goalX - prevX) / dx
    const yAt = prevY + (y - prevY) * t
    const zAt = prevZ + (z - prevZ) * t
    const inMouth = Math.abs(zAt) <= PITCH.post && yAt >= 0 && yAt <= PITCH.goalHeight
    const attacking = goalPositive
      ? team0AttacksPositive
        ? 0
        : 1
      : team0AttacksPositive
        ? 1
        : 0
    const eligible = goalPositive ? eligiblePos : eligibleNeg
    if (inMouth && eligible) return { type: 'goal', team: attacking as TeamId }
    const defender = otherTeam(attacking as TeamId)
    if (lastTouch === attacking) return { type: 'restart', restart: defenceHit(defender, goalPositive, zAt, 15) }
    // Played over on purpose by a defender: penalty corner (KBHB U10: "played over the back line
    // deliberately by the defence: PC"). Otherwise a long corner for the attackers.
    if (deliberateByDefender) return { type: 'restart', restart: penaltyCorner(attacking as TeamId, goalPositive, zAt) }
    return { type: 'restart', restart: longCorner(attacking as TeamId, goalPositive, zAt) }
  }

  // Indoor the side-boards keep the ball in play.
  const leftSideline = !MODE.indoor && Math.abs(prevZ) <= PITCH.halfW && Math.abs(z) > PITCH.halfW
  if (leftSideline) {
    const side = z > 0 ? 1 : -1
    const team = otherTeam(lastTouch)
    const px = clamp(x, -PITCH.halfL + 1, PITCH.halfL - 1)
    const pz = side * (PITCH.halfW - 1.35)
    return {
      type: 'restart',
      restart: {
        team,
        kind: 'sideline',
        x: px,
        z: pz,
        restrictCircle: circleRestricted(px, pz, attacksPos(team, team0AttacksPositive)),
      },
    }
  }
  return null
}

export function pointToSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const abx = bx - ax
  const abz = bz - az
  const len2 = abx * abx + abz * abz
  if (len2 < 1e-8) return Math.hypot(px - ax, pz - az)
  let t = ((px - ax) * abx + (pz - az) * abz) / len2
  t = clamp(t, 0, 1)
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t))
}
