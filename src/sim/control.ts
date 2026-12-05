import { hypot } from './math'
import { attacksPositive, teamSize } from './player'
import { inCircle, PITCH } from './pitch'
import type { Basis, InputActions, Player, TeamId } from './types'
import type { Match } from './match'

/*
 * The humans in a match: what their buttons do (charging a pass or a shot, aiming a set piece)
 * and which player each of them steers (switching, and following the ball when it changes hands).
 * The first human uses the fields on Match (`controlled`, `charging`, ...); in multiplayer the
 * others are swapped into those fields for a moment (`asHuman`).
 */

/** Seconds of holding to reach full power. */
const CHARGE_TIME = 0.9
/** Charge from which a hit becomes a shot rather than a pass (shown as a mark on the meter). */
export const SHOT_FROM = 0.6
/** With the keys, holding a direction this long at a free hit starts a self-pass (a short press only turns the taker). */
const SELF_PASS_HOLD = 0.3
/** How fast a set-piece taker turns (rad/s): slow enough to aim between the eight key directions. */
const TAKER_TURN = 2.8

/** One remote human's input for a simulation step (multiplayer host). */
export interface RemoteInput {
  actions: InputActions
  basis: Basis
  /** The player the guest's tackle took the ball from on their own screen (see `tackleTarget`). */
  tackleClaim?: number
}

export interface HumanState {
  /** The player this human steers; -1 when they left during the match (the computer takes over). */
  controlled: number
  team: TeamId
  charging: boolean
  shotPower: number
  passCharging: boolean
  passPower: number
  lift: number
  /** Match time until which this human's last tackle press still counts (see REMOTE_TACKLE_WINDOW). */
  tackleUntil?: number
}

/** A remote human still in the match, with their input for this step. */
export interface LiveHuman {
  h: HumanState
  input: RemoteInput
}

/**
 * Two buttons, same charge: one plays the ball along the ground, the other lifts it.
 * Tap = soft pass, hold = harder pass, full charge (past SHOT_FROM) = a shot.
 * passCharging/passPower track the ground button, charging/shotPower the lifted one.
 */
export function handleUserStrike(m: Match, dt: number, actions: InputActions, basis: Basis): void {
  if (m.spectate) return
  const me = m.players[m.controlled]
  const can = me.hasBall || (m.phase === 'set' && m.taker === me.index && me.team === m.userTeam)
  if (!can) {
    resetCharge(m)
    // "Mijn speler": without the ball, the pass button asks the team-mate on the ball for it.
    const carrier = m.ball.carrier !== null ? m.players[m.ball.carrier] : null
    if (m.locked && (actions.pass || actions.shoot) && carrier && carrier.team === me.team && m.phase === 'play') {
      m.callAt = m.time
      carrier.think = Math.min(carrier.think, 0.15)
      m.emit({ kind: 'call', player: me.index, power: 0, team: me.team })
    }
    return
  }
  // Lifted (shoot button).
  if (actions.shoot && !m.passCharging) {
    m.charging = true
    m.shotPower = 0
  }
  if (m.charging && actions.shootHeld) m.shotPower = Math.min(1, m.shotPower + dt / CHARGE_TIME)
  m.lift = m.charging ? 1 : 0
  if (m.charging && (actions.shootReleased || (actions.shoot && !actions.shootHeld))) {
    const dir = aimVector(me, actions, basis)
    const aimed = assistAim(m, me, dir.x, dir.z, m.shotPower >= SHOT_FROM, actions.device, actions.aimActive)
    hit(m, me, aimed.x, aimed.z, m.shotPower, true)
    resetCharge(m)
    return
  }
  if (m.charging) return
  // Along the ground (pass button).
  if (actions.pass) {
    m.passCharging = true
    m.passPower = 0
  }
  if (m.passCharging && actions.passHeld) m.passPower = Math.min(1, m.passPower + dt / CHARGE_TIME)
  if (m.passCharging && (actions.passReleased || (actions.pass && !actions.passHeld))) {
    const dir = aimVector(me, actions, basis)
    const aimed = assistAim(m, me, dir.x, dir.z, m.passPower >= SHOT_FROM, actions.device, actions.aimActive)
    hit(m, me, aimed.x, aimed.z, m.passPower, false)
    resetCharge(m)
  }
}

