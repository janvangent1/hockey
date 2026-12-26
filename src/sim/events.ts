import type { TeamId } from './types'

/* What the simulation tells the renderer, the sound and the announcer. */

/** Things that happened this step, for animation and effects. The renderer drains the list. */
export interface SimEvent {
  /** 'dive': a keeper went for the ball without keeping it: missed or deflected it (drawn only). */
  kind: 'shot' | 'pass' | 'tackle' | 'steal' | 'trap' | 'save' | 'dive' | 'sub' | 'whistle' | 'board' | 'call'
  player: number
  power: number
  /** 0..1 how much the ball was lifted (shots and passes); a keeper's save, dive or trap: the ball's height in metres. */
  lift?: number
  /** For a steal: the player who lost the ball. */
  victim?: number
  /** For a whistle: which umpire signal to show. */
  signal?: UmpireSignal
  /** For an offence: the penalty signal that follows ('free' or 'corner'). */
  penalty?: UmpireSignal
  /** For a whistle: the team that gets the ball, and where it happened (a keeper's save, dive or trap: where the ball passed the keeper). */
  team?: TeamId
  x?: number
  z?: number
  /** For a substitution: the name of the player who went off (`player` is the one who came on). */
  name?: string
}

/**
 * Umpire hand signals, after the FIH Rules of Hockey (Umpiring, Rule 4). For an offence
 * ('foot', 'obstruction') the umpire first shows the offence, then the penalty.
 */
export type UmpireSignal = 'free' | 'foot' | 'obstruction' | 'dangerous' | 'sideline' | 'back15' | 'longcorner' | 'corner' | 'stroke' | 'goal' | 'end'
