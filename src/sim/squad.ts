import { attacksPositive, gantoiseSquad, squadIdentity, type Identity, teamSize } from './player'
import { MODE, PITCH } from './pitch'
import { category } from './category'
import type { Player, Role, TeamId } from './types'
import type { Match } from './match'

/*
 * The players in a match: who plays (and who sits out in the hall), the line-up of both squads,
 * the rolling substitutions, and where everyone stands for a centre pass.
 */

/** Indoor: these positions sit out so 6 play. Youth parks 2; senioren park 5 of the 11. */
const PARKED_YOUTH: Role[] = ['LCB', 'CM']
const PARKED_SENIOR: Role[] = ['LCB', 'RCB', 'CM', 'LW', 'RW']

/** Seconds of match time between rolling substitutions (made at the next stoppage). */
export const SUB_INTERVAL = 60

/** The positions that sit out in the game form being played (in the hall fewer play). */
export function parkedRoles(): Role[] {
  const size = teamSize()
  const out = size - PITCH.onField
  if (out <= 0) return []
  return (size > 8 ? PARKED_SENIOR : PARKED_YOUTH).slice(0, out)
}

/** Does this position sit out in the game form being played? */
export function sitsOut(p: Player): boolean {
  return parkedRoles().includes(p.role)
}

/** The opponent's line-up for a new match: shuffled, as many names as this category's squad (at most 16). */
export function resetOpponentSquad(m: Match): void {
  const names = (category().girls ? m.opponent.girls : m.opponent.names).slice(0, gantoiseSquad().length)
  const order = names.map((_, i) => i)
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  m.benchOpp = []
  const slots = m.players.filter((p) => p.team === 1 && !m.parked.has(p.index))
  order.forEach((squadIndex, k) => {
    const id: Identity = { name: names[squadIndex], number: squadIndex + 1, skin: (squadIndex * 2 + 3) % 5 }
    if (k < slots.length) Object.assign(slots[k], id)
    else m.benchOpp.push(id)
  })
}

/** Where a player lines up for a centre pass: in their own half, opponents 5 m (3 m) from the ball. */
export function kickoffSpot(m: Match, p: Player): { x: number; z: number } {
  const attacksPos = attacksPositive(p.team, m.team0AttacksPositive)
  const defX = attacksPos ? -PITCH.halfL : PITCH.halfL
  const depth = Math.min(p.depth, 0.44)
  const x = defX + -defX * 2 * depth
  const z = p.lane * (attacksPos ? 1 : -1) * (PITCH.halfW - 4.2)
  return { x, z }
}

/** Parked players (indoor 6 against 6) wait off the field, out of sight. */
export function parkSpot(p: Player): { x: number; z: number } {
  return { x: -PITCH.halfL + 2 + p.index * 1.5, z: PITCH.halfW + 40 }
}

/** Everyone straight to their place for a centre pass (parked players off the field). */
export function teleportFormation(m: Match): void {
  for (const p of m.players) {
    const spot = m.parked.has(p.index) ? parkSpot(p) : kickoffSpot(m, p)
    p.x = spot.x
    p.z = spot.z
    p.vx = 0
    p.vz = 0
    p.facing = attacksPositive(p.team, m.team0AttacksPositive) ? 0 : Math.PI
    p.hasBall = false
    p.think = 0.6
    p.retrap = 0
  }
  m.ball.carrier = null
}

/** The first of these positions that is on the field (indoor some positions sit out). */
export function activeRole(m: Match, team: TeamId, roles: Role[]): Player {
  for (const role of roles) {
    const p = m.players.find((q) => q.team === team && q.role === role && !m.parked.has(q.index))
    if (p) return p
  }
  return m.players.find((q) => q.team === team && q.role !== 'GK' && !m.parked.has(q.index)) ?? m.playerByRole(team, 'GK')
}

/** Indoors fewer play than the shape has: the spare positions sit out. */
function parkForMode(m: Match): void {
  m.parked.clear()
  const roles = parkedRoles()
  for (const p of m.players) if (roles.includes(p.role)) m.parked.add(p.index)
}

/**
 * "Mijn speler": the position the user plays (the chosen one, or the nearest one on the field when
 * it sits out in the hall). Whoever lines up there is the user's player for the whole match.
 */
function placeMine(m: Match): void {
  m.mySlot = -1
  const role = m.myRole
  if (!role || m.others.length || m.spectate) return
  const open = m.players.filter((p) => p.team === 0 && !m.parked.has(p.index))
  const slot = open.find((p) => p.role === role) ?? open.find((p) => p.role === 'ST') ?? open.find((p) => p.role !== 'GK')
  if (slot) m.mySlot = slot.index
}

function shuffled<T>(list: T[]): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** The line a position belongs to. */
function lineOf(role: Role): Identity['line'] {
  if (role === 'GK') return 'GK'
  if (role === 'LB' || role === 'LCB' || role === 'RCB' || role === 'RB') return 'D'
  if (role === 'LM' || role === 'CM' || role === 'RM') return 'M'
  return 'A'
}

