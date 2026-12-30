import { readStandardPad, applyDeadzone } from '../input/controls'
import { FULL_TIME_QUIET, Match, PASS_MAX_SPEED, TAKE_SECONDS } from './match'
import { CELEBRATE_SECONDS, INTRO, introLine } from './ceremony'
import { makeSubs, SUB_INTERVAL } from './squad'
import { assistAim, switchControl } from './control'
import { DIFFICULTIES } from './difficulty'
import { inCircle, MODE, PITCH, setGameMode } from './pitch'
import { centerRestart, evaluateBallOut, freeHit, penaltyCorner, penaltyStroke, restartForFoul } from './rules'
import { attacksPositive, clampGoalkeeper, stickPoint } from './player'
import { CATEGORIES, category, keeperReach, rules, setCategory } from './category'
import { chooseStrike, desireFor, pickFlank, pressersOf } from './ai'
import { PositionCoach, positionZone } from './position-coach'
import { skillsOf, specialityOf } from './skills'
import { levelOf } from './difficulty'
import { detectOs, firstQualityLevel, gpuAdvice, gpuKind } from '../render/gpu'
import { BoneSlots } from '../render/bonebuffer'
import { chosenLevel, fitMs, nextLevel, STEP_UP_COST, unlikely } from '../render/calibrate'
import { BASIS_EAST, emptyActions, type InputActions, type Player } from './types'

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
  // The checks are written for U10 on the outdoor field; run them there and restore the player's choice.
  const wasIndoor = MODE.indoor
  const wasCategory = category().id
  setGameMode('outdoor')
  setCategory('u10')
  try {
    return runChecks()
  } finally {
    setGameMode(wasIndoor ? 'indoor' : 'outdoor')
    setCategory(wasCategory)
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

  // Shoot-out training: the computer attacker beats a keeper who just stands in the middle of the
  // goal (it used to shoot softly near the middle, so standing still saved every attempt).
  {
    const so = new Match()
    so.difficulty = DIFFICULTIES.normal
    so.startDrill('shootout')
    const kicks = (so.session as unknown as { kicks: [boolean[], boolean[]] }).kicks
    let prev = 0
    let goals = 0
    let tries = 0
    for (let i = 0; i < 60 * 60 * 8 && tries < 12; i++) {
      so.step(1 / 60, emptyActions(), BASIS_EAST)
      so.events.length = 0
      const k = kicks[1]
      if (k.length < prev) prev = 0
      while (prev < k.length) {
        tries++
        if (k[prev]) goals++
        prev++
      }
    }
    check('shoot-out attacker beats a keeper standing still', tries >= 10 && goals >= tries / 2, failures, `${goals}/${tries}`)
  }

  // The keeper stays square to the ball while stepping across the goal (not turning round to run).
  {
    const square = new Match()
    square.debugForcePlay()
    const keeper = square.playerByRole(0, 'GK')
    const goalX = square.team0AttacksPositive ? -PITCH.halfL : PITCH.halfL
    const into = square.team0AttacksPositive ? 1 : -1
    keeper.x = goalX + into * 3
    keeper.z = -3
    keeper.facing = Math.atan2(0, into)
    square.ball.x = goalX + into * 9
    square.ball.z = 9
    square.ball.vx = 0
    square.ball.vz = 0
    let worst = 0
    for (let i = 0; i < 120; i++) {
      square.step(1 / 60, emptyActions(), BASIS_EAST)
      square.ball.x = goalX + into * 9
      square.ball.z = 9
      const toBall = Math.atan2(square.ball.z - keeper.z, square.ball.x - keeper.x)
      let d = Math.abs(toBall - keeper.facing) % (Math.PI * 2)
      if (d > Math.PI) d = Math.PI * 2 - d
      if (i > 30) worst = Math.max(worst, d)
    }
    check('keeper faces the ball while moving across', worst < 0.4, failures, `off by ${worst.toFixed(2)} rad`)
  }

  // A team-mate standing just beside the line of a shot on goal lets it through: no unseen touch
  // that would make them the scorer (the announcer called the wrong name).
  for (const off of [0.3, 0.6]) {
    const screen = new Match()
    screen.debugForcePlay()
    const shooter = screen.playerByRole(0, 'ST')
    const mate = screen.players.find((p) => p.team === 0 && p.role !== 'GK' && p !== shooter) as Player
    shooter.x = 40
    shooter.z = 0
    shooter.facing = 0
    mate.x = 44
    mate.z = 0
    mate.facing = -Math.PI / 2
    const s = stickPoint(mate)
    mate.x += 44 - s.x
    mate.z += off - s.z
    mate.retrap = 0
    screen.ball.x = 40.7
    screen.ball.z = 0
    screen.ball.y = 0.2
    screen.strike(shooter, 1, 0, 1, true)
    step(screen, 90)
    check(`shot past a team-mate ${off} m away counts for the shooter`, screen.score[0] === 1 && screen.scorer === shooter.name, failures, `scorer ${screen.scorer}`)
  }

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

  // FIH 13.2f: "5 m travelled or touched by a defender". A short pass to a team-mate does not lift
  // the restriction; a defender's touch does.
  const restricted = (m: Match) => m.hudStatus().startsWith('De bal moet eerst')
  const shortPass = (defender: boolean) => {
    const mh = new Match()
    mh.debugForcePlay()
    for (const q of mh.players) if (q.team === 1 && q.role !== 'GK') q.z = -25
    mh.applyRestart(freeHit(0, zone23 + 1.5, 0, true))
    const taker = mh.players[mh.controlled]
    const other = defender ? mh.players.find((q) => q.team === 1 && q.role !== 'GK')! : mh.players.find((q) => q.team === 0 && q !== taker && q.role !== 'GK')!
    other.x = mh.ball.x + 2.5
    other.z = mh.ball.z
    other.facing = Math.PI
    taker.facing = 0
    mh.strike(taker, 1, 0, 0.15, false)
    mh.step(1 / 60, emptyActions(), BASIS_EAST)
    const before = restricted(mh)
    let received = false
    for (let i = 0; i < 90 && !received; i++) {
      other.x = mh.ball.x + 0.6
      step(mh, 1)
      received = mh.ball.carrier === other.index
    }
    return { before, received, after: restricted(mh) }
  }
  const fiveMate = shortPass(false)
  const fiveOpp = shortPass(true)
  check('free hit: restricted while the ball has not travelled 5 m', fiveMate.before, failures)
  check('free hit: a team-mate receiving a short pass does not lift the restriction', fiveMate.received && fiveMate.after, failures, `received=${fiveMate.received}`)
  check('free hit: a defender touching it lifts the restriction', fiveOpp.received && !fiveOpp.after, failures, `received=${fiveOpp.received}`)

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

  // Full time: hammering pass doesn't throw the end screen away; a press after a quiet moment starts again.
  const ft = new Match()
  const hammer = { ...emptyActions(), pass: true, passHeld: true }
  ft.debugForcePlay()
  ft.score[0] = 2
  ft.quarter = PITCH.periods
  ft.clock = 0.01
  step(ft, 2)
  check('full time: the match is over', ft.phase === 'full', failures, ft.phase)
  for (let i = 0; i < 20; i++) {
    step(ft, 1, hammer)
    step(ft, 20)
  }
  check('full time: hammering a button keeps the result', ft.phase === 'full' && ft.score[0] === 2, failures)
  step(ft, Math.ceil(FULL_TIME_QUIET * 60) + 1)
  step(ft, 1, hammer)
  check('full time: a press after a quiet moment plays again', ft.phase === 'set' && ft.score[0] === 0, failures)

  // A penalty corner or stroke given before time is played to its end, and then the match is over.
  for (const [name, restart] of [['corner', penaltyCorner(1, false, 1)], ['stroke', penaltyStroke(1, false)]] as const) {
    const late = new Match()
    late.debugForcePlay()
    late.quarter = PITCH.periods
    late.clock = 0.3
    late.applyRestart(restart)
    let played = false
    let t = 0
    for (; t < 60 * 60 && late.phase !== 'full'; t++) {
      late.step(1 / 60, emptyActions(), BASIS_EAST)
      if ((late.phase as string) === 'play' && late.clock <= 0) {
        if (!played) check(`the status names the extended ${name}`, late.hudStatus().includes(name === 'stroke' ? 'strafbal' : 'strafcorner'), failures, late.hudStatus())
        played = true
      }
    }
    check(`time is extended for a penalty ${name}`, played, failures)
    check(`the match ends after the extended ${name}`, late.phase === 'full', failures, `${(t / 60).toFixed(1)} s, ${late.phase}`)
  }
  const plain = new Match()
  plain.debugForcePlay()
  plain.quarter = PITCH.periods
  plain.clock = 0.3
  plain.applyRestart(freeHit(0, 0, 0, plain.team0AttacksPositive))
  step(plain, 30)
  check('time is not extended for a free hit', plain.phase === 'full', failures)

  // Nobody can run the clock down at a restart: after a while the ball is played for them.
  const dawdle = new Match()
  dawdle.debugForcePlay()
  dawdle.applyRestart(freeHit(0, 0, 0, dawdle.team0AttacksPositive))
  check('restart: the user takes it', dawdle.taker === dawdle.controlled, failures)
  step(dawdle, 60 * (TAKE_SECONDS - 3))
  check('restart: waits, counting down', dawdle.restartKind() === 'free' && /: [34]$/.test(dawdle.hudStatus()), failures, dawdle.hudStatus())
  step(dawdle, 60 * 4)
  check('restart: played for a user who waits too long', dawdle.restartKind() !== 'free' || dawdle.phaseTime < 2, failures)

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
  // U10: 8 on the field, the rest of the squad on the bench (as many as the squad has).
  const u10Bench = CATEGORIES.u10.squad.length - 8
  check('a squad member in goal and the rest on the bench', u10Bench >= 1 && firstBench.length === u10Bench && !firstBench.includes(keeper), failures)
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
  // The match started from the menu plays with the line-up the menu showed (no new player models at
  // the push-back); the one after it draws a new one.
  const who = (m: Match) => m.players.map((p) => `${p.name}#${p.number}`).join() + '|' + m.bench.map((b) => b.name).join() + '|' + m.benchOpp.map((b) => b.name).join()
  let kept = 0
  let redrawn = 0
  for (let k = 0; k < 12; k++) {
    const m = new Match()
    const shown = who(m)
    m.startMatch(true)
    if (who(m) === shown) kept++
    const first = who(m)
    m.startMatch(true)
    if (who(m) !== first) redrawn++
  }
  check('the first match keeps the line-up shown behind the menu', kept === 12, failures, `${kept} of 12`)
  check('the next match draws a new line-up', redrawn > 6, failures, `${redrawn} of 12`)
  // Run until SUB_INTERVAL seconds of actual play have passed (stoppages don't count).
  const playedEnough = () => subs.sinceSub >= SUB_INTERVAL
  for (let i = 0; i < SUB_INTERVAL * 60 * 3 && subs.phase !== 'full' && !playedEnough(); i++) step(subs, 1)
  subs.applyRestart(freeHit(0, 0, 0, subs.team0AttacksPositive))
  const onField = subs.players.filter((p) => p.team === 0).map((p) => p.name)
  // At most two changes at a time: the first two of the bench come on, the others wait their turn.
  const comingOn = firstBench.slice(0, 2)
  const waiting = firstBench.slice(2)
  const wentOff = subs.bench.map((b) => b.name).filter((n) => startNames.includes(n))
  check(
    'subs come on at a stoppage',
    comingOn.every((n) => onField.includes(n)) && waiting.every((n) => !onField.includes(n)) && subs.bench.length === u10Bench && wentOff.length === comingOn.length,
    failures,
  )
  check('keeper stays on', subs.playerByRole(0, 'GK').name === keeper, failures)
  check(
    'sub announced with both names',
    comingOn.every((n) => subs.subNotice.includes(`${n} ⇄ `)) && wentOff.every((n) => subs.subNotice.includes(`⇄ ${n}`)) && subs.events.some((e) => e.kind === 'sub'),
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
      // (A goal or a whistle in the others' play would stop the clock, and the recovery with it.)
      if (run.phase !== 'play') run.debugForcePlay()
      run.stopTime = 0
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
  const assist = (p: Player, dx: number, dz: number, shot: boolean, device: InputActions['device']) => assistAim(aimTest, p, dx, dz, shot, device)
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

  // Aiming with the mouse (computer): the pass goes exactly where it points, without the keyboard's
  // bend towards a team-mate; without the mouse the bend is still there.
  const mouseAim = (aimed: boolean) => {
    const m = new Match()
    m.debugForcePlay()
    const me = m.playerByRole(0, 'CM')
    for (const q of m.players) if (q !== me && q.role !== 'GK') q.z = -25
    me.x = 0
    me.z = 0
    me.facing = 0
    const mateQ = m.playerByRole(0, 'ST')
    mateQ.x = 15
    mateQ.z = -4
    m.giveBall(me)
    m.ball.x = 0.82
    m.ball.z = 0
    m.controlled = me.index
    // Pointing east (BASIS_EAST: forward = +x), the team-mate is ~15° off to the side.
    const aim = aimed ? { aimActive: true, aimX: 0, aimY: 1, device: 'keyboard' as const } : { device: 'keyboard' as const }
    m.step(1 / 60, { ...emptyActions(), ...aim, pass: true, passHeld: true }, BASIS_EAST)
    mateQ.x = 15
    mateQ.z = -4
    m.step(1 / 60, { ...emptyActions(), ...aim, passReleased: true }, BASIS_EAST)
    return (Math.atan2(m.ball.vz, m.ball.vx) * 180) / Math.PI
  }
  // Running while aiming sideways: with the mouse the body keeps facing where it runs (only the stick
  // shows the aim); with the right stick the player turns towards the aim, as before.
  const facingWhileAiming = (device: 'keyboard' | 'gamepad') => {
    const m = new Match()
    m.debugForcePlay()
    const me = m.playerByRole(0, 'CM')
    for (const q of m.players) if (q !== me && q.role !== 'GK') q.z = -25
    me.x = -10
    me.z = 0
    me.facing = 0
    m.giveBall(me)
    m.controlled = me.index
    // Run "forward" (east), aim to the side (BASIS_EAST: right = -z).
    const act = { ...emptyActions(), device, moveY: 1, aimActive: true, aimX: 1, aimY: 0 }
    m.step(1 / 60, { ...act, pass: true, passHeld: true }, BASIS_EAST)
    for (let i = 0; i < 40; i++) m.step(1 / 60, { ...act, passHeld: true }, BASIS_EAST)
    return (me.facing * 180) / Math.PI
  }
  const mouseFacing = facingWhileAiming('keyboard')
  const stickFacing = facingWhileAiming('gamepad')
  check('mouse aim: the body keeps facing where it runs (no gliding)', Math.abs(mouseFacing) < 5, failures, `${mouseFacing.toFixed(0)}°`)
  check('right stick: the player still turns towards the aim', Math.abs(stickFacing) > 60, failures, `${stickFacing.toFixed(0)}°`)

  const withMouse = mouseAim(true)
  const withKeys = mouseAim(false)
  check('mouse: the pass goes where the mouse points', Math.abs(withMouse) < 1.5, failures, `${withMouse.toFixed(1)}°`)
  check('keyboard (no mouse): the pass still bends towards the team-mate', withKeys < -5, failures, `${withKeys.toFixed(1)}°`)

  // The computer players (team-mates: full vision, movement and cover).
  const aiSetup = () => {
    const m = new Match()
    m.debugForcePlay()
    m.spectate = true
    for (const q of m.players) if (q.role !== 'GK') { q.x = (q.team === 0 ? -1 : 1) * 38; q.z = q.team === 0 ? -24 : 24 }
    const view = () => m.snapshot()
    const give = (q: Player) => m.giveBall(q)
    const put = (q: Player, x: number, z: number) => { q.x = x; q.z = z; q.vx = 0; q.vz = 0; return q }
    return { m, view, give, put }
  }
  // A pass goes to the open team-mate, not through an opponent to the one further up.
  const ai1 = aiSetup()
  const a1Carrier = ai1.put(ai1.m.playerByRole(0, 'CM'), 0, 0)
  ai1.put(ai1.m.playerByRole(0, 'ST'), 13, 0)
  ai1.put(ai1.m.playerByRole(0, 'RM'), 9, 8)
  ai1.put(ai1.m.playerByRole(1, 'CM'), 6.5, 0.3)
  ai1.give(a1Carrier)
  const a1 = chooseStrike(a1Carrier, ai1.view(), true)
  check('computer: passes round an opponent in the lane', !!a1 && !a1.shot && a1.dirZ > 0.4, failures, a1 ? a1.dirZ.toFixed(2) : 'none')
  // A shot goes to the side of the goal the keeper is not on.
  for (const keeperZ of [1.2, -1.2]) {
    const ai2 = aiSetup()
    const a2Carrier = ai2.put(ai2.m.playerByRole(0, 'ST'), PITCH.halfL - 8, 0)
    ai2.put(ai2.m.playerByRole(1, 'GK'), PITCH.halfL - 0.5, keeperZ)
    ai2.give(a2Carrier)
    const a2 = chooseStrike(a2Carrier, ai2.view())
    check('computer: shoots away from the keeper', !!a2 && a2.shot && Math.sign(a2.dirZ) === -Math.sign(keeperZ), failures, a2 ? a2.dirZ.toFixed(2) : 'none')
  }
  // A pass is met by a team-mate near its path; the passer doesn't run after it.
  const ai3 = aiSetup()
  const a3Passer = ai3.put(ai3.m.playerByRole(0, 'CM'), 0, 0)
  const a3Mate = ai3.put(ai3.m.playerByRole(0, 'RM'), 9, 2.5)
  a3Passer.facing = 0
  ai3.give(a3Passer)
  ai3.m.strike(a3Passer, 1, 0, 0.3, false)
  const a3 = pressersOf(ai3.view())
  check('computer: the receiver goes to meet the pass', a3.has(a3Mate.index) && !a3.has(a3Passer.index), failures)
  const a3Run = desireFor(a3Mate, ai3.view(), a3)
  check('computer: ...to where the ball will be, not where it is', a3Run.x > ai3.m.ball.x + 2 && Math.abs(a3Run.z) < 1.2, failures, a3Run.x.toFixed(1) + ',' + a3Run.z.toFixed(1))
  // Defending: one goes for the ball, a second covers a few metres behind on the way to goal.
  const ai4 = aiSetup()
  const a4Carrier = ai4.put(ai4.m.playerByRole(1, 'CM'), -10, 4)
  ai4.put(ai4.m.playerByRole(0, 'CM'), -12, 4)
  const a4Back = ai4.put(ai4.m.playerByRole(0, 'LCB'), -22, 0)
  ai4.give(a4Carrier)
  const a4Press = pressersOf(ai4.view())
  const a4Cover = desireFor(a4Back, ai4.view(), a4Press)
  const a4Goal = { x: -PITCH.halfL, z: 0 }
  const a4Line = Math.hypot(a4Goal.x - a4Carrier.x, a4Goal.z - a4Carrier.z)
  const a4Want = { x: ai4.m.ball.x + ((a4Goal.x - ai4.m.ball.x) / a4Line) * 5, z: ai4.m.ball.z + ((a4Goal.z - ai4.m.ball.z) / a4Line) * 5 }
  check('computer: a second defender covers behind the first', a4Press.has(ai4.m.playerByRole(0, 'CM').index) && Math.hypot(a4Cover.x - a4Want.x, a4Cover.z - a4Want.z) < 1.5, failures, a4Cover.x.toFixed(1) + ',' + a4Cover.z.toFixed(1))
  check('levels: each one reads the game better than the one below', DIFFICULTIES.easy.vision < DIFFICULTIES.normal.vision && DIFFICULTIES.normal.vision < DIFFICULTIES.hard.vision && DIFFICULTIES.easy.cover < DIFFICULTIES.normal.cover && DIFFICULTIES.normal.cover < DIFFICULTIES.hard.cover && DIFFICULTIES.easy.movement < DIFFICULTIES.hard.movement, failures)

  // Every player is their own person: one clear strength, nobody weak, the same every time.
  const squadA = new Match().players.filter((q) => q.role !== 'GK')
  const everyone = squadA.map((q) => ({ q, s: skillsOf(q), l: levelOf(q, DIFFICULTIES.hard) }))
  check('players: everyone has a speciality and no weak skill', everyone.every(({ s }) => Math.max(...Object.values(s)) > 1.07 && Math.min(...Object.values(s)) > 0.95), failures)
  check('players: they differ from each other', new Set(everyone.map(({ s }) => Object.values(s).map((v) => v.toFixed(3)).join())).size === everyone.length, failures)
  const again = new Match().players.find((q) => q.name === squadA[0].name && q.number === squadA[0].number)
  check('players: the same person has the same skills in every match', !!again && again.role !== 'GK' ? JSON.stringify(skillsOf({ ...again, role: squadA[0].role })) === JSON.stringify(skillsOf(squadA[0])) : true, failures)
  const opps = everyone.filter(({ q }) => q.team === 1)
  check('players: skills change how each opponent plays', new Set(opps.map(({ l }) => l.speed.toFixed(3))).size > 3 && new Set(opps.map(({ l }) => l.tackleChance.toFixed(3))).size > 3, failures)
  check('players: a speciality shows on the card', squadA.every((q) => specialityOf(q).length > 3), failures)

  // Graphics card: which one draws, and advice only when it is the weak one.
  const intel = 'ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E92) Direct3D11 vs_5_0 ps_5_0, D3D11)'
  const nvidia = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002503) Direct3D11 vs_5_0 ps_5_0, D3D11)'
  check('gpu: tells the built-in chip from a real card', gpuKind(intel) === 'integrated' && gpuKind(nvidia) === 'dedicated' && gpuKind('ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11)') === 'integrated' && gpuKind('ANGLE (AMD, AMD Radeon RX 6600 Direct3D11)') === 'dedicated' && gpuKind('ANGLE (Intel, Intel(R) Arc(TM) A750 Graphics Direct3D11)') === 'dedicated' && gpuKind('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))') === 'software' && gpuKind('Apple M2') === 'mobile', failures)
  check('gpu: no advice on a real card', gpuAdvice(nvidia, 'windows', 'Chrome', 'nvidia') === null, failures)
  const adv = gpuAdvice(intel, 'windows', 'Edge', 'nvidia')
  check('gpu: built-in chip on Windows with an NVIDIA card: says so, with the Windows steps', !!adv && adv.line.includes('NVIDIA') && adv.line.includes('Intel UHD Graphics 630') && adv.steps.some((x) => x.includes('Grafische instellingen') && x.includes('Edge')), failures, adv?.line)
  check('gpu: other systems get their own steps', !!gpuAdvice(intel, 'mac', 'Chrome', null)?.steps[0].includes('Batterij') && !!gpuAdvice(intel, 'linux', 'Firefox', null)?.steps[0].includes('prime-run'), failures)
  {
    const intel = 'ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0 ps_5_0)'
    const first = (name: string, touch: boolean, w: number, h: number) => firstQualityLevel(gpuKind(name), name, touch, w * h)
    check('gpu: phone and tablet chips are known', ['qualcomm adreno-7xx', 'arm valhall', 'Apple GPU', 'Mali-G78', 'PowerVR Rogue GE8320'].every((n) => gpuKind(n) === 'mobile'), failures)
    check('gpu: a built-in chip starts lower in a bigger window', first(intel, false, 1280, 720) === 2 && first(intel, false, 1920, 1080) === 3 && first(intel, false, 3440, 1440) === 4, failures)
    check('gpu: a real card and a Mac with its own chip start at full detail', first('ANGLE (NVIDIA, NVIDIA Quadro T2000 Direct3D11)', false, 3440, 1440) === 0 && first('Apple M2', false, 1800, 1125) === 0, failures)
    check('gpu: an iPad or iPhone starts without shadows, other phones and tablets simpler still', first('Apple GPU', true, 1024, 1366) === 2 && first('qualcomm adreno-7xx', true, 412, 915) === 3 && first('', true, 800, 1280) === 3, failures)
    check('gpu: drawing without a card starts at the flat lighting', first('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))', false, 1280, 720) === 6, failures)
  }
  {
    // The bone buffer (render/bonebuffer.ts): each skeleton keeps its stretch, and the longest unused one is given away.
    const slots = new BoneSlots(2)
    const [a, b, c] = [{}, {}, {}]
    const first = [slots.take(a, 1), slots.take(b, 1), slots.take(a, 2)]
    const taken = slots.take(c, 3)
    check('bone buffer: a stretch per skeleton, the longest unused one given away', first.join() === '0,1,0' && taken === 1 && slots.take(a, 3) === 0 && slots.take(b, 4) !== undefined && slots.take(b, 4) === slots.take(b, 5), failures)
  }
  {
    // The start check (render/calibrate.ts): which level it measures next and which it picks.
    const bounds = (best = -1, allowed = (_l: number) => true) => ({ best, worst: 7, allowed, stepUpCost: (l: number) => (l < 0 ? 1.8 : STEP_UP_COST[l] ?? 1.3) })
    const run = (start: number, cost: Record<number, number>, b = bounds()) => {
      const results = new Map<number, number>()
      let level: number | null = start
      while (level !== null) {
        results.set(level, cost[level])
        level = nextLevel(results, level, b)
      }
      return { level: chosenLevel(results, b), tried: [...results.keys()].join(',') }
    }
    const fast = run(0, { [-1]: 7, 0: 4 })
    check('start check: a strong card climbs to ultra', fast.level === -1 && fast.tried === '0,-1', failures, JSON.stringify(fast))
    const slow = run(3, { 3: 15, 4: 10 })
    check('start check: too slow steps down until a level fits', slow.level === 4 && slow.tried === '3,4', failures, JSON.stringify(slow))
    const up = run(3, { 3: 6, 2: 8, 1: 15 })
    check('start check: room to spare tries better levels and keeps the last that fits', up.level === 2 && up.tried === '3,2,1', failures, JSON.stringify(up))
    const tight = run(2, { 2: 13 })
    check('start check: no better level when its extra work clearly would not fit', tight.level === 2 && tight.tried === '2', failures, JSON.stringify(tight))
    const failedLately = run(2, { 2: 5 }, bounds(-1, (l) => l !== 1))
    check('start check: a level too slow in a match lately is not tried', failedLately.level === 2, failures, JSON.stringify(failedLately))
    const flat = run(0, { 0: 22.3, 1: 23, 2: 22, 3: 23.3, 4: 22.3, 5: 22 })
    check('start check: lower levels that are no faster do not lead to the bottom', flat.level === 0 && flat.tried === '0,3', failures, JSON.stringify(flat))
    const chip = run(0, { 0: 37, 1: 32, 2: 28, 3: 21.5, 4: 15.3, 5: 11.3 })
    check('start check: a built-in chip still steps down', chip.level === 5 && chip.tried === '0,5', failures, JSON.stringify(chip))
    const nearly = run(0, { 0: 24, 1: 20, 2: 13, 3: 9, 4: 7 })
    check('start check: levels passed over on the way down are still tried when there is room', nearly.level === 2, failures, JSON.stringify(nearly))
    const before = new Map([[0, 25]])
    check('start check: a lower level slower than a better one is measured again', unlikely(before, 1, 80, bounds()) && unlikely(before, 4, 23, bounds()) && !unlikely(before, 1, 22, bounds()) && !unlikely(before, 4, 14, bounds()) && !unlikely(new Map(), 0, 80, bounds()), failures)
    const none = run(6, { 6: 30, 7: 30 })
    check('start check: nothing fits: the lowest level', none.level === 7, failures, JSON.stringify(none))
    check('start check: the lowest level may take two frames', fitMs(7) > 2 * fitMs(6) - 0.01 && fitMs(0) > 13 && fitMs(0) < 15, failures)
  }
  check('gpu: finds the operating system', detectOs('Win32', '') === 'windows' && detectOs('MacIntel', '') === 'mac' && detectOs('Linux x86_64', '') === 'linux' && detectOs('', 'Mozilla/5.0 (X11; CrOS x86_64)') === 'chromeos', failures)

  // Penalty corner: set-up, nobody moves before the injection, and the ball must leave the circle.
  const pc = new Match()
  pc.debugForcePlay()
  const pcGoalPos = pc.team0AttacksPositive
  const goalLineX = pcGoalPos ? PITCH.halfL : -PITCH.halfL
  pc.applyRestart(penaltyCorner(0, pcGoalPos, 1))
  const behind = pc.players.filter((q) => q.team === 1 && q.role !== 'GK' && Math.abs(q.x) > PITCH.halfL)
  const attackersOut = pc.players.filter((q) => q.team === 0 && q.role !== 'GK' && !inCircle(q.x, q.z, pcGoalPos))
  check('corner (U10): 3 defenders behind the back-line', behind.length === 3, failures)
  // KBHB youth outdoor: "3 verdedigers + keeper in de goal".
  check('corner (U10): those 3 stand on the goal line, between the posts, apart', behind.every((q) => Math.abs(q.z) < PITCH.post && Math.abs(q.x) - PITCH.halfL < 0.2 && behind.every((o) => o === q || Math.abs(o.z - q.z) > 0.6)), failures)
  // Senioren outdoor (FIH: anywhere behind the back line), as teams line up: a runner just outside
  // the post on the injector's side (z > 0 here).
  setCategory('senior')
  const pcSen = new Match()
  pcSen.debugForcePlay()
  pcSen.applyRestart(penaltyCorner(0, pcSen.team0AttacksPositive, 1))
  const senBehind = pcSen.players.filter((q) => q.team === 1 && q.role !== 'GK' && !pcSen.isParked(q.index) && Math.abs(q.x) > PITCH.halfL)
  check('corner (senioren, outdoor): 4 behind the back line, the first runner outside the near post', senBehind.length === 4 && senBehind.some((q) => q.z > PITCH.post && q.z < PITCH.post + 2), failures, senBehind.map((q) => q.z.toFixed(1)).join(' '))
  setCategory('u10')
  check('corner (U10): and only they wear a face mask', pc.players.every((q) => pc.isMasked(q.index) === behind.includes(q)), failures)
  const farCircle = pc.players.filter((q) => q.team === 1 && q.role !== 'GK' && inCircle(q.x, q.z, !pcGoalPos))
  check('corner (U10): the other defenders wait in the other circle', farCircle.length === 4, failures)
  // U12 (KBHB: "4 verdedigers + keeper in de goal (U11/U12)"), on the field and in the hall.
  setCategory('u12')
  for (const mode of ['outdoor', 'indoor'] as const) {
    setGameMode(mode)
    const u12 = new Match()
    u12.debugForcePlay()
    const u12Goal = u12.team0AttacksPositive
    u12.applyRestart(penaltyCorner(0, u12Goal, 1))
    const u12Behind = u12.players.filter((q) => q.team === 1 && q.role !== 'GK' && !u12.isParked(q.index) && Math.abs(q.x) > PITCH.halfL)
    const u12Ball = { x: u12.ball.x, z: u12.ball.z }
    const u12Injector = u12.players[u12.controlled]
    check(`corner (U12, ${mode}): 4 defenders behind the back-line`, u12Behind.length === 4, failures, String(u12Behind.length))
    check(`corner (U12, ${mode}): all 4 by the goal with a mask, not on top of each other`, u12Behind.every((q) => Math.abs(q.z) < PITCH.post + 5 && u12.isMasked(q.index) && u12Behind.every((o) => o === q || Math.abs(o.z - q.z) > 0.6)), failures)
    // FIH indoor 13.3f: behind the back line on the side of the goal away from the injector (z < 0 here).
    if (mode === 'indoor') check('corner (indoor): the defenders stand beside the goal, away from the injector', u12Behind.every((q) => q.z < -PITCH.post), failures, u12Behind.map((q) => q.z.toFixed(1)).join(' '))
    // Field 5 m; hall 3 m (where U10's third defender already stands 3.9 m from the injector).
    const keep = mode === 'outdoor' ? 5 : PITCH.freeDist
    check(`corner (U12, ${mode}): still nobody within ${keep} m of the injector`, u12.players.every((q) => q === u12Injector || u12.isParked(q.index) || Math.hypot(q.x - u12Ball.x, q.z - u12Ball.z) >= keep - 0.01), failures)
    check(`U12 (${mode}): the U12 squad plays, not the U10-B4`, u12.players.filter((q) => q.team === 0).every((q) => !CATEGORIES.u10.squad.includes(q.name)) && u12.bench.every((b) => CATEGORIES.u12.squad.includes(b.name)), failures)
  }
  setGameMode('outdoor')
  setCategory('u10')
  check('U10: the U10-B4 squad', new Match().players.filter((q) => q.team === 0).every((q) => CATEGORIES.u10.squad.includes(q.name)), failures)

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
  // With the keys alone the injector can aim: a direction turns them on the spot, the ball stays.
  {
    const km = new Match()
    km.debugForcePlay()
    km.applyRestart(penaltyCorner(0, km.team0AttacksPositive, 1))
    const basis = { fwdX: 1, fwdZ: 0, rightX: 0, rightZ: 1 }
    const taker = km.players[km.controlled]
    for (let k = 0; k < 6; k++) km.step(1 / 60, emptyActions(), basis)
    const before = taker.facing
    const ballAt = [km.ball.x, km.ball.z]
    for (let k = 0; k < 30; k++) km.step(1 / 60, { ...emptyActions(), moveX: -Math.sign(km.ball.z || 1), moveY: 0 }, basis)
    check('corner: the direction keys turn the injector', km.isTaking(taker.index) && Math.abs(taker.facing - before) > 0.5, failures, String(taker.facing - before))
    check('corner: the ball stays on its spot meanwhile', km.phase === 'set' && Math.hypot(km.ball.x - ballAt[0], km.ball.z - ballAt[1]) < 0.01, failures)
  }
  // Free hit with the keys: a short press aims, the pass goes that way; holding on is a self-pass.
  {
    const basis = { fwdX: 1, fwdZ: 0, rightX: 0, rightZ: 1 }
    const side = { ...emptyActions(), moveX: 1, moveY: 0 }
    const fh = new Match()
    fh.debugForcePlay()
    fh.applyRestart(freeHit(0, 0, 0, fh.team0AttacksPositive))
    for (let k = 0; k < 6; k++) fh.step(1 / 60, emptyActions(), basis)
    const taker = fh.players[fh.controlled]
    const before = taker.facing
    for (let k = 0; k < 12; k++) fh.step(1 / 60, side, basis)
    check('free hit: a short press on a direction key turns the taker, the ball waits', fh.phase === 'set' && Math.abs(taker.facing - before) > 0.3, failures, String(taker.facing - before))
    for (let k = 0; k < 40; k++) fh.step(1 / 60, emptyActions(), basis)
    // Turn all the way to the side (holding the pass button, so it stays a pass), then let go.
    fh.step(1 / 60, { ...side, pass: true, passHeld: true }, basis)
    for (let k = 0; k < 50; k++) fh.step(1 / 60, { ...side, passHeld: true }, basis)
    fh.step(1 / 60, { ...side, passReleased: true }, basis)
    check('free hit: the pass goes the way the taker was turned', fh.phase === 'play' && fh.ball.vz > 3 && Math.abs(fh.ball.vx) < Math.abs(fh.ball.vz), failures, fh.ball.vx.toFixed(1) + ',' + fh.ball.vz.toFixed(1))
    const sp = new Match()
    sp.debugForcePlay()
    sp.applyRestart(freeHit(0, 0, 0, sp.team0AttacksPositive))
    for (let k = 0; k < 6; k++) sp.step(1 / 60, emptyActions(), basis)
    for (let k = 0; k < 40; k++) sp.step(1 / 60, side, basis)
    check('free hit: holding a direction still runs off with the ball (self-pass)', sp.phase === 'play' && sp.players[sp.controlled].hasBall, failures, sp.phase)
  }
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
  let kgCelebrated = false
  let kgScorerRan = 0
  for (let i = 0; i < 60 * 10 && !kgSet; i++) {
    kg.playerByRole(1, 'GK').z = 20
    step(kg, 1)
    if (kg.celebrating) {
      kgCelebrated = true
      const scorer = kg.players[kg.scorerIndex]
      if (scorer) kgScorerRan = Math.max(kgScorerRan, Math.hypot(scorer.x - (PITCH.halfL - 9), scorer.z))
    }
    kgSet = kg.phase === 'set' && kg.score[0] === 1
  }
  check('after a goal: centre pass with everyone in their own half', kgSet && ownHalf(kg), failures)
  check('after a goal: the scorer is known and celebrates (runs off)', kgCelebrated && kg.scorerIndex === kgSt.index && kgScorerRan > 4, failures)

  // A press cuts the celebration short (alone), but not in the first moment after the goal.
  const cs = new Match()
  cs.debugForcePlay()
  const csSt = cs.playerByRole(0, 'ST')
  csSt.x = PITCH.halfL - 9
  csSt.z = 0
  csSt.facing = 0
  cs.ball.x = csSt.x + 0.85
  cs.ball.z = 0
  cs.strike(csSt, 1, 0, 1, true)
  for (let i = 0; i < 60 * 4 && cs.phase !== 'goal'; i++) {
    cs.playerByRole(1, 'GK').z = 20
    step(cs, 1)
  }
  const pass = { ...emptyActions(), pass: true }
  step(cs, 1, pass)
  const csEarly = cs.celebrating
  step(cs, 60)
  step(cs, 1, pass)
  check('celebration: an early press does not skip it, a later one does', cs.phase === 'goal' && csEarly && !cs.celebrating && cs.celebrationTime < CELEBRATE_SECONDS + 0.1, failures)

  // Walk-out: the teams start in front of the stand, line up, then the centre pass as always.
  // (Stepped directly: `step` moves the opponents' keeper aside.)
  const walk = (m: Match, n: number, actions: InputActions = emptyActions()) => {
    for (let i = 0; i < n; i++) m.step(1 / 60, actions, BASIS_EAST)
  }
  const wo = new Match()
  wo.startMatch(true)
  const { startZ, lineZ } = introLine()
  check('walk-out: the teams start at the side-line', wo.introAt === 0 && wo.players.every((q) => wo.isParked(q.index) || Math.abs(q.z - startZ) < 0.01), failures)
  const woClock = wo.clock
  walk(wo, Math.round(60 * (INTRO.walkTo + 1)))
  check('walk-out: lined up, the clock stands still', wo.intro && wo.clock === woClock && wo.players.every((q) => wo.isParked(q.index) || Math.abs(q.z - lineZ) < 0.3), failures)
  const woSnap = new Match()
  woSnap.applySnapshot(wo.makeSnapshot([]))
  check('walk-out: the guest sees it too', woSnap.intro && Math.abs(woSnap.introAt - wo.introAt) < 0.02, failures)
  walk(wo, Math.round(60 * (INTRO.total - INTRO.walkTo)))
  check('walk-out: then the centre pass with everyone in their own half', !wo.intro && wo.phase === 'set' && ownHalf(wo), failures)
  const ws = new Match()
  ws.startMatch(true)
  walk(ws, 30)
  walk(ws, 1, pass)
  check('walk-out: a press skips it', !ws.intro && ws.phase === 'set' && ownHalf(ws), failures)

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

  // Senioren (FIH): 11 against 11, four quarters, and a penalty corner with the rest past halfway.
  setCategory('senior')
  const sen = new Match()
  const senOn = (t: 0 | 1) => sen.players.filter((q) => q.team === t && !sen.isParked(q.index)).length
  check('senior: 11 against 11', senOn(0) === 11 && senOn(1) === 11, failures)
  check('senior: five on the bench', sen.bench.length === 5 && sen.benchOpp.length === 5, failures)
  check('senior: 4 quarters of 2 minutes', PITCH.periods === 4 && PITCH.periodSeconds === 120, failures)
  check('senior: the keeper may come further than 5 m out', keeperReach() > PITCH.circleR + 5, failures)
  sen.debugForcePlay()
  sen.clock = 0.02
  step(sen, 3)
  check('senior: first break is the next quarter', sen.phase === 'break' && sen.message === 'Kwart 2', failures)

  const senPc = new Match()
  senPc.applyRestart(penaltyCorner(0, true, 1))
  const senGoal = PITCH.halfL
  const senLine = senPc.players.filter((q) => q.team === 1 && q.role !== 'GK' && Math.abs(q.x - senGoal) < 1)
  const senRest = senPc.players.filter((q) => q.team === 1 && q.role !== 'GK' && Math.abs(q.x - senGoal) >= 1)
  check('senior corner: 4 defenders on the goal line', senLine.length === 4, failures, String(senLine.length))
  check(
    'senior corner: the other defenders wait beyond the centre line',
    senRest.length > 0 && senRest.every((q) => q.x < -1 && !inCircle(q.x, q.z, false)),
    failures,
  )

  // The computer's penalty corners: the striker steps into the circle and shoots (the drag flick)
  // instead of passing, and keepers dive at shots they can't reach (drawn only).
  // A save or a miss the keeper is drawn diving for: low, and more than 0.45 m to the side (rig.ts).
  const drawnDive = (cm: Match, e: (typeof cm.events)[number]) => {
    if ((e.kind !== 'dive' && e.kind !== 'save') || e.x === undefined || e.z === undefined) return false
    const gk = cm.players[e.player]
    return gk.role === 'GK' && (e.lift ?? 0) <= 0.75 && Math.hypot(e.x - gk.x, e.z - gk.z) > 0.45
  }
  let flicks = 0
  let dives = 0
  let goals = 0
  const corners = 20
  for (let k = 0; k < corners; k++) {
    const cm = new Match()
    cm.debugForcePlay()
    cm.applyRestart(penaltyCorner(1, !cm.team0AttacksPositive, k % 2 ? 1 : -1))
    let injectedAt = -1
    let flicked = false
    for (let i = 0; i < 60 * 10 && !flicked; i++) {
      cm.events.length = 0
      cm.step(1 / 60, emptyActions(), BASIS_EAST)
      if (injectedAt < 0 && cm.phase === 'play') injectedAt = cm.time
      for (const e of cm.events) {
        if (e.kind === 'shot' && cm.players[e.player].team === 1 && injectedAt >= 0 && cm.time - injectedAt < 6) flicked = true
        if (drawnDive(cm, e)) dives++
      }
    }
    for (let i = 0; i < 90; i++) {
      cm.events.length = 0
      cm.step(1 / 60, emptyActions(), BASIS_EAST)
      for (const e of cm.events) if (drawnDive(cm, e)) dives++
    }
    if (flicked) flicks++
    if (cm.score[1] > 0) goals++
  }
  const stats = `${flicks}/${corners} flicks, ${dives} dives, ${goals} goals`
  check('corner: the computer\'s receiver steps into the circle and shoots (drag flick) at most corners', flicks >= corners * 0.4, failures, stats)
  check('corner: keepers dive at low wide shots, also ones they can\'t reach', dives >= 3, failures, stats)

  const hi = new Match()
  hi.debugForcePlay()
  const hiP = hi.playerByRole(0, 'CM')
  hiP.x = -10
  hiP.z = 0
  hiP.facing = 0
  for (const q of hi.players) if (q !== hiP) q.z = 26
  const hiMate = hi.playerByRole(0, 'ST')
  hiMate.x = -2
  hiMate.z = 0
  hi.strike(hiP, 1, 0, 0.3, false, 0.8)
  let hiMateFoul = false
  for (let i = 0; i < 90 && !hiMateFoul; i++) {
    hiMate.x = -2
    hiMate.z = 0
    step(hi, 1)
    hiMateFoul = hi.stopped && hi.hudStatus() === 'GEVAARLIJK SPEL'
  }
  check('senior: high ball near a team-mate is allowed', !hiMateFoul, failures)

  const hi2 = new Match()
  hi2.debugForcePlay()
  const hi2P = hi2.playerByRole(0, 'CM')
  hi2P.x = -10
  hi2P.z = 0
  hi2P.facing = 0
  for (const q of hi2.players) if (q !== hi2P) q.z = 26
  const hiOpp = hi2.playerByRole(1, 'CM')
  hiOpp.x = -2
  hiOpp.z = 0
  hi2.strike(hi2P, 1, 0, 0.3, false, 0.8)
  let hiOppFoul = false
  for (let i = 0; i < 90 && !hiOppFoul; i++) {
    hiOpp.x = -2
    hiOpp.z = 0
    step(hi2, 1)
    hiOppFoul = hi2.stopped && hi2.hudStatus() === 'GEVAARLIJK SPEL'
  }
  check('senior: high ball near an opponent is dangerous', hiOppFoul, failures)

  setGameMode('indoor')
  const seni = new Match()
  const seniOn = (t: 0 | 1) => seni.players.filter((q) => q.team === t && !seni.isParked(q.index)).length
  check('senior indoor: 6 against 6', seniOn(0) === 6 && seniOn(1) === 6, failures)
  check('senior indoor: no hitting, but a penalty stroke', !rules().hitting && rules().penaltyStroke, failures)

  setCategory('u10')
  setGameMode('outdoor')

  // Two halves outdoors (U10).
  const halves = new Match()
  halves.debugForcePlay()
  halves.clock = 0.02
  step(halves, 3)
  check('outdoor: half-time after the first period', halves.phase === 'break' && halves.message === 'Rust', failures)

  // Indoor U10: 6 against 6, the rest on the bench, free hits at 3 m.
  setGameMode('indoor')
  const ind = new Match()
  const indOn = (t: 0 | 1) => ind.players.filter((q) => q.team === t && !ind.isParked(q.index)).length
  check('indoor: 6 against 6', indOn(0) === 6 && indOn(1) === 6, failures)
  const indBench = CATEGORIES.u10.squad.length - 6
  check(`indoor: ${indBench} on the bench`, ind.bench.length === indBench && ind.benchOpp.length === indBench, failures)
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
  const shotSpeed = (lift: number, shot = true, inCircleAt = true) => {
    const m = new Match()
    m.debugForcePlay()
    const p = m.playerByRole(0, 'CM')
    // In the attacking circle (a shot at goal), or out at the centre.
    const into = m.team0AttacksPositive ? 1 : -1
    p.x = inCircleAt ? into * (PITCH.halfL - 6) : 0
    p.z = 0
    m.strike(p, into, 0, 1, shot, lift)
    return { speed: Math.hypot(m.ball.vx, m.ball.vz), vy: m.ball.vy, whistle: m.stopTitle }
  }
  const indoorShot = shotSpeed(0)
  check('indoor: a full shot is a hard push at most', indoorShot.speed <= PASS_MAX_SPEED + 0.01 && indoorShot.vy < 0.2, failures, indoorShot.speed.toFixed(1))
  check('indoor: a lifted push at goal still rises', shotSpeed(0.75).vy > 4, failures)
  // FIH indoor 9.9: raised only for a shot at goal. A lifted pass, or lifting from outside the circle, is a foul.
  check('indoor: a lifted pass is a free push to the other team', shotSpeed(0.7, false, false).whistle === 'HOGE BAL', failures, shotSpeed(0.7, false, false).whistle)
  check('indoor: a lifted shot from outside the circle is a foul too', shotSpeed(0.75, true, false).whistle === 'HOGE BAL', failures)
  check('indoor: a pass along the floor is fine', shotSpeed(0, false, false).whistle === '', failures)
  setGameMode('outdoor')
  check('outdoor: a full shot is still a hit', shotSpeed(0).speed > PASS_MAX_SPEED + 5, failures)
  setGameMode('indoor')
  setGameMode('outdoor')

  // Opponents tire and are substituted as well.
  const fair = new Match()
  fair.debugForcePlay()
  check('opponents have a bench as big as ours', fair.benchOpp.length === CATEGORIES.u10.squad.length - 8, failures)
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
  const input = (actions: InputActions = emptyActions()) => ({ actions, basis: BASIS_EAST })
  const vs = new Match()
  vs.debugForcePlay()
  const rival = vs.playerByRole(1, 'CM')
  const vsHuman = human(rival.index, 1)
  vs.others = [vsHuman]
  rival.x = 10
  rival.z = 0
  const goRight = { ...emptyActions(), moveX: 1 }
  for (let i = 0; i < 30; i++) {
    vsHuman.controlled = rival.index
    vs.step(1 / 60, emptyActions(), BASIS_EAST, [input(goRight)])
  }
  check('versus: player 2 moves their own player', rival.z < -1 && Math.abs(rival.x - 10) < 1.5, failures)
  // ...and can pass: tap the ground button with the ball.
  vs.ball.carrier = null
  for (const q of vs.players) q.hasBall = false
  vs.ball.x = rival.x + Math.cos(rival.facing) * 0.82
  vs.ball.z = rival.z + Math.sin(rival.facing) * 0.82
  vs.giveBall(rival)
  vsHuman.controlled = rival.index
  vs.step(1 / 60, emptyActions(), BASIS_EAST, [input({ ...emptyActions(), pass: true, passHeld: true })])
  vs.step(1 / 60, emptyActions(), BASIS_EAST, [input({ ...emptyActions(), passReleased: true })])
  check('versus: player 2 can pass', vs.ball.carrier !== rival.index && Math.hypot(vs.ball.vx, vs.ball.vz) > 5, failures)

  // Together: two humans on Gantoise never steer the same player.
  const co = new Match()
  co.debugForcePlay()
  const coHuman = human(co.playerByRole(0, 'ST').index, 0)
  co.others = [coHuman]
  let clash = false
  for (let i = 0; i < 60 * 20; i++) {
    co.step(1 / 60, emptyActions(), BASIS_EAST, [input()])
    if (co.controlled === coHuman.controlled) clash = true
  }
  check('co-op: the two humans never share a player', !clash, failures)

  // Snapshot from host to guest: same positions, and the guest steers their own player.
  const host = new Match()
  host.debugForcePlay()
  const hostGuest = human(host.playerByRole(1, 'ST').index, 1)
  host.others = [hostGuest]
  for (let i = 0; i < 90; i++) host.step(1 / 60, emptyActions(), BASIS_EAST, [input()])
  const guest = new Match()
  guest.applySnapshot(JSON.parse(JSON.stringify(host.makeSnapshot([]))), 1)
  const samePos = host.players.every((q, i) => Math.abs(q.x - guest.players[i].x) < 0.02 && Math.abs(q.z - guest.players[i].z) < 0.02 && q.name === guest.players[i].name)
  check('snapshot: guest sees the host match', samePos && guest.score.join() === host.score.join() && Math.abs(guest.ball.x - host.ball.x) < 0.02, failures)
  check('snapshot: guest controls player 2', guest.controlled === hostGuest.controlled, failures)
  check('snapshot: guest sees the host as the other human', guest.others.length === 1 && guest.others[0].controlled === host.controlled && guest.others[0].team === 0, failures)

  // 2 against 2: four humans, two per team, never steer the same player, through restarts too.
  const duo = new Match()
  duo.debugForcePlay()
  const duoMate = human(duo.playerByRole(0, 'ST').index, 0)
  const duoA = human(duo.playerByRole(1, 'CM').index, 1)
  const duoB = human(duo.playerByRole(1, 'ST').index, 1)
  duo.others = [duoMate, duoA, duoB]
  const fourDistinct = () => {
    const ids = [duo.controlled, duoMate.controlled, duoA.controlled, duoB.controlled]
    return new Set(ids).size === 4 && duo.players[duo.controlled].team === 0 && duo.players[duoMate.controlled].team === 0 && duo.players[duoA.controlled].team === 1 && duo.players[duoB.controlled].team === 1
  }
  let duoClash = false
  for (let i = 0; i < 60 * 30; i++) {
    duo.step(1 / 60, emptyActions(), BASIS_EAST, [input(), input(), input()])
    if (!fourDistinct()) duoClash = true
  }
  for (const r of [freeHit(1, -10, 5, duo.team0AttacksPositive), freeHit(0, 10, -5, duo.team0AttacksPositive), centerRestart(1)]) {
    duo.applyRestart(r)
    if (!fourDistinct()) duoClash = true
  }
  check('2 against 2: the four humans never share a player, each on their own team', !duoClash, failures)
  duo.applyRestart(freeHit(1, -10, 5, duo.team0AttacksPositive))
  const duoTaker = duo.players.filter((q) => q.team === 1).sort((a, b) => Math.hypot(a.x - duo.ball.x, a.z - duo.ball.z) - Math.hypot(b.x - duo.ball.x, b.z - duo.ball.z))[0]
  check('2 against 2: one of the restart team’s humans takes the free hit', duoTaker.index === duoA.controlled || duoTaker.index === duoB.controlled, failures)

  // Three and four people: together (all on Gantoise), and 2 against 1. Nobody shares a player,
  // during play and through restarts for either team.
  const lineupCheck = (label: string, teams: (0 | 1)[]) => {
    const m = new Match()
    m.debugForcePlay()
    const hs = teams.map((t, k) => human(m.players.filter((q) => q.team === t && q.role !== 'GK')[k + 1].index, t))
    m.others = hs
    const ok = () => {
      const ids = [m.controlled, ...hs.map((h) => h.controlled)]
      return new Set(ids).size === ids.length && m.players[m.controlled].team === 0 && hs.every((h) => m.players[h.controlled].team === h.team)
    }
    let good = true
    for (let i = 0; i < 60 * 20; i++) {
      m.step(1 / 60, emptyActions(), BASIS_EAST, hs.map(() => input()))
      if (!ok()) good = false
    }
    for (const r of [freeHit(0, 10, -5, m.team0AttacksPositive), freeHit(1, -10, 5, m.team0AttacksPositive), centerRestart(1), centerRestart(0)]) {
      m.applyRestart(r)
      if (!ok()) good = false
    }
    check(`${label}: every human steers their own player`, good, failures)
  }
  lineupCheck('together with 3', [0, 0])
  lineupCheck('together with 4', [0, 0, 0])
  lineupCheck('2 against 1', [1, 0])

  // 2 against 2: after one human wins the ball, their team-mate's tackle in the same step can't take it off them.
  const steal = new Match()
  steal.debugForcePlay()
  const stA = steal.playerByRole(0, 'CM')
  const stB = steal.playerByRole(0, 'ST')
  const stCarrier = steal.playerByRole(1, 'CM')
  for (const q of steal.players) if (q !== stA && q !== stB && q !== stCarrier && q.role !== 'GK') q.z = -25
  stCarrier.x = 0
  stCarrier.z = 0
  stCarrier.facing = Math.PI
  steal.giveBall(stCarrier)
  steal.ball.x = stCarrier.x - 0.82
  steal.ball.z = 0
  stA.x = -1.6
  stA.z = 0
  stA.facing = 0
  stB.x = -1.6
  stB.z = 0.3
  stB.facing = 0
  steal.controlled = stA.index
  const stMate = human(stB.index, 0)
  steal.others = [stMate]
  steal.step(1 / 60, { ...emptyActions(), tackle: true }, BASIS_EAST, [input({ ...emptyActions(), tackle: true })])
  const partnerSteal = steal.events.some((e) => e.kind === 'steal' && e.victim === stA.index)
  check('2 against 2: a tackle wins the ball, and the team-mate does not take it off their partner', steal.ball.carrier === stA.index && !partnerSteal, failures, `carrier=${steal.ball.carrier}`)

  // A guest's tackle (multiplayer): their screen runs ~0.2 s behind the host. A tackle that hit on
  // their screen is sent along (tackleClaim) and the host gives them the ball, even though on the
  // host the stick is beside the ball by now.
  const guestTackle = (place: (me: Player, carrier: Player) => void) => {
    const m = new Match()
    m.debugForcePlay()
    const carrier = m.playerByRole(1, 'CM')
    const me = m.playerByRole(0, 'CM')
    for (const q of m.players) if (q !== carrier && q !== me && q.role !== 'GK') q.z = -25
    carrier.x = 0
    carrier.z = 0
    carrier.facing = 0
    m.giveBall(carrier)
    m.ball.x = carrier.x + 0.82
    m.ball.z = carrier.z
    place(me, carrier)
    const g = human(me.index, 0)
    m.others = [g]
    m.controlled = m.playerByRole(0, 'GK').index
    return { m, me, carrier, g, press: (tackle: boolean, tackleClaim = -1) => m.step(1 / 60, emptyActions(), BASIS_EAST, [{ actions: { ...emptyActions(), tackle }, basis: BASIS_EAST, tackleClaim }]) }
  }
  // Right behind the carrier: on the host the stick can't reach the ball.
  const behindCarrier = (me: Player, c: Player) => {
    me.x = c.x - 1.5
    me.z = 0
    me.facing = 0
  }
  const t1 = guestTackle(behindCarrier)
  check('guest tackle: out of reach on the host itself', t1.m.tackleTarget(t1.me.index) === -1, failures)
  t1.press(true, t1.carrier.index)
  check('guest tackle: a hit on the guest screen takes the ball', t1.m.ball.carrier === t1.me.index, failures, `carrier=${t1.m.ball.carrier}`)
  const t2 = guestTackle((me, c) => {
    me.x = c.x - 5
    me.z = 0
  })
  t2.press(true, t2.carrier.index)
  check('guest tackle: not from far away', t2.m.ball.carrier === t2.carrier.index, failures)
  const t3 = guestTackle(behindCarrier)
  t3.press(true, t3.m.playerByRole(1, 'ST').index)
  check('guest tackle: not when that player no longer has the ball', t3.m.ball.carrier === t3.carrier.index, failures)
  // A tackle pressed a moment early still counts when the stick reaches the ball just after.
  const t4 = guestTackle((me, c) => {
    me.x = c.x + 3.5
    me.z = 0
    me.facing = Math.PI
  })
  t4.press(true)
  check('guest tackle: early press misses at first', t4.m.ball.carrier === t4.carrier.index, failures)
  for (let i = 0; i < 6; i++) t4.press(false)
  const ballAt = { x: t4.m.ball.x, z: t4.m.ball.z }
  t4.me.x = ballAt.x + 0.85
  t4.me.z = ballAt.z
  t4.me.facing = Math.PI
  t4.press(false)
  check('guest tackle: ...and takes the ball once in reach within the window', t4.m.ball.carrier === t4.me.index, failures, `carrier=${t4.m.ball.carrier}`)
  const t5 = guestTackle((me, c) => {
    me.x = c.x + 3.5
    me.z = 0
    me.facing = Math.PI
  })
  t5.press(true)
  // 0.45 s later: past the window (0.35 s), before the computer passes the ball on.
  for (let i = 0; i < 26; i++) t5.press(false)
  t5.me.x = t5.m.ball.x + 0.85
  t5.me.z = t5.m.ball.z
  t5.me.facing = Math.PI
  t5.press(false)
  // (The computer may have passed the ball on by now; what matters is that the old press steals nothing.)
  check('guest tackle: but not long after the press', !t5.m.events.some((e) => e.kind === 'steal' && e.player === t5.me.index), failures)
  // The guest's own screen: in reach in front of the carrier's stick.
  const t6 = guestTackle((me, c) => {
    me.x = c.x + 1.65
    me.z = 0
    me.facing = Math.PI
  })
  check('guest screen: a tackle in reach is reported as a hit', t6.m.tackleTarget(t6.me.index) === t6.carrier.index, failures)

  // 2 against 2 snapshot: each guest gets their own player, and sees the three others.
  const duoSnap = JSON.parse(JSON.stringify(duo.makeSnapshot([])))
  for (const [seat, h] of [[1, duoMate], [2, duoA], [3, duoB]] as const) {
    const g = new Match()
    g.applySnapshot(duoSnap, seat)
    check(`2 against 2 snapshot: seat ${seat} steers their own player`, g.controlled === h.controlled && g.others.length === 3 && !g.others.some((o) => o.controlled === h.controlled), failures)
  }
  // A human who leaves during the match: the computer takes over their player, the rest plays on.
  duoA.controlled = -1
  let afterLeave = true
  for (let i = 0; i < 60 * 5; i++) {
    duo.step(1 / 60, emptyActions(), BASIS_EAST, [input(), null, input()])
    if (duo.isHuman(-1) || duoB.controlled < 0 || duoA.controlled !== -1) afterLeave = false
  }
  const leftSnap = duo.makeSnapshot([])
  check('2 against 2: a player who left is played by the computer', afterLeave && leftSnap.h[2].length === 0 && leftSnap.h[3].length > 0, failures)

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
    still.giveBall(me)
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
  const roomTaker = room.taker
  const inside = room.players.filter((q) => q.index !== roomTaker && q.index !== room.controlled && Math.hypot(q.x - ownHalfX, q.z) < PITCH.freeDist - 0.05)
  check('free hit: the circle around the ball stays empty', inside.length === 0, failures, inside.map((q) => `${q.team}${q.role}`).join(' '))

  myPlayerChecks(failures)
  firstTeamSubChecks(failures)
  positionCoachChecks(failures)
  flankChecks(failures)
  return failures
}

