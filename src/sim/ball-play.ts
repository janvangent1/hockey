import { pressersOf } from './ai'
import { FULL_STRENGTH, levelOf, settingsFor } from './difficulty'
import { clamp, hypot } from './math'
import { attacksPositive, stickPoint } from './player'
import { goalXOf, inCircle, MODE, PITCH } from './pitch'
import { rules } from './category'
import { freeHit, pointToSegment, restartForFoul } from './rules'
import { turfDrag } from './weather'
import { type InputActions, type Player, otherTeam } from './types'
import type { LiveHuman } from './control'
import type { Match } from './match'

/*
 * The ball between the players in open play: carried on the stick, rolling and bouncing, saved
 * by a keeper, trapped by whoever reaches it, won with a tackle, and the fouls around it (body
 * contact, the ball on a foot, a dangerous high ball).
 */

/** A lifted ball above knee height near a player is dangerous (U10: high balls only at goal). */
const KNEE = 0.55

const GRAVITY = 12

/** A shot on goal slower than this (m/s) is a loose ball again, for team-mates too. */
const SHOT_LET_THROUGH_BELOW = 7

/**
 * A remote human (a multiplayer guest) sees the match about 0.1 s late and their buttons reach the
 * host about 0.1 s later. Checked only in the step it arrives, a tackle pressed when the opponent
 * looked close then finds the stick beside the ball and almost always misses. So a guest's tackle
 * stays active this long: it takes the ball as soon as the stick reaches it. The host's own human
 * has no delay and keeps the single-step tackle.
 */
const REMOTE_TACKLE_WINDOW = 0.35
/**
 * A guest's tackle that hit on their screen is accepted while their player is still this close to
 * the opponent with the ball (by then both have moved on for a moment).
 */
const CLAIM_REACH = 2.6

/** The ball stays on the carrier's stick. */
export function carryBall(m: Match): void {
  if (m.ball.carrier === null) return
  const p = m.players[m.ball.carrier]
  const stick = stickPoint(p)
  m.ball.x = stick.x
  m.ball.z = stick.z
  m.ball.y = 0.2
  m.ball.vx = p.vx
  m.ball.vz = p.vz
  m.ball.vy = 0
}

/** A loose ball rolls, bounces and slows down (indoor it also comes off the side-boards). */
export function integrateBall(m: Match, dt: number): void {
  const ball = m.ball
  ball.vy -= GRAVITY * dt
  ball.x += ball.vx * dt
  ball.y += ball.vy * dt
  ball.z += ball.vz * dt
  if (ball.y <= ball.radius) {
    ball.y = ball.radius
    if (ball.vy < 0) ball.vy *= -0.28
    if (Math.abs(ball.vy) < 0.45) ball.vy = 0
    // Indoor the ball runs on a smooth floor and slows down much less.
    const drag = Math.exp(-turfDrag() * dt)
    ball.vx *= drag
    ball.vz *= drag
  }
  // Indoor side-boards: the ball rebounds off them.
  if (MODE.indoor) {
    const edge = PITCH.halfW - ball.radius
    if (Math.abs(ball.z) > edge && Math.abs(ball.x) < PITCH.halfL) {
      ball.z = Math.sign(ball.z) * edge
      if (Math.sign(ball.vz) === Math.sign(ball.z)) {
        ball.vz *= -0.7
        ball.vx *= 0.9
        m.emit({ kind: 'board', player: -1, power: Math.min(1, Math.abs(ball.vz) / 12) })
      }
    }
  }
  if (ball.y <= ball.radius && hypot(ball.vx, ball.vz) < 0.12) {
    ball.vx = 0
    ball.vz = 0
  }
  const speed = hypot(ball.vx, ball.vz)
  if (speed > 34) {
    ball.vx = (ball.vx / speed) * 34
    ball.vz = (ball.vz / speed) * 34
  }
}

/** When each keeper last went for a shot out of reach (match time, s): one dive per shot. */
const lastReachDive = new WeakMap<Player, number>()
/** A shot passing this close (m) beyond the keeper's reach still draws a dive at it. */
const DIVE_AT_MISS = 3.2
/** The keeper sets off this long (s) before the ball passes. */
const DIVE_LEAD = 0.22

/**
 * A low shot on goal that will pass the keeper out of reach: real keepers still dive at it. Drawn
 * only (a 'dive' event at the point where it passes): the keeper doesn't get to the ball, so play
 * is unchanged. One dive per shot.
 */
