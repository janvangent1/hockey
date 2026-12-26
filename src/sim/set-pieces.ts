import * as squad from './squad'
import { hypot } from './math'
import { accelerate, attacksPositive, clampGoalkeeper, clampOutfield, JOG, turnToward } from './player'
import { goalXOf, inAttackingHalf, inCircle, inDefensive23, inPitch, intoField, PITCH } from './pitch'
import { rules } from './category'
import { freeHit } from './rules'
import { type Player, type Restart, otherTeam } from './types'
import type { Match } from './match'

/*
 * Restarts: who takes a free hit, penalty corner or stroke, where the taker and everyone else
 * stand, how far the others keep away, and how a stroke ends.
 */

/** Who takes this restart: a fixed position for a centre pass, corner or stroke, else the nearest player. */

export function pickTaker(m: Match, restart: Restart): number {
  if (restart.kind === 'center') return squad.activeRole(m, restart.team, ['CM', 'ST']).index
  // A midfielder injects; the striker waits at the top of the circle to shoot.
  if (restart.kind === 'corner') return squad.activeRole(m, restart.team, ['LM', 'RM']).index
  if (restart.kind === 'stroke') return squad.activeRole(m, restart.team, ['ST', 'CM']).index
  // "Mijn speler": a free hit near the user's player is theirs to take.
  if (m.locked && restart.team === m.players[m.mySlot].team) {
    const me = m.players[m.mySlot]
    if (me.role !== 'GK' && hypot(me.x - restart.x, me.z - restart.z) < 15) return me.index
  }
  let best = squad.activeRole(m, restart.team, ['CM', 'ST']).index
  let bestD = Infinity
  for (const p of m.players) {
    if (p.team !== restart.team || p.role === 'GK' || m.parked.has(p.index)) continue
    const d = hypot(p.x - restart.x, p.z - restart.z)
    if (d < bestD) {
      bestD = d
      best = p.index
    }
  }
  return best
}

/** Keep the taker behind the ball, facing where the restart goes (or where a human aims it). */
export function pinTaker(m: Match): void {
  if (!m.restart) return
  const p = m.players[m.taker]
  let face = attacksPositive(p.team, m.team0AttacksPositive) ? 0 : Math.PI
  if (m.restart.kind === 'stroke') face = Math.atan2(-m.restart.z, goalXOf(attacksPositive(p.team, m.team0AttacksPositive)) - m.restart.x)
  else if (m.restart.kind === 'corner') {
    // The injector faces the top of the circle, where the striker waits.
    const goalPositive = attacksPositive(p.team, m.team0AttacksPositive)
    const topX = (goalPositive ? PITCH.halfL : -PITCH.halfL) + (goalPositive ? -1 : 1) * (PITCH.circleR + 0.8)
    face = Math.atan2(-m.restart.z, topX - m.restart.x)
  }
  // A human taker who has aimed: that way (the taker steps round the ball).
  if (m.takerAim !== null && m.isHuman(m.taker)) face = m.takerAim
  p.facing = face
  p.x = m.restart.x - Math.cos(face) * 0.78
  p.z = m.restart.z - Math.sin(face) * 0.78
  p.vx = 0
  p.vz = 0
  m.ball.x = m.restart.x
  m.ball.z = m.restart.z
  m.ball.y = m.ball.radius
  m.ball.vx = 0
  m.ball.vy = 0
  m.ball.vz = 0
}

/**
 * Penalty corner, U10 rules (KBHB / ARBH 2025-26): the ball on the back-line at least 10 m from
 * the post, the injector with a foot outside the field. Defending: the keeper in the goal and
 * 3 defenders (U12: 4, see category.ts) behind the back-line; all other defenders wait in the other circle (indoor: near
 * the far back-line) until the ball is played. Everyone except the injector stays outside the
 * circle and 5 m from the injector. The striker waits at the top of the circle to take the ball
 * outside it (a goal only counts once the ball has been out), two attackers wait at the sides
 * of the circle, the rest stays back as cover.
 */