/**
 * Heren 1 / Dames 1 change like for like. With one defender on the bench and the two defenders on
 * longest going off, the second must not get back the one who just went off: nobody comes straight
 * back on, and every name stays once in the squad (field + bench).
 */
function firstTeamSubChecks(failures: string[]): void {
  const was = category().id
  setCategory('senior')
  for (let round = 0; round < 20; round++) {
    const m = new Match()
    const defenders = m.players.filter((p) => p.team === 0 && p.line === 'D' && !m.parked.has(p.index))
    const benchD = m.bench.filter((id) => id.line === 'D')
    if (defenders.length < 2 || !benchD.length) continue
    // One defender left on the bench; the two defenders on the field have played longest.
    m.bench = [benchD[0], ...m.bench.filter((id) => id.line !== 'D')]
    for (const p of m.players) m.stint.set(`${p.team}:${p.name}`, 10)
    const leavers = [defenders[0].name, defenders[1].name]
    m.stint.set(`0:${leavers[0]}`, 500)
    m.stint.set(`0:${leavers[1]}`, 400)
    makeSubs(m)
    const after = m.players.filter((p) => p.team === 0).map((p) => p.name)
    const cameBack = leavers.filter((n) => after.includes(n))
    const all = [...after, ...m.bench.map((id) => id.name)]
    const backOn = m.subNotice.split('   ').map((t) => t.split(' ⇄ ')).some(([inn], k, list) => list.some(([, out], j) => j < k && out === inn))
    check('first team subs: nobody comes straight back on', !backOn && !cameBack.length, failures, m.subNotice)
    check('first team subs: every name once', new Set(all).size === all.length, failures, all.join(','))
    if (failures.length) break
  }
  setCategory(was)
}

