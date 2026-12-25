import type { Face, Look } from './looks'

/*
 * The real first teams of Gantoise, Heren 1 and Dames 1, as on the Carlsberg 0.0 Hockey League
 * site (season 2026-2027): name, shirt number and line. Players are called by their surname, with
 * an initial when two share it. The look (skin, hair, beard) is matched to the team photos: the
 * skin and hair colours were measured on the photos, the hairstyle picked by eye.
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
  /** The face shape for the realistic model, matched to the photo by eye (see looks.ts FACE_AXES). */
  face?: Face
}

const look = (skin: number, hair: Look['hair'], hairColor: number, beard?: Look['beard']): Look => (beard ? { skin, hair, hairColor, beard } : { skin, hair, hairColor })

/** Heren 1. */
export const HEREN_1: SquadMember[] = [
  { name: 'Rafi Dvoracek', full: 'Adrián Rafi Dvoracek', number: 1, line: 'GK', look: look(0xe8bf9f, 'parted', 0x3a2418) },
  { name: 'De Paepe', full: 'Reinhard De Paepe', number: 2, line: 'GK', look: look(0xdda584, 'parted', 0x4a2e20, 'stubble') },
  { name: 'M. De Witte', full: 'Mathis De Witte', number: 4, line: 'D', look: look(0xce916d, 'buzzed', 0x1c110c) },
  { name: 'Molenaar', full: 'Hugues Molenaar', number: 10, line: 'D', look: look(0xd09772, 'parted', 0x2c1a11) },
  { name: 'Deplus', full: 'Maxime Deplus', number: 11, line: 'D', look: look(0xe6b692, 'parted', 0x7a5232) },
  { name: 'Martinache', full: 'Malo Martinache', number: 14, line: 'D', look: look(0xcd9573, 'parted', 0x150c09) },
  { name: 'Hendrickx', full: 'Alexander Hendrickx', number: 16, line: 'D', look: look(0xd59275, 'buzzed', 0x130d0c, 'stubble') },
  { name: 'Rogge', full: 'Nathan Rogge', number: 8, line: 'M', look: look(0xdea989, 'parted', 0x6e4a2e) },
  { name: 'Goyet', full: 'François Goyet', number: 15, line: 'M', look: look(0xcc9170, 'long', 0x150d0b, 'mustache') },
  { name: 'Murray', full: 'Sean Murray', number: 17, line: 'M', look: look(0xe5bca2, 'parted', 0x21140f) },
  { name: 'J. De Witte', full: 'Joe De Witte', number: 19, line: 'M', look: look(0xd5a080, 'parted', 0x2a170e) },
  { name: 'A. Kina', full: 'Antoine Kina', number: 24, line: 'M', look: look(0xdca38a, 'long', 0x3a2214, 'mustache') },
  { name: 'Sellier', full: 'Corentin Sellier', number: 6, line: 'A', look: look(0xe0ac84, 'long', 0x1a110e) },
  { name: 'Hellin', full: 'Guillaume Hellin', number: 7, line: 'A', look: look(0xdbac92, 'buzzed', 0x251610, 'stubble') },
  { name: 'Duvekot', full: 'Roman Duvekot', number: 9, line: 'A', look: look(0xd29872, 'long', 0x0e0a09) },
  { name: 'Tynevez', full: 'Etienne Tynevez', number: 21, line: 'A', look: look(0xd7a28b, 'parted', 0x2a170e, 'mustache') },
  { name: 'Tichon', full: 'Arthur Tichon', number: 25, line: 'A', look: look(0xe0ab8a, 'long', 0xc29c62) },
  { name: 'Lauwers', full: 'Mathis Lauwers', number: 27, line: 'A', look: look(0xe4ae91, 'parted', 0x21140f) },
  { name: 'Bruggeman', full: 'Adrien Bruggeman', number: 28, line: 'A', look: look(0xcc9375, 'long', 0x3a2216) },
  { name: 'H. Kina', full: 'Harrison Kina', number: 99, line: 'A', look: look(0xdca582, 'long', 0xa07c4e) },
  { name: 'Esquelin', full: 'Emile Esquelin', number: 12, line: 'A', look: look(0xd99f7a, 'buzzed', 0x1b110e, 'beard') },
]

