import * as squad from './squad'
import { hypot } from './math'
import { accelerate, attacksPositive, clampOutfield, JOG, SPRINT, turnToward } from './player'
import { MODE, PITCH } from './pitch'
import { centerRestart } from './rules'
import type { InputActions, Player, TeamId } from './types'
import type { RemoteInput } from './control'
import type { Match } from './match'

/*
 * The moments around the play: the walk-out of both teams before the match, and after a goal
 * the celebration and the walk back for the centre pass. The arms, jumps and slides are drawn by
 * the renderer; this moves the players.
 */

/**
 * After a goal: seconds of celebration (the scorer runs off, the team-mates chase them), then
 * seconds of walking back for the centre pass. Alone, a button press cuts the celebration short.
 */
export const CELEBRATE_SECONDS = 3.6
export const GOAL_WALK = 2.2

/** A press only skips the celebration after this long (the shot's own button press must not). */
export const CELEBRATE_SKIP_AFTER = 0.8

/**
 * The walk-out before the first centre pass (seconds from its start): both teams walk on from
 * the main stand's side, line up facing the stand, then jog to their places. A press skips it.
 */
export const INTRO = { walkFrom: 0.8, walkTo: 5.4, lineTo: 9, total: 11 } as const
/** Walking pace during the walk-out (m/s). */
const INTRO_WALK = 1.9
/** Gap between two players in the line-up (m). */
const INTRO_GAP = 1.25

/**
 * Where the walk-out starts (just outside the side-line, in front of the boards; in the hall on
 * the line itself) and where the teams line up, as z. The stand is on the z < 0 side.
 */
export function introLine(): { startZ: number; lineZ: number } {
  return MODE.indoor ? { startZ: -(PITCH.halfW - 0.4), lineZ: -(PITCH.halfW - 4.5) } : { startZ: -(PITCH.halfW + 2.6), lineZ: -(PITCH.halfW - 6) }
}

/** The goal celebrations a scorer can do. */
export type CelebrationStyle = 'fist' | 'slide' | 'plane'
export const CELEBRATION_STYLES: CelebrationStyle[] = ['fist', 'slide', 'plane']

/**
 * Walk-out: the teams stand in a line on the stand's side, just off the pitch, each on one side
 * of the middle (keeper first, then by shirt number), facing the pitch. Gantoise on the +x side:
 * on the left as the camera sees the line-up from the stand, as on the line-up card.
 */
export function beginIntro(m: Match): void {
  m.intro = true
  m.introClock = 0
  m.introSpots.clear()
  const { startZ, lineZ } = introLine()
  for (const team of [0, 1] as TeamId[]) {
    const own = team === 0 ? 1 : -1
    const line = m.players
      .filter((p) => p.team === team && !m.parked.has(p.index))
      .sort((a, b) => (a.role === 'GK' ? -1 : b.role === 'GK' ? 1 : a.number - b.number))
    line.forEach((p, k) => {
      const x = own * (1.4 + k * INTRO_GAP)
      m.introSpots.set(p.index, { x, z: lineZ })
      p.x = x
      p.z = startZ
      p.vx = 0
      p.vz = 0
      p.facing = Math.PI / 2
    })
  }
}

/** One step of the walk-out. Any human's press skips the rest of it. */
export function introStep(m: Match, dt: number, actions: InputActions, remote: readonly (RemoteInput | null)[]): void {
  m.introClock += dt
  const t = m.introClock
  const press = (a: InputActions) => a.pass || a.shoot || a.tackle
  const skip = t > 0.3 && ((!m.spectate && press(actions)) || remote.some((r) => r !== null && press(r.actions)))
  if (skip || t >= INTRO.total) {
    m.intro = false
    m.applyRestart(centerRestart(0))
    return
  }
  for (const p of m.players) {
    if (m.parked.has(p.index)) continue
    const spot = m.introSpots.get(p.index)
    if (!spot) continue
    if (t < INTRO.lineTo) {
      // Walk on side by side (not before the start), then stand and face the stand.
      const dx = spot.x - p.x
      const dz = spot.z - p.z
      const d = hypot(dx, dz)
      if (t < INTRO.walkFrom || d < 0.05) {
        accelerate(p, 0, 0, dt)
        if (t >= INTRO.walkTo) turnToward(p, -Math.PI / 2, dt * 0.35)
        continue
      }
      const speed = Math.min(INTRO_WALK, d * 3)
      accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
      turnToward(p, Math.atan2(dz, dx), dt)
    } else {
      // Break up and jog to the places for the centre pass.
      const to = squad.kickoffSpot(m, p)
      const dx = to.x - p.x
      const dz = to.z - p.z
      const d = hypot(dx, dz)
      if (d < 0.3) {
        accelerate(p, 0, 0, dt)
        turnToward(p, attacksPositive(p.team, m.team0AttacksPositive) ? 0 : Math.PI, dt)
        continue
      }
      const speed = Math.min(SPRINT, Math.max(JOG * 0.6, d / Math.max(0.4, INTRO.total - t - 0.2)))
      accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
      turnToward(p, Math.atan2(dz, dx), dt)
    }
  }
}

