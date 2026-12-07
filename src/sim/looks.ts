import type { Player } from './types'
import { category } from './category'

/*
 * What a player looks like: skin, hair and facial hair. The real Gantoise first teams (see
 * gantoise.ts) have their own look, matched to their team photos; everybody else gets one from
 * their shirt number, so a team still looks varied. Boys and men wear shorts, girls and women a
 * skirt (see `female`).
 */

export type HairStyle = 'buzzed' | 'parted' | 'long' | 'ponytail' | 'bun' | 'buns'
export type Beard = 'stubble' | 'mustache' | 'beard'

export interface Look {
  /** Skin colour as it should look on the field (hex). */
  skin: number
  hair: HairStyle
  hairColor: number
  beard?: Beard
}

/** Skin tones for players without their own look: light, light-medium, medium, dark, fair. */
export const SKIN_TONES = [0xe8b894, 0xcf9a70, 0xa8754c, 0x7a4b2e, 0xf0c8a8]
/** Hair colours for players without their own look: dark brown, brown, black, blond, chestnut, auburn. */
export const HAIR_COLORS = [0x2b211c, 0x5a3a22, 0x1a1a1a, 0xb08850, 0x3b2a20, 0x7a4a2a]

const BOY_STYLES: HairStyle[] = ['buzzed', 'parted', 'parted', 'buzzed', 'long']
const GIRL_STYLES: HairStyle[] = ['ponytail', 'bun', 'long', 'ponytail', 'buns']

/** The look of a player without one of their own: from the shirt number, team and skin. */
export function defaultLook(p: Pick<Player, 'number' | 'team' | 'skin'>, female: boolean): Look {
  const styles = female ? GIRL_STYLES : BOY_STYLES
  return {
    skin: SKIN_TONES[p.skin % SKIN_TONES.length],
    hair: styles[(p.number * 3 + p.team) % styles.length],
    hairColor: HAIR_COLORS[(p.number + p.team * 3) % HAIR_COLORS.length],
  }
}

/**
 * How this player looks in the category being played: a Gantoise player of a first team with
 * their own look, everyone else from their shirt number. `female`: skirt and girls' hairstyles.
 */
export function lookOf(p: Pick<Player, 'number' | 'team' | 'skin' | 'name'>): Look & { female: boolean } {
  const c = category()
  const own = p.team === 0 ? c.members.find((m) => m.name === p.name)?.look : undefined
  return { ...(own ?? defaultLook(p, c.girls)), female: c.girls }
}