/** Dames 1. */
export const DAMES_1: SquadMember[] = [
  { name: 'De Ryck', full: 'Pauline De Ryck', number: 1, line: 'GK', look: look(0xe8ac8a, 'ponytail', 0x412a22) },
  { name: 'Asselman', full: 'Anouck Asselman', number: 31, line: 'GK', look: look(0xe6b18f, 'long', 0x3a2518) },
  { name: 'Brasseur', full: 'Hélène Brasseur', number: 19, line: 'D', look: look(0xfbd6b1, 'bun', 0x422d1f) },
  { name: 'Cuffez', full: 'Ilke Cuffez', number: 5, line: 'D', look: look(0xe9b69a, 'ponytail', 0xc6a06c) },
  { name: 'A. Vanden Borre', full: 'Anne-Sophie Vanden Borre', number: 15, line: 'D', look: look(0xebbc9e, 'bun', 0x8c6446) },
  { name: 'S. Vanden Borre', full: 'Stephanie Vanden Borre', number: 22, line: 'D', look: look(0xf5c59a, 'ponytail', 0x5a3c22) },
  { name: 'Fernandez', full: 'Guadelupe Fernandez Lacort', number: 14, line: 'M', look: look(0xe5ab83, 'ponytail', 0x271c18) },
  { name: 'Gerniers', full: 'Alix Gerniers', number: 13, line: 'M', look: look(0xe1a07e, 'ponytail', 0x593c2e) },
  { name: 'Van den Abeele', full: 'Fee Van den Abeele', number: 7, line: 'M', look: look(0xe7a786, 'ponytail', 0x31231e) },
  { name: 'Vizcaino', full: 'Meritxell Vizcaino', number: 21, line: 'M', look: look(0xe3ae84, 'ponytail', 0x2d211c) },
  { name: 'Toccalino', full: 'Sofia Poy Toccalino', number: 99, line: 'M', look: look(0xf6c697, 'ponytail', 0x4a3424) },
  { name: 'Van Hecke', full: 'Louise Van Hecke', number: 32, line: 'M', look: look(0xe7a984, 'bun', 0xc4a27a) },
  { name: 'Ballenghien', full: 'Ambre Ballenghien', number: 30, line: 'A', look: look(0xc68c58, 'bun', 0x2a1a10) },
  { name: 'Granatto', full: 'Vicky Granatto', number: 8, line: 'A', look: look(0xe3a47c, 'bun', 0x120d0c) },
  { name: 'Matthysen', full: 'Alexine Matthysen', number: 16, line: 'A', look: look(0xe7ab82, 'ponytail', 0x664232) },
  { name: 'Steenbeke', full: 'Roseline Steenbeke', number: 4, line: 'A', look: look(0xeec3a8, 'ponytail', 0x8a5034) },
  { name: 'Van de Velde', full: 'Lies Van de Velde', number: 26, line: 'A', look: look(0xf1bf9d, 'ponytail', 0xc29660) },
  { name: 'Van Remortel', full: 'Alexi Van Remortel', number: 20, line: 'A', look: look(0xedb18f, 'ponytail', 0x4c3329) },
  { name: 'Verbeerst', full: 'Charlotte Verbeerst', number: 18, line: 'A', look: look(0xeab698, 'ponytail', 0x452d24) },
  { name: 'Verhaeghe', full: 'Romanie Verhaeghe', number: 17, line: 'A', look: look(0xe8b49a, 'ponytail', 0x9a6a4a) },
  { name: 'Verhees', full: 'Emilie Verhees', number: 12, line: 'A', look: look(0xebb79e, 'ponytail', 0x3c2b26) },
]
