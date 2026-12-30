import { inCircle, PITCH } from './pitch'
import { evaluateBallOut } from './rules'
import type { Match } from './match'
import * as squad from './squad'

/*
 * The gates training: just the user and the opponents' keeper, a slalom of gates (pairs of cones)
 * in front of goal, a lap timer from the start line to the goal, and the ball straight back after
 * a goal or when it goes out. A missed gate costs 2 seconds.
 */

/** Half the opening of a training gate (m). */
export const GATE_HALF = 1.4

/** Set up the gates training (after `startMatch`). */
export function startGates(m: Match): void {
  m.training = true
  m.drill = 'gates'
  m.trainingGoals = 0
  m.lastLap = null
  m.lapStart = null
  m.stopTime = 0
  m.pendingRestart = null
  m.team0AttacksPositive = true
  const me = squad.activeRole(m, 0, ['CM', 'ST'])
  m.controlled = me.index
  const keeper = m.playerByRole(1, 'GK')
  m.parked.clear()
  for (const p of m.players) {
    if (p === me || p === keeper) continue
    m.parked.add(p.index)
    const spot = squad.parkSpot(p)
    p.x = spot.x
    p.z = spot.z
    p.vx = 0
    p.vz = 0
  }
  // Gates zig-zagging towards the goal.
  m.cones.length = 0
  const n = 5
  const fromX = -PITCH.halfL * 0.12
  const toX = PITCH.halfL - PITCH.circleR - 5
  for (let i = 0; i < n; i++) {
    m.cones.push({ x: fromX + ((toX - fromX) * i) / (n - 1), z: (i % 2 === 0 ? 1 : -1) * PITCH.halfW * 0.18, state: 'open' })
  }
  m.trainingStartX = -PITCH.halfL * 0.3
  m.trainingResult = null
  trainingReset(m)
}

/** Training: the ball back at the user's stick behind the start line. */
function trainingReset(m: Match): void {
  const me = m.players[m.controlled]
  me.x = m.trainingStartX - 3
  me.z = 0
  me.vx = 0
  me.vz = 0
  me.facing = 0
  m.clearCarrier()
  m.ball.vx = 0
  m.ball.vy = 0
  m.ball.vz = 0
  m.giveBall(me)
  m.phase = 'play'
  m.restart = null
  m.restrict = null
  m.lapStart = null
  m.lapX = me.x
  m.trainingResetAt = -1
  m.trainingResult = null
  for (const c of m.cones) c.state = 'open'
  const keeper = m.playerByRole(1, 'GK')
  keeper.x = PITCH.halfL - 2
  keeper.z = 0
}

/** Seconds added for missed gates in the current attempt. */
function penalty(m: Match): number {
  return m.cones.filter((c) => c.state === 'missed').length * 2
}

/** One step of the gates training: the lap clock, the gates, and the end of an attempt. */
export function trainingStep(m: Match, prevX: number, prevY: number, prevZ: number): void {
  const me = m.players[m.controlled]
  if (m.trainingResetAt > 0) {
    if (m.time >= m.trainingResetAt) trainingReset(m)
    return
  }
  // The clock starts when the user crosses the start line with the ball.
  if (m.lapStart === null && me.x > m.trainingStartX && m.lapX <= m.trainingStartX) m.lapStart = m.time
  // Gates: crossing a gate's line counts as through it when the player is between the cones.
  if (m.lapStart !== null) {
    for (const c of m.cones) {
      if (c.state !== 'open' || !(m.lapX < c.x && me.x >= c.x)) continue
      c.state = Math.abs(me.z - c.z) <= GATE_HALF + 0.25 ? 'done' : 'missed'
    }
  }
  m.lapX = me.x
  const finish = (title: string, detail: string, good: boolean, wait: number) => {
    m.trainingResult = { title, detail, good }
    // A loose ball stays where it ended (in the net, or just over the line) while the result shows.
    if (m.ball.carrier === null) {
      m.ball.vx = 0
      m.ball.vz = 0
    }
    m.trainingResetAt = m.time + wait
    m.resultLap = good ? m.lastLap : null
  }
  // The keeper has it: try again.
  if (m.ball.carrier !== null && m.players[m.ball.carrier].team === 1) {
    finish('GERED DOOR DE KEEPER', 'Probeer opnieuw: schiet naar een hoek, weg van de keeper.', false, 2.4)
    return
  }
  const event = evaluateBallOut(
    { prevX, prevY, prevZ, x: m.ball.x, y: m.ball.y, z: m.ball.z },
    m.lastTouch,
    false,
    m.eligiblePos,
    m.eligibleNeg,
    m.team0AttacksPositive,
  )
  const shotFromInside = m.lastTouch === 0 && m.eligiblePos
  if (!inCircle(m.ball.x, m.ball.z, true)) m.eligiblePos = false
  if (event?.type === 'goal' && event.team === 0) {
    m.trainingGoals++
    m.scorer = me.name
    m.emit({ kind: 'whistle', player: -1, power: 1, signal: 'goal', team: 0, x: 0, z: 0 })
    if (m.lapStart === null) {
      finish('GOAL!', 'Zonder tijd: start achter de witte lijn om je tijd te meten.', true, 3.2)
      return
    }
    const missed = m.cones.filter((c) => c.state === 'missed' || c.state === 'open').length
    for (const c of m.cones) if (c.state === 'open') c.state = 'missed'
    const total = m.time - m.lapStart + penalty(m)
    const record = m.bestLap === null || total < m.bestLap
    m.lastLap = total
    if (record) m.bestLap = total
    const extra = missed === 1 ? '1 poortje gemist (+2 s)' : missed ? `${missed} poortjes gemist (+${missed * 2} s)` : 'Alle poortjes gehaald!'
    finish(`GOAL!  ${total.toFixed(1)} s`, `${extra} · ${record ? 'NIEUW RECORD!' : `Beste: ${m.bestLap?.toFixed(1)} s`}`, true, 3.4)
  } else if (event) {
    finish(shotFromInside ? 'NAAST!' : 'GEEN GOAL', shotFromInside ? 'Mik tussen de palen. Opnieuw!' : 'Een doelpunt telt alleen als je schiet vanuit de cirkel.', false, 2.4)
  }
}

/** Seconds on the clock of the current training lap (with penalties so far), or null. */
export function lapTime(m: Match): number | null {
  // While the result is shown the clock stands still.
  if (m.trainingResult) return m.resultLap
  return m.lapStart === null ? null : m.time - m.lapStart + penalty(m)
}