/**
 * Aim assist for keyboard and touch, which only have 8 directions. A shot roughly towards
 * goal bends part of the way towards a random spot inside the goal; a pass roughly towards
 * a team-mate bends part of the way towards where they are running. Directions far off are
 * left alone, and the bend is partial, so aiming still matters. No assist on a gamepad, nor
 * when aiming precisely (right stick or the mouse: `aimed`).
 */
export function assistAim(m: Match, p: Player, dx: number, dz: number, shot: boolean, device: InputActions['device'], aimed = false): { x: number; z: number } {
  if (device === 'gamepad' || aimed) return { x: dx, z: dz }
  const facing = Math.atan2(dz, dx)
  const bend = (target: number, maxAngle: number, strength: number): { x: number; z: number } | null => {
    let d = target - facing
    while (d > Math.PI) d -= Math.PI * 2
    while (d < -Math.PI) d += Math.PI * 2
    if (Math.abs(d) > maxAngle) return null
    const a = facing + d * strength
    return { x: Math.cos(a), z: Math.sin(a) }
  }
  if (shot) {
    const attacksPos = attacksPositive(p.team, m.team0AttacksPositive)
    const goalX = attacksPos ? PITCH.halfL : -PITCH.halfL
    if (Math.abs(goalX - p.x) < 25) {
      // A random spot inside the goal, towards the side the player is aiming at.
      const aimSide = Math.sign(p.z + dz * 10) || 1
      const spot = aimSide * PITCH.post * (0.1 + Math.random() * 0.6)
      const bent = bend(Math.atan2(spot - p.z, goalX - p.x), (40 * Math.PI) / 180, 0.85)
      if (bent) return bent
    }
    return { x: dx, z: dz }
  }
  // Pass: the team-mate closest to the aimed direction, where they will be in a moment.
  let best: { angle: number; target: number } | null = null
  for (const q of m.players) {
    if (q.team !== p.team || q === p || q.role === 'GK') continue
    const tx = q.x + q.vx * 0.35 - p.x
    const tz = q.z + q.vz * 0.35 - p.z
    const dist = Math.hypot(tx, tz)
    if (dist < 5 || dist > 30) continue
    const target = Math.atan2(tz, tx)
    let d = Math.abs(target - facing)
    if (d > Math.PI) d = Math.PI * 2 - d
    if (!best || d < best.angle) best = { angle: d, target }
  }
  if (best) {
    const bent = bend(best.target, (30 * Math.PI) / 180, 0.7)
    if (bent) return bent
  }
  return { x: dx, z: dz }
}

/** Turn one 0..1 charge into a pass or a shot, along the ground or lifted. */
function hit(m: Match, p: Player, dirX: number, dirZ: number, charge: number, lifted: boolean): void {
  if (charge < SHOT_FROM) {
    // Passes: 10..24 m/s. Lifted: a chip when soft, a high aerial when hard.
    const u = charge / SHOT_FROM
    // vy = 0.15 + lift * 8.5 m/s: from a ~1.5 m chip to an aerial peaking around 5 m.
    m.strike(p, dirX, dirZ, u, false, lifted ? 0.7 + 0.6 * u : 0)
  } else {
    // Shots: carry on from the hardest pass (24 m/s) up to 32 m/s. Lifted shots rise to goal height.
    const u = (charge - SHOT_FROM) / (1 - SHOT_FROM)
    const power = (13 + u * 8) / 21
    // A raised shot: about 1.1 m high at the goal from the edge of the circle.
    m.strike(p, dirX, dirZ, power, true, lifted ? 0.75 : 0)
  }
}

export function resetCharge(m: Match): void {
  m.charging = false
  m.shotPower = 0
  m.passCharging = false
  m.passPower = 0
}

/** Does the human taking a free hit run off with the ball (a self-pass)? */
export function wantsSelfPass(m: Match, actions: InputActions, basis: Basis): boolean {
  if (m.spectate || m.phase !== 'set' || m.taker !== m.controlled || m.restart?.kind === 'corner' || m.restart?.kind === 'stroke') return false
  if (m.players[m.controlled].team !== m.userTeam || m.charging || m.passCharging) return false
  const wish = wishOf(actions, basis)
  // With the keys a direction first turns the taker (to aim the pass); holding on runs off with the ball.
  if (actions.device === 'keyboard' && m.takerHold < SELF_PASS_HOLD) return false
  return wish.mag > 0.45
}

