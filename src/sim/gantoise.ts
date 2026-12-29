import type { EyeColor, Face, Look } from './looks'

/*
 * The real first teams of Gantoise, Heren 1 and Dames 1, as on the Carlsberg 0.0 Hockey League
 * site (season 2026-2027): name, shirt number and line. Players are called by their surname, with
 * an initial when two share it. The look (skin, hair, beard) is matched to the team photos: the
 * skin and hair colours were measured on the photos, the hairstyle picked by eye; so are the face
 * shape, the eye colour and how thick a beard is (the realistic model, see looks.ts). Who wears a glove can't be seen on
 * the portraits: about half the field players, picked by hand.
 */

/** Where a player plays: keeper, defence, midfield or attack. */
export type Line = 'GK' | 'D' | 'M' | 'A'

export interface SquadMember {
  /** Name in the game (on the shirt, in the commentary). */
  name: string
  /** First name and surname, for the album. */
  full?: string
  number: number
  line?: Line
  look?: Look
  /** The face shape for the realistic model, fitted to the photo by measured face landmarks (see looks.ts FACE_AXES). */
  face?: Face
  /** Iris colour, from the photo. */
  eyes?: EyeColor
  /** Wears a (black) glove on the left hand. */
  glove?: boolean
}

const look = (skin: number, hair: Look['hair'], hairColor: number, beard?: Look['beard']): Look => (beard ? { skin, hair, hairColor, beard } : { skin, hair, hairColor })

