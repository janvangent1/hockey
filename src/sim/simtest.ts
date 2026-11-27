import { readStandardPad, applyDeadzone } from '../input/controls'
import { Match, SUB_INTERVAL } from './match'
import { DIFFICULTIES } from './difficulty'
import { inCircle, PITCH } from './pitch'
import { evaluateBallOut, freeHit, restartForFoul } from './rules'
import { BASIS_EAST, emptyActions, type InputActions } from './types'

function check(name: string, ok: boolean, failures: string[]): void {
  if (!ok) failures.push(name)
}

function step(match: Match, n: number, actions: InputActions = emptyActions()): void {
  for (let i = 0; i < n; i++) {
    const gk = match.playerByRole(1, 'GK')
    gk.x = 20
    gk.z = 20
    match.step(1 / 60, actions, BASIS_EAST)
  }
}

export function runSimTests(): string[] {
  const failures: string[] = []

  check('circle centre inside', inCircle(PITCH.halfL - 8, 0, true), failures)
  check('halfway outside circle', !inCircle(0, 0, true), failures)
  check('arc point inside', inCircle(PITCH.halfL - PITCH.circleR, PITCH.post, true), failures)
  check('wide of arc outside', !inCircle(PITCH.halfL - PITCH.circleR, 10, true), failures)

  const goal = new Match()
  goal.debugForcePlay()
  const striker = goal.playerByRole(0, 'ST')
  striker.x = 40
  striker.z = 0
  striker.facing = 0
  goal.ball.x = 40.7
  goal.ball.z = 0
  goal.ball.y = 0.2
  goal.strike(striker, 1, 0, 1, true)
  step(goal, 90)
  check('circle shot scores', goal.score[0] === 1 && goal.score[1] === 0, failures)
  check('scorer is named', goal.scorer === striker.name && goal.scorer !== '', failures)

  const missed = evaluateBallOut(
    { prevX: 45, prevY: 0.2, prevZ: 0, x: 46.2, y: 0.2, z: 0 },
    0,
    true,
    false,
    false,
    false,
    true,
  )
  check('shot from outside the circle is not a goal', missed?.type === 'restart', failures)
  const scored = evaluateBallOut(
    { prevX: 45, prevY: 0.2, prevZ: 0, x: 46.2, y: 0.2, z: 0 },
    0,
    true,
    false,
    true,
    false,
    true,
  )
  check('a circle touch makes the same ball a goal', scored?.type === 'goal' && scored.team === 0, failures)

  const side = new Match()
  side.debugForcePlay()
  side.ball.x = 0
  side.ball.z = PITCH.halfW - 0.2
  side.ball.vz = 12
  side.ball.y = 0.2
  step(side, 20)
  check('sideline becomes a restart', side.phase === 'set' && side.hudStatus() === 'Inslag', failures)

  const early = new Match()
  early.debugForcePlay()
  const hit = freeHit(0, 30, 0, true)
  check('attacking 23 free hit is restricted', hit.restrictCircle, failures)
  early.applyRestart(hit)
  early.strike(early.players[early.controlled], 1, 0, 1, true)
  step(early, 40)
  check('early circle entry does not score', early.score[0] === 0, failures)
  check('early circle entry turns the hit over', early.hudStatus() === 'Te vroeg in de cirkel gespeeld' || early.phase === 'set', failures)

  const foul = restartForFoul(1, PITCH.halfL - 6, 0, true)
  check('defender foul in the circle is a penalty corner', foul.kind === 'corner' && foul.team === 0, failures)

  const clock = new Match()
  clock.debugForcePlay()
  clock.clock = 0.05
  step(clock, 8)
  check('quarter ends when the clock runs out', clock.phase === 'break' || clock.quarter === 2, failures)

  const switched = new Match()
  switched.debugForcePlay()
  switched.ball.x = 40
  switched.ball.z = 20
  const before = switched.controlled
  switched.step(1 / 60, { ...emptyActions(), switchPlayer: true }, BASIS_EAST)
  check('switch selects another Gantoise player', switched.controlled !== before && switched.players[switched.controlled].team === 0, failures)

  check('deadzone kills drift', applyDeadzone(0.1) === 0, failures)
  const idle = readStandardPad(new Array(16).fill(0), [0, 0, 0, 0], [])
  check('idle pad is inactive', !idle.reading.active, failures)
  const pressed = readStandardPad([1, 0, 0, 0], [0, -1, 0.9, 0], new Array(16).fill(false))
  check('A is a pass', pressed.reading.pass, failures)
  check('left stick up moves forward', pressed.reading.moveY > 0.9, failures)
  check('right stick aims', pressed.reading.aimActive && pressed.reading.aimX > 0.5, failures)
  const held = readStandardPad([0, 1, 0, 0], [0, 0, 0, 0], [])
  const letGo = readStandardPad(new Array(16).fill(0), [0, 0, 0, 0], held.nextDown)
  check('letting go of B releases the lifted hit', letGo.reading.shootReleased, failures)
  const tackleX = readStandardPad([0, 0, 1, 0], [0, 0, 0, 0], new Array(16).fill(false))
  check('X tackles', tackleX.reading.tackle && !tackleX.reading.shoot, failures)

  // Switching player while the opponent has the ball, and cycling on repeated presses.
  const sw = new Match()
  sw.debugForcePlay()
  const opp = sw.playerByRole(1, 'CM')
  opp.x = 5
  opp.z = 0
  sw.ball.carrier = opp.index
  opp.hasBall = true
  step(sw, 1) // let the automatic "opponent has the ball" selection happen first
  const seen = new Set<number>([sw.controlled])
  const press = { ...emptyActions(), switchPlayer: true }
  for (let i = 0; i < 3; i++) {
    step(sw, 1, press)
    seen.add(sw.controlled)
    step(sw, 6)
  }
  check('switch cycles while defending', seen.size >= 4 && sw.players[sw.controlled].team === 0, failures)

  // Lift: a fully lifted shot from close range clears the crossbar; a lifted pass gets airborne.
  const high = new Match()
  high.debugForcePlay()
  const hs = high.playerByRole(0, 'ST')
  hs.x = 32
  hs.z = 0
  hs.facing = 0
  high.strike(hs, 1, 0, 1, true, 1)
  step(high, 90)
  check('high shot over the bar', high.score[0] === 0, failures)
  const air = new Match()
  air.debugForcePlay()
  const ap = air.playerByRole(0, 'CM')
  ap.x = 0
  ap.z = 0
  air.strike(ap, 1, 0, 1, false, 1)
  let peak = 0
  for (let i = 0; i < 60; i++) {
    step(air, 1)
    peak = Math.max(peak, air.ball.y)
  }
  check('aerial pass rises', peak > 2, failures)
  const flat = new Match()
  flat.debugForcePlay()
  const fp = flat.playerByRole(0, 'CM')
  flat.strike(fp, 1, 0, 1, false, 0)
  let flatPeak = 0
  for (let i = 0; i < 30; i++) {
    step(flat, 1)
    flatPeak = Math.max(flatPeak, flat.ball.y)
  }
  check('unlifted pass stays low', flatPeak < 0.4, failures)

  // Rolling substitutions: after SUB_INTERVAL of play, the next stoppage brings the bench on.
  const subs = new Match()
  subs.debugForcePlay()
  const startNames = subs.players.filter((p) => p.team === 0).map((p) => p.name)
  check('squad starts with Jeroom in goal', subs.playerByRole(0, 'GK').name === 'Jeroom' && subs.bench.map((b) => b.name).join() === 'Aster,Alexandre', failures)
  for (let i = 0; i < SUB_INTERVAL * 60 + 30 && subs.phase !== 'full'; i++) step(subs, 1)
  subs.applyRestart(freeHit(0, 0, 0, subs.team0AttacksPositive))
  const onField = subs.players.filter((p) => p.team === 0).map((p) => p.name)
  check(
    'subs come on at a stoppage',
    onField.includes('Aster') && onField.includes('Alexandre') && subs.bench.length === 2 && subs.bench.every((b) => startNames.includes(b.name)),
    failures,
  )
  check('keeper stays on', subs.playerByRole(0, 'GK').name === 'Jeroom', failures)
  check(
    'sub announced with both names',
    subs.subNotice.includes('Aster ⇄ ') && subs.bench.every((b) => subs.subNotice.includes(`⇄ ${b.name}`)) && subs.events.some((e) => e.kind === 'sub'),
    failures,
  )

  // Limited sprint: holding sprint empties the tank, then the player is slower than a jog for a while.
  const run = new Match()
  run.debugForcePlay()
  const runner = run.players[run.controlled]
  runner.x = -20
  runner.z = 0
  const sprintFwd = { ...emptyActions(), moveY: 1, sprint: true }
  // Keep controlling the same player (possession changes would otherwise move control).
  const hold = (n: number, actions = sprintFwd) => {
    for (let i = 0; i < n; i++) {
      run.controlled = runner.index
      step(run, 1, actions)
    }
  }
  hold(60)
  const fresh = Math.hypot(runner.vx, runner.vz)
  for (let i = 0; i < 60 * 5 && runner.exhausted <= 0; i++) hold(1)
  hold(30)
  const tiredSpeed = Math.hypot(runner.vx, runner.vz)
  check('sprint runs out', runner.exhausted > 0 && fresh > 8, failures)
  check('exhausted is slower than jogging', tiredSpeed < 5.7 - 0.5, failures)
  hold(60 * 3, emptyActions())
  check('stamina recovers', runner.exhausted === 0 && runner.stamina > 0.3, failures)

  // Easy mode: an opponent still wins the ball from a player who just stands still with it.
  const still = new Match()
  still.difficulty = DIFFICULTIES.easy
  still.debugForcePlay()
  const holder = still.players[still.controlled]
  holder.x = 0
  holder.z = 0
  holder.facing = 0
  still.ball.carrier = holder.index
  holder.hasBall = true
  let lost = false
  for (let i = 0; i < 60 * 20 && !lost; i++) {
    still.controlled = holder.index
    step(still, 1)
    lost = still.ball.carrier !== null && still.players[still.ball.carrier].team === 1
  }
  check('easy opponent steals from a standing player', lost, failures)

  return failures
}
