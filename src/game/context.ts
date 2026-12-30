import type * as THREE from 'three'
import type { MatchCamera } from '../camera/cameras'
import type { Controls } from '../input/controls'
import type { TouchControls } from '../input/touch'
import type { Haptics } from '../input/haptics'
import type { AutoFullscreen } from '../input/fullscreen'
import type { Hud, MenuMode, MenuTab } from '../render/hud'
import type { Actors } from '../render/actors'
import type { World } from '../render/world'
import type { Sound } from '../render/audio'
import type { BodyTemplate } from '../render/body'
import type { Match } from '../sim/match'
import type { OpponentTeam } from '../sim/teams'
import type { InputActions } from '../sim/types'
import type { Settings } from './settings'

/**
 * What the parts of the game share: the match and its drawing, the controls, the menu, and a few
 * actions on them. main.ts builds it once; the modes (online play, tennis and padel, trainings,
 * the tournament) each get it.
 */
export interface Game {
  readonly app: HTMLElement
  readonly canvas: HTMLCanvasElement
  readonly scene: THREE.Scene
  readonly match: Match
  readonly actors: Actors
  readonly camera: MatchCamera
  readonly hud: Hud
  readonly controls: Controls
  readonly touch: TouchControls
  readonly haptics: Haptics
  readonly sound: Sound
  readonly fullscreen: AutoFullscreen
  readonly settings: Settings
  /** The open menu sheet ('start', 'pause'), or null while playing. */
  menuMode: MenuMode | null
  /** The stadium or hall now in the scene. */
  world(): World
  /** The 3D player model once it has loaded (null: still the simple players). */
  bodyTemplate(): BodyTemplate | null
  /** Build the stadium again, e.g. for another opponent's colours or the other field. */
  rebuildWorld(opponent: OpponentTeam): void
  /** Close the menu; buttons still held from it don't pass or shoot. */
  closeMenu(): void
  openPause(): void
  resume(): void
  /** Back to the start menu, on a sheet. */
  showStart(tab?: MenuTab): void
  /** Controller and Escape in an open menu. */
  menuInput(actions: InputActions): void
  /** Buttons used to leave the menu do nothing until they are let go. */
  swallowButtons(actions: InputActions): InputActions
  /** The buttons held now must not count (a replay was skipped, a sheet closed). */
  swallowNow(): void
  /** New things in the scene: compile their graphics in the background (see render/stage.ts). */
  warmUp(): void
  /** Album stickers earned: the new ones go in and are shown. Returns the new ones. */
  earn(ids: readonly string[]): string[]
}
