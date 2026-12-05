import type { Match } from '../sim/match'
import { inCircle } from '../sim/pitch'
import { attacksPositive } from '../sim/player'
import type { InputActions } from '../sim/types'

/**
 * Tips at the right moment instead of a list of all keys: one short tip when it is useful ("hold to
 * shoot" with the ball in the circle, "tackle" when an opponent with the ball is close). Once the
 * player has done it a few times, that tip is learned and does not come back. What was learned is
 * kept on this device. "Leer spelen" shows the tips again, learned or not.
 */

export type TipId = 'move' | 'pass' | 'shoot' | 'lift' | 'tackle' | 'switch' | 'sprint' | 'setpiece' | 'call'

/** How often something must be done before its tip is learned. */
const LEARN_AFTER: Record<TipId, number> = { move: 1, pass: 3, shoot: 3, lift: 2, tackle: 3, switch: 2, sprint: 1, setpiece: 2, call: 2 }

/** A tip stays at least this long (seconds), unless it was done. */
const MIN_SHOW = 2.5
/** Quiet time between two tips. */
const GAP = 1.2

const KEY = 'fieldhockey.tips'

export interface TipStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function browserStore(): TipStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const dist = (ax: number, az: number, bx: number, bz: number): number => Math.hypot(ax - bx, az - bz)

export class Tips {
  /** Show every tip again, learned or not ("Leer spelen"). */
  force = false
  private used: Partial<Record<TipId, number>> = {}
  private current: TipId | null = null
  private shownFor = 0
  private quiet = 0
  private moved = 0
  private sprinted = 0
  private playTime = 0
  private wasSet = false
  /** The tip on screen was just done. */
  private hit = false

  constructor(private readonly store: TipStore | null = browserStore()) {
    try {
      const raw = JSON.parse(store?.getItem(KEY) ?? 'null') as Record<string, unknown> | null
      if (raw && typeof raw === 'object') {
        for (const id of Object.keys(LEARN_AFTER) as TipId[]) if (typeof raw[id] === 'number') this.used[id] = raw[id] as number
      }
    } catch {
      // Start again.
    }
  }

  learned(id: TipId): boolean {
    return (this.used[id] ?? 0) >= LEARN_AFTER[id]
  }

  /** All tips learned (the player knows the game). */
  get allLearned(): boolean {
    return (Object.keys(LEARN_AFTER) as TipId[]).every((id) => this.learned(id))
  }

  /** Forget what was learned: all tips come back. */
  reset(): void {
    this.used = {}
    this.save()
  }

  /** The tip on screen now. */
  get tip(): TipId | null {
    return this.current
  }

  /**
   * One frame of play (not in the menu or a replay): note what the player did, and pick the tip to
   * show. Returns the tip on screen, or null.
   */
  frame(dt: number, m: Match, actions: InputActions): TipId | null {
    this.notice(dt, m, actions)
    if (this.current) {
      this.shownFor += dt
      const done = this.hit || (!this.force && this.learned(this.current))
      if (done || (this.shownFor >= MIN_SHOW && this.wanted(m) !== this.current)) {
        this.current = null
        this.quiet = GAP
      }
      return this.current
    }
    this.quiet -= dt
    if (this.quiet > 0) return null
    const next = this.wanted(m)
    if (next) {
      this.current = next
      this.shownFor = 0
      this.hit = false
    }
    return this.current
  }

  /** Hide the tip at once (menu, replay, end of the match). */
  clear(): void {
    this.current = null
    this.quiet = GAP
  }

  private count(id: TipId, n = 1): void {
    if (id === this.current) this.hit = true
    const before = this.learned(id)
    this.used[id] = (this.used[id] ?? 0) + n
    if (!before) this.save()
  }

  /** What the player did this frame. */
  private notice(dt: number, m: Match, a: InputActions): void {
    const moving = Math.abs(a.moveX) + Math.abs(a.moveY) > 0.3
    if (m.phase === 'play') this.playTime += dt
    if (moving && !this.learned('move')) {
      this.moved += dt
      if (this.moved >= 1.5) this.count('move')
    }
    if (moving && a.sprint && !this.learned('sprint')) {
      this.sprinted += dt
      if (this.sprinted >= 1) this.count('sprint')
    }
    if (a.switchPlayer) this.count('switch')
    if (a.tackle) this.count('tackle')
    const me = m.controlled
    for (const e of m.events) {
      if (e.player !== me) continue
      if ((e.kind === 'pass' || e.kind === 'shot') && (e.lift ?? 0) > 0.3) this.count('lift')
      else if (e.kind === 'pass') this.count('pass')
      else if (e.kind === 'shot') this.count('shoot')
      if ((e.kind === 'pass' || e.kind === 'shot') && this.wasSet) this.count('setpiece')
      if (e.kind === 'call') this.count('call')
    }
    this.wasSet = m.phase === 'set' && m.restart !== null && m.restart.team === m.userTeam && m.taker === me
  }

  private open(id: TipId): boolean {
    return this.force || !this.learned(id)
  }

  /** The most useful tip for this moment, if it is still to be learned. */
  private wanted(m: Match): TipId | null {
    const me = m.players[m.controlled]
    if (!me) return null
    if (m.phase === 'set' && m.restart?.team === m.userTeam && m.taker === me.index) return this.open('setpiece') ? 'setpiece' : null
    if (m.phase !== 'play') return null
    const ball = m.ball
    const carrier = ball.carrier !== null ? m.players[ball.carrier] : null
    if (carrier === me) {
      const forward = attacksPositive(me.team, m.team0AttacksPositive)
      if (inCircle(me.x, me.z, forward) && me.role !== 'GK') return this.open('shoot') ? 'shoot' : this.open('pass') ? 'pass' : null
      // The gates: alone with the ball, nobody to pass to.
      if (m.training && !m.session) return this.open('move') && this.playTime > 1 && Math.hypot(me.vx, me.vz) < 0.5 ? 'move' : null
      const blocked = m.players.some((p) => p.team !== me.team && !m.parked.has(p.index) && dist(p.x, p.z, me.x, me.z) < 2.6 && (p.x - me.x) * (forward ? 1 : -1) > 0)
      if (blocked && this.open('lift')) return 'lift'
      return this.open('pass') ? 'pass' : null
    }
    if (carrier && carrier.team !== me.team && dist(carrier.x, carrier.z, me.x, me.z) < 5 && this.open('tackle')) return 'tackle'
    // "Mijn speler": a team-mate has the ball; ask for it.
    if (m.locked && carrier && carrier.team === me.team && carrier.role !== 'GK') return this.open('call') ? 'call' : null
    const mine = dist(ball.x, ball.z, me.x, me.z)
    if (!carrier || carrier.team !== me.team) {
      const closer = m.players.some((p) => p.team === me.team && p !== me && p.role !== 'GK' && !m.parked.has(p.index) && dist(ball.x, ball.z, p.x, p.z) < mine - 10)
      if (closer && mine > 16 && !m.locked && this.open('switch')) return 'switch'
    }
    if (mine > 15 && me.stamina > 0.6 && this.open('sprint')) return 'sprint'
    if (this.playTime > 2 && this.open('move') && Math.hypot(me.vx, me.vz) < 0.5) return 'move'
    return null
  }

  private save(): void {
    try {
      this.store?.setItem(KEY, JSON.stringify(this.used))
    } catch {
      // Not kept: the tips come back next time.
    }
  }
}
