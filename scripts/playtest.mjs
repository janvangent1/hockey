/**
 * Play-test the trainings with a scripted player, the way a child would play them, on every level,
 * on the field and in the hall, for the youth and senior shapes. Prints the scores and how each
 * attempt ended, and flags anything odd (an attempt that ends at once, a session that stops moving,
 * a ball off the field, NaN). Not part of `npm test`: it plays many minutes of game time.
 *
 *   node scripts/playtest.mjs [drill ...]      drills: gates corner passing keeper shootout
 */
import { createServer } from 'vite'

const server = await createServer({ logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } })
const { Match } = await server.ssrLoadModule('/src/sim/match.ts')
const { PITCH, MODE, setGameMode, inCircle } = await server.ssrLoadModule('/src/sim/pitch.ts')
const { setCategory } = await server.ssrLoadModule('/src/sim/category.ts')
const { DIFFICULTIES } = await server.ssrLoadModule('/src/sim/difficulty.ts')
const { emptyActions, BASIS_EAST } = await server.ssrLoadModule('/src/sim/types.ts')

const DT = 1 / 60
const want = process.argv.slice(2)
const drills = want.length ? want : ['gates', 'corner', 'passing', 'keeper', 'shootout']

/** Steer towards a point (the camera basis is east: moveY = +x, moveX = -z). */
function run(a, me, x, z, sprint = false) {
  const dx = x - me.x
  const dz = z - me.z
  const d = Math.hypot(dx, dz)
  if (d < 0.25) return d
  a.moveX = -dz / d
  a.moveY = dx / d
  a.sprint = sprint
  return d
}
function aim(a, me, x, z) {
  const dx = x - me.x
  const dz = z - me.z
  const d = Math.hypot(dx, dz) || 1
  a.aimActive = true
  a.aimX = -dz / d
  a.aimY = dx / d
  return d
}

/** A charged strike: press on the first frame, hold for `frames`, then release. */
class Charger {
  frames = -1
  lift = false
  start(frames, lift = false) {
    if (this.frames >= 0) return
    this.frames = frames
    this.held = 0
    this.lift = lift
  }
  apply(a) {
    if (this.frames < 0) return false
    const first = this.held === 0
    this.held++
    const done = this.held > this.frames
    if (this.lift) {
      a.shoot = first
      a.shootHeld = !done
      a.shootReleased = done
    } else {
      a.pass = first
      a.passHeld = !done
      a.passReleased = done
    }
    if (done) this.frames = -1
    return true
  }
}

const keeperOf = (m, team) => m.players.find((p) => p.team === team && p.role === 'GK')
/** A corner of the goal, away from the keeper. */
function goalCorner(m, goalX, keeper) {
  const side = keeper && Math.abs(keeper.z) > 0.2 ? -Math.sign(keeper.z) : Math.random() < 0.5 ? -1 : 1
  return { x: goalX, z: side * PITCH.post * 0.7 }
}

const bots = {
  /** Dribble through each gate's middle, then into the circle and shoot past the keeper. */
  gates(m, a, s) {
    const me = m.players[m.controlled]
    if (!me.hasBall) return
    if (s.charge.apply(a)) return
    const open = m.cones.find((c) => c.state === 'open')
    if (open && me.x < open.x + 0.5) {
      run(a, me, open.x + 1.5, open.z, true)
      return
    }
    const goalX = PITCH.halfL
    if (!inCircle(me.x + 1, me.z, true) || Math.abs(goalX - me.x) > PITCH.circleR * 0.7) {
      run(a, me, goalX - 4, 0, true)
      return
    }
    const c = goalCorner(m, goalX, keeperOf(m, 1))
    aim(a, me, c.x, c.z)
    s.charge.start(40)
    s.charge.apply(a)
  },
  /** Wait on the mark, take the ball outside the circle, step in and shoot (ground or lifted). */
  corner(m, a, s) {
    const me = m.players[m.controlled]
    if (s.charge.apply(a)) return
    if (!me.hasBall) return
    const goalX = PITCH.halfL
    if (!inCircle(me.x + 1.2, me.z, true)) {
      run(a, me, goalX, 0)
      return
    }
    const c = goalCorner(m, goalX, keeperOf(m, 1))
    aim(a, me, c.x, c.z)
    s.charge.start(36, s.n % 2 === 1)
    s.charge.apply(a)
  },
  /** Pass at the target (aimed where he is), harder the further he is; fetch a ball that died nearby. */
  passing(m, a, s) {
    const me = m.players[m.controlled]
    if (s.charge.apply(a)) return
    const tg = m.players[m.session.target]
    if (me.hasBall && tg) {
      if (s.wait-- > 0) return
      const d = aim(a, me, tg.x, tg.z)
      s.charge.start(Math.round(Math.min(32, Math.max(0, d - 8) * 1.4)))
      s.charge.apply(a)
      s.wait = 15
    } else if (m.ball.carrier === null && Math.hypot(m.ball.vx, m.ball.vz) < 0.5 && Math.hypot(m.ball.x - me.x, m.ball.z - me.z) < 8) {
      run(a, me, m.ball.x, m.ball.z)
    }
  },
  /** Stand between the ball and the middle of the goal, come out a little, tackle when close. */
  keeper(m, a, s) {
    const me = m.players[m.controlled]
    const goalX = -PITCH.halfL
    const b = m.ball
    const d = Math.hypot(b.x - goalX, b.z)
    const out = Math.min(4, d * 0.22)
    const x = goalX + ((b.x - goalX) / (d || 1)) * out
    const z = (b.z / (d || 1)) * out
    run(a, me, x, z, Math.hypot(me.x - x, me.z - z) > 2)
    const toBall = Math.hypot(b.x - me.x, b.z - me.z)
    if (toBall < 2.2 && b.carrier !== null && m.players[b.carrier].team === 1 && s.tackleCool-- <= 0) {
      a.tackle = true
      s.tackleCool = 20
    }
  },
  /** Attack: dribble at goal, shoot into the far corner from inside the circle. Defend: keeper. */
  shootout(m, a, s) {
    const me = m.players[m.controlled]
    if (me.role === 'GK') {
      const goalX = PITCH.halfL
      const b = m.ball
      const d = Math.hypot(b.x - goalX, b.z)
      const out = Math.min(4, d * 0.22)
      run(a, me, goalX + ((b.x - goalX) / (d || 1)) * out, (b.z / (d || 1)) * out)
      if (Math.hypot(b.x - me.x, b.z - me.z) < 2.2 && s.tackleCool-- <= 0) {
        a.tackle = true
        s.tackleCool = 20
      }
      return
    }
    if (s.charge.apply(a)) return
    if (!me.hasBall) return
    const goalX = PITCH.halfL
    if (!inCircle(me.x + 1, me.z, true) || Math.abs(goalX - me.x) > PITCH.circleR * 0.75) {
      run(a, me, goalX - 3, me.z > 0 ? 3 : -3, true)
      return
    }
    const c = goalCorner(m, goalX, keeperOf(m, 1))
    aim(a, me, c.x, c.z)
    s.charge.start(38)
    s.charge.apply(a)
  },
}