/** Players on the match sheet of a first team: 16 on the field, 12 in the hall. */
const MATCH_SHEET = { outdoor: 16, indoor: 12 }

/**
 * A first team (with keepers, defenders, midfielders and forwards): one of the keepers in goal,
 * everyone else on a position of their own line (or, when a line runs short, wherever a place is
 * free), and a few more on the bench. The rest of the squad is not on the match sheet this time.
 */
function lineUpFirstTeam(m: Match, slots: Player[]): void {
  const pool = shuffled(gantoiseSquad().map((_, i) => squadIdentity(i)))
  const take = (line: Identity['line']): Identity | undefined => {
    const k = pool.findIndex((id) => id.line === line)
    return k >= 0 ? pool.splice(k, 1)[0] : undefined
  }
  const open: Player[] = []
  for (const slot of slots) {
    const id = take(lineOf(slot.role))
    if (id) Object.assign(slot, id)
    else open.push(slot)
  }
  // A line with too few players: the places left go to whoever is left (never a keeper in the field).
  for (const slot of open) {
    const k = pool.findIndex((id) => id.line !== 'GK')
    if (k >= 0) Object.assign(slot, pool.splice(k, 1)[0])
  }
  const sheet = MODE.indoor ? MATCH_SHEET.indoor : MATCH_SHEET.outdoor
  m.bench = pool.filter((id) => id.line !== 'GK').slice(0, Math.max(0, sheet - slots.length))
}

/**
 * Line-up for a new match: the whole squad is shuffled, so the keeper and who starts on the
 * bench change every match. Everyone keeps their own shirt number. The first teams play on their
 * own lines (see `lineUpFirstTeam`). `keep`: both teams keep the players (and benches) they have,
 * drawn by the match behind the menu (see Match.startMatch).
 */
export function resetSquad(m: Match, keep = false): void {
  parkForMode(m)
  placeMine(m)
  m.stint.clear()
  m.sinceSub = 0
  m.subNotice = ''
  if (keep) return
  m.bench = []
  const slots = m.players.filter((p) => p.team === 0 && !m.parked.has(p.index))
  if (category().members.some((member) => member.line)) lineUpFirstTeam(m, slots)
  else {
    // The players on the field get the first names of the shuffled squad; the rest wait on the bench.
    shuffled(gantoiseSquad().map((_, i) => i)).forEach((squadIndex, k) => {
      const id = squadIdentity(squadIndex)
      if (k < slots.length) Object.assign(slots[k], id)
      else m.bench.push(id)
    })
  }
  resetOpponentSquad(m)
}

/**
 * Bring the bench players on for the outfield players who have been on longest.
 * The goalkeeper stays on. The newcomer takes over the leaver's position.
 */
export function makeSubs(m: Match): void {
  const swaps = [...subTeam(m, 0, m.bench), ...subTeam(m, 1, m.benchOpp).map((t) => `${m.opponent.short}: ${t}`)]
  m.sinceSub = 0
  if (swaps.length) {
    m.subNotice = swaps.join('   ')
    m.subNoticeAt = m.time
  }
}

/**
 * One team's rolling substitutions: the bench comes on for the outfield players on longest.
 * Who comes on is picked from the bench as it was before this stoppage: the players who go off
 * only join the bench afterwards, so nobody comes straight back on in the same stoppage (with
 * like-for-like changes the one who just went off was otherwise the only defender left to pick).
 */
function subTeam(m: Match, team: TeamId, bench: Identity[]): string[] {
  const key = (name: string) => `${team}:${name}`
  const outfield = m.players
    .filter((p) => p.team === team && p.role !== 'GK' && !m.parked.has(p.index) && p.index !== m.mySlot)
    .sort((a, b) => (m.stint.get(key(b.name)) ?? 0) - (m.stint.get(key(a.name)) ?? 0))
  const swaps: string[] = []
  const wentOff: Identity[] = []
  // At most two changes at a time (indoor the bench has four).
  const count = Math.min(bench.length, outfield.length, 2)
  for (let k = 0; k < count; k++) {
    const leaving = outfield[k]
    // A first team changes like for like: a defender for a defender, when one is on the bench.
    const same = leaving.line ? bench.findIndex((id) => id.line === leaving.line) : -1
    const coming = same >= 0 ? bench.splice(same, 1)[0] : bench.shift()
    if (!coming) break
    const left: Identity = { name: leaving.name, number: leaving.number, skin: leaving.skin, line: leaving.line }
    wentOff.push(left)
    m.stint.delete(key(left.name))
    Object.assign(leaving, coming)
    leaving.stamina = 1
    leaving.exhausted = 0
    m.stint.set(key(coming.name), 0)
    swaps.push(`${coming.name} ⇄ ${left.name}`)
    m.emit({ kind: 'sub', player: leaving.index, power: 0, team, name: left.name })
  }
  bench.push(...wentOff)
  return swaps
}
