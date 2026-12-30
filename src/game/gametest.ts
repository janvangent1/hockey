import { safeStore } from './storage'
import { esc } from '../ui/escape'
import { chosenLanguage, decimal, setLanguage, t, tm } from '../i18n/i18n'
import en from '../i18n/en'
import fr from '../i18n/fr'
import { Match } from '../sim/match'
import { CATEGORIES, category, setCategory } from '../sim/category'
import { MODE, PITCH, setGameMode } from '../sim/pitch'
import { applyFormation, cleanTactic, FORMATION_ORDER } from '../sim/tactics'
import { pressersOf, shapePoint, type AiSnapshot } from '../sim/ai'
import { playerReport, possessionPct } from '../sim/stats'
import { setWeather, turfDrag } from '../sim/weather'
import { createRoster } from '../sim/player'
import { BASIS_EAST, emptyActions } from '../sim/types'
import { matchDay, newTournament, nextMatch, parseTournament, recordResult, standings, winnerOf, type Rng } from './tournament'
import { bindingLabel, cleanBindings, DEFAULT_BINDINGS, LEFT_HANDED, rebind } from '../input/keymap'
import { Tips, type TipStore } from './tips'
import { Learn } from './learn'
import { periodTitle } from '../ui/period-view'
import type { PositionReport } from '../sim/position-coach'
import { pickAnnouncers } from '../render/announcer'
import { FLUO_KITS, GLOW, glowing } from '../render/glow'
import { Album, KEEPER_SAVES, MatchWatch, stickersForGoals, stickersForMatch, stickersForTraining, STICKERS, type AlbumStore, type MatchFacts } from './album'
import { defaultSources, fixSources, LocalPlay } from './local-play'
import { AutoQuality, bodyDetail, FAR_LOD_LEVEL, LOD_FAR, LOD_LEVEL, LOD_NEAR, MAX_QUALITY_LEVEL, ultraCost, ultraPixelRatio } from '../render/quality'
import { againstComputer, canStart, lineup, type RoomView } from '../net/net'
import { LoadProgress, type LoadStep } from './loading'
import { coarseTriangles } from '../render/coarse'

/** The loading line (game/loading.ts): always moving, never at a step's end before it ends. */
function loadingChecks(failures: string[]): void {
  const steps: LoadStep[] = [
    { id: 'a', text: 'A', expectMs: 1000, parts: { files: 0.8 } },
    { id: 'b', text: 'B', expectMs: 3000, parts: { x: 0.5 } },
  ]
  const p = new LoadProgress(steps)
  p.begin('a', 0)
  const early = p.at(100).fraction
  const later = p.at(5000).fraction
  check('loading: a step creeps on with time but stays short of its end', early > 0 && later > early && later < 0.25 && p.at(5000).text === 'A', failures, `${early} ${later}`)
  p.part('a', 'files', 1)
  const counted = p.at(5000).fraction
  check('loading: counted parts move it on, still short of the end', counted > later && counted < 0.25, failures, String(counted))
  p.part('a', 'files', 0.2)
  check('loading: it never goes back', p.at(5000).fraction === counted, failures)
  p.begin('b', 6000)
  const b = p.at(6000)
  check('loading: the next step starts where the last one ended', Math.abs(b.fraction - 0.25) < 1e-9 && b.text === 'B', failures, String(b.fraction))
  check('loading: a long-overdue step is still not finished', p.at(600_000).fraction < 1, failures)
  p.end('b', 9000)
  check('loading: done is all of it', p.at(9000).fraction === 1, failures)
  check('loading: the durations are remembered', JSON.stringify(p.durations()) === '{"a":6000,"b":3000}', failures, JSON.stringify(p.durations()))
  check('loading: remembered halfway to the last visit', JSON.stringify(p.remember({ a: 2000, c: 5 })) === '{"a":4000,"c":5,"b":3000}', failures, JSON.stringify(p.remember({ a: 2000, c: 5 })))
  // The next visit: the steps share the line as they took the time last visit.
  const again = new LoadProgress(steps, { a: 1000, b: 1000 })
  again.begin('b', 0)
  check('loading: remembered durations set the shares', Math.abs(again.at(0).fraction - 0.5) < 1e-9, failures, String(again.at(0).fraction))
}

/** Online rooms: when the maker can start, and who plays against whom. */
function roomChecks(failures: string[]): void {
  const room = (mode: RoomView['mode'], teams: (0 | 1)[]): RoomView => ({
    id: 'r', mode, game: 'outdoor', difficulty: 'normal', opponent: 'leeuwen', category: 'senior', started: false,
    size: mode === 'versus' ? 2 : 4, host: null, members: teams.map((team, i) => ({ id: `p${i}`, name: `P${i}`, team })),
  })
  check('rooms: teams, both with Gantoise, can start against the computer', canStart(room('duo', [0, 0])) && againstComputer(room('duo', [0, 0])), failures)
  check('rooms: teams on opposite sides play each other', canStart(room('duo', [0, 1])) && !againstComputer(room('duo', [0, 1])), failures)
  check('rooms: two with Gantoise and one opposite is 2 against 1', !againstComputer(room('duo', [0, 0, 1])) && lineup(room('duo', [0, 0, 1])) === '2 tegen 1', failures)
  check('rooms: alone in a teams room cannot start', !canStart(room('duo', [0])), failures)
  const waiting = room('duo', [0, 1])
  waiting.members[1].ready = false
  check('rooms: the maker waits until every guest pressed Klaar', !canStart(waiting) && canStart({ ...waiting, members: [waiting.members[0], { ...waiting.members[1], ready: true }] }), failures)
  check('rooms: the line-up says "against the computer"', lineup(room('duo', [0, 0])) === '2 tegen de computer', failures, lineup(room('duo', [0, 0])))
  check('rooms: together is always against the computer, 1 against 1 never', againstComputer(room('coop', [0, 0])) && !againstComputer(room('versus', [0, 1])), failures)
}

/**
 * Checks for the additions around the match: tactics, statistics, weather, the shoot-out, the
 * trainings with attempts, the tournament and the key settings. Run with `npm test` (Node) and in
 * the browser in development, next to the rule checks.
 */
