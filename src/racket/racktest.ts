/**
 * Checks for tennis and padel: scoring, serves, rallies and whole matches. Played without
 * drawing; `runRacketTests` returns the names of the checks that failed.
 */
import { emptyActions, type InputActions } from '../sim/types'
import { COURTS, RACKET_LEVELS, RacketGame, solveShot, stepBall, type Ball, type Sport } from './sim'

export interface MatchStats {
  points: number
  rallies: number[]
  faults: number
  doubleFaults: number
  seconds: number
  games: [number, number]
  winner: number | null
  /** Points lost by the near side: its own shot out or in the net, or the ball not returned. */
  lostOwnError: number
  lostNotReturned: number
}

/**
 * Play a whole match. The near player is steered by a stand-in for a person: it lets the game
 * bring it to the ball and presses the button when the ball is close, a little early or late.
 */
export function playMatch(sport: Sport, level: keyof typeof RACKET_LEVELS, games: number, seed: number, skill = 0.8, trace?: (g: RacketGame, input: InputActions) => void): MatchStats {
  const g = new RacketGame(sport, RACKET_LEVELS[level], games, seed)
  // This stand-in runs to the ball itself (the harder way, chosen in the menu as "Zelf").
  g.setAutoRun(0, false)
  let s = seed + 17
  const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648)
  const stats: MatchStats = { points: 0, rallies: [], faults: 0, doubleFaults: 0, seconds: 0, games: [0, 0], winner: null, lostOwnError: 0, lostNotReturned: 0 }
  let lastHit = -1
  let hits = 0
  const dt = 1 / 60
  /** When this stand-in will press the second time in a serve, and how far off its timing is in a rally. */
  let serveAt = 0
  let seenFor = 0
  let holdFor = 0
  for (let i = 0; i < 60 * 60 * 60 && g.phase !== 'done'; i++) {
    const input: InputActions = emptyActions()
    const me = g.me
    const b = g.ball
    // A stand-in for a person: runs to where the ball can be met (the game does not do that for
    // the player), presses the shot button once the other side has hit, and holds it a while.
    const spot = g.ballSpot(me)
    // A person needs a moment to see where the ball goes, and doesn't run flat out every time.
    if (b.vz < 0) seenFor += dt
    else seenFor = 0
    if (spot && seenFor > 0.35) {
      // Across to the ball's line first, and not much further back than the baseline.
      const dx = spot.x - me.x
      const dz = Math.max(spot.z, -(g.court.halfLen + 1.5)) - me.z
      const d = Math.hypot(dx, dz)
      if (d > 0.15) {
        input.moveX = (-dx / Math.max(d, 0.5)) * (0.65 + 0.3 * skill)
        input.moveY = (dz / Math.max(d, 0.5)) * (0.65 + 0.3 * skill)
      }
    }
    if (g.phase === 'serve' && g.server === me) {
      if (me.toss === null) {
        if (rand() < 0.05) {
          input.pass = true
          // Second press near the top of the toss: closer for a better player.
          serveAt = 0.56 + (rand() - 0.5) * (1.1 - skill) * 0.8
        }
      } else if (me.toss >= serveAt) input.pass = true
    }
    // Takes the racket back as the ball comes, and lets go when it is about to arrive, off by a
    // little (less for a better player).
    const until = g.phase === 'rally' && !me.swing ? g.timeToRacket(me) : null
    if (until !== null && until < 0.9 && !g.charge) {
      input.pass = true
      holdFor = (rand() - 0.5) * (1.1 - skill) * 0.3
    }
    // (On the press itself the button is held too: otherwise it is a tap, a swing at once.)
    if (g.charge || input.pass) {
      input.passHeld = until === null || until - 0.17 > holdFor
      // Aim somewhere: across now and then, mostly deep.
      if (!spot || Math.hypot(spot.x - me.x, spot.z - me.z) < 0.3) input.moveX = Math.sin(i * 0.013) * 0.6
    }
    trace?.(g, input)
    g.step(dt, input)
    stats.seconds += dt
    for (const e of g.events) {
      if (e.kind === 'hit') {
        hits++
        lastHit = e.team ?? -1
      }
      if (e.kind === 'fault') stats.faults++
      if (e.kind === 'point') {
        if (e.team === 1) {
          if (lastHit === 0) stats.lostOwnError++
          else stats.lostNotReturned++
        }
        stats.points++
        stats.rallies.push(hits)
        hits = 0
      }
    }
    if (g.message?.text === 'DUBBELE FOUT' && g.events.some((e) => e.kind === 'point')) stats.doubleFaults++
  }
  stats.games = [g.games[0], g.games[1]]
  stats.winner = g.winner
  return stats
}