function diveAtMiss(m: Match, gk: Player, reach: number, speed: number): void {
  if (m.shotOnGoal === null || m.shotOnGoal === gk.team || speed < 10 || m.ball.y > 1) return
  const last = lastReachDive.get(gk)
  if (last !== undefined && m.time - last < 1.2 && m.time >= last) return
  // Where the ball's path passes closest to the keeper, and when.
  const rx = gk.x - m.ball.x
  const rz = gk.z - m.ball.z
  const t = (rx * m.ball.vx + rz * m.ball.vz) / (speed * speed)
  if (t <= 0 || t > DIVE_LEAD) return
  const x = m.ball.x + m.ball.vx * t
  const z = m.ball.z + m.ball.vz * t
  const d = hypot(gk.x - x, gk.z - z)
  // Only a clear miss: the keeper still moves towards the ball, and may get to it after all.
  if (d <= reach + 0.6 || d > DIVE_AT_MISS) return
  lastReachDive.set(gk, m.time)
  m.emit({ kind: 'dive', player: gk.index, power: Math.min(1, speed / 28), x, z, lift: m.ball.y })
}

/** Does a keeper get to the loose ball in this step? Then they have it (true). */
export function goalkeeperSave(m: Match, dt: number): boolean {
  if (m.ball.carrier !== null) return false
  const speed = hypot(m.ball.vx, m.ball.vz)
  const fromX = m.ball.x
  const fromZ = m.ball.z
  const nextX = fromX + m.ball.vx * dt
  const nextZ = fromZ + m.ball.vz * dt
  for (const gk of m.players) {
    // A keeper who just missed can't grab the same ball again straight away.
    if (gk.role !== 'GK' || gk.retrap > 0) continue
    const defendsPositive = !attacksPositive(gk.team, m.team0AttacksPositive)
    if (!inCircle(m.ball.x, m.ball.z, defendsPositive) && !inCircle(gk.x, gk.z, defendsPositive)) continue
    // A lifted ball above head height sails over the keeper.
    if (m.ball.y > 2.1) continue
    const d = pointToSegment(gk.x, gk.z, fromX, fromZ, nextX, nextZ)
    // A keeper steered by a person saves what they get to, as any human player takes a ball.
    const level = m.isHuman(gk.index) ? FULL_STRENGTH : settingsFor(gk.team, m.difficulty)
    const reach = (speed > 20 ? 0.85 : 1.25) * level.keeperReach
    if (d <= reach) {
      // Where the ball passes the keeper and how high: for the renderer (a dive, a kick save, a glove).
      const x = (fromX + nextX) / 2
      const z = (fromZ + nextZ) / 2
      const power = Math.min(1, speed / 28)
      if (level.keeperSaveChance < 1 && Math.random() > level.keeperSaveChance) {
        gk.retrap = 0.6
        m.emit({ kind: 'dive', player: gk.index, power, x, z, lift: m.ball.y })
        continue
      }
      m.stats.onSave(gk, m.time)
      m.giveBall(gk)
      m.emit({ kind: 'save', player: gk.index, power, x, z, lift: m.ball.y })
      return true
    }
    diveAtMiss(m, gk, reach, speed)
  }
  return false
}

/** A loose ball within reach of a stick: the nearest player traps it, or deflects a fast one. */
export function pickup(m: Match): void {
  if (m.ball.y > 1.3) return
  let best: Player | null = null
  let bestD = Infinity
  for (const p of m.players) {
    if (p.retrap > 0) continue
    if (p.team === m.shotOnGoal) continue
    if (m.session?.mayTrap && !m.session.mayTrap(m, p)) continue
    const stick = stickPoint(p)
    const d = hypot(m.ball.x - stick.x, m.ball.z - stick.z)
    const reach = m.isHuman(p.index) ? 1.05 : 0.9
    if (d < reach && d < bestD) {
      best = p
      bestD = d
    }
  }
  const speed = hypot(m.ball.vx, m.ball.vz)
  if (m.shotOnGoal !== null && speed < SHOT_LET_THROUGH_BELOW) m.shotOnGoal = null
  if (!best) return
  // On easier levels opponents often fail to stop a fast ball going past them.
  const level = m.isHuman(best.index) ? FULL_STRENGTH : levelOf(best, m.difficulty)
  let stopChance = best.role === 'GK' ? level.keeperSaveChance : level.interceptChance
  // A corner runner (masked) charging at a raised drag flick: hard to stop on the stick.
  if (best.role !== 'GK' && m.isMasked(best.index) && m.ball.y > 0.5 && speed > 15) stopChance *= 0.5
  // A keeper's stop, miss or deflection is drawn as a save: where the ball is and how high.
  const keeper = best.role === 'GK'
  const at = keeper ? { x: m.ball.x, z: m.ball.z, lift: m.ball.y } : {}
  if (speed > 12 && stopChance < 1 && Math.random() > stopChance) {
    best.retrap = 0.3
    if (keeper) m.emit({ kind: 'dive', player: best.index, power: Math.min(1, speed / 28), ...at })
    return
  }
  if (speed < 16 || bestD < 0.48) {
    m.giveBall(best)
    m.emit({ kind: 'trap', player: best.index, power: Math.min(1, speed / 16), ...at })
  }
  else if (bestD < 0.75) {
    m.onPlay(best, false)
    m.ball.vx *= 0.55
    m.ball.vz *= 0.55
    best.retrap = 0.12
    if (keeper) m.emit({ kind: 'dive', player: best.index, power: Math.min(1, speed / 28), ...at })
  }
}