export function setupCorner(m: Match, r: Restart): void {
  const att = r.team
  const goalPositive = attacksPositive(att, m.team0AttacksPositive)
  const goalX = goalXOf(goalPositive)
  const into = intoField(goalPositive)
  const R = PITCH.circleR
  const hold = (p: Player, x: number, z: number, faceX: number, faceZ: number) => {
    m.cornerHold.set(p.index, { x, z, face: Math.atan2(faceZ - z, faceX - x) })
    p.x = x
    p.z = z
    p.vx = 0
    p.vz = 0
  }
  const active = (p: Player) => !m.parked.has(p.index)
  const attackers = m.players.filter((p) => p.team === att && p.role !== 'GK' && p.index !== m.taker && active(p))
  const striker = attackers.find((p) => p.role === 'ST') ?? attackers[0]
  const others = attackers.filter((p) => p !== striker)
  const ring = others.slice(0, 2)
  const cover = others.slice(2)
  // Just outside the top of the circle, as a real stopper: the stick (about 0.8 m in front) stops
  // the ball outside the line, and one or two steps take it back in for the drag flick before the
  // defenders' runners arrive.
  if (striker) hold(striker, goalX + into * (R + 1.8), 0, r.x, r.z)
  // Around the circle, but away from the injector's side so nobody is within 5 m of the ball.
  const side = Math.sign(r.z) || 1
  const angles = [-side * 40, side * 30]
  ring.forEach((p, i) => {
    const a = (angles[i] * Math.PI) / 180
    let rad = R + 1.4
    let x = goalX + into * Math.cos(a) * rad
    let z = Math.sin(a) * rad + Math.sign(Math.sin(a)) * PITCH.post
    for (let k = 0; k < 20 && (inCircle(x, z, goalPositive) || hypot(x - r.x, z - r.z) < PITCH.five + 0.5); k++) {
      rad += 0.6
      x = goalX + into * Math.cos(a) * rad
      z = Math.sin(a) * rad + Math.sign(Math.sin(a)) * PITCH.post
    }
    hold(p, x, z, goalX, 0)
  })
  // Cover: spread out well behind the circle, ready for a counter-attack.
  cover.forEach((p, i) => hold(p, goalX + into * (R + 10 + (i % 2) * 6), (i - (cover.length - 1) / 2) * PITCH.halfW * 0.45, goalX, 0))

  const def = otherTeam(att)
  const keeper = m.players.find((p) => p.team === def && p.role === 'GK')
  const defenders = m.players
    .filter((p) => p.team === def && p.role !== 'GK' && active(p))
    .sort((a, b) => Math.abs(a.x - goalX) - Math.abs(b.x - goalX))
  // Behind the back line with a face mask on: U10 three, U11/U12 and seniors four (category.ts).
  //  - 'goal' (KBHB youth outdoor): in the goal beside the keeper, two by the posts and the others
  //    either side of the keeper.
  //  - 'runners' (FIH outdoor 13.3g: anywhere behind the back line) as teams line up: the first
  //    runner just outside the post on the injector's side, a defender inside the goal by the far
  //    post, a second runner beside the first, and one inside the goal by the near post.
  //  - 'farside' (FIH indoor 13.3f): beside the goal on the side away from the injector.
  const P = PITCH.post
  const layout = rules().cornerLine
  const lineZ =
    layout === 'farside'
      ? [0, 1, 2, 3].map((k) => -side * (P + 0.8 + k * 0.9))
      : layout === 'runners'
        ? [side * (P + 1), -side * (P - 0.45), side * (P + 2.2), side * (P - 0.45)]
        : [-0.86 * P, 0.86 * P, side * 0.43 * P, -side * 0.43 * P]
  // The keeper in the goal: in the middle between the defenders there, else a little towards the injector's side.
  if (keeper) hold(keeper, goalX + into * 0.05, layout === 'goal' ? 0 : side * 0.3, r.x, r.z)
  m.maskGoalX = goalX
  const onLine = Math.min(rules().cornerDefenders, lineZ.length)
  // The rest of the defenders: youth and indoor wait in the other circle (indoor: within 9 m of
  // the far back-line). Senioren outdoors wait beyond the centre line.
  const farX = -goalX
  const farInto = -into
  const halfway = rules().cornerRest === 'halfway'
  let k = 0
  const rest = defenders.length - onLine
  defenders.forEach((p, i) => {
    if (i < onLine) {
      hold(p, goalX - into * 0.05, lineZ[i], r.x, r.z)
      m.masked.add(p.index)
    } else if (halfway) {
      hold(p, into * (6 + (k % 2) * 3), (k - (rest - 1) / 2) * 4, goalX, 0)
      k++
    } else {
      hold(p, farX + farInto * (3.5 + (k % 2) * 2.5), (k - (rest - 1) / 2) * 3, goalX, 0)
      k++
    }
  })
}