/** Play one training until `series` series are done (or the time runs out), and report. */
function play(drill, level, mode, cat) {
  setGameMode(mode)
  setCategory(cat)
  const m = new Match()
  m.difficulty = DIFFICULTIES[level]
  if (drill === 'gates') m.startTraining()
  else m.startDrill(drill)
  const s = { charge: new Charger(), wait: 0, tackleCool: 0, n: 0 }
  const outcomes = {}
  const odd = []
  const scores = []
  let lastResult = null
  let attemptStart = 0
  let still = 0
  let lastSig = ''
  const limit = drill === 'passing' ? 125 : drill === 'gates' ? 240 : 420
  let laps = 0
  let lastLap = null
  for (let i = 0; i < limit * 60; i++) {
    const a = emptyActions()
    bots[drill](m, a, s)
    m.savePrevious()
    m.step(DT, a, BASIS_EAST)
    m.events.length = 0
    const t = m.time
    // How each attempt ended (the result shown between attempts).
    const r = m.session ? m.session.result : m.trainingResult
    if (r && r !== lastResult) {
      const key = r.title.replace(/[\d.]+( s)?/g, '#').trim()
      outcomes[key] = (outcomes[key] ?? 0) + 1
      if (t - attemptStart < 0.6 && !/SHOOT-OUT/.test(r.title)) odd.push(`attempt ended after ${(t - attemptStart).toFixed(2)} s: ${r.title} – ${r.detail}`)
      s.n++
    }
    if (!r && lastResult) attemptStart = t
    lastResult = r
    if (drill === 'gates' && m.lastLap !== null && m.lastLap !== lastLap) {
      lastLap = m.lastLap
      laps++
      scores.push(Math.round(m.lastLap * 10) / 10)
    }
    if (m.session && m.session.finishedCount > scores.length) scores.push(m.session.finished.text)
    // Sanity: the ball and the players on the field, numbers not NaN.
    const b = m.ball
    if (![b.x, b.y, b.z, b.vx, b.vz].every(Number.isFinite)) odd.push(`NaN ball at ${t.toFixed(1)} s`)
    if (Math.abs(b.x) > PITCH.halfL + 8 || Math.abs(b.z) > PITCH.halfW + 8) odd.push(`ball far off the field (${b.x.toFixed(1)}, ${b.z.toFixed(1)}) at ${t.toFixed(1)} s`)
    for (const p of m.players) {
      if (m.isParked(p.index)) continue
      if (!Number.isFinite(p.x) || Math.abs(p.x) > PITCH.halfL + 1 || Math.abs(p.z) > PITCH.halfW + 1) odd.push(`${p.team}${p.role} off the field at ${t.toFixed(1)} s`)
    }
    // A session that stops moving: same ball and result for 20 s.
    const sig = `${b.x.toFixed(1)},${b.z.toFixed(1)},${b.carrier},${r?.title ?? ''}`
    still = sig === lastSig ? still + DT : 0
    lastSig = sig
    if (still > 20) {
      odd.push(`nothing moved for 20 s at ${t.toFixed(1)} s (${m.session?.status(m) ?? 'gates'})`)
      still = -1e9
    }
    if (odd.length > 6) break
    if (drill !== 'gates' && m.session && m.session.finishedCount >= (drill === 'passing' ? 2 : 2)) break
    if (drill === 'gates' && laps >= 6) break
  }
  const uniq = [...new Set(odd)]
  const where = `${drill.padEnd(8)} ${level.padEnd(6)} ${mode.padEnd(7)} ${cat.padEnd(6)}`
  console.log(`${where} scores ${JSON.stringify(scores)}  ${JSON.stringify(outcomes)}`)
  for (const o of uniq.slice(0, 5)) console.log(`    ! ${o}`)
}

for (const drill of drills) {
  for (const mode of ['outdoor', 'indoor']) {
    for (const cat of ['u10', 'senior']) {
      for (const level of ['easy', 'normal', 'hard']) play(drill, level, mode, cat)
    }
  }
}
setGameMode('outdoor')
setCategory('u10')
void MODE
await server.close()
