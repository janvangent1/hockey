/**
 * Opponent teams (team 1). Fictional Flemish clubs, each with its own kit and players.
 * To add a real club: copy an entry, change the name, short name, colours and player names,
 * and add its id to OPPONENT_ORDER.
 */
import type { Tactic } from './tactics'

export type OpponentId = 'leeuwen' | 'draken' | 'panters' | 'zeemeeuwen'

export interface OpponentTeam {
  id: OpponentId
  /** Full name, shown in the menu and the goal banner. */
  name: string
  /** Three letters for the scoreboard. */
  short: string
  shirt: number
  trim: number
  shorts: number
  socks: number
  /** Colour of the shirt numbers (CSS colour). */
  number: string
  /** Goalkeeper shirt colour. */
  gk: number
  /**
   * Squad of 16. Youth categories use the first 10 (8 start, 2 on the bench); senioren use all 16
   * (11 start outdoors). Shuffled each match.
   */
  names: string[]
  /** The same for the girls' and women's categories. */
  girls: string[]
  /** How this team plays (formation and style); every team plays a little differently. */
  tactic?: Tactic
}

export const OPPONENTS: Record<OpponentId, OpponentTeam> = {
  leeuwen: {
    id: 'leeuwen',
    name: 'Rode Leeuwen',
    short: 'LEE',
    shirt: 0xd62839,
    trim: 0xffffff,
    shorts: 0x1a1a1a,
    socks: 0xd62839,
    number: '#ffffff',
    gk: 0x14a56a,
    tactic: { formation: 'standard', style: 'balanced' },
    names: ['Wout', 'Seppe', 'Bram', 'Jasper', 'Milan', 'Tuur', 'Senne', 'Lowie', 'Jarne', 'Arne', 'Dries', 'Niels', 'Hannes', 'Quinten', 'Simon', 'Bas'],
    girls: ['Lore', 'Jana', 'Emma', 'Nina', 'Lena', 'Hanne', 'Ella', 'Roos', 'Fleur', 'Jade', 'Laure', 'Anke', 'Eline', 'Sien', 'Elise', 'Britt'],
  },
  draken: {
    id: 'draken',
    name: 'Groene Draken',
    short: 'DRA',
    shirt: 0x1f8a4c,
    trim: 0xffffff,
    shorts: 0x0f3d24,
    socks: 0x1f8a4c,
    number: '#ffffff',
    gk: 0xf0a202,
    tactic: { formation: 'standard', style: 'press' },
    names: ['Warre', 'Mathis', 'Ferre', 'Rune', 'Stan', 'Jens', 'Cyriel', 'Lander', 'Gilles', 'Joren', 'Pieter', 'Koen', 'Maarten', 'Ruben', 'Stijn', 'Wouter'],
    girls: ['Liv', 'Mona', 'Yana', 'Kato', 'Lies', 'Axelle', 'Noa', 'Tess', 'Lise', 'Paulien', 'Saar', 'Bente', 'Margot', 'Floor', 'Joke', 'Nele'],
  },
  panters: {
    id: 'panters',
    name: 'Zwarte Panters',
    short: 'PAN',
    shirt: 0x1d1d1d,
    trim: 0xf5c400,
    shorts: 0x1d1d1d,
    socks: 0xf5c400,
    number: '#f5c400',
    gk: 0xd23b4a,
    tactic: { formation: 'defend', style: 'deep' },
    names: ['Wannes', 'Jef', 'Robbe', 'Sander', 'Thibo', 'Vic', 'Nand', 'Kobe', 'Daan', 'Toon', 'Jonas', 'Thomas', 'Brecht', 'Dieter', 'Gert', 'Yves'],
    girls: ['Amélie', 'Ruth', 'Ona', 'Jitse', 'Luna', 'Feline', 'Stien', 'Marthe', 'Rhune', 'Kaat', 'Ilse', 'Griet', 'Hilde', 'Veerle', 'An', 'Wies'],
  },
  zeemeeuwen: {
    id: 'zeemeeuwen',
    name: 'Oranje Zeemeeuwen',
    short: 'ZEE',
    shirt: 0xf28c28,
    trim: 0x14213d,
    shorts: 0x14213d,
    socks: 0x14213d,
    number: '#14213d',
    gk: 0x14a56a,
    tactic: { formation: 'attack', style: 'counter' },
    names: ['Briek', 'Pim', 'Odin', 'Mauro', 'Lars', 'Mats', 'Ward', 'Tibo', 'Siebe', 'Lukas', 'Jelle', 'Sam', 'Klaas', 'Raf', 'Wim', 'Joost'],
    girls: ['Mira', 'Zita', 'Elin', 'Febe', 'Lien', 'Ilona', 'Tine', 'Fran', 'Maud', 'Nell', 'Sofie', 'Katrien', 'Eva', 'Evi', 'Lotte', 'Lynn'],
  },
}

export const OPPONENT_ORDER: OpponentId[] = ['leeuwen', 'draken', 'panters', 'zeemeeuwen']

/** 0xRRGGBB → "#rrggbb". */
export function css(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`
}