/**
 * Penalty stroke (U10 outdoor): the ball on the penalty spot, the taker behind it, the defending
 * keeper on the goal line. Everyone else waits beyond the 23 m line until the stroke is over.
 */
export function setupStroke(m: Match, r: Restart): void {
  const goalPositive = attacksPositive(r.team, m.team0AttacksPositive)
  const goalX = goalXOf(goalPositive)
  const into = intoField(goalPositive)
  const hold = (p: Player, x: number, z: number, faceX: number, faceZ: number) => {
    m.cornerHold.set(p.index, { x, z, face: Math.atan2(faceZ - z, faceX - x) })
    p.x = x
    p.z = z
    p.vx = 0
    p.vz = 0
  }
  const keeper = m.players.find((p) => p.team !== r.team && p.role === 'GK')
  if (keeper) hold(keeper, goalX + into * 0.2, 0, r.x, r.z)
  const others = m.players.filter((p) => p !== keeper && p.index !== m.taker && !m.parked.has(p.index))
  others.forEach((p, i) => {
    const z = -PITCH.halfW * 0.75 + (i * PITCH.halfW * 1.5) / Math.max(1, others.length - 1)
    hold(p, goalX + into * (PITCH.area23 + 2 + (i % 2) * 2), z, goalX, 0)
  })
}

/** The stroke has been taken and came to nothing (saved, stopped or too long ago). */
export function strokeOver(m: Match): boolean {
  const s = m.strokeLive
  if (!s) return false
  if (m.time > s.until) return true
  const c = m.ball.carrier
  if (c !== null && m.players[c].team !== s.team) return true
  return hypot(m.ball.vx, m.ball.vz) < 0.3 && m.time > s.until - 1.6
}

/** No goal from the stroke: free hit for the defenders, 15 m in front of the goal. */
export function endStroke(m: Match): void {
  const s = m.strokeLive
  m.strokeLive = null
  m.cornerHold.clear()
  if (!s) return
  const goalX = goalXOf(s.goalPositive)
  const r = freeHit(otherTeam(s.team), goalX + intoField(s.goalPositive) * 15, 0, m.team0AttacksPositive)
  m.callStop(r, 'STRAFBAL GEMIST', 'free', 'Vrije slag op 15 m')
}

/**
 * Who must keep the free-hit distance (5 m outdoor, 3 m indoor) from the ball at this restart:
 * the opponents; in the opponents' half (U10 outdoor) everyone except the taker. Players on a
 * set position (penalty corner, stroke) are placed separately.
 */
export function mustKeepDistance(m: Match, p: Player, r: Restart): boolean {
  if (m.parked.has(p.index) || p.index === m.taker || m.cornerHold.has(p.index)) return false
  if (r.kind === 'corner' || r.kind === 'stroke') return false
  if (p.team !== r.team) return true
  return teammatesMustStepBack(m, r)
}

/** Team-mates of the taker keep the distance too: the whole attacking half (youth), or only the 23 m zone (senioren). */
function teammatesMustStepBack(m: Match, r: Restart): boolean {
  const set = rules()
  if (!set.everyoneAwayInAttackingHalf) return false
  if (r.kind !== 'free' && r.kind !== 'sideline' && r.kind !== 'longcorner') return false
  const attack = attacksPositive(r.team, m.team0AttacksPositive)
  return set.teammatesAway === 'zone23' ? inDefensive23(r.x, r.z, attack) : inAttackingHalf(r.x, attack)
}

/** A computer team-mate of the taker at a free hit: not required, but stays out of the circle. */
export function givesRoom(m: Match, p: Player, r: Restart): boolean {
  if (p.team !== r.team || p.index === m.taker || m.parked.has(p.index) || m.cornerHold.has(p.index)) return false
  return r.kind !== 'corner' && r.kind !== 'stroke' && r.kind !== 'center'
}

/** Put a player `dist` from the point, as close to where they stand as the field allows. */
function placeAway(m: Match, p: Player, x: number, z: number, dist: number): void {
  let dx = p.x - x
  let dz = p.z - z
  if (hypot(dx, dz) < 0.05) {
    dx = attacksPositive(p.team, m.team0AttacksPositive) ? -1 : 1
    dz = 0
  }
  const base = Math.atan2(dz, dx)
  for (let k = 0; k <= 12; k++) {
    for (const sign of k === 0 ? [1] : [1, -1]) {
      const a = base + sign * k * (Math.PI / 12)
      const nx = x + Math.cos(a) * dist
      const nz = z + Math.sin(a) * dist
      if (!inPitch(nx, nz, 0.5)) continue
      p.x = nx
      p.z = nz
      return
    }
  }
}