/**
 * Goal celebration. The scorer runs off towards the stand: straight there with a fist in the
 * air ('fist'), into a knee slide ('slide'), or in a wide curve with the arms spread ('plane').
 * The team-mates chase the scorer and gather round; the keeper stays back. The other team walks
 * back to its places, slowly. (The arms, the jumps and the slide itself are drawn by the renderer.)
 */
export function celebrate(m: Match, dt: number): void {
  const t = m.celebrationTime
  const scorer = m.scorerIndex >= 0 ? m.players[m.scorerIndex] : null
  const style = m.celebrationStyle
  const mates = scorer ? m.players.filter((p) => p.team === scorer.team && p !== scorer && p.role !== 'GK' && !m.parked.has(p.index)) : []
  for (const p of m.players) {
    if (m.parked.has(p.index)) continue
    if (!scorer || p.team !== m.goalTeam) {
      // Heads down, a slow walk back.
      const spot = squad.kickoffSpot(m, p)
      const dx = spot.x - p.x
      const dz = spot.z - p.z
      const d = hypot(dx, dz)
      if (d < 0.3) accelerate(p, 0, 0, dt)
      else {
        const speed = Math.min(1.4, d)
        accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
        turnToward(p, Math.atan2(dz, dx), dt * 0.5)
      }
      continue
    }
    if (p === scorer) {
      runScorer(m, p, style, t, dt)
      continue
    }
    if (p.role === 'GK') {
      // The keeper celebrates from the goal.
      accelerate(p, 0, 0, dt)
      turnToward(p, Math.atan2(scorer.z - p.z, scorer.x - p.x), dt)
      continue
    }
    // Team-mates: after a moment's surprise, sprint to a place round the scorer.
    const k = mates.indexOf(p)
    const a = scorer.facing + Math.PI + ((k + 0.5) / Math.max(1, mates.length) - 0.5) * Math.PI * 1.6
    const ring = 1.25 + (k % 2) * 0.55
    const tx = scorer.x + Math.cos(a) * ring
    const tz = scorer.z + Math.sin(a) * ring
    const dx = tx - p.x
    const dz = tz - p.z
    const d = hypot(dx, dz)
    if (t < 0.35 || d < 0.25) accelerate(p, scorer.vx * 0.9, scorer.vz * 0.9, dt)
    else {
      const speed = Math.min(SPRINT, d * 2.2 + hypot(scorer.vx, scorer.vz) * 0.8)
      accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
    }
    const toScorer = Math.atan2(scorer.z - p.z, scorer.x - p.x)
    turnToward(p, hypot(scorer.x - p.x, scorer.z - p.z) < 4 ? toScorer : Math.atan2(p.vz, p.vx), dt)
    clampOutfield(p)
  }
}

/** The scorer's own run (see `celebrate`). */
function runScorer(m: Match, p: Player, style: CelebrationStyle, t: number, dt: number): void {
  const dx = m.celebrateSpot.x - p.x
  const dz = m.celebrateSpot.z - p.z
  const d = hypot(dx, dz)
  if (style === 'slide' && t > 1.25) {
    // Down on the knees: glide on, slowing down.
    const f = Math.exp(-1.7 * dt)
    p.vx *= f
    p.vz *= f
    p.x += p.vx * dt
    p.z += p.vz * dt
  } else if (style === 'plane' && t > 0.5 && t < 3) {
    // Arms spread, banking round in a wide curve.
    const heading = Math.atan2(p.vz, p.vx) + (p.x > 0 ? 1 : -1) * 1.15 * dt
    accelerate(p, Math.cos(heading) * 6.2, Math.sin(heading) * 6.2, dt)
    turnToward(p, heading, dt)
  } else if (d < 0.6 || t > 2.6) {
    // Arrived: stand and celebrate facing the stand and the camera.
    accelerate(p, 0, 0, dt)
    turnToward(p, Math.atan2(-1, 0) + (p.x > 0 ? 0.6 : -0.6), dt * 0.5)
  } else {
    const speed = Math.min(style === 'slide' ? SPRINT : SPRINT * 0.85, d * 2)
    accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
    turnToward(p, Math.atan2(dz, dx), dt)
  }
  clampOutfield(p)
}

/** After a goal: everyone jogs back to their own half for the centre pass. */
export function walkToKickoff(m: Match, dt: number, kicker: TeamId): void {
  void kicker
  const left = Math.max(0.35, m.phaseTime - 0.15)
  for (const p of m.players) {
    if (m.parked.has(p.index)) continue
    const spot = squad.kickoffSpot(m, p)
    const dx = spot.x - p.x
    const dz = spot.z - p.z
    const d = hypot(dx, dz)
    if (d < 0.3) {
      accelerate(p, 0, 0, dt)
      turnToward(p, attacksPositive(p.team, m.team0AttacksPositive) ? 0 : Math.PI, dt)
      continue
    }
    const speed = Math.min(SPRINT, Math.max(JOG * 0.6, d / left))
    accelerate(p, (dx / d) * speed, (dz / d) * speed, dt)
    turnToward(p, Math.atan2(dz, dx), dt)
  }
}
