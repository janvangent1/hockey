import type { Player } from './types'
import { category } from './category'

/*
 * What a player looks like: skin, hair and facial hair. The real Gantoise first teams (see
 * gantoise.ts) have their own look, matched to their team photos; everybody else gets one from
 * their shirt number, so a team still looks varied. Boys and men wear shorts, girls and women a
 * skirt (see `female`).
 */

export type HairStyle = 'buzzed' | 'parted' | 'long' | 'curly' | 'ponytail' | 'bun' | 'buns'
export type Beard = 'stubble' | 'mustache' | 'beard'
/** The realistic women's brows: thin and softly arched (the default), or fuller. */
export type BrowShape = 'thin' | 'full'

/**
 * The face shapes of the realistic model (tools/blender/faces.py), each about -1 to 1 (0: the base
 * face; at most 1.5 either way): jaw narrow..square, chin short..long and prominent, cheeks flat..high and full, full lean..
 * round face, nose small..big, bridge snub..hooked, nostrils narrow..wide, lips thin..full, mouth
 * narrow..wide, eyes small..big and open, brows low and straight..high and arched, smile mouth
 * corners down..a broad closed-lipped smile, long short..long face, wide narrow..broad face (the
 * women's long and wide are worked out in render/realbody.ts).
 */
export const FACE_AXES = ['jaw', 'chin', 'cheeks', 'full', 'nose', 'bridge', 'nostrils', 'lips', 'mouth', 'eyes', 'brows', 'smile', 'long', 'wide'] as const
export type FaceAxis = (typeof FACE_AXES)[number]
export type Face = Partial<Record<FaceAxis, number>>

/** Iris colours: the realistic model's own brown, or one of these (linear-ish albedo, hex). */
export type EyeColor = 'brown' | 'hazel' | 'green' | 'grey' | 'blue'
export const EYE_COLORS: Record<EyeColor, number> = { brown: 0x5c3a22, hazel: 0x7a5a30, green: 0x6f7458, grey: 0x868b8c, blue: 0x7890a0 }
const EYE_MIX: EyeColor[] = ['brown', 'brown', 'brown', 'hazel', 'blue', 'grey', 'green', 'brown', 'blue', 'hazel']

export interface Look {
  /** Skin colour as it should look on the field (hex). */
  skin: number
  hair: HairStyle
  hairColor: number
  beard?: Beard
  /** How thick the beard or moustache is (realistic model; 1, the default: the style's usual). */
  beardAmount?: number
  /** The face shape (realistic model only); missing axes are 0. */
  face?: Face
  /** Eyebrow colour, when it differs from the hair (e.g. blond hair, darker brows). */
  brows?: number
  /** The brows' shape (realistic women's model; default thin). */
  browShape?: BrowShape
  /** Iris colour (realistic model; default brown). */
  eyes?: EyeColor
  /** A padded glove on the left (top) hand, in this colour (realistic model, field players). */
  glove?: number
}

/** Field hockey gloves: mostly black, some white. */
export const GLOVE_COLORS = [0x1a1a1c, 0xeeeeee, 0x1a1a1c, 0x24324a]

/** Skin tones for players without their own look: light, light-medium, medium, dark, fair. */
export const SKIN_TONES = [0xe8b894, 0xcf9a70, 0xa8754c, 0x7a4b2e, 0xf0c8a8]
/** Hair colours for players without their own look: dark brown, brown, black, blond, chestnut, auburn. */
export const HAIR_COLORS = [0x2b211c, 0x5a3a22, 0x1a1a1a, 0xb08850, 0x3b2a20, 0x7a4a2a]

const BOY_STYLES: HairStyle[] = ['buzzed', 'parted', 'curly', 'buzzed', 'long', 'parted']
const GIRL_STYLES: HairStyle[] = ['ponytail', 'bun', 'long', 'ponytail', 'buns']

/** The look of a player without one of their own: from the shirt number, team and skin. */
export function defaultLook(p: Pick<Player, 'number' | 'team' | 'skin'>, female: boolean): Look {
  const styles = female ? GIRL_STYLES : BOY_STYLES
  return {
    skin: SKIN_TONES[p.skin % SKIN_TONES.length],
    hair: styles[(p.number * 3 + p.team) % styles.length],
    hairColor: HAIR_COLORS[(p.number + p.team * 3) % HAIR_COLORS.length],
    face: defaultFace(p.number * 7 + p.team * 131 + p.skin * 17),
    // Dark skin: brown eyes.
    eyes: SKIN_TONES[p.skin % SKIN_TONES.length] === 0x7a4b2e ? 'brown' : EYE_MIX[(p.number * 5 + p.team * 3) % EYE_MIX.length],
    // About half the players wear a glove.
    glove: (p.number * 7 + p.team) % 2 === 0 ? GLOVE_COLORS[(p.number + p.team) % GLOVE_COLORS.length] : undefined,
  }
}

/**
 * A face of its own for a player without one: four of the axes a little off the base face (few,
 * because each face shape in use costs a little on the graphics card). From the average of the
 * photos of the two first teams: more open eyes and higher brows than the model's own stern face.
 */
function defaultFace(seed: number): Face {
  const face: Face = { eyes: 0.2, brows: 0.3 }
  let s = (seed * 2654435761) >>> 0
  const next = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32
  for (let k = 0; k < 4; k++) {
    const axis = FACE_AXES[Math.floor(next() * FACE_AXES.length)]
    face[axis] = Math.round(((next() * 2 - 1) * 0.5 + (face[axis] ?? 0)) * 10) / 10
  }
  return face
}

/**
 * How this player looks in the category being played: a Gantoise player of a first team with
 * their own look, everyone else from their shirt number. `female`: skirt and girls' hairstyles.
 */
export function lookOf(p: Pick<Player, 'number' | 'team' | 'skin' | 'name'>): Look & { female: boolean } {
  const c = category()
  const member = p.team === 0 ? c.members.find((m) => m.name === p.name) : undefined
  const own = member?.look ? { ...member.look, face: member.face ?? member.look.face, eyes: member.eyes ?? member.look.eyes, glove: member.glove ? GLOVE_COLORS[0] : undefined } : undefined
  return { ...(own ?? defaultLook(p, c.girls)), female: c.girls }
}