/** Heren 1. */
export const HEREN_1: SquadMember[] = [
  { name: 'Rafi Dvoracek', full: 'Adrián Rafi Dvoracek', number: 1, line: 'GK', look: look(0xe8bf9f, 'parted', 0x5a3a24), face: { jaw: -0.1, chin: 0.1, full: -0.1, nose: 0.2, bridge: -0.1, nostrils: 0.1, mouth: 0.5, eyes: 0.3, brows: 0.45, smile: 0.2, long: -0.6, wide: 0.4 }, eyes: 'grey' },
  { name: 'De Paepe', full: 'Reinhard De Paepe', number: 2, line: 'GK', look: { ...look(0xdda584, 'parted', 0x4a2e20, 'beard'), beardAmount: 0.6 }, face: { jaw: -0.1, chin: -0.2, full: -0.3, nose: -0.1, bridge: -0.1, lips: -0.1, mouth: -0.1, eyes: 0.2, brows: 0.2, long: -0.2, wide: 0.1, smile: 0.1 }, eyes: 'hazel' },
  { name: 'M. De Witte', full: 'Mathis De Witte', number: 4, line: 'D', look: look(0xce916d, 'buzzed', 0x1c110c), face: { jaw: -0.1, chin: -0.3, cheeks: -0.1, full: -0.1, nose: 0.1, bridge: 0.1, nostrils: -0.1, lips: -0.3, mouth: -0.3, eyes: 0.35, brows: 0.1, long: -0.2, wide: 0.1, smile: 0.1 }, eyes: 'brown', glove: true },
  { name: 'Molenaar', full: 'Hugues Molenaar', number: 10, line: 'D', look: look(0xd09772, 'parted', 0x4a2e1c), face: { chin: -0.1, full: 0.1, nose: 0.2, nostrils: -0.1, lips: -0.3, mouth: 0.2, eyes: 0.3, brows: 0.2, smile: 0.1, long: -0.3, wide: 0.1 }, eyes: 'hazel', glove: true },
  { name: 'Deplus', full: 'Maxime Deplus', number: 11, line: 'D', look: look(0xe6b692, 'parted', 0x7a5232), face: { jaw: 0.2, chin: 0.1, full: 0.2, nose: 0.1, nostrils: -0.1, lips: -0.3, mouth: 0.1, eyes: 0.2, brows: 0.45, smile: 0.1, long: -0.3, wide: 0.4 }, eyes: 'blue', glove: true },
  { name: 'Martinache', full: 'Malo Martinache', number: 14, line: 'D', look: look(0xcd9573, 'parted', 0x2e1d14), face: { chin: -0.4, full: 0.1, nose: -0.1, bridge: -0.2, nostrils: -0.1, lips: -0.2, mouth: 0.2, eyes: 0.35, brows: 0.45, smile: 0.1, long: -0.3, wide: 0.4 }, eyes: 'brown', glove: true },
  { name: 'Hendrickx', full: 'Alexander Hendrickx', number: 16, line: 'D', look: look(0xd59275, 'parted', 0x130d0c, 'stubble'), face: { jaw: 0.1, chin: -0.1, full: 0.1, nose: -0.1, bridge: -0.2, lips: -0.2, mouth: 0.2, eyes: 0.2, brows: 0.4, smile: 0.1, long: -0.3, wide: 0.2 }, eyes: 'brown', glove: true },
  { name: 'Rogge', full: 'Nathan Rogge', number: 8, line: 'M', look: look(0xdea989, 'curly', 0x8a6238), face: { jaw: -0.2, chin: -0.3, cheeks: -0.1, full: -0.3, nose: -0.1, bridge: -0.1, lips: -0.1, mouth: 0.1, eyes: 0.35, brows: 0.3, long: -0.2, wide: 0.2, smile: 0.1 }, eyes: 'blue', glove: true },
  { name: 'Goyet', full: 'François Goyet', number: 15, line: 'M', look: { ...look(0xcc9170, 'curly', 0x150d0b, 'mustache'), beardAmount: 0.6 }, face: { jaw: -0.1, chin: -0.2, full: -0.2, nose: 0.1, nostrils: -0.1, lips: -0.3, mouth: -0.1, eyes: 0.3, brows: 0.2, smile: 0.1, long: -0.1, wide: -0.1 }, eyes: 'brown' },
  { name: 'Murray', full: 'Sean Murray', number: 17, line: 'M', look: look(0xe5bca2, 'parted', 0x21140f), face: { full: 0.1, nose: 0.1, nostrils: 0.2, lips: 0.7, mouth: 0.9, eyes: 0.35, brows: 0.1, smile: 0.7, long: -0.2, wide: -0.2 }, eyes: 'brown' },
  { name: 'J. De Witte', full: 'Joe De Witte', number: 19, line: 'M', look: look(0xd5a080, 'parted', 0x2a170e), face: { jaw: -0.1, chin: -0.2, cheeks: -0.1, full: -0.1, nose: 0.3, bridge: 0.1, lips: -0.2, mouth: 0.1, eyes: 0.35, brows: 0.4, smile: 0.1, long: -0.5, wide: 0.3 }, eyes: 'hazel', glove: true },
  { name: 'A. Kina', full: 'Antoine Kina', number: 24, line: 'M', look: { ...look(0xdca38a, 'curly', 0x3a2214, 'mustache'), beardAmount: 0.5 }, face: { jaw: -0.1, chin: -0.2, cheeks: -0.1, full: -0.1, nose: 0.1, nostrils: -0.1, lips: -0.3, mouth: -0.3, eyes: 0.35, brows: 0.3, smile: 0.1, long: -0.2 }, eyes: 'hazel' },
  { name: 'Sellier', full: 'Corentin Sellier', number: 6, line: 'A', look: look(0xe0ac84, 'long', 0x1a110e), face: { jaw: -0.1, chin: -0.2, cheeks: -0.1, full: -0.3, nose: 0.1, nostrils: -0.1, lips: -0.2, mouth: 0.1, eyes: 0.35, brows: 0.1, smile: 0.1, long: -0.1, wide: -0.1 }, eyes: 'green', glove: true },
  { name: 'Hellin', full: 'Guillaume Hellin', number: 7, line: 'A', look: { ...look(0xdbac92, 'parted', 0x4a3020, 'stubble'), beardAmount: 0.8 }, face: { cheeks: -0.1, full: 0.1, nose: 0.1, bridge: -0.1, nostrils: -0.1, lips: -0.3, mouth: 0.1, eyes: 0.3, brows: 0.4, smile: 0.1, long: -0.2, wide: 0.2 }, eyes: 'blue' },
  { name: 'Duvekot', full: 'Roman Duvekot', number: 9, line: 'A', look: look(0xd29872, 'curly', 0x0e0a09), face: { chin: -0.1, nose: 0.2, nostrils: -0.1, lips: -0.3, mouth: 0.2, eyes: 0.35, brows: 0.3, smile: 0.1, long: -0.4, wide: 0.1 }, eyes: 'brown', glove: true },
  { name: 'Tynevez', full: 'Etienne Tynevez', number: 21, line: 'A', look: { ...look(0xd7a28b, 'long', 0x4a2c1a, 'mustache'), beardAmount: 1.2 }, face: { jaw: 0.1, chin: -0.1, cheeks: -0.1, full: 0.1, nose: -0.1, bridge: -0.2, lips: -0.2, brows: 0.2, smile: 0.1, wide: -0.1 }, eyes: 'hazel' },
  { name: 'Tichon', full: 'Arthur Tichon', number: 25, line: 'A', look: { ...look(0xe0ab8a, 'long', 0xc29c62), brows: 0x8a6a48 }, face: { jaw: -0.1, chin: 0.1, full: -0.4, nose: -0.4, bridge: -0.4, lips: -0.2, mouth: 0.1, eyes: 0.2, brows: 0.45, smile: 0.1, long: -0.4, wide: 0.5 }, eyes: 'blue' },
  { name: 'Lauwers', full: 'Mathis Lauwers', number: 27, line: 'A', look: look(0xe4ae91, 'parted', 0x21140f), face: { chin: -0.1, full: -0.1, nose: -0.2, bridge: -0.1, lips: -0.1, eyes: 0.2, brows: 0.45, smile: 0.1, long: -0.2, wide: 0.3 }, eyes: 'grey', glove: true },
  { name: 'Bruggeman', full: 'Adrien Bruggeman', number: 28, line: 'A', look: look(0xcc9375, 'long', 0x3a2216), face: { jaw: -0.1, chin: -0.2, full: -0.2, nose: 0.1, bridge: -0.1, lips: -0.2, mouth: 0.2, eyes: 0.35, brows: 0.45, smile: 0.1, long: -0.4, wide: 0.2 }, eyes: 'hazel' },
  { name: 'H. Kina', full: 'Harrison Kina', number: 99, line: 'A', look: { ...look(0xdca582, 'long', 0xa07c4e), brows: 0x7a5a3c }, face: { chin: -0.2, nose: -0.1, bridge: -0.1, nostrils: -0.2, lips: -0.3, mouth: -0.1, eyes: 0.35, brows: 0.45, smile: 0.1, long: -0.1, wide: 0.2 }, eyes: 'blue' },
  { name: 'Esquelin', full: 'Emile Esquelin', number: 12, line: 'A', look: { ...look(0xd99f7a, 'buzzed', 0x1b110e, 'beard'), beardAmount: 0.55 }, face: { jaw: -0.1, chin: -0.1, cheeks: -0.1, full: -0.1, nose: -0.1, bridge: -0.1, lips: -0.2, mouth: 0.1, eyes: 0.2, brows: 0.1, smile: 0.2, wide: -0.1 }, eyes: 'brown' },
]

