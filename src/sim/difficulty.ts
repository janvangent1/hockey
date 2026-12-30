/**
 * Difficulty only changes the opponent (team 1). The user's computer team-mates always play as
 * TEAMMATE; the humans themselves at FULL_STRENGTH. The three levels soften the opponent AI:
 * 'hard' is what used to be 'normal'; the new 'normal' is a little harder than 'easy' (about a third
 * of the way from 'easy' to 'hard').
 */
import type { Player } from './types'
import { skillsOf } from './skills'
import { t } from '../i18n/i18n'

export type DifficultyId = 'easy' | 'normal' | 'hard'

export interface Difficulty {
  id: DifficultyId
  label: string
  blurb: string
  /** Multiplier on opponent running speed. */
  speed: number
  /** Stick-to-ball distance at which an opponent can win the ball. */
  tackleReach: number
  /** Chance an opponent tackle attempt succeeds (rolled once per attempt). */
  tackleChance: number
  /** After a failed tackle the opponent waits this long before trying again. */
  tackleCooldown: number
  /** Pause after an opponent passes or shoots before it decides again. */
  decisionDelay: number
  /** Pause before an opponent carrier re-checks for a pass when nothing was on. */
  recheckDelay: number
  /** Sideways aim error in metres on opponent shots (goal is 3.66 m wide). */
  shotError: number
  /** Opponent shot power, 0..1. */
  shotPower: number
  /** Angle error (radians) on opponent passes. */
  passError: number
  /** Multiplier on the opponent goalkeeper's save reach. */
  keeperReach: number
  /** Multiplier on the opponent goalkeeper's movement speed. */
  keeperSpeed: number
  /** Chance the opponent goalkeeper actually saves a ball within reach. */
  keeperSaveChance: number
  /** Chance an opponent field player stops a fast ball (shot or hard pass) that comes past them. */
  interceptChance: number
  /** Seconds of visible backswing before an AI shot. */
  shotWindup: number
  /** 0..1: how keenly defenders pick up free attackers (0 = only hold their place in the shape). */
  marking: number
  /**
   * 0..1: how well a player reads the game on the ball: open passing lanes, passes into the run and
   * into space, a cut-back instead of a blocked shot, shots placed away from the keeper, and how
   * quickly they decide after receiving.
   */
  vision: number
  /** 0..1: movement without the ball: offering for a pass, runs into the circle, the far post. */
  movement: number
  /** 0..1: defending as a team: cover behind the first defender, reading and cutting out passes. */
  cover: number
  /** Also applies to the computer players of team 0 (two people against each other). */
  bothTeams?: boolean
}

export const DIFFICULTIES: Record<DifficultyId, Difficulty> = {
  easy: {
    id: 'easy',
    label: t('Makkelijk'),
    blurb: t('Tragere tegenstanders, zwakke tackles, slordige schoten'),
    speed: 0.84,
    tackleReach: 0.9,
    tackleChance: 0.18,
    tackleCooldown: 0.9,
    decisionDelay: 1.25,
    recheckDelay: 0.5,
    shotError: 2.4,
    shotPower: 0.6,
    passError: 0.22,
    keeperReach: 0.4,
    keeperSpeed: 0.45,
    keeperSaveChance: 0.3,
    interceptChance: 0.35,
    shotWindup: 0.4,
    marking: 0,
    vision: 0.2,
    movement: 0.3,
    cover: 0,
  },
  normal: {
    id: 'normal',
    label: t('Normaal'),
    blurb: t('Een eerlijke wedstrijd, net iets pittiger dan makkelijk'),
    speed: 0.87,
    tackleReach: 0.92,
    tackleChance: 0.25,
    tackleCooldown: 0.78,
    decisionDelay: 1.15,
    recheckDelay: 0.45,
    shotError: 2,
    shotPower: 0.64,
    passError: 0.18,
    keeperReach: 0.53,
    keeperSpeed: 0.57,
    keeperSaveChance: 0.45,
    interceptChance: 0.47,
    shotWindup: 0.37,
    marking: 0.2,
    vision: 0.45,
    movement: 0.55,
    cover: 0.3,
  },
  hard: {
    id: 'hard',
    label: t('Moeilijk'),
    blurb: t('Sterke tegenstanders die goed samenspelen'),
    speed: 0.93,
    tackleReach: 0.96,
    tackleChance: 0.4,
    tackleCooldown: 0.55,
    decisionDelay: 0.95,
    recheckDelay: 0.34,
    shotError: 1.3,
    shotPower: 0.72,
    passError: 0.1,
    keeperReach: 0.8,
    keeperSpeed: 0.8,
    keeperSaveChance: 0.75,
    interceptChance: 0.7,
    shotWindup: 0.3,
    marking: 0.6,
    vision: 0.75,
    movement: 0.8,
    cover: 0.65,
  },
}