/**
 * A human taking a set piece turns on the spot to aim it: with the direction keys or left
 * stick, the right stick, or the mouse. (Called once for each human; only the taker's counts.)
 */
export function aimTaker(m: Match, dt: number, actions: InputActions, basis: Basis): void {
  if (m.spectate || m.phase !== 'set' || m.taker !== m.controlled) return
  const p = m.players[m.taker]
  if (!p || p.team !== m.userTeam) return
  const wish = wishOf(actions, basis)
  m.takerHold = wish.mag > 0.45 ? m.takerHold + dt : 0
  let target: number | null = null
  if (actions.aimActive) {
    const aim = aimVector(p, actions, basis)
    target = Math.atan2(aim.z, aim.x)
  } else if (wish.mag > 0.2) target = Math.atan2(wish.z, wish.x)
  if (target === null) return
  let d = target - (m.takerAim ?? p.facing)
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  const max = TAKER_TURN * dt
  m.takerAim = (m.takerAim ?? p.facing) + Math.max(-max, Math.min(max, d))
}

/**
 * The ball changed hands: a human whose team won it steers the new carrier; a human whose team
 * lost it takes the defender nearest the ball.
 */
export function followPossession(m: Match): void {
  if (m.ball.carrier === m.lastCarrier) return
  const carrier = m.ball.carrier !== null ? m.players[m.ball.carrier] : null
  const lastTeam = m.lastCarrier !== null ? m.players[m.lastCarrier].team : null
  const humans = humanList(m)
  for (const h of humans) {
    if (carrier && carrier.team === h.team) {
      // Our team won the ball: steer the carrier (with two humans on the team, the one whose
      // player is nearer).
      if (m.isHuman(carrier.index)) continue
      // The keeper clears the ball by themselves; the human takes over whoever receives it.
      if (carrier.role === 'GK') continue
      const mine = m.players[h.get()]
      const myDist = Math.hypot(mine.x - carrier.x, mine.z - carrier.z)
      const nearer = humans.some((o) => {
        if (o === h || o.team !== h.team) return false
        const theirs = m.players[o.get()]
        return Math.hypot(theirs.x - carrier.x, theirs.z - carrier.z) < myDist
      })
      if (nearer) continue
      h.set(carrier.index)
    } else if (carrier && (lastTeam === null || lastTeam === h.team)) {
      // The other team won it: take the defender nearest the ball (not another human's).
      h.set(nearestField(m, h.team, h.get(), humans.filter((o) => o !== h).map((o) => o.get())))
    }
  }
  m.lastCarrier = m.ball.carrier
}

/**
 * Switch to another team-mate. The first press picks the best-placed player near the ball;
 * pressing again within a moment cycles through the next nearest ones.
 */
export function switchControl(m: Match): void {
  if (m.locked) return
  const quick = m.time - m.switchAt < 1.2 && m.switchOrder.length > 1
  m.switchAt = m.time
  if (quick) {
    m.switchIndex = (m.switchIndex + 1) % m.switchOrder.length
    const next = m.switchOrder[m.switchIndex]
    if (m.players[next]?.team === m.userTeam && (next === m.controlled || !m.isHuman(next))) m.controlled = next
    return
  }
  const team = m.userTeam
  const defendsPositive = !attacksPositive(team, m.team0AttacksPositive)
  const ownGoalX = defendsPositive ? PITCH.halfL : -PITCH.halfL
  const gkOk = inCircle(m.ball.x, m.ball.z, defendsPositive)
  const defending = m.ball.carrier !== null && m.players[m.ball.carrier].team !== team
  const ranked: { index: number; score: number }[] = []
  for (const p of m.players) {
    // Never switch onto the other human's player.
    if (p.team !== team || m.isHuman(p.index) || m.parked.has(p.index)) continue
    if (p.role === 'GK' && !gkOk) continue
    let score = hypot(p.x - m.ball.x, p.z - m.ball.z)
    // When defending, prefer players between the ball and our goal.
    if (defending && Math.abs(p.x - ownGoalX) < Math.abs(m.ball.x - ownGoalX)) score -= 3
    ranked.push({ index: p.index, score })
  }
  ranked.sort((x, y) => x.score - y.score)
  if (!ranked.length) return
  m.switchOrder = [...ranked.slice(0, 4).map((r) => r.index), m.controlled]
  m.switchIndex = 0
  m.controlled = m.switchOrder[0]
}

