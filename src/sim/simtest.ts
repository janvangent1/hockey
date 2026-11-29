import { readStandardPad, applyDeadzone } from '../input/controls'
import { Match, PASS_MAX_SPEED, SUB_INTERVAL } from './match'
import { DIFFICULTIES } from './difficulty'
import { inCircle, MODE, PITCH, setGameMode } from './pitch'
import { centerRestart, evaluateBallOut, freeHit, penaltyCorner, restartForFoul } from './rules'
import { clampGoalkeeper } from './player'
import { BASIS_EAST, emptyActions, type InputActions } from './types'

function check(name: string, ok: boolean, failures: string[], detail = ''): void {
  if (!ok) failures.push(detail ? `${name} (${detail})` : name)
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
  // The checks are written for the outdoor field; run them there and restore the player's choice.
  const wasIndoor = MODE.indoor
  setGameMode('outdoor')
  try {
    return runChecks()
  } finally {
    setGameMode(wasIndoor ? 'indoor' : 'outdoor')
  }
}

function runChecks(): string[] {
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
    false,
    false,
    false,
    true,
  )
  check('shot from outside the circle is not a goal', missed?.type === 'restart', failures)
  const scored = evaluateBallOut(
    { prevX: 45, prevY: 0.2, prevZ: 0, x: 46.2, y: 0.2, z: 0 },
    0,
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
  check('sideline: the umpire stops play and says why', side.stopped && side.hudStatus() === 'INSLAG', failures)
  step(side, 130)
  check('sideline becomes a restart', side.phase === 'set' && side.hudStatus() === 'Inslag', failures)

  const early = new Match()
  early.debugForcePlay()
  const hit = freeHit(0, 30, 0, true)
  // Outdoor: only a free hit within the attacking 23 m zone must roll 5 m before the circle.
  const zone23 = PITCH.halfL - PITCH.area23
  check('free hit in the attacking 23 m zone is restricted', hit.restrictCircle && freeHit(0, zone23 + 1, 0, true).restrictCircle, failures)
  check('free hit outside the 23 m zone is not restricted', !freeHit(0, zone23 - 1, 0, true).restrictCircle && !freeHit(0, 3, 0, true).restrictCircle && !freeHit(0, -30, 0, true).restrictCircle, failures)
  early.applyRestart(hit)
  early.strike(early.players[early.controlled], 1, 0, 1, true)
  step(early, 40)
  check('early circle entry does not score', early.score[0] === 0, failures)
  check('early circle entry turns the hit over', early.hudStatus() === 'TE VROEG IN DE CIRKEL' || early.phase === 'set', failures)

  // "Bal eerst 5 m rollen of door een ander geraakt": a short pass to a team-mate lifts the restriction.
  const restricted = (m: Match) => m.hudStatus().startsWith('De bal moet eerst')
  const mateHit = new Match()
  mateHit.debugForcePlay()
  for (const q of mateHit.players) if (q.team === 1 && q.role !== 'GK') q.z = -25
  mateHit.applyRestart(freeHit(0, zone23 + 1.5, 0, true))
  const mhTaker = mateHit.players[mateHit.controlled]
  const mhMate = mateHit.players.find((q) => q.team === 0 && q !== mhTaker && q.role !== 'GK')!
  mhMate.x = mateHit.ball.x + 4.5
  mhMate.z = mateHit.ball.z
  mhMate.facing = Math.PI
  mhTaker.facing = 0
  mateHit.strike(mhTaker, 1, 0, 0.25, false)
  mateHit.step(1 / 60, emptyActions(), BASIS_EAST)
  const mhBefore = restricted(mateHit)
  let mhReceived = false
  for (let i = 0; i < 90 && !mhReceived; i++) {
    mhMate.x = mateHit.ball.x + 0.6
    step(mateHit, 1)
    mhReceived = mateHit.ball.carrier === mhMate.index
  }
  check('free hit: restricted until someone else touches it', mhBefore, failures)
  check('free hit: a team-mate touching it lifts the restriction', mhReceived && !restricted(mateHit), failures, `received=${mhReceived}`)

  // Back-line: defenders last → long corner on the 23 m line for the attackers; attackers last → 15 m hit.
  const byDefender = evaluateBallOut({ prevX: 45, prevY: 0.2, prevZ: 10, x: 46.2, y: 0.2, z: 10 }, 1, false, false, false, true)
  check(
    'defender over the back-line gives a long corner',
    byDefender?.type === 'restart' && byDefender.restart.kind === 'longcorner' && byDefender.restart.team === 0 && Math.abs(byDefender.restart.x - (PITCH.halfL - 23)) < 0.01,
    failures,
  )
  const byAttacker = evaluateBallOut({ prevX: 45, prevY: 0.2, prevZ: 10, x: 46.2, y: 0.2, z: 10 }, 0, false, false, false, true)
  check('attacker over the back-line gives a 15 m hit', byAttacker?.type === 'restart' && byAttacker.restart.kind === 'back15' && byAttacker.restart.team === 1, failures)
  const outsideCircle = restartForFoul(1, PITCH.halfL - 20, 0, true)
  check('defender foul outside the circle is a free hit', outsideCircle.kind === 'free' && outsideCircle.team === 0, failures)

  // Foot foul: a ball played at a player's feet (not their stick) is whistled.
  const foot = new Match()
  foot.debugForcePlay()
  const victim = foot.playerByRole(1, 'CM')
  victim.x = 0
  victim.z = 5
  victim.facing = Math.PI / 2 // facing away, so the ball comes at the feet
  foot.ball.x = 0
  foot.ball.z = 2
  foot.ball.vz = 8
  foot.ball.y = 0.12
  let footCalled = false
  for (let i = 0; i < 40 && !footCalled; i++) {
    victim.x = 0
    victim.z = 5
    victim.facing = Math.PI / 2
    step(foot, 1)
    footCalled = foot.stopped && foot.hudStatus().startsWith('VOETFOUT')
  }
  check('ball against the feet is a foot foul', footCalled, failures)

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
  for (const q of air.players) if (q !== ap) q.z = 26 // nobody near: a high ball near a player is a foul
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
  const firstBench = subs.bench.map((b) => b.name)
  const keeper = subs.playerByRole(0, 'GK').name
  check('a squad member in goal and two on the bench', firstBench.length === 2 && !firstBench.includes(keeper), failures)
  // The bench is random: over a few new matches it isn't always the same two.
  const benches = new Set<string>()
  const keepers = new Set<string>()
  for (let k = 0; k < 12; k++) {
    const m = new Match()
    benches.add(m.bench.map((b) => b.name).sort().join())
    keepers.add(m.playerByRole(0, 'GK').name)
  }
  check('starting bench changes between matches', benches.size > 1, failures)
  check('keeper changes between matches', keepers.size > 1, failures)
  // Run until SUB_INTERVAL seconds of actual play have passed (stoppages don't count).
  const playedEnough = () => (subs as unknown as { sinceSub: number }).sinceSub >= SUB_INTERVAL
  for (let i = 0; i < SUB_INTERVAL * 60 * 3 && subs.phase !== 'full' && !playedEnough(); i++) step(subs, 1)
  subs.applyRestart(freeHit(0, 0, 0, subs.team0AttacksPositive))
  const onField = subs.players.filter((p) => p.team === 0).map((p) => p.name)
  check(
    'subs come on at a stoppage',
    firstBench.every((n) => onField.includes(n)) && subs.bench.length === 2 && subs.bench.every((b) => startNames.includes(b.name)),
    failures,
  )
  check('keeper stays on', subs.playerByRole(0, 'GK').name === keeper, failures)
  check(
    'sub announced with both names',
    firstBench.every((n) => subs.subNotice.includes(`${n} ⇄ `)) && subs.bench.every((b) => subs.subNotice.includes(`⇄ ${b.name}`)) && subs.events.some((e) => e.kind === 'sub'),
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

  // Lifted hits really go up: a lifted pass peaks above 1.4 m even on a tap; a full one near 5 m.
  const peakOf = (charge: number, lifted: boolean): number => {
    const m = new Match()
    m.debugForcePlay()
    const p = m.playerByRole(0, 'CM')
    p.x = -10
    p.z = 0
    p.facing = 0
    for (const q of m.players) if (q !== p) q.z = 26
    m.ball.carrier = p.index
    p.hasBall = true
    m.controlled = p.index
    const hold = { ...emptyActions(), shoot: lifted, shootHeld: lifted, pass: !lifted, passHeld: !lifted }
    const frames = Math.max(1, Math.round(charge * 0.9 * 60))
    step(m, 1, hold)
    step(m, frames, { ...hold, shoot: false, pass: false })
    step(m, 1, { ...emptyActions(), shootReleased: lifted, passReleased: !lifted })
    let peak = 0
    for (let i = 0; i < 120; i++) {
      step(m, 1)
      peak = Math.max(peak, m.ball.y)
    }
    return peak
  }
  check('lifted tap goes up', peakOf(0.05, true) > 1.4, failures)
  check('full lifted pass is an aerial', peakOf(0.55, true) > 4, failures)
  check('ground pass stays down', peakOf(0.3, false) < 0.4, failures)

  // Indoor: the ball rebounds off the side-boards instead of going out, and rolls further.
  const rollDistance = (indoor: boolean): number => {
    setGameMode(indoor ? 'indoor' : 'outdoor')
    const m = new Match()
    m.debugForcePlay()
    m.ball.x = -10
    m.ball.z = 0
    m.ball.vx = 8
    m.ball.y = m.ball.radius
    for (let i = 0; i < 180; i++) {
      for (const q of m.players) { q.x = 0; q.z = -PITCH.halfW + 1; q.vx = 0; q.vz = 0 }
      m.step(1 / 60, emptyActions(), BASIS_EAST)
    }
    return m.ball.x + 10
  }
  const outdoorRoll = rollDistance(false)
  const indoorRoll = rollDistance(true)
  check('indoor ball rolls further', indoorRoll > outdoorRoll * 1.4, failures)
  setGameMode('indoor')
  const boards = new Match()
  boards.debugForcePlay()
  boards.ball.x = 0
  boards.ball.z = PITCH.halfW - 0.5
  boards.ball.vz = 8
  boards.ball.y = 0.12
  let bounced = false
  for (let i = 0; i < 30; i++) {
    for (const q of boards.players) { q.x = -20; q.z = 0 }
    boards.step(1 / 60, emptyActions(), BASIS_EAST)
    if (boards.ball.vz < 0) bounced = true
  }
  check('indoor side-board keeps the ball in', bounced && !boards.stopped && boards.phase === 'play' && Math.abs(boards.ball.z) <= PITCH.halfW, failures)
  setGameMode('outdoor')

  // Aim assist (keyboard/touch): helps a roughly aimed shot or pass, not a wild one; never on a gamepad.
  const aimTest = new Match()
  aimTest.debugForcePlay()
  type AimFn = (p: unknown, dx: number, dz: number, shot: boolean, device: string) => { x: number; z: number }
  const assist = (aimTest as unknown as { assistAim: AimFn }).assistAim.bind(aimTest)
  const shooter = aimTest.playerByRole(0, 'ST')
  const gx = aimTest.team0AttacksPositive ? PITCH.halfL : -PITCH.halfL
  const dirToGoal = Math.sign(gx)
  shooter.x = gx - dirToGoal * 12
  shooter.z = 0
  const off = (deg: number) => ({ x: dirToGoal * Math.cos((deg * Math.PI) / 180), z: Math.sin((deg * Math.PI) / 180) })
  const zAtGoal = (d: { x: number; z: number }) => shooter.z + (d.z / Math.abs(d.x)) * Math.abs(gx - shooter.x)
  let onTarget = 0
  for (let k = 0; k < 20; k++) {
    const d = off(25)
    const r = assist(shooter, d.x, d.z, true, 'keyboard')
    if (Math.abs(zAtGoal(r)) <= PITCH.post) onTarget++
  }
  check('keyboard: a roughly aimed shot bends on target', onTarget >= 16 && Math.abs(zAtGoal(off(25))) > PITCH.post, failures)
  const wild = off(70)
  const wildR = assist(shooter, wild.x, wild.z, true, 'keyboard')
  check('keyboard: a wild shot is not corrected', Math.abs(wildR.x - wild.x) < 1e-9 && Math.abs(wildR.z - wild.z) < 1e-9, failures)
  const padR = assist(shooter, off(25).x, off(25).z, true, 'gamepad')
  check('gamepad: no aim assist', Math.abs(padR.z - off(25).z) < 1e-9, failures)
  const mate = aimTest.playerByRole(0, 'CM')
  mate.x = shooter.x - dirToGoal * 15
  mate.z = 8
  mate.vx = 0
  mate.vz = 0
  const towardMate = { x: -dirToGoal * Math.cos(0.2), z: Math.sin(0.2) }
  const passR = assist(shooter, towardMate.x, towardMate.z, false, 'keyboard')
  const mateAngle = Math.atan2(mate.z - shooter.z, mate.x - shooter.x)
  const angleErr = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))
  check('keyboard: a pass bends towards a team-mate', angleErr(Math.atan2(passR.z, passR.x), mateAngle) < angleErr(Math.atan2(towardMate.z, towardMate.x), mateAngle), failures)

  // Penalty corner: set-up, nobody moves before the injection, and the ball must leave the circle.
  const pc = new Match()
  pc.debugForcePlay()
  const pcGoalPos = pc.team0AttacksPositive
  const goalLineX = pcGoalPos ? PITCH.halfL : -PITCH.halfL
  pc.applyRestart(penaltyCorner(0, pcGoalPos, 1))
  const behind = pc.players.filter((q) => q.team === 1 && q.role !== 'GK' && Math.abs(q.x) > PITCH.halfL)
  const attackersOut = pc.players.filter((q) => q.team === 0 && q.role !== 'GK' && !inCircle(q.x, q.z, pcGoalPos))
  check('corner (U10): 3 defenders behind the back-line', behind.length === 3, failures)
  const farCircle = pc.players.filter((q) => q.team === 1 && q.role !== 'GK' && inCircle(q.x, q.z, !pcGoalPos))
  check('corner (U10): the other defenders wait in the other circle', farCircle.length === 4, failures)
  const pcInjector = pc.players[pc.controlled]
  const pcBall = { x: pc.ball.x, z: pc.ball.z }
  check('corner: attackers start outside the circle', attackersOut.length === pc.players.filter((q) => q.team === 0 && q.role !== 'GK').length, failures)
  check('corner: everyone except the injector 5 m from the ball', pc.players.every((q) => q === pcInjector || Math.hypot(q.x - pcBall.x, q.z - pcBall.z) >= 4.99), failures)
  const nearCircle = pc.players.filter((q) => q.team === 0 && q !== pcInjector && Math.abs(q.x - goalLineX) < PITCH.circleR + 4)
  check('corner: only a few attackers around the circle', nearCircle.length <= 4, failures)
  const pcStart = pc.players.map((q) => [q.x, q.z])
  for (let i = 0; i < 30; i++) pc.step(1 / 60, emptyActions(), BASIS_EAST)
  const moved = pc.players.filter((q, i) => q.index !== pc.controlled && Math.hypot(q.x - pcStart[i][0], q.z - pcStart[i][1]) > 0.05 && q.role !== 'GK' && q.team === 1)
  check('corner: defenders wait for the injection', moved.length === 0 && pc.phase === 'set', failures)
  // A shot straight after the injection, without the ball leaving the circle, does not count.
  const pc2 = new Match()
  pc2.debugForcePlay()
  pc2.applyRestart(penaltyCorner(0, pc2.team0AttacksPositive, 1))
  const injector = pc2.players[pc2.controlled]
  const st2 = pc2.playerByRole(0, 'ST')
  const gl2 = pc2.team0AttacksPositive ? PITCH.halfL : -PITCH.halfL
  pc2.strike(injector, -Math.sign(gl2), -1, 0.2, false)
  st2.x = gl2 - Math.sign(gl2) * 6
  st2.z = 0
  st2.facing = gl2 > 0 ? 0 : Math.PI
  pc2.ball.x = st2.x + Math.sign(gl2) * 0.8
  pc2.ball.z = 0
  pc2.ball.carrier = null
  pc2.strike(st2, Math.sign(gl2), 0, 1, true)
  for (let i = 0; i < 60; i++) {
    pc2.playerByRole(1, 'GK').z = 20
    pc2.step(1 / 60, emptyActions(), BASIS_EAST)
  }
  check('corner: no goal before the ball has left the circle', pc2.score[0] === 0, failures)
  void goalLineX

  // Centre pass: at the start and after a goal everyone is in their own half.
  const ownHalf = (m: Match) =>
    m.players.every((q) => {
      if (m.isParked(q.index)) return true
      const attacksPos = (q.team === 0) === m.team0AttacksPositive
      return attacksPos ? q.x <= 0.31 : q.x >= -0.31
    })
  const ko = new Match()
  check('kick-off: everyone in their own half at the start', ownHalf(ko), failures)
  step(ko, 50)
  check('kick-off: still in their own half before the pass', ko.phase !== 'set' || ownHalf(ko), failures)
  const kg = new Match()
  kg.debugForcePlay()
  for (const q of kg.players) if (q.team === 0 && q.role !== 'GK') q.x = 30
  const kgSt = kg.playerByRole(0, 'ST')
  kgSt.x = PITCH.halfL - 9
  kgSt.z = 0
  kgSt.facing = 0
  kg.ball.x = kgSt.x + 0.85
  kg.ball.z = 0
  kg.strike(kgSt, 1, 0, 1, true)
  let kgSet = false
  for (let i = 0; i < 60 * 6 && !kgSet; i++) {
    kg.playerByRole(1, 'GK').z = 20
    step(kg, 1)
    kgSet = kg.phase === 'set' && kg.score[0] === 1
  }
  check('after a goal: centre pass with everyone in their own half', kgSet && ownHalf(kg), failures)

  // Free hit: opponents keep 5 m (outdoor), also next to the side-line.
  const fh = new Match()
  fh.debugForcePlay()
  const fhOpp = fh.playerByRole(1, 'CM')
  fhOpp.x = 10.5
  fhOpp.z = PITCH.halfW - 1.2
  fh.applyRestart(freeHit(0, 10, PITCH.halfW - 1, true))
  let fhMin = Infinity
  for (let i = 0; i < 50; i++) {
    step(fh, 1)
    if (fh.phase !== 'set') break
    for (const q of fh.players) if (q.team === 1) fhMin = Math.min(fhMin, Math.hypot(q.x - 10, q.z - (PITCH.halfW - 1)))
  }
  check('free hit: opponents stay 5 m away', fhMin >= 4.99, failures)
  // In the opponents' half (U10) team-mates keep 5 m as well, except the taker.
  const fh2 = new Match()
  fh2.debugForcePlay()
  fh2.playerByRole(0, 'ST').x = 20.5
  fh2.playerByRole(0, 'ST').z = 0
  fh2.playerByRole(0, 'RM').x = 19.5
  fh2.playerByRole(0, 'RM').z = 0.5
  fh2.applyRestart(freeHit(0, 20, 0, true))
  const fh2Near = fh2.players.filter((q) => q.index !== fh2.controlled && Math.hypot(q.x - 20, q.z) < 4.99)
  check('free hit in the opponents half: everyone else 5 m away', fh2Near.length === 0, failures)

  // Keeper (U10 outdoor): "mag tot 5 m buiten de cirkel", also out to the sides.
  const gkm = new Match()
  const gk1 = gkm.playerByRole(1, 'GK')
  const gkGoal = gkm.team0AttacksPositive ? PITCH.halfL : -PITCH.halfL
  const gkIn = Math.sign(-gkGoal)
  const gkReach = PITCH.circleR + PITCH.five
  const distToMouth = () => Math.hypot(gk1.x - gkGoal, gk1.z - Math.max(-PITCH.post, Math.min(PITCH.post, gk1.z)))
  gk1.x = gkGoal + gkIn * 2
  gk1.z = PITCH.halfW - 1
  clampGoalkeeper(gk1, gkm.team0AttacksPositive)
  check('keeper: not out by the side-line', distToMouth() <= gkReach + 0.01 && Math.abs(gk1.z) < PITCH.halfW - 5, failures, `z=${gk1.z.toFixed(1)}`)
  gk1.x = gkGoal + gkIn * 18
  gk1.z = 0
  clampGoalkeeper(gk1, gkm.team0AttacksPositive)
  check('keeper: may come 5 m out of the circle in front of goal', Math.abs(gk1.x - (gkGoal + gkIn * 18)) < 0.01 && gk1.z === 0, failures)
  gk1.x = gkGoal + gkIn * 30
  clampGoalkeeper(gk1, gkm.team0AttacksPositive)
  check('keeper: not further than 5 m out of the circle', Math.abs(distToMouth() - gkReach) < 0.01, failures)

  // A lifted pass that comes down near a player is dangerous play.
  const dg = new Match()
  dg.debugForcePlay()
  const dgP = dg.playerByRole(0, 'CM')
  dgP.x = -10
  dgP.z = 0
  dgP.facing = 0
  for (const q of dg.players) if (q !== dgP) q.z = 26
  const dgOpp = dg.playerByRole(1, 'CM')
  dgOpp.x = -2
  dgOpp.z = 0
  dg.strike(dgP, 1, 0, 0.3, false, 0.8)
  let dgCalled = false
  for (let i = 0; i < 90 && !dgCalled; i++) {
    dgOpp.x = -2
    dgOpp.z = 0
    step(dg, 1)
    dgCalled = dg.stopped && dg.hudStatus() === 'GEVAARLIJK SPEL'
  }
  check('high ball near a player is dangerous play', dgCalled, failures)

  // A defender hitting the ball over their own back-line on purpose: penalty corner.
  const bl = new Match()
  bl.debugForcePlay()
  const blDef = bl.playerByRole(1, 'LCB')
  const blLine = bl.team0AttacksPositive ? PITCH.halfL : -PITCH.halfL
  blDef.x = blLine - Math.sign(blLine) * 4
  blDef.z = 12
  for (const q of bl.players) if (q !== blDef && q.role !== 'GK') q.z = -20
  bl.strike(blDef, Math.sign(blLine), 0.2, 0.5, false)
  let blRestart = ''
  for (let i = 0; i < 60 && !blRestart; i++) {
    step(bl, 1)
    if (bl.stopped) blRestart = bl.hudStatus()
  }
  check('defender hits it over their own back-line: penalty corner', blRestart === 'STRAFCORNER', failures, blRestart)

  // A foul in the circle that stops a probable goal: penalty stroke.
  const strokeR = restartForFoul(1, PITCH.halfL - 5, 0, true, true)
  check('deliberate foul in the circle: penalty stroke', strokeR.kind === 'stroke' && strokeR.team === 0, failures)
  const sk = new Match()
  sk.debugForcePlay()
  sk.applyRestart(strokeR)
  const skKeeper = sk.playerByRole(1, 'GK')
  const others23 = sk.players.filter((q) => q !== skKeeper && q.index !== sk.controlled && !sk.isParked(q.index) && Math.abs(q.x - PITCH.halfL) < PITCH.area23)
  check('stroke: everyone else behind the 23 m line', others23.length === 0, failures)
  sk.controlled = sk.playerByRole(1, 'CM').index // the computer takes the stroke
  let skDone = false
  for (let i = 0; i < 60 * 6 && !skDone; i++) {
    step(sk, 1)
    skDone = sk.score[0] === 1 || (sk.stopped && sk.hudStatus() === 'STRAFBAL GEMIST')
  }
  check('stroke: ends in a goal or a free hit for the defence', skDone, failures)

  // Two halves outdoors (U10).
  const halves = new Match()
  halves.debugForcePlay()
  halves.clock = 0.02
  step(halves, 3)
  check('outdoor: half-time after the first period', halves.phase === 'break' && halves.message === 'Rust', failures)

  // Indoor U10: 6 against 6, bench of 4, free hits at 3 m.
  setGameMode('indoor')
  const ind = new Match()
  const indOn = (t: 0 | 1) => ind.players.filter((q) => q.team === t && !ind.isParked(q.index)).length
  check('indoor: 6 against 6', indOn(0) === 6 && indOn(1) === 6, failures)
  check('indoor: 4 on the bench', ind.bench.length === 4 && ind.benchOpp.length === 4, failures)
  ind.debugForcePlay()
  const indOpp = ind.players.find((q) => q.team === 1 && !ind.isParked(q.index) && q.role !== 'GK')!
  indOpp.x = 5.5
  indOpp.z = PITCH.halfW - 0.8
  ind.applyRestart(freeHit(0, 5, PITCH.halfW - 1, true))
  const indD = Math.hypot(indOpp.x - ind.ball.x, indOpp.z - ind.ball.z)
  check('indoor: free hit distance 3 m, inside the hall', indD >= 2.99 && indD < 4 && Math.abs(indOpp.z) <= PITCH.halfW, failures, indD.toFixed(2))
  // Indoor: on the whole attacking half the ball must first roll 3 m before the circle.
  check('indoor: free hit anywhere in the attacking half is restricted', freeHit(0, 1, 0, true).restrictCircle && freeHit(0, PITCH.halfL - PITCH.circleR - 1, 5, true).restrictCircle, failures)
  check('indoor: free hit in the own half is not restricted', !freeHit(0, -1, 0, true).restrictCircle, failures)
  check('indoor: the ball must roll 3 m', PITCH.freeDist === 3, failures)
  // Indoor: a free push may go into the circle off the side-board, once it has rolled 3 m in total
  // (the path along the board counts; the board itself is not a touch).
  const viaBoard = new Match()
  viaBoard.debugForcePlay()
  for (const q of viaBoard.players) if (q.role !== 'GK') { q.x = -20; q.z = 0 }
  viaBoard.applyRestart(freeHit(0, 14, PITCH.halfW, true))
  const vbTaker = viaBoard.players[viaBoard.controlled]
  viaBoard.strike(vbTaker, 1, 0.6, 0.5, false)
  let vbBounced = false
  let vbRestrictedAfterBounce = false
  let vbInCircle = false
  let vbEarly = false
  for (let i = 0; i < 240 && !vbInCircle && !vbEarly; i++) {
    const keeper = viaBoard.playerByRole(1, 'GK')
    keeper.x = PITCH.halfL - 0.3
    keeper.z = -PITCH.halfW + 3
    const vzBefore = viaBoard.ball.vz
    viaBoard.step(1 / 60, emptyActions(), BASIS_EAST)
    if (!vbBounced && vzBefore > 0 && viaBoard.ball.vz < 0) {
      vbBounced = true
      vbRestrictedAfterBounce = viaBoard.hudStatus().startsWith('De bal moet eerst')
    }
    vbEarly = viaBoard.hudStatus() === 'TE VROEG IN DE CIRKEL'
    vbInCircle = inCircle(viaBoard.ball.x, viaBoard.ball.z, true)
  }
  check('indoor: the board is not a touch (still 3 m to go after the rebound)', vbBounced && vbRestrictedAfterBounce, failures)
  check('indoor: off the board into the circle after 3 m is allowed', vbInCircle && !vbEarly, failures)
  // Indoor: no hitting, only pushing. A full shot is no faster than the hardest push, and flat.
  const shotSpeed = (lift: number) => {
    const m = new Match()
    m.debugForcePlay()
    const p = m.playerByRole(0, 'CM')
    m.strike(p, 1, 0, 1, true, lift)
    return { speed: Math.hypot(m.ball.vx, m.ball.vz), vy: m.ball.vy }
  }
  const indoorShot = shotSpeed(0)
  check('indoor: a full shot is a hard push at most', indoorShot.speed <= PASS_MAX_SPEED + 0.01 && indoorShot.vy < 0.2, failures, indoorShot.speed.toFixed(1))
  check('indoor: a lifted push at goal still rises', shotSpeed(0.75).vy > 4, failures)
  setGameMode('outdoor')
  check('outdoor: a full shot is still a hit', shotSpeed(0).speed > PASS_MAX_SPEED + 5, failures)
  setGameMode('indoor')
  setGameMode('outdoor')

  // Opponents tire and are substituted as well.
  const fair = new Match()
  fair.debugForcePlay()
  check('opponents have a bench of two', fair.benchOpp.length === 2, failures)
  let minOppStamina = 1
  for (let i = 0; i < 60 * 25; i++) {
    fair.controlled = 0
    fair.step(1 / 60, emptyActions(), BASIS_EAST)
    for (const q of fair.players) if (q.team === 1) minOppStamina = Math.min(minOppStamina, q.stamina)
  }
  check('opponent players use sprint energy', minOppStamina < 0.9, failures)

  // Training: only the user and the opponents' keeper play; a goal counts and times the lap.
  const tr = new Match()
  tr.startTraining()
  const active = tr.players.filter((q) => !tr.isParked(q.index))
  check('training: just the user and the keeper', active.length === 2 && active.some((q) => q.role === 'GK' && q.team === 1), failures)
  const me = tr.players[tr.controlled]
  check('training: ball at the user to start', tr.ball.carrier === me.index && tr.cones.length > 4, failures)
  me.x = PITCH.halfL - 7
  me.z = 0
  me.facing = 0
  tr.step(1 / 60, emptyActions(), BASIS_EAST)
  tr.playerByRole(1, 'GK').z = 20
  tr.strike(me, 1, 0, 1, true)
  for (let i = 0; i < 60; i++) {
    tr.playerByRole(1, 'GK').z = 20
    tr.step(1 / 60, emptyActions(), BASIS_EAST)
  }
  check('training: a goal counts and times the lap', tr.trainingGoals === 1 && tr.lastLap !== null && tr.score[0] === 0, failures)
  check('training: the result is shown with the time and missed gates', tr.trainingResult !== null && tr.trainingResult.title.startsWith('GOAL!') && tr.trainingResult.detail.includes('gemist'), failures)
  for (let i = 0; i < 240; i++) tr.step(1 / 60, emptyActions(), BASIS_EAST)
  check('training: ball back at the user after a goal', tr.ball.carrier === tr.controlled && tr.trainingResult === null, failures)
  // Running through a gate counts it.
  const gate = tr.cones[0]
  const gateRunner = tr.players[tr.controlled]
  gateRunner.x = tr.trainingLine + 0.5
  gateRunner.z = gate.z
  tr.step(1 / 60, emptyActions(), BASIS_EAST)
  gateRunner.x = gate.x + 0.3
  gateRunner.z = gate.z
  tr.step(1 / 60, emptyActions(), BASIS_EAST)
  check('training: going through a gate turns it green', gate.state === 'done' && tr.lapTime() !== null, failures)

  // Multiplayer, against each other: the second human steers an opponent with their own input.
  const human = (controlled: number, team: 0 | 1) => ({ controlled, team, charging: false, shotPower: 0, passCharging: false, passPower: 0, lift: 0 })
  const vs = new Match()
  vs.debugForcePlay()
  const rival = vs.playerByRole(1, 'CM')
  vs.human2 = human(rival.index, 1)
  rival.x = 10
  rival.z = 0
  const goRight = { ...emptyActions(), moveX: 1 }
  for (let i = 0; i < 30; i++) {
    vs.human2.controlled = rival.index
    vs.step(1 / 60, emptyActions(), BASIS_EAST, goRight, BASIS_EAST)
  }
  check('versus: player 2 moves their own player', rival.z < -1 && Math.abs(rival.x - 10) < 1.5, failures)
  // ...and can pass: tap the ground button with the ball.
  vs.ball.carrier = null
  for (const q of vs.players) q.hasBall = false
  vs.ball.x = rival.x + Math.cos(rival.facing) * 0.82
  vs.ball.z = rival.z + Math.sin(rival.facing) * 0.82
  ;(vs as unknown as { giveBall: (p: unknown) => void }).giveBall(rival)
  vs.human2.controlled = rival.index
  vs.step(1 / 60, emptyActions(), BASIS_EAST, { ...emptyActions(), pass: true, passHeld: true }, BASIS_EAST)
  vs.step(1 / 60, emptyActions(), BASIS_EAST, { ...emptyActions(), passReleased: true }, BASIS_EAST)
  check('versus: player 2 can pass', vs.ball.carrier !== rival.index && Math.hypot(vs.ball.vx, vs.ball.vz) > 5, failures)

  // Together: two humans on Gantoise never steer the same player.
  const co = new Match()
  co.debugForcePlay()
  co.human2 = human(co.playerByRole(0, 'ST').index, 0)
  let clash = false
  for (let i = 0; i < 60 * 20; i++) {
    co.step(1 / 60, emptyActions(), BASIS_EAST, emptyActions(), BASIS_EAST)
    if (co.human2 && co.controlled === co.human2.controlled) clash = true
  }
  check('co-op: the two humans never share a player', !clash, failures)

  // Snapshot from host to guest: same positions, and the guest steers their own player.
  const host = new Match()
  host.debugForcePlay()
  host.human2 = human(host.playerByRole(1, 'ST').index, 1)
  for (let i = 0; i < 90; i++) host.step(1 / 60, emptyActions(), BASIS_EAST, emptyActions(), BASIS_EAST)
  const guest = new Match()
  guest.human2 = human(0, 0)
  guest.applySnapshot(JSON.parse(JSON.stringify(host.makeSnapshot([]))))
  const samePos = host.players.every((q, i) => Math.abs(q.x - guest.players[i].x) < 0.02 && Math.abs(q.z - guest.players[i].z) < 0.02 && q.name === guest.players[i].name)
  check('snapshot: guest sees the host match', samePos && guest.score.join() === host.score.join() && Math.abs(guest.ball.x - host.ball.x) < 0.02, failures)
  check('snapshot: guest controls player 2', guest.controlled === host.human2.controlled, failures)

  // The opponent's centre pass goes to a team-mate, not straight to the other team.
  let ownFirst = 0
  for (let k = 0; k < 5; k++) {
    const ko = new Match()
    ko.debugForcePlay()
    ko.applyRestart(centerRestart(1))
    const taker = ko.players.find((q) => q.hasBall)
    for (let i = 0; i < 60 * 6; i++) {
      ko.step(1 / 60, emptyActions(), BASIS_EAST)
      const c = ko.ball.carrier
      if (ko.phase === 'play' && c !== null && ko.players[c] !== taker) {
        if (ko.players[c].team === 1) ownFirst++
        break
      }
    }
  }
  check('centre pass: the computer passes to its own team', ownFirst >= 4, failures, `${ownFirst}/5`)

  // Standing still with the ball: even on easy the opponent wins it within a few seconds.
  let keptForever = 0
  for (let k = 0; k < 6; k++) {
    const still = new Match()
    still.difficulty = DIFFICULTIES.easy
    still.debugForcePlay()
    const me = still.players[still.controlled]
    me.x = -10 + k * 4
    me.z = k % 2 ? 6 : -6
    me.vx = 0
    me.vz = 0
    ;(still as unknown as { giveBall: (p: unknown) => void }).giveBall(me)
    me.facing = (k * Math.PI) / 3
    let lost = false
    for (let i = 0; i < 60 * 12 && !lost; i++) {
      still.step(1 / 60, emptyActions(), BASIS_EAST)
      lost = still.phase !== 'play' || still.ball.carrier !== me.index
    }
    if (!lost) keptForever++
  }
  check('standing still: the easy opponent takes the ball', keptForever === 0, failures, `${keptForever}/6 kept 12 s`)

  // A free hit in the taker's own half: nobody but the taker (and the user) inside the drawn circle.
  const room = new Match()
  room.debugForcePlay()
  const ownHalfX = room.team0AttacksPositive ? -20 : 20
  for (const q of room.players) if (q.role !== 'GK') { q.x = ownHalfX + (q.index % 3) - 1; q.z = (q.index % 4) - 1.5 }
  room.applyRestart(freeHit(1, ownHalfX, 0, room.team0AttacksPositive))
  for (let i = 0; i < 30; i++) room.step(1 / 60, emptyActions(), BASIS_EAST)
  const roomTaker = (room as unknown as { taker: number }).taker
  const inside = room.players.filter((q) => q.index !== roomTaker && q.index !== room.controlled && Math.hypot(q.x - ownHalfX, q.z) < PITCH.freeDist - 0.05)
  check('free hit: the circle around the ball stays empty', inside.length === 0, failures, inside.map((q) => `${q.team}${q.role}`).join(' '))

  return failures
}
