import { loadBodyTemplate, REALISTIC, type BodyTemplate } from '../render/body'
import type { Actors } from '../render/actors'
import { GFX } from '../render/gfx'
import type { Hud } from '../render/hud'
import { loadProps } from '../render/props'
import type { Stage } from '../render/stage'
import type { StillPicture } from '../render/still'
import { category } from '../sim/category'
import type { Match } from '../sim/match'
import { LoadProgress } from './loading'
import { store } from './storage'
import { t as tr } from '../i18n/i18n'

const LOAD_TIMES_KEY = 'fieldhockey.loadTimes'
function readLoadTimes(): Record<string, number> | null {
  try {
    return JSON.parse(store.getItem(LOAD_TIMES_KEY) ?? 'null')
  } catch {
    return null
  }
}

/*
 * The loading line under the teams, in three steps: the players, then the scenery (the realistic
 * stadium, its programs, its shadows on the pitch), then the check of what the graphics card can
 * draw (render/startcheck.ts). The start buttons wait for all of it, so the switches and pauses of loading
 * happen while the player can see what is going on, not in the menu that looks ready. One
 * percentage over all three (game/loading.ts): what can be counted is (the files, the programs
 * prepared on WebGPU), and between counts each step creeps on with its time against the time it
 * took on the last visit, so the line never stands still (the scenery step used to stand at 60%
 * for 6-8 s).
 */
export class Startup {
  private readonly loading = new LoadProgress(
    [
      { id: 'players', text: tr('Spelers laden…'), expectMs: 2500, parts: { files: 0.85 } },
      // The scenery's files; the programs of the stadium and the players; the picture with everything
      // shown (drawEverything); the stadium's shadows on the pitch.
      { id: 'scenery', text: tr('Omgeving laden…'), expectMs: 7000, parts: { files: 0.15, programs: 0.35, everything: 0.15, shadows: 0.15 } },
      { id: 'check', text: tr('Beeldkwaliteit bepalen…'), expectMs: 1200, parts: { levels: 0.5 } },
    ],
    readLoadTimes(),
  )
  /** The player model, once loaded (tennis and padel use the same figures). */
  bodyTemplate: BodyTemplate | null = null
  /** The player model and the realistic scenery have loaded (or failed): the start check may begin. */
  loaded = false

  constructor(
    private readonly stage: Stage,
    private readonly still: StillPicture,
    private readonly actors: Actors,
    private readonly match: Match,
    private readonly hud: Hud,
  ) {
    this.loading.begin('players', performance.now())
    this.tick()
    this.loadModels()
  }

  /** The start check begins (render/startcheck.ts). */
  beginCheck(now: number): void {
    this.loading.begin('check', now)
  }

  /** A countable part of a step is this far (0..1). */
  part(step: 'scenery' | 'check', part: string, fraction: number): void {
    this.loading.part(step, part, fraction)
  }

  private shownPercent = -1
  private shownText = ''
  private shownAt = -Infinity
  /**
   * Each frame while loading (its own loop: the game's frame skips drawing while programs are
   * prepared): the line moves on at most four times a second, or when the step changes. Each change
   * has the browser compose the page again, which takes a little from the preparations beside it.
   */
  private tick(): void {
    if (this.stage.loadingDone) return
    requestAnimationFrame(() => this.tick())
    const now = performance.now()
    if (this.stage.sceneryIn) this.loading.part('scenery', 'programs', this.stage.preparedFraction())
    const { fraction, text } = this.loading.at(now)
    const percent = Math.floor(fraction * 100)
    if (text === this.shownText && (percent === this.shownPercent || now - this.shownAt < 250)) return
    this.shownPercent = percent
    this.shownText = text
    this.shownAt = now
    this.hud.setLoading(fraction, `${text} ${percent}%`)
  }

  /** The players are in: the scenery step. Should anything after this hang, the buttons free up anyway. */
  private sceneryNext(): void {
    this.loading.begin('scenery', performance.now())
    window.setTimeout(() => this.finish(), 30_000)
  }

  finish(): void {
    if (this.stage.loadingDone) return
    this.stage.loadingDone = true
    this.loading.end('check', performance.now())
    try {
      store.setItem(LOAD_TIMES_KEY, JSON.stringify(this.loading.remember(readLoadTimes())))
    } catch {
      // (Private browsing without storage: the defaults next time.)
    }
    this.hud.setLoading(null)
    this.still.hide()
  }

  /**
   * The rigged player model loads in the background; until then the simple players are shown.
   * Add ?simpel to the address to keep the simple players (for slow computers or comparing).
   */
  private loadModels(): void {
    if (!new URLSearchParams(location.search).has('simpel')) {
      // The scenery at the same time as the players (render/props.ts), not after them.
      const scenery = REALISTIC ? loadProps((f) => this.loading.part('scenery', 'files', f)) : null
      scenery?.catch(() => {})
      if (scenery && GFX.webgpu) this.stage.waitScenery = performance.now() + 15_000
      loadBodyTemplate((f) => this.loading.part('players', 'files', f))
        .then((t) => {
          this.bodyTemplate = t
          this.actors.useBodies(t, this.match)
          if (!this.stage.waitScenery) this.stage.warmUp()
          this.sceneryNext()
          this.loadFemale()
          this.loadYoung()
          // Then the realistic crowd and scenery (render/props.ts): the stadium is built again with them.
          if (scenery) {
            scenery
              .then(() => {
                this.stage.sceneryArrived()
                // The simpler stadium on screen (WebGL draws it while WebGPU still prepares) gives way
                // to the realistic one behind a still of the last picture, which fades once that is drawn.
                this.still.whenCovered(() => {
                  this.stage.rebuild(this.match.opponent)
                  this.still.uncoverWhenDrawn = true
                })
              })
              .catch((err) => {
                console.error('Realistic scenery could not be loaded, keeping the simple one.', err)
                if (this.stage.waitScenery) {
                  this.stage.waitScenery = 0
                  this.stage.warmUp()
                }
              })
              .finally(() => (this.loaded = true))
          } else this.loaded = true
        })
        .catch((err) => {
          console.error('Player model could not be loaded, keeping simple players.', err)
          this.actors.simple = true
          this.stage.waitScenery = 0
          this.stage.warmUp()
          this.sceneryNext()
          this.loaded = true
        })
    } else {
      this.actors.simple = true
      this.sceneryNext()
      this.loaded = true
    }
  }

  /** The female model: loaded once a girls' or women's category is played (after the male one). */
  private femaleLoad: Promise<void> | null = null
  loadFemale(): void {
    if (this.femaleLoad || !this.bodyTemplate || !category().girls) return
    this.femaleLoad = loadBodyTemplate(undefined, 'female')
      .then((t) => {
        this.actors.useFemale(t, this.match)
        this.stage.warmUp()
      })
      .catch((err) => console.error('Female player model could not be loaded, keeping simple players.', err))
  }

  /**
   * The children's model for the boys or the girls: loaded once a youth category (U10, U12) is played,
   * after the men's (which the umpires keep). Without it (an older build) the adults play.
   */
  private readonly youngLoad: Partial<Record<'male' | 'female', Promise<void>>> = {}
  loadYoung(): void {
    const c = category()
    const kind = c.girls ? 'female' : 'male'
    if (this.youngLoad[kind] || !this.bodyTemplate || c.age === 'senior') return
    this.youngLoad[kind] = loadBodyTemplate(undefined, kind, 'child')
      .then((t) => {
        this.actors.useYoung(t, this.match)
        this.stage.warmUp()
      })
      .catch((err) => console.warn('Children\'s player model could not be loaded, the adults play.', err))
  }
}