/** The team's player nearest the ball (the keeper only when the ball is in their circle). */
export function nearestField(m: Match, team: TeamId, current = -1, exclude: readonly number[] = []): number {
  const defendsPositive = !attacksPositive(team, m.team0AttacksPositive)
  const gkOk = inCircle(m.ball.x, m.ball.z, defendsPositive)
  let best = current >= 0 ? current : team === 0 ? 0 : teamSize()
  let bestD = Infinity
  for (const p of m.players) {
    // `exclude`: other humans' players, which must not be taken over.
    if (p.team !== team || exclude.includes(p.index) || m.parked.has(p.index)) continue
    if (p.role === 'GK' && !gkOk) continue
    const d = hypot(p.x - m.ball.x, p.z - m.ball.z)
    if (d < bestD) {
      bestD = d
      best = p.index
    }
  }
  return best
}

/** The humans still in the match (the first human first), as getter/setter pairs for their player. */
export function humanList(m: Match): { team: TeamId; get: () => number; set: (i: number) => void }[] {
  // "Mijn speler": the user keeps their own player, whatever happens.
  const list = m.spectate
    ? []
    : [
        {
          team: 0 as TeamId,
          get: () => m.controlled,
          set: (i: number) => {
          if (!m.locked) m.controlled = i
        },
      },
    ]
  for (const h of m.others) {
    if (h.controlled >= 0) list.push({ team: h.team, get: () => h.controlled, set: (i: number) => (h.controlled = i) })
  }
  return list
}

/** Players steered by a human, for the computer players to leave alone. */
export function humanPlayers(m: Match): number[] {
  const list = m.spectate ? [] : [m.controlled]
  for (const h of m.others) if (h.controlled >= 0) list.push(h.controlled)
  return list
}

/**
 * Run some per-human logic for another human: their controlled player and charge state are
 * swapped into the fields the first human uses, then swapped back.
 */
export function asHuman<T>(m: Match, h: HumanState, fn: () => T): T {
  const swap = () => {
    ;[m.controlled, h.controlled] = [h.controlled, m.controlled]
    ;[m.charging, h.charging] = [h.charging, m.charging]
    ;[m.shotPower, h.shotPower] = [h.shotPower, m.shotPower]
    ;[m.passCharging, h.passCharging] = [h.passCharging, m.passCharging]
    ;[m.passPower, h.passPower] = [h.passPower, m.passPower]
    ;[m.lift, h.lift] = [h.lift, m.lift]
  }
  swap()
  const team = m.userTeam
  m.userTeam = h.team
  try {
    return fn()
  } finally {
    m.userTeam = team
    swap()
  }
}

/** Where the stick or keys want to run, in world space (unit direction and 0..1 strength). */
export function wishOf(actions: InputActions, basis: Basis): { x: number; z: number; mag: number } {
  const x = basis.rightX * actions.moveX + basis.fwdX * actions.moveY
  const z = basis.rightZ * actions.moveX + basis.fwdZ * actions.moveY
  const mag = hypot(x, z)
  if (mag < 1e-4) return { x: 0, z: 0, mag: 0 }
  return { x: x / mag, z: z / mag, mag: Math.min(1, mag) }
}

/** Where a human aims: the right stick or the mouse, otherwise the way the player faces. */
export function aimVector(p: Player, actions: InputActions, basis: Basis): { x: number; z: number } {
  if (actions.aimActive) {
    const x = basis.rightX * actions.aimX + basis.fwdX * actions.aimY
    const z = basis.rightZ * actions.aimX + basis.fwdZ * actions.aimY
    const mag = hypot(x, z) || 1
    return { x: x / mag, z: z / mag }
  }
  return { x: Math.cos(p.facing), z: Math.sin(p.facing) }
}
