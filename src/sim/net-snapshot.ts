import type { Identity } from './player'
import type { StatsSummary } from './stats'
import type { PhaseKind, TeamId } from './types'
import type { SimEvent } from './events'
import type { Match } from './match'

/*
 * Multiplayer: the host runs the match and sends its state to the guests about 20 times a second;
 * a guest draws what it receives.
 */

/** The match state the host sends to the guest in multiplayer (about 20 times a second). */
export interface NetSnapshot {
  /** Per player: x, z, facing, vx, vz, hasBall, stamina, exhausted, retrap. */
  p: number[]
  /** Per player: name, number, skin. */
  id: (string | number)[]
  /** Players sitting out (indoor 6 against 6, training). */
  pk: number[]
  /** Ball: x, y, z, vx, vy, vz, carrier (-1 = loose). */
  b: number[]
  s: [number, number]
  q: number
  c: number
  ph: PhaseKind
  pt: number
  msg: string
  st: string
  sd: string
  stop: number
  /**
   * Humans in seat order (the host first): controlled, charging, shotPower, passCharging,
   * passPower, lift, team. An empty entry is a seat whose player left during the match.
   */
  h: number[][]
  gt: TeamId
  sc: string
  t0: boolean
  mark: [number, number] | null
  bench: Identity[]
  benchOpp: Identity[]
  sub: string
  subAt: number
  time: number
  ev: SimEvent[]
  /** Players wearing a face mask (defending a penalty corner from the goal). */
  mk?: number[]
  /** AI shot wind-ups: player index, progress 0..1, ... (so the backswing shows on the other end). */
  w?: number[]
  /** Full time: the match statistics for the end screen. */
  sx?: StatsSummary
  /** The player who scored the last goal (index), for the celebration. */
  gs?: number
  /** Seconds into the walk-out, while it is on. */
  in?: number
}

/** Host: pack the state for the guest. `events` are the events since the last snapshot. */
export function makeSnapshot(m: Match, events: SimEvent[]): NetSnapshot {
  const r = (v: number) => Math.round(v * 100) / 100
  const p: number[] = []
  const id: (string | number)[] = []
  for (const q of m.players) {
    p.push(r(q.x), r(q.z), r(q.facing), r(q.vx), r(q.vz), q.hasBall ? 1 : 0, r(q.stamina), r(q.exhausted), r(q.retrap))
    id.push(q.name, q.number, q.skin)
  }
  const b = m.ball
  const hum = (c: number, ch: boolean, sp: number, pc: boolean, pp: number, l: number, team: TeamId) => [c, ch ? 1 : 0, r(sp), pc ? 1 : 0, r(pp), r(l), team]
  return {
    p,
    id,
    pk: [...m.parked],
    b: [r(b.x), r(b.y), r(b.z), r(b.vx), r(b.vy), r(b.vz), b.carrier ?? -1],
    s: [m.score[0], m.score[1]],
    q: m.quarter,
    c: r(m.clock),
    ph: m.phase,
    pt: r(m.phaseTime),
    msg: m.phase === 'set' ? m.setMessage : m.message,
    st: m.stopTitle,
    sd: m.stopDetail,
    stop: r(m.stopTime),
    h: [
      hum(m.controlled, m.charging, m.shotPower, m.passCharging, m.passPower, m.lift, 0),
      ...m.others.map((o) => (o.controlled >= 0 ? hum(o.controlled, o.charging, o.shotPower, o.passCharging, o.passPower, o.lift, o.team) : [])),
    ],
    gt: m.goalTeam,
    sc: m.scorer,
    t0: m.team0AttacksPositive,
    mark: m.restart && m.phase === 'set' ? [r(m.restart.x), r(m.restart.z)] : null,
    bench: m.bench,
    benchOpp: m.benchOpp,
    sub: m.subNotice,
    subAt: r(m.subNoticeAt),
    time: r(m.time),
    ev: events,
    mk: [...m.masked],
    w: [...m.windups].flatMap(([i, w]) => [i, r(1 - w.left / w.total)]),
    ...(m.phase === 'full' ? { sx: m.stats.summary(m.score) } : {}),
    ...(m.scorerIndex >= 0 ? { gs: m.scorerIndex } : {}),
    ...(m.intro ? { in: r(m.introClock) } : {}),
  }
}

/**
 * Guest: take over the host's state. The guest's own human (seat `seat`, 1 or more) is put in
 * the fields the HUD and camera read (`controlled`, `charging`, ...); the other humans go in
 * `others`. Returns the players whose identity changed (a substitute came on), so their models
 * can be rebuilt.
 */
export function applySnapshot(m: Match, s: NetSnapshot, seat = 1): number[] {
  const changed: number[] = []
  m.players.forEach((q, i) => {
    const o = i * 9
    q.x = s.p[o]
    q.z = s.p[o + 1]
    q.facing = s.p[o + 2]
    q.vx = s.p[o + 3]
    q.vz = s.p[o + 4]
    q.hasBall = s.p[o + 5] === 1
    q.stamina = s.p[o + 6]
    q.exhausted = s.p[o + 7]
    q.retrap = s.p[o + 8]
    const name = String(s.id[i * 3])
    const number = Number(s.id[i * 3 + 1])
    const skin = Number(s.id[i * 3 + 2])
    if (q.name !== name || q.number !== number || q.skin !== skin) {
      q.name = name
      q.number = number
      q.skin = skin
      changed.push(i)
    }
  })
  m.parked.clear()
  for (const i of s.pk ?? []) m.parked.add(i)
  m.masked.clear()
  for (const i of s.mk ?? []) m.masked.add(i)
  const b = m.ball
  ;[b.x, b.y, b.z, b.vx, b.vy, b.vz] = s.b
  b.carrier = s.b[6] < 0 ? null : s.b[6]
  m.score[0] = s.s[0]
  m.score[1] = s.s[1]
  m.quarter = s.q
  m.clock = s.c
  m.phase = s.ph
  m.phaseTime = s.pt
  m.message = s.msg
  m.stopTitle = s.st
  m.stopDetail = s.sd
  m.stopTime = s.stop
  const mine = s.h[seat]
  if (mine && mine.length) {
    m.controlled = mine[0]
    m.charging = mine[1] === 1
    m.shotPower = mine[2]
    m.passCharging = mine[3] === 1
    m.passPower = mine[4]
    m.lift = mine[5]
  }
  m.others = []
  s.h.forEach((e, k) => {
    if (k === seat || !e || !e.length) return
    // The host is always on team 0 (older snapshots have no team field).
    const team: TeamId = e[6] === 1 ? 1 : 0
    m.others.push({ controlled: e[0], team, charging: e[1] === 1, shotPower: e[2], passCharging: e[3] === 1, passPower: e[4], lift: e[5] })
  })
  m.goalTeam = s.gt
  m.scorer = s.sc
  m.scorerIndex = s.gs ?? -1
  m.intro = s.in !== undefined
  m.introClock = s.in ?? 0
  m.team0AttacksPositive = s.t0
  m.restart = s.mark ? { team: 0, kind: 'free', x: s.mark[0], z: s.mark[1], restrictCircle: false } : null
  m.bench = s.bench
  m.benchOpp = s.benchOpp
  m.subNotice = s.sub
  m.subNoticeAt = s.subAt
  m.shownWindups.clear()
  const w = s.w ?? []
  for (let k = 0; k + 1 < w.length; k += 2) m.shownWindups.set(w[k], w[k + 1])
  m.time = s.time
  m.receivedStats = s.sx ?? null
  for (const e of s.ev) m.events.push(e)
  return changed
}