/** Tackles of the humans (their button) and of the computer players pressing the ball. */
export function tackles(m: Match, actions: InputActions, live: readonly LiveHuman[] = []): void {
  if (actions.tackle && m.phase === 'play' && m.ball.carrier !== m.controlled) {
    m.emit({ kind: 'tackle', player: m.controlled, power: 0 })
  }
  for (const { h, input } of live) {
    if (input.actions.tackle && m.phase === 'play' && m.ball.carrier !== h.controlled) {
      m.emit({ kind: 'tackle', player: h.controlled, power: 0 })
      h.tackleUntil = m.time + REMOTE_TACKLE_WINDOW
    }
  }
  if (m.phase !== 'play' || m.ball.carrier === null) return
  const trySteal = (p: Player, user: boolean): boolean => {
    // The carrier now: an earlier tackle this step may have won the ball already.
    if (m.ball.carrier === null) return false
    const carrier = m.players[m.ball.carrier]
    if (p.team === carrier.team || p.retrap > 0) return false
    const level = user ? FULL_STRENGTH : levelOf(p, m.difficulty)
    if (inTackleRange(m, p, carrier, level.tackleReach)) {
      // Standing still with the ball: after a second or so every tackle gets more likely,
      // also on easy, so the ball can't be kept forever by not moving.
      const chance = level.tackleChance + (1 - level.tackleChance) * clamp((m.carrierStill - 1.2) / 3, 0, 1)
      if (chance < 1 && Math.random() > chance) {
        p.think = level.tackleCooldown
        m.emit({ kind: 'tackle', player: p.index, power: 0 })
        return false
      }
      takeBall(m, p, carrier)
      return true
    }
    return false
  }
  if (actions.tackle) trySteal(m.players[m.controlled], true)
  // Remote humans whose screen showed the tackle hitting (see `tackleTarget`): the host accepts
  // it while that opponent still has the ball and is still close.
  for (const { h, input } of live) {
    const claim = input.tackleClaim ?? -1
    if (claim < 0 || m.ball.carrier !== claim) continue
    const p = m.players[h.controlled]
    const carrier = m.players[claim]
    if (carrier.team === h.team || hypot(p.x - carrier.x, p.z - carrier.z) > CLAIM_REACH) continue
    takeBall(m, p, carrier)
    h.tackleUntil = 0
  }
  // Remote humans: a tackle pressed in the last REMOTE_TACKLE_WINDOW seconds still counts.
  for (const h of m.others) {
    if (h.controlled < 0 || (h.tackleUntil ?? 0) <= m.time || m.ball.carrier === null) continue
    if (trySteal(m.players[h.controlled], true)) h.tackleUntil = 0
  }
  if (m.ball.carrier === null) return
  const view = m.snapshot()
  for (const index of pressersOf(view)) {
    const p = m.players[index]
    if (p.think > 0) continue
    if (trySteal(p, false)) break
  }
}

/**
 * Would a tackle by `p` reach the carrier's ball right now? Face to face with the stick on the
 * ball, the bodies are about 1.6 m apart.
 */
function inTackleRange(m: Match, p: Player, carrier: Player, reach: number): boolean {
  const stick = stickPoint(p)
  const stickD = hypot(stick.x - m.ball.x, stick.z - m.ball.z)
  const body = hypot(p.x - carrier.x, p.z - carrier.z)
  const toX = m.ball.x - p.x
  const toZ = m.ball.z - p.z
  const toLen = hypot(toX, toZ) || 1
  const facingBall = (Math.cos(p.facing) * toX + Math.sin(p.facing) * toZ) / toLen > 0.15
  return body < 1.9 && stickD < reach && facingBall
}

function takeBall(m: Match, p: Player, carrier: Player): void {
  m.stats.onSteal(p)
  m.emit({ kind: 'steal', player: p.index, power: 1, victim: carrier.index })
  m.giveBall(p)
  p.think = 0.7
}

/**
 * Guest: does a tackle by this player hit, as the match looks on this screen? Returns the
 * player it takes the ball from, or -1. The guest sends this with the button, and the host
 * accepts it (a guest's screen runs about 0.2 s behind the host; judged on the host the same
 * tackle would find the stick beside the ball).
 */