/** At a restart: everyone who must, stands the free-hit distance from the ball. */
export function pushOpponents(m: Match): void {
  const r = m.restart
  if (!r) return
  const need = PITCH.freeDist
  for (const p of m.players) {
    if (!mustKeepDistance(m, p, r) && !(givesRoom(m, p, r) && !m.isHuman(p.index))) continue
    if (hypot(p.x - r.x, p.z - r.z) >= need) continue
    placeAway(m, p, r.x, r.z, need + 0.05)
    if (p.role === 'GK') clampGoalkeeper(p, m.team0AttacksPositive)
  }
}

/** While the umpire shows the decision, players walk away from where the ball will be put. */
export function retreat(m: Match, r: Restart, dt: number): void {
  const need = PITCH.freeDist + 0.3
  // The player of the restart team nearest the spot will take it.
  let takerGuess = -1
  let best = Infinity
  for (const p of m.players) {
    if (p.team !== r.team || p.role === 'GK' || m.parked.has(p.index)) continue
    const d = hypot(p.x - r.x, p.z - r.z)
    if (d < best) {
      best = d
      takerGuess = p.index
    }
  }
  const everyone = teammatesMustStepBack(m, r)
  for (const p of m.players) {
    if (m.parked.has(p.index) || p.index === takerGuess || r.kind === 'corner' || r.kind === 'stroke' || r.kind === 'center') continue
    if (p.team === r.team && !everyone) continue
    const dx = p.x - r.x
    const dz = p.z - r.z
    const d = hypot(dx, dz)
    if (d >= need) {
      p.vx *= 0.8
      p.vz *= 0.8
      continue
    }
    const ux = d > 0.05 ? dx / d : 1
    const uz = d > 0.05 ? dz / d : 0
    accelerate(p, ux * JOG * 0.9, uz * JOG * 0.9, dt)
    turnToward(p, Math.atan2(-uz, -ux), dt)
    if (p.role === 'GK') clampGoalkeeper(p, m.team0AttacksPositive)
    else clampOutfield(p)
  }
}

/** Centre pass not taken yet: nobody crosses into the other half. */
export function keepOwnHalf(m: Match): void {
  for (const p of m.players) {
    if (p.index === m.taker || m.parked.has(p.index)) continue
    if (attacksPositive(p.team, m.team0AttacksPositive)) p.x = Math.min(p.x, -0.3)
    else p.x = Math.max(p.x, 0.3)
  }
}

/** An attacker (not the keeper) while their penalty corner ball has not yet left the circle. */
export function waitsOutsideCircle(m: Match, p: Player): boolean {
  return m.cornerExit !== 0 && p.role !== 'GK' && attacksPositive(p.team, m.team0AttacksPositive) === m.cornerExit > 0
}

/**
 * Move a point out of the circle at the `goalPositive` end (straight away from the goal), with
 * room to spare: a player reaches a little in front of himself, and should stop the ball outside.
 */
export function outsideCircle(pt: { x: number; z: number }, goalPositive: boolean): void {
  const goalX = goalXOf(goalPositive)
  let moved = false
  for (let k = 0; k < 40 && inCircle(pt.x, pt.z, goalPositive); k++) {
    const dx = pt.x - goalX
    const d = hypot(dx, pt.z) || 1
    pt.x += (dx / d) * 0.3
    pt.z += (pt.z / d) * 0.3
    moved = true
  }
  if (!moved) return
  const dx = pt.x - goalX
  const d = hypot(dx, pt.z) || 1
  pt.x += (dx / d) * 3
  pt.z += (pt.z / d) * 3
}

/** Penalty corner: a human attacker stays outside the circle and 5 m from the injector. */
export function keepOutOfCircle(m: Match, p: Player): void {
  const r = m.restart
  if (!r) return
  const goalPositive = attacksPositive(r.team, m.team0AttacksPositive)
  const goalX = goalXOf(goalPositive)
  for (let k = 0; k < 30 && inCircle(p.x, p.z, goalPositive); k++) {
    const dx = p.x - goalX
    const dz = p.z
    const d = hypot(dx, dz) || 1
    p.x += (dx / d) * 0.25
    p.z += (dz / d) * 0.25
  }
  if (hypot(p.x - r.x, p.z - r.z) < PITCH.five) placeAway(m, p, r.x, r.z, PITCH.five + 0.05)
}
