import { teamShape } from './player'
import type { Player, Role, TeamId } from './types'
import { t as tr } from '../i18n/i18n'

/**
 * Team tactics: a formation (where each position stands in the team shape) and a playing style
 * (how high the team defends and how hard it goes after the ball). The user picks them for
 * Gantoise in the menu; the computer team plays its own (see teams.ts, `style`).
 *
 * A formation moves positions in the shape; the roles keep their own jobs (the striker stays the
 * outlet, the keeper stays in goal), so the computer players still know what to do.
 */
export type FormationId = 'standard' | 'attack' | 'defend'
export type StyleId = 'balanced' | 'press' | 'deep' | 'counter'

export interface Tactic {
  formation: FormationId
  style: StyleId
}

export const DEFAULT_TACTIC: Tactic = { formation: 'standard', style: 'balanced' }

type SlotMove = Partial<Record<Role, { depth: number; lane: number }>>

interface Formation {
  /** Name in the menu, per team size (8-a-side youth, 11-a-side senioren). */
  label: { 8: string; 11: string }
  blurb: string
  moves: { 8: SlotMove; 11: SlotMove }
  /** In possession the whole team moves this much further up (fraction of the field). */
  push: number
}

export const FORMATIONS: Record<FormationId, Formation> = {
  standard: {
    label: { 8: '3-3-1', 11: '4-3-3' },
    blurb: tr('Standaard: de gewone opstelling'),
    moves: { 8: {}, 11: {} },
    push: 0,
  },
  attack: {
    label: { 8: '2-3-2', 11: '3-4-3' },
    blurb: tr('Aanvallend: een verdediger schuift door, meer volk voor doel'),
    push: 0.07,
    moves: {
      // Two at the back; the centre-back becomes a holding midfielder and the centre midfielder
      // a second striker.
      8: {
        LB: { depth: 0.2, lane: -0.45 },
        RB: { depth: 0.2, lane: 0.45 },
        LCB: { depth: 0.33, lane: 0 },
        CM: { depth: 0.63, lane: -0.3 },
        ST: { depth: 0.72, lane: 0.3 },
      },
      // Three at the back (the centre midfielder drops in), the full-backs push up as wing-backs.
      11: {
        LCB: { depth: 0.16, lane: -0.4 },
        RCB: { depth: 0.16, lane: 0.4 },
        CM: { depth: 0.2, lane: 0 },
        LB: { depth: 0.44, lane: -0.8 },
        RB: { depth: 0.44, lane: 0.8 },
        LM: { depth: 0.46, lane: -0.3 },
        RM: { depth: 0.46, lane: 0.3 },
      },
    },
  },
  defend: {
    label: { 8: '4-2-1', 11: '5-3-2' },
    blurb: tr('Verdedigend: een extra verdediger, moeilijk om door te geraken'),
    push: -0.05,
    moves: {
      // Four at the back: the centre midfielder drops between the defenders.
      8: {
        LB: { depth: 0.2, lane: -0.78 },
        LCB: { depth: 0.16, lane: -0.27 },
        CM: { depth: 0.16, lane: 0.27 },
        RB: { depth: 0.2, lane: 0.78 },
        LM: { depth: 0.4, lane: -0.45 },
        RM: { depth: 0.4, lane: 0.45 },
        ST: { depth: 0.66, lane: 0 },
      },
      // Five at the back: the left winger drops to left-back, the back four shifts across.
      11: {
        LW: { depth: 0.21, lane: -0.86 },
        LB: { depth: 0.17, lane: -0.45 },
        LCB: { depth: 0.14, lane: 0 },
        RCB: { depth: 0.17, lane: 0.45 },
        RB: { depth: 0.21, lane: 0.86 },
        LM: { depth: 0.4, lane: -0.6 },
        CM: { depth: 0.38, lane: 0 },
        RM: { depth: 0.4, lane: 0.6 },
        ST: { depth: 0.7, lane: -0.22 },
        RW: { depth: 0.68, lane: 0.25 },
      },
    },
  },
}

export const FORMATION_ORDER: FormationId[] = ['standard', 'attack', 'defend']

interface Style {
  label: string
  blurb: string
  /** Shift of the whole shape up the field (fraction of its length) without and with the ball. */
  defendShift: number
  attackShift: number
  /** How keen on man-marking (multiplies the level's marking reach). */
  marking: number
  /** Two players go for the ball carrier instead of one. */
  doublePress: boolean
  /** The forwards stay high when the team defends, ready for the counter-attack. */
  forwardsStayHigh: boolean
}

export const STYLES: Record<StyleId, Style> = {
  balanced: { label: tr('Evenwichtig'), blurb: tr('Gewoon spelen'), defendShift: 0, attackShift: 0, marking: 1, doublePress: false, forwardsStayHigh: false },
  press: {
    label: tr('Hoog druk zetten'),
    blurb: tr('Vroeg op de bal, met twee tegelijk: veel balwinst, maar ruimte achterin'),
    defendShift: 0.12,
    attackShift: 0.08,
    marking: 1.3,
    doublePress: true,
    forwardsStayHigh: false,
  },
  deep: {
    label: tr('Verdedigend'),
    blurb: tr('Dicht bij het eigen doel blijven, weinig ruimte geven'),
    defendShift: -0.12,
    attackShift: -0.06,
    marking: 1.2,
    doublePress: false,
    forwardsStayHigh: false,
  },
  counter: {
    label: tr('Op de counter'),
    blurb: tr('Laag verdedigen en de spitsen vooraan laten: snel omschakelen'),
    defendShift: -0.1,
    attackShift: 0.05,
    marking: 1,
    doublePress: false,
    forwardsStayHigh: true,
  },
}

export const STYLE_ORDER: StyleId[] = ['balanced', 'press', 'deep', 'counter']

/** Is this a forward (the striker or a winger)? */
export function isForward(role: Role): boolean {
  return role === 'ST' || role === 'LW' || role === 'RW'
}

/** The formation's name for the team size being played ("3-3-1", "4-3-3", ...). */
export function formationLabel(id: FormationId): string {
  return FORMATIONS[id].label[teamShape().length > 8 ? 11 : 8]
}

/**
 * Put one team's players in the places of a formation: each player's place in the shape
 * (`depth`, `lane`) comes from the base shape, moved where the formation says.
 */
export function applyFormation(players: Player[], team: TeamId, id: FormationId): void {
  const shape = teamShape()
  const moves = FORMATIONS[id].moves[shape.length > 8 ? 11 : 8]
  for (const p of players) {
    if (p.team !== team) continue
    const slot = shape.find((s) => s.role === p.role)
    if (!slot) continue
    const move = moves[p.role]
    p.depth = move?.depth ?? slot.depth
    p.lane = move?.lane ?? slot.lane
  }
}

/** A tactic from stored or received data, with anything unknown replaced by the default. */
export function cleanTactic(raw: unknown): Tactic {
  const t = (raw ?? {}) as Partial<Tactic>
  return {
    formation: t.formation && t.formation in FORMATIONS ? t.formation : 'standard',
    style: t.style && t.style in STYLES ? t.style : 'balanced',
  }
}