export function runRacketTests(): string[] {
  const failures: string[] = []
  const check = (name: string, ok: boolean, detail = '') => {
    if (!ok) failures.push(detail ? `${name} (${detail})` : name)
  }

  // A shot aimed at a spot lands close to it and clears the net.
  for (const sport of ['tennis', 'padel'] as const) {
    const c = COURTS[sport]
    const from = { x: 1, y: 1, z: -c.halfLen + 1 }
    const v = solveShot(c, from, -2, c.halfLen * 0.7, sport === 'tennis' ? 17 : 13, 0.35)
    const b: Ball = { ...from, ...v, live: true }
    let land: { x: number; z: number } | null = null
    let net = false
    for (let i = 0; i < 600 && !land; i++) {
      stepBall(c, b, 1 / 120, (e) => {
        if (e.kind === 'ground' && !land) land = { x: e.x, z: e.z }
        if (e.kind === 'net') net = true
      })
    }
    const l = land as { x: number; z: number } | null
    check(`${sport}: shot clears the net`, !net)
    check(`${sport}: shot lands near its target`, !!l && Math.hypot(l.x + 2, l.z - c.halfLen * 0.7) < 0.6, l ? `${l.x.toFixed(2)},${l.z.toFixed(2)}` : 'no landing')
  }

  // Scoring: 0-15-30-40, deuce and advantage.
  {
    const g = new RacketGame('tennis', RACKET_LEVELS.normal, 3, 1)
    g.points[0] = 3
    g.points[1] = 3
    check('deuce shows 40-40', g.pointText(0) === '40' && g.pointText(1) === '40')
    g.points[0] = 4
    check('advantage shows AV', g.pointText(0) === 'AV' && g.pointText(1) === '40')
  }

  // Online: two people, one on each side. The far player's stick works from their own side:
  // up moves them towards the net (lower z), and a picture of the game carries everything over.
  {
    const g = new RacketGame('tennis', RACKET_LEVELS.normal, 2, 3)
    g.setHumans([0, 1])
    g.setAutoRun(0, false)
    g.setAutoRun(1, false)
    const press: InputActions = { ...emptyActions(), pass: true }
    g.step(1 / 60, press)
    for (let i = 0; i < 30; i++) g.step(1 / 60, emptyActions())
    g.step(1 / 60, press)
    let crossed = false
    for (let i = 0; i < 300 && !crossed; i++) {
      g.step(1 / 60, emptyActions())
      crossed = g.ball.z > 0 && g.phase === 'rally'
    }
    const far = g.players[1]
    const z0 = far.z
    const up = new Map([[1, { ...emptyActions(), moveY: 1 }]])
    for (let i = 0; i < 20; i++) g.step(1 / 60, emptyActions(), up)
    check('online: the far player runs towards the net on "up"', far.z < z0 - 0.3, `${z0.toFixed(2)} -> ${far.z.toFixed(2)}`)
    const copy = new RacketGame('tennis', RACKET_LEVELS.normal, 2, 9)
    copy.setHumans([0, 1])
    copy.applySnapshot(JSON.parse(JSON.stringify(g.makeSnapshot([]))))
    check('online: a picture carries the game over', Math.abs(copy.ball.z - g.ball.z) < 0.02 && Math.abs(copy.players[1].z - far.z) < 0.02 && copy.phase === g.phase, `ball ${copy.ball.z.toFixed(3)}/${g.ball.z.toFixed(3)} far ${copy.players[1].z.toFixed(3)}/${far.z.toFixed(3)} ${copy.phase}/${g.phase}`)
    // The far person, steered through the maker's map of controls, meets the ball and hits it back.
    let farHits = 0
    for (let i = 0; i < 60 * 40 && farHits === 0 && g.phase !== 'done'; i++) {
      const me = g.players[1]
      const spot = g.ballSpot(me)
      const a = emptyActions()
      if (spot) {
        // Its own view: right = +x, up = towards the net (-z).
        const dx = spot.x - me.x
        const dz = Math.min(spot.z, g.court.halfLen + 1.5) - me.z
        const d = Math.hypot(dx, dz)
        if (d > 0.15) {
          a.moveX = dx / Math.max(d, 0.5)
          a.moveY = -dz / Math.max(d, 0.5)
        }
      }
      const until = g.phase === 'rally' && g.ball.vz > 0 && !me.swing ? g.timeToRacket(me) : null
      if (until !== null && until < 0.9 && !me.charge) a.pass = true
      a.passHeld = until === null || until > 0.17
      // The near person serves when it is their turn.
      const near = g.phase === 'serve' && g.server === g.players[0] ? { ...emptyActions(), pass: i % 40 === 0 } : emptyActions()
      if (g.phase === 'serve' && g.server === me) a.pass = i % 40 === 0
      g.step(1 / 60, near, new Map([[1, a]]))
      farHits += g.events.filter((e) => e.kind === 'hit' && e.team === 1).length
    }
    check('online: the far person hits the ball back', farHits > 0)
  }

  // The stroke: run to the ball (the blue ring on easy), hold to take the racket back, let go as
  // it arrives. A child who does that, with a little error, wins most points on easy; one who
  // stands still loses most. On easy "NU!" shows at the moment to let go. The padel partner
  // doesn't give the points away.
  const child = (sport: 'tennis' | 'padel', runs: boolean, followCue: boolean, seed = 21) => {
    const g = new RacketGame(sport, RACKET_LEVELS.easy, 99, seed)
    let r = 5
    const rand = () => ((r = (r * 1103515245 + 12345) % 2147483648) / 2147483648)
    const st = { won: 0, lost: 0, partnerErrors: 0, ownHits: 0, cuedHits: 0 }
    let off = 0
    let tossed = false
    let seen = 0
    let cueAt = -10
    let last = -1
    let lastMe = false
    for (let i = 0; i < 60 * 240; i++) {
      const a = emptyActions()
      const me = g.me
      if (g.phase === 'serve' && g.server === me) {
        if (me.toss === null && !tossed) {
          a.pass = true
          tossed = true
        } else if (me.toss !== null && me.toss > 0.5) a.pass = true
      }
      if (g.phase !== 'serve') tossed = false
      // The ball is this player's to play (coming over the net, or back off the glass).
      const until = g.phase === 'rally' && !me.swing ? g.timeToRacket(me) : null
      const spot = g.guideSpot()
      seen = spot ? seen + 1 / 60 : 0
      if (runs && spot && seen > 0.25) {
        const dx = spot.x - me.x
        const dz = spot.z - me.z
        const d = Math.hypot(dx, dz)
        if (d > 0.15) {
          a.moveX = (-dx / Math.max(d, 0.5)) * 0.9
          a.moveY = (dz / Math.max(d, 0.5)) * 0.9
        }
      }
      // Following "NU!": let go a reaction time after it shows.
      if (g.pressNow && cueAt < g.time - 1) cueAt = g.time
      if (until !== null && until < 0.9 && !me.charge) {
        a.pass = true
        off = (rand() - 0.5) * 0.16
      }
      if (me.charge || a.pass) a.passHeld = followCue ? !(g.time - cueAt >= 0.12 && g.time - cueAt < 1) : until === null || until - 0.17 > off
      const before = g.players.map((p) => !!p.swing?.hit)
      g.step(1 / 60, a)
      const striker = g.players.findIndex((p, k) => !!p.swing?.hit && !before[k])
      for (const e of g.events) {
        if (e.kind === 'hit') {
          last = e.team ?? -1
          lastMe = striker === 0
          if (striker === 0 && g.me.swing?.kind !== 'serve') {
            st.ownHits++
            if (g.time - cueAt < 0.6) st.cuedHits++
          }
        }
        if (e.kind === 'point') {
          if (e.team === 0) st.won++
          else {
            st.lost++
            if (last === 0 && !lastMe) st.partnerErrors++
          }
        }
      }
      if (g.phase === 'done') break
    }
    return st
  }
  for (const sport of ['tennis', 'padel'] as const) {
    // Three games each: one game alone is too much chance (padel: the partner plays half the balls).
    const sum = (runs: boolean) => [21, 22, 23].map((seed) => child(sport, runs, false, seed)).reduce((a, b) => ({ won: a.won + b.won, lost: a.lost + b.lost, partnerErrors: a.partnerErrors + b.partnerErrors, ownHits: a.ownHits + b.ownHits, cuedHits: a.cuedHits + b.cuedHits }))
    const running = sum(true)
    const still = sum(false)
    const share = (x: { won: number; lost: number }) => x.won / Math.max(1, x.won + x.lost)
    check(`${sport} easy: a child who runs and times it wins most points`, share(running) > 0.55, `${running.won}-${running.lost}`)
    check(`${sport} easy: standing still loses more than running`, share(still) < share(running) - 0.08, `${(share(still) * 100).toFixed(0)}% vs ${(share(running) * 100).toFixed(0)}%`)
    const cued = child(sport, true, true)
    check(`${sport} easy: letting go at "NU!" hits the ball`, cued.ownHits > 10 && cued.cuedHits >= cued.ownHits * 0.8, `${cued.cuedHits}/${cued.ownHits}`)
    if (sport === 'padel') check('padel: the partner does not give the points away', running.partnerErrors <= Math.max(3, running.lost * 0.5), `${running.partnerErrors} of ${running.lost} lost`)
  }

  // Whole matches end, with sensible rallies, for both sports and every level.
  for (const sport of ['tennis', 'padel'] as const) {
    for (const level of ['easy', 'normal', 'hard'] as const) {
      const st = playMatch(sport, level, 2, 7 + level.length)
      check(`${sport} ${level}: the match ends`, st.winner !== null, `${st.games.join('-')} after ${st.seconds.toFixed(0)} s`)
      const avg = st.rallies.reduce((a, b) => a + b, 0) / Math.max(1, st.rallies.length)
      check(`${sport} ${level}: rallies have shots in them`, avg >= 1.5, `average ${avg.toFixed(1)} hits`)
    }
  }
  return failures
}

/** Serve and hit counts in one test step, for the console. */
export function stepOnce(g: RacketGame): void {
  g.step(1 / 60, emptyActions())
}