/** "Mijn speler": one player in one position all match, never switched or substituted. */
function myPlayerChecks(failures: string[]): void {
  const m = new Match()
  m.myRole = 'ST'
  m.startMatch()
  const me = m.players[m.mySlot]
  const myName = me?.name
  check('my player: in the chosen position', !!me && me.role === 'ST' && m.controlled === me.index && m.locked, failures, me ? `${me.name} ${me.role}` : 'none')
  for (let k = 0; k < 6; k++) makeSubs(m)
  check('my player: never substituted', m.players[m.mySlot].name === myName, failures, m.players[m.mySlot].name)
  m.debugForcePlay()
  switchControl(m)
  check('my player: no switching', m.controlled === m.mySlot, failures)
  // A team-mate wins the ball: the user keeps their own player.
  const mate = m.players.find((p) => p.team === 0 && p.role === 'LB')!
  m.giveBall(mate)
  step(m, 2)
  check('my player: possession does not move control', m.controlled === m.mySlot, failures, `${m.controlled}`)
  // Asking for the ball: the carrier plays it to the user when the lane is open.
  for (const p of m.players) if (p.team === 1 && p.role !== 'GK') p.x = 40
  mate.x = -10
  mate.z = -12
  me.x = 0
  me.z = -6
  me.vx = 0
  me.vz = 0
  m.giveBall(mate)
  m.callAt = m.time
  const choice = chooseStrike(mate, m.snapshot())
  const toMe = choice ? Math.atan2(me.z - mate.z, me.x - mate.x) - Math.atan2(choice.dirZ, choice.dirX) : 9
  check('my player: asking for the ball gets a pass', !!choice && !choice.shot && Math.abs(toMe) < 0.25, failures, choice ? toMe.toFixed(2) : 'none')
  // A free hit near the user's player is theirs.
  m.applyRestart(freeHit(0, me.x + 3, me.z, m.team0AttacksPositive))
  check('my player: takes the free hit near them', m.taker === m.mySlot && m.controlled === m.mySlot, failures, `${m.taker}`)

  // In goal, and the rest of the match plays itself without the user's player being taken over.
  const k = new Match()
  k.myRole = 'GK'
  k.startMatch()
  const keeperName = k.players[k.mySlot].name
  let held = true
  for (let i = 0; i < 2400; i++) {
    k.step(1 / 60, emptyActions(), BASIS_EAST)
    if (k.controlled !== k.mySlot || k.players[k.mySlot].name !== keeperName) held = false
  }
  check('my player: a keeper stays the keeper all along', held && k.players[k.mySlot].role === 'GK', failures)

  // Indoors the centre midfielder sits out: the user's player still gets a place.
  setGameMode('indoor')
  try {
    const h = new Match()
    h.myRole = 'CM'
    h.startMatch()
    check('my player: a position that sits out falls back', h.mySlot >= 0 && !h.parked.has(h.mySlot) && h.players[h.mySlot].role === 'ST', failures)
  } finally {
    setGameMode('outdoor')
  }
  // Without a choice nothing is locked.
  const free = new Match()
  free.startMatch()
  check('my player: off by default', free.mySlot === -1 && !free.locked, failures)
}