export function tackleTarget(m: Match, index: number): number {
  if (m.phase !== 'play' || m.ball.carrier === null || index < 0) return -1
  const p = m.players[index]
  const carrier = m.players[m.ball.carrier]
  if (p.team === carrier.team || p.retrap > 0) return -1
  return inTackleRange(m, p, carrier, FULL_STRENGTH.tackleReach) ? carrier.index : -1
}

/** Obstruction in the circle and foot fouls (see `dangerousBall` for a high ball). */
export function fouls(m: Match): void {
  if (m.ball.carrier !== null) {
    const carrier = m.players[m.ball.carrier]
    for (const p of m.players) {
      if (p.team === carrier.team) continue
      if (p.role === 'GK' && inCircle(p.x, p.z, !attacksPositive(p.team, m.team0AttacksPositive))) continue
      const body = hypot(p.x - carrier.x, p.z - carrier.z)
      const stick = stickPoint(p)
      const stickD = hypot(stick.x - m.ball.x, stick.z - m.ball.z)
      if (body < 0.68 && stickD > 0.95) {
        const inAttackCircle = inCircle(carrier.x, carrier.z, attacksPositive(carrier.team, m.team0AttacksPositive))
        if (!inAttackCircle) continue
        // Stopping a likely goal (close in front of the goal) counts as deliberate: penalty stroke.
        const goalX = goalXOf(attacksPositive(carrier.team, m.team0AttacksPositive))
        const probable = Math.abs(goalX - carrier.x) < 9 && Math.abs(carrier.z) < 5
        const r = restartForFoul(p.team, carrier.x, carrier.z, m.team0AttacksPositive, probable)
        const title = r.kind === 'stroke' ? 'OBSTRUCTIE — STRAFBAL' : r.kind === 'corner' ? 'OBSTRUCTIE — STRAFCORNER' : 'OBSTRUCTIE'
        m.callStop(r, title, 'obstruction', r.kind === 'stroke' ? 'Fout die een doelpunt verhinderde' : 'Lichaamscontact', r.kind === 'stroke' ? 'stroke' : r.kind === 'corner' ? 'corner' : 'free')
        return
      }
    }
  } else if (m.ball.y < 0.35) {
    // Foot foul ("voetfout"): a low ball strikes a field player's feet instead of the stick,
    // either because it was played at them or because they ran into it.
    const ballSpeed = hypot(m.ball.vx, m.ball.vz)
    for (const p of m.players) {
      if (p.role === 'GK' || p.retrap > 0 || m.parked.has(p.index)) continue
      const body = hypot(m.ball.x - p.x, m.ball.z - p.z)
      if (body > 0.32) continue
      const stick = stickPoint(p)
      const stickD = hypot(stick.x - m.ball.x, stick.z - m.ball.z)
      const into = (p.vx * (m.ball.x - p.x) + p.vz * (m.ball.z - p.z)) / (body || 1)
      if (stickD > 0.55 && (ballSpeed > 2.5 || into > 1.2)) {
        const r = restartForFoul(p.team, p.x, p.z, m.team0AttacksPositive)
        m.callStop(r, r.kind === 'corner' ? 'VOETFOUT — STRAFCORNER' : 'VOETFOUT', 'foot', `Bal tegen de voet van ${p.name}`, r.kind === 'corner' ? 'corner' : 'free')
        return
      }
    }
  }
}

/**
 * Dangerous play (U10): a lifted ball above knee height near a player. High balls are only
 * allowed as a shot at goal. Free hit to the other team where the ball was lifted.
 */
export function dangerousBall(m: Match): boolean {
  const h = m.highBall
  if (!h || m.phase !== 'play' || m.ball.carrier !== null) return false
  if (m.ball.y <= m.ball.radius + 0.02 && m.ball.vy === 0) {
    m.highBall = null
    return false
  }
  if (h.atGoal || m.strokeLive || m.ball.y < KNEE || m.ball.y > 2.4) return false
  for (const p of m.players) {
    if (p.index === h.by || m.parked.has(p.index)) continue
    if (p.role === 'GK' && inCircle(p.x, p.z, !attacksPositive(p.team, m.team0AttacksPositive))) continue
    if (hypot(p.x - m.ball.x, p.z - m.ball.z) > 1.8) continue
    // Youth: any high ball near a player, except a shot at goal. Senioren: only near an opponent.
    if (!rules().highOnlyAtGoal && p.team === h.team) continue
    m.highBall = null
    const r = freeHit(otherTeam(h.team), h.x, h.z, m.team0AttacksPositive)
    const why = rules().highOnlyAtGoal
      ? `Hoge bal bij ${p.name} — enkel op doel mag de bal hoog`
      : `Hoge bal gevaarlijk bij ${p.name}`
    m.callStop(r, 'GEVAARLIJK SPEL', 'dangerous', why, 'free')
    return true
  }
  return false
}