/** Dames 1. */
export const DAMES_1: SquadMember[] = [
  { name: 'De Ryck', full: 'Pauline De Ryck', number: 1, line: 'GK', look: { ...look(0xe8ac8a, 'ponytail', 0x412a22), browShape: 'full' }, face: { chin: 0.3, cheeks: 0.1, nose: 0.3, bridge: 0.2, lips: -0.2, mouth: 0.2, eyes: 0.2, brows: 0.3, smile: 0.2 }, eyes: 'hazel' },
  { name: 'Asselman', full: 'Anouck Asselman', number: 31, line: 'GK', look: look(0xe6b18f, 'long', 0x3a2518), face: { jaw: 0.1, chin: 0.2, cheeks: 0.1, full: -0.1, nose: 0.4, bridge: 0.3, nostrils: 0.1, lips: 0.2, mouth: 0.7, eyes: 0.3, brows: 0.45, smile: 0.7, long: -0.1, wide: -0.1 }, eyes: 'blue' },
  { name: 'Brasseur', full: 'Hélène Brasseur', number: 19, line: 'D', look: { ...look(0xeebc98, 'bun', 0x422d1f), browShape: 'full' }, face: { jaw: 0.1, chin: 0.4, full: -0.1, nose: 0.5, bridge: 0.3, lips: -0.4, mouth: 0.1, eyes: 0.35, brows: 0.45, smile: 0.1, long: -0.1, wide: -0.1 }, eyes: 'brown', glove: true },
  { name: 'Cuffez', full: 'Ilke Cuffez', number: 5, line: 'D', look: { ...look(0xe9b69a, 'ponytail', 0xc6a06c), brows: 0x9a7a58 }, face: { jaw: 0.3, chin: 0.1, cheeks: 0.1, full: 0.3, nose: 0.1, bridge: 0.1, nostrils: -0.1, lips: -0.4, mouth: 0.1, eyes: 0.1, brows: 0.45, smile: 0.1, long: 0.1, wide: -0.1 }, eyes: 'blue', glove: true },
  { name: 'A. Vanden Borre', full: 'Anne-Sophie Vanden Borre', number: 15, line: 'D', look: look(0xebbc9e, 'bun', 0x8c6446), face: { jaw: 0.3, chin: 0.5, cheeks: 0.1, full: 0.2, nose: 0.4, bridge: 0.3, nostrils: 0.1, lips: 0.3, mouth: 0.9, eyes: 0.1, brows: 0.45, smile: 0.7, wide: 0.1 }, eyes: 'blue', glove: true },
  { name: 'S. Vanden Borre', full: 'Stephanie Vanden Borre', number: 22, line: 'D', look: look(0xf5c59a, 'ponytail', 0x5a3c22), face: { jaw: -0.1, chin: -0.1, cheeks: 0.1, full: -0.2, nose: 0.2, bridge: 0.1, nostrils: -0.1, lips: -0.3, eyes: 0.1, brows: 0.45, smile: 0.1, long: 0.3, wide: -0.3 }, eyes: 'hazel', glove: true },
  { name: 'Fernandez', full: 'Guadelupe Fernandez Lacort', number: 14, line: 'M', look: { ...look(0xe5ab83, 'ponytail', 0x271c18), browShape: 'full' }, face: { jaw: 0.1, chin: 0.4, cheeks: 0.1, full: -0.1, nose: 0.2, bridge: 0.2, nostrils: 0.1, lips: 0.5, mouth: 0.9, eyes: 0.2, brows: 0.45, smile: 0.7, long: 0.2, wide: -0.1 }, eyes: 'brown', glove: true },
  { name: 'Gerniers', full: 'Alix Gerniers', number: 13, line: 'M', look: look(0xe1a07e, 'ponytail', 0x7a5a40), face: { jaw: 0.5, chin: 0.6, cheeks: 0.1, full: 0.5, nose: 0.5, bridge: 0.3, lips: -0.2, mouth: 0.9, eyes: 0.1, brows: 0.45, long: -0.3, wide: 0.2, smile: 0.5 }, eyes: 'grey' },
  { name: 'Van den Abeele', full: 'Fee Van den Abeele', number: 7, line: 'M', look: look(0xe7a786, 'ponytail', 0x31231e), face: { jaw: -0.2, chin: 0.2, full: -0.2, nose: 0.3, bridge: 0.2, lips: -0.2, mouth: 0.2, eyes: 0.3, brows: 0.3, smile: 0.2, long: -0.1 }, eyes: 'green', glove: true },
  { name: 'Vizcaino', full: 'Meritxell Vizcaino', number: 21, line: 'M', look: { ...look(0xe3ae84, 'ponytail', 0x2d211c), browShape: 'full' }, face: { jaw: -0.2, full: -0.3, nose: 0.4, bridge: 0.2, lips: -0.2, eyes: 0.3, brows: 0.4, smile: 0.2, wide: -0.1 }, eyes: 'brown' },
  { name: 'Toccalino', full: 'Sofia Poy Toccalino', number: 99, line: 'M', look: look(0xf6c697, 'ponytail', 0x4a3424), face: { jaw: -0.1, chin: 0.1, full: -0.2, nose: 0.1, bridge: 0.1, nostrils: -0.1, lips: -0.2, mouth: -0.2, brows: 0.2, smile: 0.1, long: 0.5, wide: -0.3 }, eyes: 'hazel' },
  { name: 'Van Hecke', full: 'Louise Van Hecke', number: 32, line: 'M', look: { ...look(0xe7a984, 'bun', 0xc4a27a), brows: 0x9c7c5c }, face: { jaw: -0.2, full: -0.4, nose: 0.3, bridge: 0.2, lips: -0.2, mouth: -0.1, eyes: 0.35, brows: 0.45, smile: 0.3, long: 0.2, wide: -0.4 }, eyes: 'blue', glove: true },
  { name: 'Ballenghien', full: 'Ambre Ballenghien', number: 30, line: 'A', look: look(0xb9804f, 'bun', 0x1a120c), face: { jaw: -0.1, chin: 0.2, cheeks: 0.1, full: -0.1, nose: -0.1, bridge: -0.1, lips: -0.1, mouth: 0.2, eyes: 0.3, brows: 0.45, smile: 0.1, long: 0.2, wide: -0.1 }, eyes: 'brown', glove: true },
  { name: 'Granatto', full: 'Vicky Granatto', number: 8, line: 'A', look: { ...look(0xe3a47c, 'bun', 0x120d0c), browShape: 'full' }, face: { chin: 0.1, full: -0.2, nose: 0.7, bridge: 0.4, nostrils: 0.1, lips: -0.2, mouth: 0.7, eyes: 0.3, brows: 0.45, smile: 0.7, long: -0.1, wide: -0.1 }, eyes: 'brown' },
  { name: 'Matthysen', full: 'Alexine Matthysen', number: 16, line: 'A', look: { ...look(0xe7ab82, 'ponytail', 0x3a2820), browShape: 'full' }, face: { jaw: 0.1, chin: 0.3, nose: 0.5, bridge: 0.3, nostrils: 0.1, lips: -0.1, mouth: 0.4, eyes: 0.2, brows: 0.45, long: 0.2, wide: -0.2, smile: 0.1 }, eyes: 'hazel', glove: true },
  { name: 'Steenbeke', full: 'Roseline Steenbeke', number: 4, line: 'A', look: look(0xeec3a8, 'ponytail', 0x8a5034), face: { jaw: -0.1, chin: 0.2, full: -0.2, nose: 0.3, bridge: 0.2, nostrils: -0.1, lips: -0.2, mouth: 0.2, eyes: 0.35, brows: 0.2, smile: 0.2, long: 0.1, wide: -0.2 }, eyes: 'blue' },
  { name: 'Van de Velde', full: 'Lies Van de Velde', number: 26, line: 'A', look: { ...look(0xf1bf9d, 'ponytail', 0xc29660), brows: 0x8a6a48 }, face: { chin: 0.3, cheeks: 0.1, full: 0.1, nose: 0.3, bridge: 0.1, nostrils: 0.1, lips: -0.1, mouth: 0.2, brows: 0.45, smile: 0.1, long: 0.1 }, eyes: 'blue', glove: true },
  { name: 'Van Remortel', full: 'Alexi Van Remortel', number: 20, line: 'A', look: { ...look(0xedb18f, 'ponytail', 0x4c3329), browShape: 'full' }, face: { jaw: -0.1, chin: 0.2, cheeks: 0.1, full: -0.2, nose: 0.3, bridge: 0.2, lips: -0.3, mouth: 0.1, eyes: 0.2, brows: 0.2, smile: 0.1, long: 0.3, wide: -0.2 }, eyes: 'green' },
  { name: 'Verbeerst', full: 'Charlotte Verbeerst', number: 18, line: 'A', look: { ...look(0xeab698, 'ponytail', 0x452d24), browShape: 'full' }, face: { jaw: 0.1, chin: 0.4, full: -0.1, nose: 0.1, bridge: 0.2, nostrils: -0.1, lips: -0.3, eyes: 0.1, brows: 0.1, smile: 0.3, long: 0.1, wide: -0.2 }, eyes: 'grey' },
  { name: 'Verhaeghe', full: 'Romanie Verhaeghe', number: 17, line: 'A', look: look(0xe8b49a, 'ponytail', 0x9a6a4a), face: { jaw: -0.1, chin: 0.2, nose: 0.3, bridge: 0.2, lips: -0.1, mouth: 0.1, eyes: 0.35, brows: 0.45, smile: 0.1, long: 0.1, wide: -0.1 }, eyes: 'blue' },
  { name: 'Verhees', full: 'Emilie Verhees', number: 12, line: 'A', look: { ...look(0xebb79e, 'ponytail', 0x3c2b26), browShape: 'full' }, face: { jaw: -0.1, chin: 0.3, full: -0.1, nose: 0.3, bridge: 0.2, lips: -0.2, mouth: 0.3, eyes: 0.35, brows: 0.3, wide: -0.1, smile: 0.1 }, eyes: 'grey' },
]