/** "Mijn speler" on a fixed position: the positional-play mark per period (position-coach.ts). */
/** The plan of an attack: down either flank or through the middle, and the carrier follows it. */
function flankChecks(failures: string[]): void {
  const seen = new Set<number>()
  for (let i = 0; i < 400; i++) seen.add(pickFlank(i % 2 ? 10 : -10))
  check('flank: left, right and the middle all get picked', seen.has(-1) && seen.has(0) && seen.has(1), failures, [...seen].join(','))

  const m = new Match()
  m.startMatch()
  m.debugForcePlay()
  const p = m.players.find((q) => q.team === 0 && q.role === 'CM')!
  const fwd = attacksPositive(p.team, m.team0AttacksPositive) ? 1 : -1
  // The carrier in the middle of the own half, everybody else well behind.
  const carry = (z: number, plan: number) => {
    p.x = -10 * fwd
    p.z = z
    for (const q of m.players) if (q !== p) { q.x = -40 * fwd; q.z = (q.index % 5) * 3 - 6 }
    m.ball.carrier = p.index
    m.ball.x = p.x
    m.ball.z = p.z
    m.flank = [plan, 0]
    const view = m.snapshot()
    return desireFor(p, view, pressersOf(view))
  }
  const left = carry(0, 1)
  const right = carry(0, -1)
  check('flank: the carrier heads out to the chosen flank', left.z > 1.5 && right.z < -1.5 && (left.x - p.x) * fwd > 3, failures, `${left.z.toFixed(1)} ${right.z.toFixed(1)}`)
  const line = carry(16, 1)
  check('flank: on that flank the carrier goes up the line', Math.abs(line.z - 16) < 1 && (line.x - p.x) * fwd > 5, failures, `${line.x.toFixed(1)} ${line.z.toFixed(1)}`)
}