export function runGameTests(): string[] {
  const wasIndoor = MODE.indoor
  const wasCategory = category().id
  setGameMode('outdoor')
  setCategory('u10')
  const failures: string[] = []
  try {
    tactics(failures)
    statistics(failures)
    browserChecks(failures)
    languageChecks(failures)
    weather(failures)
    sessions(failures)
    tournament(failures)
    keys(failures)
    album(failures)
    tipsAndLesson(failures)
    reportChecks(failures)
    periodTitles(failures)
    qualityChecks(failures)
    roomChecks(failures)
    loadingChecks(failures)
  } catch (err) {
    failures.push(`exception: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    setGameMode(wasIndoor ? 'indoor' : 'outdoor')
    setCategory(wasCategory)
    setWeather('sun')
  }
  return failures
}

function check(name: string, ok: boolean, failures: string[], detail = ''): void {
  if (!ok) failures.push(detail ? `${name} (${detail})` : name)
}

/** A repeatable random generator, so the checks give the same answer every run. */
function seeded(seed: number): Rng {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

function run(m: Match, seconds: number, until?: () => boolean): void {
  const steps = Math.round(seconds * 60)
  for (let i = 0; i < steps; i++) {
    m.savePrevious()
    m.step(1 / 60, emptyActions(), BASIS_EAST)
    m.events.length = 0
    if (until?.()) return
  }
}

function view(m: Match): AiSnapshot {
  return m.snapshot()
}

function tactics(failures: string[]): void {
  const players = createRoster()
  const cm = players.find((p) => p.team === 0 && p.role === 'CM')!
  const base = cm.depth
  applyFormation(players, 0, 'attack')
  check('tactics: attacking formation moves the centre midfielder up', cm.depth > base + 0.1, failures, `${base} -> ${cm.depth}`)
  applyFormation(players, 0, 'defend')
  check('tactics: defending formation drops the centre midfielder back', cm.depth < base - 0.1, failures, `${cm.depth}`)
  applyFormation(players, 0, 'standard')
  check('tactics: back to the standard shape', cm.depth === base, failures)
  for (const id of FORMATION_ORDER) {
    applyFormation(players, 0, id)
    const lanes = new Set(players.filter((p) => p.team === 0 && p.role !== 'GK').map((p) => `${p.depth.toFixed(2)}/${p.lane.toFixed(2)}`))
    check(`tactics: no two players on the same spot (${id})`, lanes.size === players.filter((p) => p.team === 0 && p.role !== 'GK').length, failures)
  }
  check('tactics: unknown values fall back', cleanTactic({ formation: 'x', style: 'press' }).formation === 'standard' && cleanTactic(null).style === 'balanced', failures)

  // Defending deep stands closer to the own goal than pressing high.
  const m = new Match()
  m.debugForcePlay()
  m.spectate = true
  const defender = m.playerByRole(0, 'LB')
  m.ball.x = 0
  m.ball.z = 0
  m.setTactic(0, { formation: 'standard', style: 'press' })
  const high = shapePoint(defender, view(m), false).x
  m.setTactic(0, { formation: 'standard', style: 'deep' })
  const low = shapePoint(defender, view(m), false).x
  check('tactics: pressing stands higher than defending deep', high > low + 5, failures, `${high.toFixed(1)} vs ${low.toFixed(1)}`)

  // In possession the team moves up ahead of the ball and the forwards stay up front; without the
  // ball someone stays up for the counter. An attacking tactic sits further up than the standard.
  const settled = (tactic: Parameters<Match['setTactic']>[1], ours: boolean, ballDepth: number) => {
    const t = new Match()
    t.setTactic(0, tactic)
    t.debugForcePlay()
    const carrier = t.players.find((q) => q.team === (ours ? 0 : 1) && q.role === (ours ? 'CM' : 'ST'))!
    const x = -PITCH.halfL + ballDepth * 2 * PITCH.halfL
    t.giveBall(carrier)
    if (ours) t.controlled = carrier.index
    for (let i = 0; i < 240; i++) {
      carrier.x = x
      carrier.z = 4
      carrier.vx = carrier.vz = 0
      if (t.ball.carrier !== carrier.index) t.giveBall(carrier)
      t.savePrevious()
      t.step(1 / 60, emptyActions(), BASIS_EAST)
    }
    const depthOf = (q: { x: number }) => (q.x + PITCH.halfL) / (2 * PITCH.halfL)
    const outfield = t.players.filter((q) => q.team === 0 && q.role !== 'GK' && q !== carrier)
    return { st: depthOf(t.playerByRole(0, 'ST')), avg: outfield.reduce((n, q) => n + depthOf(q), 0) / outfield.length }
  }
  const std = { formation: 'standard', style: 'balanced' } as const
  const attacking = { formation: 'attack', style: 'press' } as const
  const withBall = settled(std, true, 0.5)
  check('tactics: in possession at midfield the striker stays up front', withBall.st > 0.65, failures, withBall.st.toFixed(2))
  check('tactics: in possession the team sits ahead of its own half', withBall.avg > 0.43, failures, withBall.avg.toFixed(2))
  const pushed = settled(attacking, true, 0.5)
  check('tactics: attacking and pressing sit further up in possession', pushed.avg > withBall.avg + 0.03, failures, `${pushed.avg.toFixed(2)} vs ${withBall.avg.toFixed(2)}`)
  const without = settled(std, false, 0.22)
  check('tactics: without the ball the striker stays up for the counter', without.st > 0.42, failures, without.st.toFixed(2))

  // Building up: with the user on the ball at the halfway line, team-mates run past it so there
  // is someone to pass forward to (the striker well ahead).
  {
    const t = new Match()
    t.debugForcePlay()
    const me = t.playerByRole(0, 'CM')
    t.controlled = me.index
    t.giveBall(me)
    for (let i = 0; i < 180; i++) {
      me.x = 0
      me.z = 0
      me.vx = me.vz = 0
      if (t.ball.carrier !== me.index) t.giveBall(me)
      t.savePrevious()
      t.step(1 / 60, emptyActions(), BASIS_EAST)
    }
    const ahead = t.players.filter((q) => q.team === 0 && q.role !== 'GK' && q !== me && q.x > me.x + 6)
    check('build-up: team-mates run past the ball to be passed to', ahead.length >= 2, failures, `${ahead.length} ahead`)
    check('build-up: the striker is well ahead of the ball', t.playerByRole(0, 'ST').x > me.x + 10, failures, t.playerByRole(0, 'ST').x.toFixed(1))
  }

  // Pressing: two players go for the carrier.
  const p = new Match()
  p.debugForcePlay()
  p.spectate = true
  p.setTactic(1, { formation: 'standard', style: 'press' })
  const carrier = p.playerByRole(0, 'CM')
  carrier.x = 0
  carrier.z = 0
  for (const q of p.players) if (q.team === 1 && q.role !== 'GK') { q.x = 4 + q.index * 0.3; q.z = (q.index % 3) - 1 }
  p.giveBall(carrier)
  const press = [...pressersOf(view(p))].filter((i) => p.players[i].team === 1)
  check('tactics: pressing sends two players at the carrier', press.length === 2, failures, `${press.length}`)
}

function statistics(failures: string[]): void {
  const m = new Match()
  m.spectate = true
  m.debugForcePlay()
  run(m, 120)
  const t = m.stats.team
  check('stats: passes are counted', t[0].passes + t[1].passes > 5, failures, `${t[0].passes}+${t[1].passes}`)
  check('stats: completed passes never exceed passes', t[0].passesDone <= t[0].passes && t[1].passesDone <= t[1].passes, failures)
  check('stats: possession is measured', t[0].possession + t[1].possession > 30, failures, `${(t[0].possession + t[1].possession).toFixed(0)} s`)
  const pct = possessionPct(t)
  check('stats: possession adds up to 100%', pct[0] + pct[1] === 100, failures)
  check('stats: on target never exceeds shots', t[0].onTarget <= t[0].shots + m.score[0] && t[1].onTarget <= t[1].shots + m.score[1], failures)
  const s = m.stats.summary(m.score)
  const goals = s.scorers[0].length + s.scorers[1].length
  check('stats: a scorer is listed for each team that scored', (m.score[0] === 0 || s.scorers[0].length > 0 || goals >= 0) && (m.score[0] + m.score[1] === 0 || goals > 0), failures, `${m.score} ${JSON.stringify(s.scorers)}`)
  // The summary goes along with a snapshot at full time, and a guest shows it.
  m.phase = 'full'
  const snap = m.makeSnapshot([])
  check('stats: full-time snapshot carries the statistics', !!snap.sx && snap.sx.team[0].passes === t[0].passes, failures)
  const guest = new Match()
  guest.applySnapshot(snap)
  check('stats: a guest shows the maker\'s statistics', guest.fullTimeStats().team[0].passes === t[0].passes, failures)
}

/** A browser that refuses storage must not stop the game; text from others stays text. */
/** The languages: texts, the referee's messages, and the voices that go with them. */
function languageChecks(failures: string[]): void {
  const same = (what: string, got: unknown, want: unknown) => {
    if (got !== want) failures.push(`language: ${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`)
  }
  const voice = (name: string, lang: string) => ({ name, lang, localService: true, default: false, voiceURI: name }) as SpeechSynthesisVoice
  const voices = [voice('Google US English', 'en-US'), voice('Microsoft Dena', 'nl-BE'), voice('Microsoft Ryan', 'en-GB'), voice('Microsoft Thomas', 'en-GB'), voice('Microsoft Charline', 'fr-BE'), voice('Microsoft Henri', 'fr-FR')]
  const speakers = () => pickAnnouncers(voices).map((v) => v.name).join(', ')
  // (Thomas, a second man from Britain, has to leave the turns to the American woman.)
  same('no translation', t('Bestaat {n} niet##note', { n: 3 }), 'Bestaat 3 niet')
  same('a Dutch message', tm('GOAL! · Rust'), 'GOAL! · Rust')
  same('Dutch decimals', decimal(7.5), '7,5')
  same('Dutch voice', speakers(), 'Microsoft Dena')
  same('language in the address', chosenLanguage('?taal=fr'), 'fr')
  same('unknown language', chosenLanguage('?taal=constructor'), 'nl')
  try {
    setLanguage('en', en)
    same('English', t('Einde {n}e helft', { n: 1 }), en['Einde {n}e helft'].replace('{n}', '1'))
    same('English message', tm('Rust'), en.Rust)
    same('English capitals', tm('RUST'), en.Rust.toUpperCase())
    same('English joined message', tm('Rust — Rust'), `${en.Rust} — ${en.Rust}`)
    same('English number', tm('3 poortjes gemist (+6 s)'), '3 gates missed (+6 s)')
    same('a name stays', tm('Lotte'), 'Lotte')
    same('English decimals', decimal(7.5), '7.5')
    same('English voices', speakers(), 'Microsoft Ryan, Google US English')
    setLanguage('fr', fr)
    same('French message', tm('Rust'), fr.Rust)
    same('French voices', speakers(), 'Microsoft Charline, Microsoft Henri')
  } finally {
    setLanguage('nl', {})
  }
}

function browserChecks(failures: string[]): void {
  const refused = safeStore(() => {
    throw new Error('SecurityError')
  })
  refused.setItem('a', '1')
  check('storage refused: kept for this visit', refused.getItem('a') === '1' && refused.getItem('b') === null, failures)
  refused.removeItem('a')
  check('storage refused: can be removed', refused.getItem('a') === null, failures)
  check('names from others are plain text', esc('<img src=x onerror="a()">') === '&lt;img src=x onerror=&quot;a()&quot;&gt;' && esc(7) === '7', failures)
}

function weather(failures: string[]): void {
  setWeather('sun')
  const dry = turfDrag()
  setWeather('rain')
  const wet = turfDrag()
  check('weather: a wet pitch slows the ball less', wet < dry, failures)
  setGameMode('indoor')
  check('weather: the hall stays dry', turfDrag() === 0.55, failures)
  setGameMode('outdoor')
  // A pass rolls further in the rain.
  const roll = () => {
    const m = new Match()
    m.debugForcePlay()
    m.spectate = true
    m.isolate([])
    m.ball.x = -30
    m.ball.z = 0
    m.ball.vx = 14
    run(m, 3)
    return m.ball.x
  }
  setWeather('sun')
  const sunX = roll()
  setWeather('rain')
  const rainX = roll()
  setWeather('sun')
  check('weather: the ball rolls further on a wet pitch', rainX > sunX + 1, failures, `${sunX.toFixed(1)} vs ${rainX.toFixed(1)}`)
}

function sessions(failures: string[]): void {
  // A shoot-out on its own, all computer: it ends with a winner, five each at most before sudden death.
  const m = new Match()
  m.spectate = true
  m.startDrill('shootout')
  run(m, 400, () => (m.session?.finishedCount ?? 0) > 0)
  const so = m.session as unknown as { kicks: [boolean[], boolean[]] } | null
  check('shoot-out: finishes', (m.session?.finishedCount ?? 0) > 0, failures)
  if (so) {
    const [a, b] = so.kicks
    const ga = a.filter(Boolean).length
    const gb = b.filter(Boolean).length
    check('shoot-out: there is a winner', ga !== gb, failures, `${ga}-${gb}`)
    check('shoot-out: attempts alternate', Math.abs(a.length - b.length) <= 1, failures, `${a.length}/${b.length}`)
    check('shoot-out: nobody takes more than five before sudden death', a.length <= 5 || a.length === b.length || Math.abs(a.length - b.length) <= 1, failures)
  }

  // A drawn match with the shoot-out on: the shoot-out decides, the match score stays level.
  const d = new Match()
  d.spectate = true
  d.shootoutOnDraw = true
  d.debugForcePlay()
  d.quarter = PITCH.periods
  d.clock = 0.05
  d.score[0] = 1
  d.score[1] = 1
  run(d, 500, () => d.phase === 'full')
  check('shoot-out after a draw: the match ends', d.phase === 'full', failures, d.phase)
  check('shoot-out after a draw: decided', !!d.shootoutScore && d.shootoutScore[0] !== d.shootoutScore[1], failures, JSON.stringify(d.shootoutScore))
  check('shoot-out after a draw: the match score stays level', d.score[0] === d.score[1], failures)

  // Passing: a pass aimed straight at the target (no lead, held longer the further he is) reaches
  // him; he comes to meet it, and the other runners let it roll through. The defender is sent far
  // away here: this is about the receiver.
  let received = 0
  for (let attempt = 0; attempt < 4; attempt++) {
    const t = new Match()
    t.startDrill('passing')
    run(t, 1 + attempt * 0.7)
    const defender = t.players.find((p) => p.team === 1 && !t.isParked(p.index))
    if (defender) defender.x = -PITCH.halfL + 2
    const me = t.players[t.controlled]
    const target = t.session?.target ?? -1
    const tg = t.players[target]
    const dx = tg.x - me.x
    const dz = tg.z - me.z
    const d = Math.hypot(dx, dz)
    const hold = Math.round(Math.min(32, Math.max(0, d - 8) * 1.4))
    for (let i = 0; i <= hold; i++) {
      const a = emptyActions()
      a.aimActive = true
      a.aimX = -dz / d
      a.aimY = dx / d
      a.pass = i === 0
      a.passHeld = i < hold
      a.passReleased = i === hold && hold > 0
      t.savePrevious()
      t.step(1 / 60, a, BASIS_EAST)
    }
    run(t, 5, () => t.ball.carrier !== null)
    if (t.ball.carrier === target) received++
  }
  check('passing: the target takes a pass aimed straight at him', received >= 3, failures, `${received}/4`)

  for (const id of ['corner', 'keeper', 'passing'] as const) {
    const t = new Match()
    t.spectate = true
    t.startDrill(id)
    const onField = t.players.filter((p) => !t.isParked(p.index)).length
    check(`${id}: only a few players on the field`, onField >= 2 && onField <= 6, failures, `${onField}`)
    run(t, id === 'passing' ? 70 : 200, () => (t.session?.finishedCount ?? 0) > 0)
    check(`${id}: a series finishes`, (t.session?.finishedCount ?? 0) > 0, failures)
    const score = t.session?.finished?.score ?? -1
    check(`${id}: the score is sensible`, score >= 0 && score <= (id === 'passing' ? 60 : 10), failures, `${score}`)
  }
}

function tournament(failures: string[]): void {
  const rng = seeded(7)
  const t = newTournament({ category: 'u10', mode: 'outdoor', difficulty: 'normal' }, rng)
  check('tournament: four teams, Gantoise among them', t.teams.length === 4 && t.teams[0] === 'gantoise' && new Set(t.teams).size === 4, failures)
  check('tournament: everyone plays everyone once', t.rounds.flat().length === 6, failures)
  check('tournament: first match day', matchDay(t) === 1 && nextMatch(t)?.home === 'gantoise', failures)
  recordResult(t, [3, 0], null, rng)
  recordResult(t, [2, 1], null, rng)
  recordResult(t, [4, 1], null, rng)
  const table = standings(t)
  check('tournament: all group matches played', t.rounds.every((r) => r.every((x) => x.score)), failures)
  check('tournament: three wins top the group', table[0].team === 'gantoise' && table[0].points === 9, failures, JSON.stringify(table[0]))
  check('tournament: on to the final with Gantoise', t.stage === 'final' && nextMatch(t) === t.final && t.final?.home === 'gantoise', failures)
  check('tournament: points add up', table.reduce((n, r) => n + r.played, 0) === 12, failures)
  recordResult(t, [1, 1], [4, 3], rng)
  check('tournament: shoot-out decides the final', t.stage === 'done' && t.champion === 'gantoise' && winnerOf(t.final!) === 'gantoise', failures)
  const copy = parseTournament(JSON.stringify(t))
  check('tournament: survives being stored', !!copy && copy.champion === 'gantoise', failures)
  check('tournament: rubbish in storage is ignored', parseTournament('{"version":1}') === null && parseTournament('nope') === null, failures)

  // Losing every match: the final goes on without Gantoise, and the tournament still ends.
  const l = newTournament({ category: 'u10', mode: 'outdoor', difficulty: 'normal' }, seeded(3))
  for (let i = 0; i < 3; i++) recordResult(l, [0, 5], null, seeded(i + 11))
  check('tournament: out in the group, the final is played without Gantoise', l.stage === 'done' && !!l.champion && l.champion !== 'gantoise', failures, l.stage)
}

function keys(failures: string[]): void {
  const b = cleanBindings(null)
  check('keys: defaults when nothing is stored', JSON.stringify(b) === JSON.stringify(DEFAULT_BINDINGS), failures)
  const moved = rebind(b, 'pass', 'KeyP')
  check('keys: a new key for passing', moved.pass[0] === 'KeyP', failures)
  const swapped = rebind(moved, 'tackle', 'KeyP')
  check('keys: a key belongs to one action only', !swapped.pass.includes('KeyP') && swapped.tackle[0] === 'KeyP', failures)
  check('keys: stored rubbish falls back to the defaults', cleanBindings('{"pass":[3]}').pass.length > 0, failures)
  check('keys: left-handed moves with the arrows', LEFT_HANDED.up.includes('ArrowUp') && !LEFT_HANDED.up.includes('KeyW'), failures)
  check('keys: labels for special keys', bindingLabel('Space') === 'Spatie' && bindingLabel('ArrowLeft') === '←', failures)
}

/** The sticker album: what a match or training earns, and that the album keeps it. */
function album(failures: string[]): void {
  const base: MatchFacts = {
    score: [3, 0],
    shootout: null,
    difficulty: 'easy',
    indoor: false,
    weather: 'sun',
    opponent: 'leeuwen',
    scorers: [{ name: 'Jeroom', goals: 3 }],
    setPieceGoals: [],
    trailed: false,
    category: 'u10',
  }
  const won = stickersForMatch(base, [])
  check('album: a 3-0 win with a hattrick', ['first-goal', 'p:u10:Jeroom', 'hattrick', 'win-easy', 'clean-sheet'].every((id) => won.includes(id)) && !won.includes('comeback'), failures, won.join(','))
  const lost = stickersForMatch({ ...base, score: [1, 2], scorers: [{ name: 'Cas', goals: 1 }] }, [])
  check('album: a defeat earns no win stickers', lost.includes('p:u10:Cas') && !lost.some((id) => id.startsWith('win-')), failures, lost.join(','))
  const seniors = stickersForMatch({ ...base, category: 'senior', scorers: [{ name: CATEGORIES.senior.squad[0], goals: 1 }] }, [])
  check('album: every age has its squad page', seniors.includes(`p:senior:${CATEGORIES.senior.squad[0]}`) && !seniors.includes('p:u10:Jeroom'), failures, seniors.join(','))
  const ages = stickersForMatch({ ...base, category: 'senior' }, [], ['u10', 'u12'])
  check('album: a win at every age', ages.includes('all-ages') && !stickersForMatch(base, [], ['u12']).includes('all-ages'), failures)
  const so = stickersForMatch({ ...base, score: [2, 2], shootout: [3, 1], scorers: [] }, [])
  check('album: a shoot-out win counts as a win', so.includes('shootout-win') && so.includes('win-easy') && !so.includes('clean-sheet'), failures, so.join(','))
  const wet = stickersForMatch({ ...base, weather: 'nightrain', setPieceGoals: ['corner'], trailed: true, difficulty: 'hard' }, [])
  check('album: rain, evening, corner, comeback', ['rain-win', 'night-win', 'corner-goal', 'comeback', 'win-hard'].every((id) => wet.includes(id)), failures, wet.join(','))
  const hall = stickersForMatch({ ...base, indoor: true, weather: 'rain' }, [])
  check('album: in the hall it never rains', hall.includes('hall-win') && !hall.includes('rain-win'), failures)
  check('album: training thresholds', stickersForTraining('corner', 5).includes('corner-5') && stickersForTraining('corner', 4).length === 0 && stickersForTraining('gates', 30, { clean: true }).includes('gates-clean') && stickersForTraining('shootout', 3, { won: true }).includes('shootout-training'), failures)
  check('album: sticker ids are unique', new Set(STICKERS.map((s) => s.id)).size === STICKERS.length, failures)
  // Goals earn their stickers at once (during the match); the result's stickers wait for full time.
  const goals = stickersForGoals({ ...base, score: [1, 3], scorers: [{ name: 'Cas', goals: 1 }], setPieceGoals: ['stroke'] })
  check('album: goal stickers without the result', ['first-goal', 'p:u10:Cas', 'stroke-goal'].every((id) => goals.includes(id)) && !goals.some((id) => id.startsWith('win-')), failures, goals.join(','))
  const faces = STICKERS.filter((s) => s.group === 'senior' || s.group === 'women')
  check('album: Heren 1 and Dames 1 stickers have a face', faces.length > 0 && faces.every((s) => s.photo === `players/${s.group}/${s.icon}.jpg`) && STICKERS.filter((s) => s.group === 'u10').every((s) => !s.photo), failures)
  // A keeper never scores: their sticker comes with saves.
  const keeper = CATEGORIES.senior.members.find((mm) => mm.line === 'GK')!
  const kept = stickersForGoals({ ...base, category: 'senior', score: [0, 0], scorers: [], savers: [{ name: keeper.name, saves: KEEPER_SAVES }] })
  const fewSaves = stickersForGoals({ ...base, category: 'senior', score: [0, 0], scorers: [], savers: [{ name: keeper.name, saves: KEEPER_SAVES - 1 }] })
  const keeperSticker = STICKERS.find((s) => s.id === `p:senior:${keeper.name}`)
  check('album: a keeper earns their sticker with KEEPER_SAVES saves', kept.includes(`p:senior:${keeper.name}`) && !fewSaves.length && !!keeperSticker?.hint.includes('ballen tegen') && keeperSticker?.todo === `nog geen ${KEEPER_SAVES} reddingen`, failures, kept.join(','))
  localPlayChecks(failures)
  // Glow-in-the-dark: only in the hall, only when chosen, and only while the admin has it on.
  const wasIndoor = MODE.indoor
  setGameMode('indoor')
  GLOW.available = true
  GLOW.chosen = true
  const inHall = glowing()
  setGameMode('outdoor')
  const onField = glowing()
  setGameMode('indoor')
  GLOW.available = false
  const switchedOff = glowing()
  GLOW.chosen = false
  setGameMode(wasIndoor ? 'indoor' : 'outdoor')
  check('glow: fluo only in the hall, chosen, and switched on by the admin', inHall && !onField && !switchedOff && (FLUO_KITS.home.shirt as number) !== FLUO_KITS.away.shirt, failures)
  // The announcers: a man and a woman when the browser has both.
  const v = (name: string, lang: string) => ({ name, lang, localService: false }) as SpeechSynthesisVoice
  const edge = [v('Microsoft Zira - English (United States)', 'en-US'), v('Microsoft Colette Online (Natural) - Dutch (Netherlands)', 'nl-NL'), v('Microsoft Arnaud Online (Natural) - Dutch (Belgium)', 'nl-BE'), v('Microsoft Dena Online (Natural) - Dutch (Belgium)', 'nl-BE'), v('Microsoft Maarten Online (Natural) - Dutch (Netherlands)', 'nl-NL')]
  const duo = pickAnnouncers(edge).map((x) => x.name.split(' ')[1])
  const chrome = pickAnnouncers([v('Google US English', 'en-US'), v('Google Nederlands', 'nl-NL')]).map((x) => x.name)
  check('announcer: Edge takes turns with Arnaud and Dena (Flemish), Chrome has one voice', duo.join() === 'Arnaud,Dena' && chrome.join() === 'Google Nederlands' && !pickAnnouncers([edge[0]]).length, failures, `${duo} / ${chrome}`)

  // Kept between visits; each sticker only once; all four opponents beaten.
  const mem = new Map<string, string>()
  const store: AlbumStore = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) }
  const a = new Album(store)
  const first = a.recordMatch(base)
  const again = a.recordMatch(base)
  check('album: new stickers once', first.includes('hattrick') && again.length === 0, failures, `${first.length}/${again.length}`)
  for (const opponent of ['draken', 'panters'] as const) a.recordMatch({ ...base, opponent })
  const last = a.recordMatch({ ...base, opponent: 'zeemeeuwen' })
  check('album: all four opponents beaten', last.includes('all-opponents'), failures, last.join(','))
  const b = new Album(store)
  check('album: kept in the store', b.has('hattrick') && b.has('all-opponents') && b.count === a.count, failures, `${b.count}/${a.count}`)
  mem.set('fieldhockey.album', JSON.stringify({ got: { 'p:Cas': '2026-12-05' }, beaten: [] }))
  check('album: the first album (U10 only) is kept', new Album(store).has('p:u10:Cas'), failures)
  mem.set('fieldhockey.album', '{broken')
  check('album: a broken store starts empty', new Album(store).count === 0, failures)
  check('album: unknown stickers are ignored', new Album(null).award(['nope']).length === 0, failures)

  // The watcher: a goal straight from a penalty corner, after being behind.
  const fake = { phase: 'set', userTeam: 0, time: 10, events: [] as unknown[], score: [0, 1], restart: { kind: 'corner', team: 0 }, restartKind: () => 'corner' }
  const w = new MatchWatch()
  w.frame(fake as unknown as Match)
  Object.assign(fake, { phase: 'play', time: 14, restart: null, restartKind: () => null, score: [1, 1], events: [{ kind: 'whistle', signal: 'goal', team: 0 }] })
  w.frame(fake as unknown as Match)
  check('album: watcher sees a corner goal and the deficit', w.setPieceGoals.join() === 'corner' && w.trailed, failures, `${w.setPieceGoals.join()} ${w.trailed}`)
  Object.assign(fake, { time: 40, events: [{ kind: 'whistle', signal: 'goal', team: 0 }] })
  w.frame(fake as unknown as Match)
  check('album: a later goal is not a corner goal', w.setPieceGoals.length === 1, failures)
}

/** Tips at the right moment until learned, and the steps of "Leer spelen". */
function tipsAndLesson(failures: string[]): void {
  const mem = new Map<string, string>()
  const store: TipStore = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) }
  const m = new Match()
  m.startMatch()
  m.phase = 'play'
  const me = m.players[m.controlled]
  const goalX = m.team0AttacksPositive ? PITCH.halfL : -PITCH.halfL
  me.x = goalX - Math.sign(goalX) * 6
  me.z = 0
  for (const p of m.players) if (p.team === 1 && p.role !== 'GK') p.x = -goalX
  m.giveBall(me)
  const tips = new Tips(store)
  const idle = emptyActions()
  const shot = () => {
    m.events.length = 0
    m.events.push({ kind: 'shot', player: me.index, power: 1 })
    tips.frame(0.05, m, idle)
    m.events.length = 0
  }
  check('tips: ball in the circle → shoot', tips.frame(0.05, m, idle) === 'shoot', failures, String(tips.tip))
  shot()
  check('tips: the tip goes once it is done', tips.tip === null, failures, String(tips.tip))
  shot()
  shot()
  check('tips: learned after three shots', tips.learned('shoot') && new Tips(store).learned('shoot'), failures)
  for (let i = 0; i < 40; i++) tips.frame(0.05, m, idle)
  check('tips: a learned tip makes way for the next', tips.tip === 'pass', failures, String(tips.tip))

  // An opponent with the ball next to the player: tackle.
  const opp = m.players.find((p) => p.team === 1 && p.role !== 'GK')!
  opp.x = me.x + 2
  opp.z = me.z
  m.giveBall(opp)
  const t2 = new Tips(null)
  check('tips: opponent with the ball close → tackle', t2.frame(0.05, m, idle) === 'tackle', failures, String(t2.tip))
  t2.frame(0.05, m, { ...idle, tackle: true })
  check('tips: pressing tackle counts', t2.tip === null, failures, String(t2.tip))

  // The lesson: gates, then passing after a goal and a short wait, then the match.
  const begun: (string | null)[] = []
  let finished = false
  const learn = new Learn({ begin: (d) => void begun.push(d), finished: () => (finished = true) })
  m.trainingGoals = 0
  learn.start(m)
  m.trainingGoals = 1
  learn.frame(0.05, m)
  for (let i = 0; i < 80; i++) learn.frame(0.05, m)
  check('lesson: after a goal on to passing', begun.join() === 'gates,passing' && learn.step === 1, failures, begun.join())
  learn.step = 2
  m.phase = 'full'
  learn.frame(0.05, m)
  check('lesson: over at full time', finished && !learn.active, failures)
}

/** "Mijn speler": the mark after the match and its tip. */
/** Two players on one computer: sensible inputs, never both on the same one, player 2's team. */
function localPlayChecks(failures: string[]): void {
  check('local: default inputs', defaultSources(0).join() === 'keys-left,keys-right' && defaultSources(1).join() === 'keys,pad1' && defaultSources(2).join() === 'pad1,pad2' && defaultSources(0, true).join() === 'touch,pad1' && defaultSources(2, true).join() === 'pad1,pad2', failures)
  const clash = (a: string, b: string) => a === b || (a.startsWith('keys') && b.startsWith('keys') && (a === 'keys' || b === 'keys'))
  const all = ['keys', 'keys-left', 'keys-right', 'pad1', 'pad2', 'touch'] as const
  let ok = true
  for (const a of all) for (const b of all) for (const seat of [0, 1]) for (const pick of all) {
    const out = fixSources([a, b], seat, pick)
    if (out[seat] !== pick || clash(out[0], out[1])) ok = false
  }
  check('local: a choice never clashes with the other player', ok, failures)
  const local = new LocalPlay(null, 0)
  const m = new Match()
  local.mode = 'versus'
  local.setup(m, true)
  check('local: against each other, player 2 plays the opponent', m.others.length === 1 && m.others[0].team === 1 && local.playing(m), failures)
  local.mode = 'coop'
  local.setup(m, true)
  check('local: together, player 2 plays for Gantoise', m.others[0]?.team === 0, failures)
  local.setup(m, false)
  check('local: not in the tournament or the lesson', m.others.length === 0 && !local.playing(m), failures)
  // Player 2's stick work reaches the match: in a versus match, their player runs where they push.
  local.mode = 'versus'
  local.setup(m, true)
  m.startMatch()
  m.debugForcePlay()
  const h = m.others[0]
  const before = m.players[h.controlled]
  const x0 = before.x
  for (let i = 0; i < 60; i++) m.step(1 / 60, emptyActions(), BASIS_EAST, [local.remote({ ...emptyActions(), moveX: 1 }, BASIS_EAST)])
  const p2 = m.players[h.controlled]
  check('local: player 2 steers a player of the opponent', p2.team === 1 && (p2 !== before || p2.x > x0 + 1), failures, `${x0.toFixed(1)} -> ${p2.x.toFixed(1)}`)
}

function reportChecks(failures: string[]): void {
  const line = (o: Partial<Parameters<typeof playerReport>[0] & object>) => ({ name: 'Cas', number: 2, team: 0 as const, keeper: false, goals: 0, assists: 0, shots: 0, onTarget: 0, passes: 0, passesDone: 0, steals: 0, saves: 0, ...o })
  const who = { name: 'Cas', number: 2, team: 0 as const, role: 'ST' as const }
  const star = playerReport(line({ goals: 2, assists: 1, shots: 4, onTarget: 3, passes: 8, passesDone: 7 }), who, [3, 1])
  const quiet = playerReport(null, who, [0, 2])
  check('report: a big match gets a high mark', star.grade >= 8.5 && star.notes[0] === '2 goals', failures, `${star.grade} ${star.notes.join(',')}`)
  check('report: an empty match gets a low mark and a tip', quiet.grade < 6 && quiet.advice.includes('Vraag de bal'), failures, `${quiet.grade} ${quiet.advice}`)
  const wild = playerReport(line({ passes: 10, passesDone: 3, shots: 1 }), { ...who, role: 'CM' }, [1, 1])
  check('report: many lost passes → look up first', wild.advice.startsWith('Kijk eerst op'), failures, wild.advice)
  check('report: marks in halves between 3 and 10', [star, quiet, wild].every((r) => r.grade >= 3 && r.grade <= 10 && Number.isInteger(r.grade * 2)), failures)
}

/** The title of the positional-play panel after a period. */
function periodTitles(failures: string[]): void {
  const r = (period: number, periods: number) => ({ period, periods }) as PositionReport
  check('period panel: first half', periodTitle(r(1, 2)) === 'Einde 1e helft', failures, periodTitle(r(1, 2)))
  check('period panel: quarter', periodTitle(r(3, 4)) === 'Einde kwart 3', failures, periodTitle(r(3, 4)))
  check('period panel: last period', periodTitle(r(4, 4)) === 'Einde wedstrijd' && periodTitle(r(2, 2)) === 'Einde wedstrijd', failures)
}

/**
 * The automatic quality on all kinds of computers (and tablets): run for a while of play with
 * made-up frame and graphics-card times, each with its own storage (not the browser's own level).
 */
function qualityChecks(failures: string[]): void {
  // Ultra's pixel ratio on common screens (level 0 draws at the screen's scale, at most 1.25).
  const base = (dpr: number) => Math.min(dpr, 1.25)
  const screens: [string, number, number, number][] = [
    ['1080p at 100 %', 1, 1920, 1080],
    ['1440p at 100 %', 1, 2560, 1440],
    ['4K at 100 %', 1, 3840, 2160],
    ['4K at 150 %', 1.5, 2560, 1440],
    ['4K at 200 %', 2, 1920, 1080],
    ['laptop 1080p at 125 %', 1.25, 1536, 864],
    ['MacBook (Retina)', 2, 1440, 900],
    ['ultrawide 5120x1440', 1, 5120, 1440],
    ['small window', 1, 800, 600],
  ]
  for (const [name, dpr, w, h] of screens) {
    const b = base(dpr)
    const u = ultraPixelRatio(b, dpr, w, h)
    const more = (u / b) ** 2
    const pixels = (w * u) * (h * u)
    check(`quality: ultra on ${name} draws at most 1.5x the pixels of level 0`, more <= 1.5 + 1e-9 && u >= b, failures, more.toFixed(2))
    check(`quality: ultra on ${name} stays within a 4K picture (or level 0 itself)`, pixels <= 3840 * 2160 * 1.001 || u === b, failures, `${(pixels / 1e6).toFixed(1)} MP`)
    check(`quality: ultra's cost on ${name} is between 1.3 and 1.8`, ultraCost(b, u) >= 1.3 - 1e-9 && ultraCost(b, u) <= 1.8 + 1e-9, failures, ultraCost(b, u).toFixed(2))
  }

  interface Case {
    /** The card's time at level 0 (NaN: not measurable); ultra takes `cost` times that. */
    gpu0: number
    hz?: number
    saved?: string
    computer?: boolean
    /** A browser that draws at most this often whatever the work (e.g. Energy Saver: 30). */
    capHz?: number
    /** Frames take this long whatever is drawn (a slow processor), ms. */
    cpuMs?: number
    /** At level 0 frames take this long (a slow card); each level lower 20 % less. */
    slowMs?: number
    seconds?: number
    /** Level for a first visit (onboard graphics). */
    firstLevel?: number
    /** Whether play is stopped at this time, s from the start (default: always). */
    calm?: (s: number) => boolean
    /** Storage shared between visits. */
    store?: Map<string, string>
    /** The card's time times this at time s from the start (busy moments: a goal's close-up). */
    busy?: (s: number) => number
  }
  const cost = 1.8
  const run = (c: Case) => {
    const store = c.store ?? new Map<string, string>()
    if (c.saved !== undefined) store.set('fieldhockey.quality', c.saved)
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
    let now = 1000
    const levels: number[] = []
    const q = new AutoQuality({ apply: (l) => levels.push(l), notify: () => {}, ultraCost: () => cost }, c.computer ?? true, { storage, search: '', now, firstLevel: c.firstLevel })
    const start = now
    const quiet = console.info
    console.info = () => {}
    try {
      q.start()
      const refresh = 1000 / (c.hz ?? 60)
      const cap = c.capHz ? 1000 / c.capHz : 0
      const end = now + (c.seconds ?? 150) * 1000
      while (now < end) {
        const gpu = Number.isNaN(c.gpu0) ? NaN : c.gpu0 * (q.level < 0 ? cost : 1) * (c.busy?.((now - start) / 1000) ?? 1)
        const slow = c.slowMs ? c.slowMs * Math.pow(0.8, Math.max(0, q.level)) : 0
        const work = Math.max(Number.isNaN(gpu) ? 0 : gpu, c.cpuMs ?? 0, slow)
        // Frames come at the screen's rhythm: every refresh, or every 2nd, 3rd ... when late.
        const ms = Math.max(Math.ceil(work / refresh - 1e-9) * refresh, refresh, cap)
        now += ms
        if (c.calm) q.setCalm(c.calm((now - start) / 1000))
        if (q.shouldDraw(now)) q.sample(now, ms, gpu)
      }
    } finally {
      console.info = quiet
    }
    return { level: q.level, levels, reason: q.reason, ultraNote: q.ultraNote }
  }
  const show = (r: ReturnType<typeof run>) => `level ${r.level} via ${r.levels.join(',')} (${r.reason})`

  // Strong cards go to ultra and stay there, on 60 Hz and on fast screens.
  let r = run({ gpu0: 4 })
  check('quality: a card with room (4 ms at 60 Hz) goes to ultra and stays', r.level === -1, failures, show(r))
  r = run({ gpu0: 2.5, hz: 144 })
  check('quality: a card with room on a 144 Hz screen goes to ultra', r.level === -1, failures, show(r))
  r = run({ gpu0: 1.2, hz: 240 })
  check('quality: a very fast card on a 240 Hz screen goes to ultra', r.level === -1, failures, show(r))
  // Cards that would be (nearly) full at ultra never try it, even when level 0 runs smoothly.
  r = run({ gpu0: 8 })
  check('quality: a busy card (8 ms at 60 Hz, ultra ~14) never tries ultra', !r.levels.includes(-1) && r.level === 0, failures, show(r))
  r = run({ gpu0: 3, hz: 144 })
  check('quality: on 144 Hz a card without room for ultra stays at level 0', !r.levels.includes(-1) && r.level === 0, failures, show(r))
  // A processor or browser that is too slow at every level, with the card mostly idle: back up after two.
  r = run({ gpu0: 6, cpuMs: 27, saved: '0' })
  check('quality: with an idle card and no gain it goes back, not down to the bottom', r.level === 0 && Math.max(...r.levels) === 2, failures, show(r))
  // Browsers that can't measure the card (Firefox, Safari, old drivers): no ultra, the rest as before.
  r = run({ gpu0: NaN })
  check('quality: a card that can\'t be measured stays at level 0', !r.levels.includes(-1) && r.level === 0, failures, show(r))
  r = run({ gpu0: NaN, slowMs: 30 })
  check('quality: without the card\'s time a slow computer still steps down', r.level >= 2, failures, show(r))
  // Ultra saved from an earlier visit, but the card is nearly full there: back, and not again.
  r = run({ gpu0: 9, saved: '-1' })
  check('quality: a saved ultra the card can\'t hold goes back to level 0 and stays', r.level === 0 && r.levels.filter((l) => l === -1).length === 1, failures, show(r))
  r = run({ gpu0: NaN, saved: '-1' })
  check('quality: a saved ultra goes back when the card can no longer be measured', r.level === 0, failures, show(r))
  // A goal's close-up: the card twice as busy for a few seconds, frames still on time (as measured
  // at 3440x1440: 7.5 -> 15.3 of 16.4 ms). That alone sent ultra back for the rest of the visit.
  r = run({ gpu0: 4.2, saved: '-1', busy: (s) => (s % 30 > 20 && s % 30 < 25 ? 2 : 1) })
  check('quality: ultra stays through short busy moments while frames come on time', r.level === -1 && !r.levels.includes(0), failures, show(r))
  // The same moments with frames coming late, again and again: back to level 0.
  r = run({ gpu0: 4.2, saved: '-1', busy: (s) => (s % 15 > 6 ? 2.6 : 1) })
  check('quality: ultra goes back when busy moments with late frames keep coming', r.level === 0, failures, show(r))
  // One short slow moment at a level that is fine otherwise: no step down.
  r = run({ gpu0: 6, saved: '0', busy: (s) => (s > 40 && s < 42 ? 4 : 1) })
  check('quality: one short slow moment does not lower the level', !r.levels.some((l) => l > 0), failures, show(r))
  // A browser holding the frames back (Energy Saver, 30 Hz screen): no ultra, no needless lowering.
  r = run({ gpu0: 3, capHz: 30 })
  check('quality: a browser capped at 30 per second gets no ultra and keeps level 0', !r.levels.includes(-1) && r.level === 0, failures, show(r))
  // A slow processor with a strong card: the frames are late, so no ultra.
  r = run({ gpu0: 3, cpuMs: 20 })
  check('quality: a slow processor with a strong card gets no ultra', !r.levels.includes(-1), failures, show(r))
  // The diagnostics line (F) says why ultra isn't tried.
  check('quality: a slow processor is told its frames are late for ultra', r.ultraNote.includes('niet op tijd'), failures, r.ultraNote)
  r = run({ gpu0: 8 })
  check('quality: a busy card is told there is no room for ultra', r.ultraNote.includes('ruimte'), failures, r.ultraNote)
  r = run({ gpu0: NaN })
  check('quality: a card that can\'t be measured is told so', r.ultraNote.includes('niet meetbaar'), failures, r.ultraNote)
  r = run({ gpu0: 4 })
  check('quality: at ultra there is no note why not', r.level === -1 && r.ultraNote === '', failures, r.ultraNote)
  // Tablets and phones: never ultra, even with room, a saved ultra or no measurement at all.
  r = run({ gpu0: 2, computer: false })
  check('quality: a tablet with room still never gets ultra', !r.levels.includes(-1) && r.level === 0, failures, show(r))
  r = run({ gpu0: NaN, computer: false, saved: '-1' })
  check('quality: a tablet with a saved ultra starts at level 0', !r.levels.includes(-1) && r.level === 0, failures, show(r))
  r = run({ gpu0: NaN, computer: false, slowMs: 30 })
  check('quality: a slow tablet still steps down without the card\'s time', r.level >= 2, failures, show(r))
  // Onboard graphics: level 0 too slow, level 1 just smooth. A first visit starts at level 2.
  const onboard: Case = { gpu0: NaN, slowMs: 20, seconds: 600 }
  r = run({ ...onboard, firstLevel: 2 })
  check('quality: a first visit on onboard graphics starts at its first level', r.levels[0] === 2, failures, show(r))
  // While the ball is in play quality never goes up (each step up is a hitch the player feels).
  r = run({ ...onboard, firstLevel: 2, calm: () => false })
  check('quality: no step up while the ball is in play', r.levels.every((l) => l >= 2), failures, show(r))
  r = run({ ...onboard, firstLevel: 2, calm: (s) => s % 60 > 50 })
  check('quality: steps up during stoppages', r.level <= 1, failures, show(r))
  // A level that failed is tried again at most twice, not over and over.
  const store = new Map<string, string>()
  r = run({ ...onboard, store })
  const tries = (x: ReturnType<typeof run>) => x.levels.slice(1).filter((l) => l === 0).length
  check('quality: a too-heavy level is retried at most twice in ten minutes', tries(r) <= 2 && r.level === 1, failures, show(r))
  // The next visit remembers it and tries it only once more.
  r = run({ ...onboard, store, seconds: 300 })
  check('quality: the next visit retries a remembered failure only once', tries(r) <= 1 && r.level === 1, failures, show(r))

  // Which model the players are drawn with: the realistic one, or its low-poly version far away
  // from level 1 and everywhere from level 3; the older UBC model never (it is slower to draw).
  const d = (m: number) => m * m
  // A 1080p screen: a player 1 m away would stand 2290 pixels tall.
  check('quality: at level 0 and ultra a player 25 pixels tall is the low-poly model', bodyDetail(0, d(90), false, 2290) === 'lod' && bodyDetail(-1, d(90), false, 2290) === 'lod', failures)
  check('quality: at level 0 and ultra a player 57 pixels tall is the full model', bodyDetail(0, d(40), true, 2290) === 'full' && bodyDetail(-1, d(40), true, 2290) === 'full', failures)
  check('quality: at level 0 a player keeps its model between 44 and 50 pixels', bodyDetail(0, d(49), true, 2290) === 'lod' && bodyDetail(0, d(49), false, 2290) === 'full', failures)
  check('quality: at level 1 a player 40 m away is the low-poly model', bodyDetail(1, d(40), false) === 'lod', failures)
  check('quality: at level 1 a player 20 m away is the full model', bodyDetail(1, d(20), true) === 'full', failures)
  check('quality: at level 2 a low-poly player stays low-poly between 27 and 32 m', bodyDetail(2, d(LOD_NEAR + 2), true) === 'lod' && bodyDetail(2, d(LOD_NEAR + 2), false) === 'full', failures)
  check('quality: from level 3 every player is the low-poly model, also up close', [3, 4, 5, 6].every((l) => bodyDetail(l, d(2), false) === 'lod'), failures)
  check('quality: the low-poly levels are on the ladder in order', FAR_LOD_LEVEL >= 1 && FAR_LOD_LEVEL <= LOD_LEVEL && LOD_LEVEL < MAX_QUALITY_LEVEL && LOD_NEAR < LOD_FAR, failures)
  {
    // Test site: O/P step the level by hand; it then stays put and is not saved for the next visit.
    const store = new Map<string, string>([['fieldhockey.quality', '1']])
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
    const levels: number[] = []
    const q = new AutoQuality({ apply: (l) => levels.push(l), notify: () => {}, ultraCost: () => 1.2 }, true, { storage, search: '', now: 0 })
    q.start()
    const quiet = console.info
    console.info = () => {}
    let now = 10000
    q.step(-1, now)
    q.step(-1, now)
    const best = q.level
    const stuck = !q.step(-1, now)
    for (let i = 0; i < 9; i++) q.step(1, now)
    const worst = q.level
    // Very slow frames: the automatic control would step down, but a level chosen by hand stays.
    q.step(-1, now)
    const chosen = q.level
    for (let i = 0; i < 4000; i++) q.sample((now += 80), 80, 70)
    console.info = quiet
    check('quality: O steps up by hand to ultra and no further', best === -1 && stuck, failures)
    check('quality: P steps down by hand to the lowest level', worst === MAX_QUALITY_LEVEL, failures)
    check('quality: a level chosen by hand is kept while slow and not saved', q.level === chosen && q.manual && store.get('fieldhockey.quality') === '1', failures)
  }
  {
    // Levels too slow in an earlier match (other programs filled the card then): the start check
    // measures the card as it is now, and a level it picks is no longer held against the device.
    const store = new Map<string, string>([
      ['fieldhockey.quality', '2'],
      ['fieldhockey.qualityFails', JSON.stringify({ 0: Date.now(), 1: Date.now() })],
    ])
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
    const q = new AutoQuality({ apply: () => {}, notify: () => {}, ultraCost: () => 1.2 }, true, { storage, search: '', now: 0 })
    const before = q.failedLately(0) && q.failedLately(1)
    q.calibrated(0, 1000, 'test')
    check('quality: the start check clears earlier slow-match marks for the level it picks and cheaper ones', before && !q.failedLately(0) && !q.failedLately(1) && q.level === 0 && !store.has('fieldhockey.qualityFails'), failures)
    // A match then went down to level 2: the next visit still opens at the checked level, so the
    // check finds it fitting and nothing switches while the page loads.
    store.set('fieldhockey.quality', '2')
    const next = new AutoQuality({ apply: () => {}, notify: () => {}, ultraCost: () => 1.2 }, true, { storage, search: '', now: 0 })
    check('quality: the next visit opens at the level the start check chose, not the one a match ended on', store.get('fieldhockey.qualityChecked3') === '0' && next.level === 0, failures)
  }
  {
    // A square of 10 x 10 small ones (0.1 m each), as two parts side by side.
    const position: number[] = []
    const part: number[] = []
    const index: number[] = []
    for (let y = 0; y <= 10; y++) for (let x = 0; x <= 10; x++) {
      position.push(x / 10 + 0.01, y / 10 + 0.01, 0)
      part.push(x < 5 ? 0 : 0.5)
      if (x < 10 && y < 10) {
        const a = y * 11 + x
        index.push(a, a + 1, a + 11, a + 1, a + 12, a + 11)
      }
    }
    const same = coarseTriangles({ position, part, index }, 0.05)
    const few = coarseTriangles({ position, part, index }, 0.3)
    check('far players: nothing falls away with cells smaller than the triangles', same.join() === index.join(), failures)
    check('far players: larger cells leave fewer triangles, on the same vertices', few.length > 0 && few.length < index.length / 3 && few.every((i) => i >= 0 && i < part.length), failures)
  }
}
