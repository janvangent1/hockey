export type TeamId = 0 | 1
export type Role = 'GK' | 'LB' | 'LCB' | 'RCB' | 'RB' | 'LM' | 'CM' | 'RM' | 'LW' | 'ST' | 'RW'
export type PhaseKind = 'play' | 'set' | 'goal' | 'break' | 'full'
export type RestartKind = 'free' | 'sideline' | 'back15' | 'back23' | 'corner' | 'longcorner' | 'center' | 'stroke'
export type Device = 'keyboard' | 'gamepad' | 'touch'
export type CameraMode = 'broadcast' | 'side' | 'pro'

export interface Player {
  index: number
  team: TeamId
  role: Role
  label: string
  number: number
  name: string
  depth: number
  lane: number
  x: number
  z: number
  vx: number
  vz: number
  facing: number
  think: number
  retrap: number
  skin: number
  /** The real first teams: where this player plays (keeper, defence, midfield, attack). */
  line?: 'GK' | 'D' | 'M' | 'A'
  hasBall: boolean
  /** Sprint energy, 0..1. Sprinting drains it; it refills while not sprinting. */
  stamina: number
  /** Seconds left of being exhausted (slower than jogging, no sprint). */
  exhausted: number
}

export interface Restart {
  team: TeamId
  kind: RestartKind
  x: number
  z: number
  restrictCircle: boolean
}

export interface InputActions {
  moveX: number
  moveY: number
  aimX: number
  aimY: number
  aimActive: boolean
  sprint: boolean
  pass: boolean
  passHeld: boolean
  passReleased: boolean
  shoot: boolean
  shootHeld: boolean
  shootReleased: boolean
  /** How much lift is requested, 0..1 (Space held, or the controller's left trigger). */
  lift: number
  tackle: boolean
  switchPlayer: boolean
  toggleCamera: boolean
  menu: boolean
  device: Device
}

export interface Basis {
  fwdX: number
  fwdZ: number
  rightX: number
  rightZ: number
}

export function otherTeam(team: TeamId): TeamId {
  return team === 0 ? 1 : 0
}

export function emptyActions(): InputActions {
  return {
    moveX: 0,
    moveY: 0,
    aimX: 0,
    aimY: 0,
    aimActive: false,
    sprint: false,
    pass: false,
    passHeld: false,
    passReleased: false,
    shoot: false,
    shootHeld: false,
    shootReleased: false,
    lift: 0,
    tackle: false,
    switchPlayer: false,
    toggleCamera: false,
    menu: false,
    device: 'keyboard',
  }
}

export const BASIS_EAST: Basis = { fwdX: 1, fwdZ: 0, rightX: 0, rightZ: -1 }
