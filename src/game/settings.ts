import { DIFFICULTIES, type DifficultyId } from '../sim/difficulty'
import { OPPONENTS, type OpponentId } from '../sim/teams'
import type { GameMode } from '../sim/pitch'
import { CATEGORIES, type CategoryId } from '../sim/category'
import { cleanTactic, type Tactic } from '../sim/tactics'
import { WEATHER_ORDER, type WeatherId } from '../sim/weather'
import { DRILL_ORDER, type DrillId } from '../sim/drills'
import { cleanBindings, KEYS_STORAGE, type Bindings } from '../input/keymap'
import type { Role } from '../sim/types'
import type { InputSource } from '../input/controls'

const SOURCES: InputSource[] = ['keys', 'keys-left', 'keys-right', 'pad1', 'pad2', 'touch']

const ROLES: readonly Role[] = ['GK', 'LB', 'LCB', 'RCB', 'RB', 'LM', 'CM', 'RM', 'LW', 'ST', 'RW']

/**
 * The player's own choices in the menu, kept on this device (localStorage): level, opponent, field
 * or hall, age, tennis length, tactic, weather, shoot-out on a draw, training, keys and nickname.
 * Online the room's settings are used for the match; these come back afterwards.
 */
const KEY = {
  difficulty: 'fieldhockey.difficulty',
  opponent: 'fieldhockey.opponent',
  mode: 'fieldhockey.mode',
  glow: 'fieldhockey.glow',
  category: 'fieldhockey.category',
  racketGames: 'fieldhockey.racketGames',
  tactic: 'fieldhockey.tactic',
  weather: 'fieldhockey.weather',
  shootout: 'fieldhockey.shootout',
  drill: 'fieldhockey.drill',
  name: 'fieldhockey.name',
  racketRun: 'fieldhockey.racketRun',
  // A new key: the first version stored a position even when none was chosen.
  myRole: 'fieldhockey.myPosition',
  local: 'fieldhockey.localInputs',
} as const

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // private mode or full: the choice just isn't remembered
  }
}

export class Settings {
  difficulty: DifficultyId
  opponent: OpponentId
  mode: GameMode
  /** The hall in fluo (glow-in-the-dark), when the admin has the edition switched on. */
  glow: boolean
  category: CategoryId
  racketGames: number
  /** Tennis and padel: the player runs to the ball by itself (for the youngest; normally you run yourself). */
  racketAuto: boolean
  tactic: Tactic
  weather: WeatherId
  shootout: boolean
  drill: DrillId
  bindings: Bindings
  /** "Mijn speler": the position the user plays all match (null = the whole team, switching). */
  myRole: Role | null
  /** Two players on this computer: where each one plays from (null = not chosen yet). */
  localSources: [InputSource, InputSource] | null

  constructor() {
    const d = read(KEY.difficulty)
    this.difficulty = d && d in DIFFICULTIES ? (d as DifficultyId) : 'normal'
    const o = read(KEY.opponent)
    this.opponent = o && o in OPPONENTS ? (o as OpponentId) : 'leeuwen'
    this.mode = read(KEY.mode) === 'indoor' ? 'indoor' : 'outdoor'
    this.glow = read(KEY.glow) === '1'
    // Every visit starts with the seniors (Heren 1 or Dames 1); only men or women is remembered.
    const c = read(KEY.category)
    this.category = c && c in CATEGORIES && CATEGORIES[c as CategoryId].girls ? 'women' : 'senior'
    const g = Number(read(KEY.racketGames))
    this.racketGames = [2, 4, 6].includes(g) ? g : 4
    this.racketAuto = read(KEY.racketRun) === 'auto'
    let tactic: unknown = null
    try {
      tactic = JSON.parse(read(KEY.tactic) ?? 'null')
    } catch {
      tactic = null
    }
    this.tactic = cleanTactic(tactic)
    const w = read(KEY.weather) as WeatherId | null
    this.weather = w && WEATHER_ORDER.includes(w) ? w : 'sun'
    this.shootout = read(KEY.shootout) === '1'
    const dr = read(KEY.drill) as DrillId | null
    this.drill = dr && DRILL_ORDER.includes(dr) ? dr : 'gates'
    this.bindings = cleanBindings(read(KEYS_STORAGE))
    const r = read(KEY.myRole) as Role | null
    this.myRole = r && ROLES.includes(r) ? r : null
    const l = (read(KEY.local) ?? '').split(',') as InputSource[]
    this.localSources = l.length === 2 && l.every((s) => SOURCES.includes(s)) && l[0] !== l[1] ? [l[0], l[1]] : null
  }

  /** The nickname used online and on the leaderboard ('' = none yet). */
  get name(): string {
    return read(KEY.name) ?? ''
  }

  set name(value: string) {
    write(KEY.name, value)
  }

  /** Remember the current choices. */
  save(): void {
    write(KEY.difficulty, this.difficulty)
    write(KEY.opponent, this.opponent)
    write(KEY.mode, this.mode)
    write(KEY.glow, this.glow ? '1' : '0')
    write(KEY.category, this.category)
    write(KEY.racketGames, String(this.racketGames))
    write(KEY.racketRun, this.racketAuto ? 'auto' : 'self')
    write(KEY.tactic, JSON.stringify(this.tactic))
    write(KEY.weather, this.weather)
    write(KEY.shootout, this.shootout ? '1' : '0')
    write(KEY.drill, this.drill)
    write(KEYS_STORAGE, JSON.stringify(this.bindings))
    write(KEY.myRole, this.myRole ?? '')
    write(KEY.local, this.localSources ? this.localSources.join(',') : '')
  }
}