/**
 * Full strength: the humans themselves (their tackles, traps). Not offered in the menu.
 */
export const FULL_STRENGTH: Difficulty = {
  id: 'hard',
  label: t('Volle sterkte'),
  blurb: '',
  speed: 1,
  tackleReach: 1.02,
  tackleChance: 1,
  tackleCooldown: 0,
  decisionDelay: 0.7,
  recheckDelay: 0.22,
  shotError: 0.5,
  shotPower: 0.82,
  passError: 0,
  keeperReach: 1,
  keeperSpeed: 1,
  keeperSaveChance: 1,
  interceptChance: 1,
  shotWindup: 0.2,
  marking: 1,
  vision: 1,
  movement: 1,
  cover: 1,
}

/**
 * The user's computer team-mates: as clever as it gets (passing, running free, covering), but in a
 * duel they are ordinary players, a notch above the hard opponent. They don't win every ball by
 * themselves any more: the user makes the difference.
 */
export const TEAMMATE: Difficulty = {
  ...FULL_STRENGTH,
  label: t('Ploegmaat'),
  tackleReach: 0.98,
  tackleChance: 0.6,
  tackleCooldown: 0.45,
  decisionDelay: 0.6,
  shotError: 0.9,
  keeperSaveChance: 0.85,
  interceptChance: 0.85,
}

/**
 * Two people against each other: the computer players of both teams play at 'normal', so the
 * humans make the difference (at full strength they won every ball straight away). Winning the
 * ball is softer still (a little below 'easy'): the second player steers with some network delay
 * and can't dodge a tackle as well as in the single-player game.
 */
export const VERSUS: Difficulty = {
  ...DIFFICULTIES.normal,
  tackleReach: 0.88,
  tackleChance: 0.14,
  tackleCooldown: 1.2,
  bothTeams: true,
}

const personal = new WeakMap<Difficulty, Map<string, Difficulty>>()

/**
 * The settings for one computer player: the level of their team, shaped by their own skills
 * (skills.ts). A quick player runs a little faster, a playmaker sees and decides more, a
 * ball-winner tackles and intercepts better, a marksman shoots harder and straighter.
 */
export function levelOf(p: Player, d: Difficulty): Difficulty {
  const base = settingsFor(p.team, d)
  let byPlayer = personal.get(base)
  if (!byPlayer) personal.set(base, (byPlayer = new Map()))
  const key = p.name + '#' + p.number + '#' + p.role
  let made = byPlayer.get(key)
  if (!made) {
    const s = skillsOf(p)
    const cap = (v: number) => Math.min(1, v)
    made = {
      ...base,
      speed: base.speed * s.pace,
      vision: cap(base.vision * s.passing),
      passError: base.passError / s.passing,
      decisionDelay: base.decisionDelay / s.passing,
      recheckDelay: base.recheckDelay / s.passing,
      movement: cap(base.movement * s.movement),
      cover: cap(base.cover * s.defending),
      tackleChance: cap(base.tackleChance * s.defending),
      tackleReach: base.tackleReach * (1 + (s.defending - 1) * 0.3),
      interceptChance: cap(base.interceptChance * s.defending),
      shotError: base.shotError / s.shooting,
      shotPower: cap(base.shotPower * s.shooting),
    }
    byPlayer.set(key, made)
  }
  return made
}

export const DIFFICULTY_ORDER: DifficultyId[] = ['easy', 'normal', 'hard']

/** The settings that apply to a computer player: the user's team-mates play as TEAMMATE. */
export function settingsFor(team: number, d: Difficulty): Difficulty {
  return team === 1 || d.bothTeams ? d : TEAMMATE
}