function positionCoachChecks(failures: string[]): void {
  // The keeper: on the line from the ball to the middle of the goal counts, off it does not.
  const k = new Match()
  k.myRole = 'GK'
  k.startMatch()
  k.debugForcePlay()
  const keeper = k.players[k.mySlot]
  const toOwn = attacksPositive(keeper.team, k.team0AttacksPositive) ? -1 : 1
  const goalX = PITCH.halfL * toOwn
  const keep = (ballZ: number, keeperZ: number, depth: number): number => {
    const coach = new PositionCoach()
    k.ball.carrier = null
    k.ball.x = goalX - toOwn * 10
    k.ball.z = ballZ
    keeper.x = goalX - toOwn * depth
    keeper.z = keeperZ
    for (let i = 0; i < 10; i++) coach.sample(k, 0.5)
    return coach.endPeriod(k)?.criteria.find((c) => c.id === 'gkline')?.score ?? -1
  }
  // Ball 10 m out and 5 m to the side: the line passes 1 m out at 0.5 m to the side.
  check('coach: keeper on the line to the ball', keep(5, 1, 2) === 1, failures, `${keep(5, 1, 2)}`)
  check('coach: keeper off the line', keep(5, -3, 2) === 0, failures, `${keep(5, -3, 2)}`)
  check('coach: keeper standing on the goal line', keep(0, 0, 0) === 0, failures, `${keep(0, 0, 0)}`)

  // The computer plays the left back well; running after the ball scores far lower.
  const play = (chase: boolean): number | null => {
    const m = new Match()
    m.myRole = 'LB'
    m.startMatch()
    if (!chase) m.spectate = true
    const coach = new PositionCoach()
    for (let i = 0; i < 60 * 120 && m.phase !== 'full'; i++) {
      const a = emptyActions()
      if (chase) {
        const me = m.players[m.mySlot]
        const dx = m.ball.x - me.x
        const dz = m.ball.z - me.z
        const n = Math.hypot(dx, dz) || 1
        a.moveX = -dz / n
        a.moveY = dx / n
        a.pass = i % 30 === 0
      }
      m.step(1 / 60, a, BASIS_EAST)
      coach.sample(m, 1 / 60)
    }
    return coach.endPeriod(m)?.mark ?? null
  }
  const good = play(false)
  const bad = play(true)
  check('coach: the computer keeps the position (mark 6 or more)', good !== null && good >= 6, failures, `${good}`)
  check('coach: chasing the ball scores lower', good !== null && bad !== null && bad <= good - 2, failures, `${bad} vs ${good}`)

  // The zone on the turf: up the field with the ball, back without it; none for the whole team.
  const z = new Match()
  z.myRole = 'LM'
  z.startMatch()
  z.debugForcePlay()
  const lm = z.players[z.mySlot]
  const fwd = attacksPositive(lm.team, z.team0AttacksPositive) ? 1 : -1
  // The ball in the same spot, on the halfway line, each time.
  const holder = (team: boolean, x = 0) => {
    const p = z.players.find((q) => (q.team === lm.team) === team && q.role === 'CM')!
    p.x = x
    p.z = 0
    z.giveBall(p)
    z.ball.x = p.x
    z.ball.z = p.z
    return positionZone(z)
  }
  const withBall = holder(true)
  const without = holder(false)
  check('coach: the zone moves up in possession', !!withBall && !!without && (withBall.x - without.x) * fwd > 2, failures, `${withBall?.x.toFixed(1)} vs ${without?.x.toFixed(1)}`)
  const deep = holder(false, -fwd * 25)
  check('coach: the zone drops back with the ball', !!deep && !!without && (without.x - deep.x) * fwd > 5, failures, `${deep?.x.toFixed(1)} vs ${without?.x.toFixed(1)}`)
  check('coach: the zone of the left midfielder is on the left', !!without && without.z * fwd < 0, failures, `${without?.z.toFixed(1)}`)

  // Every field position: the zone steps up when the team wins the ball (ball on the halfway line).
  for (const cat of ['u10', 'senior'] as const) {
    const before = category().id
    setCategory(cat)
    try {
      const t = new Match()
      t.startMatch()
      t.debugForcePlay()
      const up = attacksPositive(0, t.team0AttacksPositive) ? 1 : -1
      const deeper: string[] = []
      for (const p of t.players.filter((q) => q.team === 0 && q.role !== 'GK' && !t.parked.has(q.index))) {
        const at = (own: boolean) => {
          const holder = t.players.find((q) => (q.team === 0) === own && q.role !== 'GK' && !t.parked.has(q.index))!
          holder.x = 0
          holder.z = 0
          t.giveBall(holder)
          t.ball.x = 0
          t.ball.z = 0
          t.mySlot = p.index
          const zone = positionZone(t)!
          t.mySlot = -1
          return zone.x * up
        }
        if (at(true) - at(false) < 1) deeper.push(p.role)
      }
      check(`coach: every zone steps up in possession (${cat})`, deeper.length === 0, failures, deeper.join(' '))
    } finally {
      setCategory(before)
    }
  }

  // Nothing is judged without a fixed position.
  const free = new Match()
  free.startMatch()
  free.debugForcePlay()
  const none = new PositionCoach()
  none.sample(free, 10)
  check('coach: whole team, no report', none.endPeriod(free) === null && none.matchMark(free) === null, failures)
}
