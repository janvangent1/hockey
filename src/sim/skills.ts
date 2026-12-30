import type { Player } from './types'
import { t } from '../i18n/i18n'

/**
 * Every player is their own person. Five skills, each a multiplier around 1 on what the level
 * gives the whole team: 1 = the team's level, 1.1 = ten percent better.
 *
 * A player's skills follow from their name and shirt number, so they are the same in every match
 * and on every screen (nothing extra goes over the network). Each player has one speciality, a
 * clear strength; the other skills stay close to the team's level, so nobody is a weak player.
 * The role adds a little where it fits (a striker finishes, a back wins the ball).
 */
export interface Skills {
  /** Running speed. */
  pace: number
  /** Reading the game on the ball: passes, and how quickly they decide. */
  passing: number
  /** Running free without the ball. */
  movement: number
  /** Winning the ball, cutting out passes, covering. */
  defending: number
  /** Power and aim of shots. */
  shooting: number
}

export type SkillId = keyof Skills

const IDS: SkillId[] = ['pace', 'passing', 'movement', 'defending', 'shooting']

/** What a speciality is called on the player card. */
export const SPECIALITY_LABEL: Record<SkillId, string> = {
  pace: t('Snel'),
  passing: t('Spelverdeler'),
  movement: t('Loopt slim vrij'),
  defending: t('Balafpakker'),
  shooting: t('Scherpschutter'),
}

/** How far the ordinary skills vary (±), and what the speciality adds. */
const SPREAD = 0.04
const SPECIALITY = 0.12

const ROLE_BONUS: Partial<Record<Player['role'], Partial<Skills>>> = {
  ST: { shooting: 0.05, movement: 0.03 },
  CM: { passing: 0.05 },
  LM: { pace: 0.04, movement: 0.02 },
  RM: { pace: 0.04, movement: 0.02 },
  LB: { defending: 0.05 },
  RB: { defending: 0.05 },
  LCB: { defending: 0.06 },
}

const cache = new Map<string, { skills: Skills; speciality: SkillId }>()

/** A steady stream of numbers 0..1 from a name. */
function numbers(seed: string): () => number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619)
  return () => {
    h ^= h << 13
    h ^= h >>> 17
    h ^= h << 5
    return (h >>> 0) / 4294967296
  }
}

function profile(p: Player): { skills: Skills; speciality: SkillId } {
  const key = `${p.name}#${p.number}#${p.role}`
  const hit = cache.get(key)
  if (hit) return hit
  // The person (name and number) decides the speciality and the small differences; the role only adds its bonus.
  const next = numbers(`${p.name}#${p.number}`)
  const skills = {} as Skills
  for (const id of IDS) skills[id] = 1 + (next() * 2 - 1) * SPREAD
  const speciality = IDS[Math.floor(next() * IDS.length) % IDS.length]
  skills[speciality] += SPECIALITY
  const bonus = ROLE_BONUS[p.role] ?? {}
  for (const id of IDS) skills[id] += bonus[id] ?? 0
  const made = { skills, speciality }
  cache.set(key, made)
  return made
}

export function skillsOf(p: Player): Skills {
  return profile(p).skills
}

/** The player's clear strength, e.g. "Scherpschutter". */
export function specialityOf(p: Player): string {
  return SPECIALITY_LABEL[profile(p).speciality]
}
