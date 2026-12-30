import * as THREE from 'three'
import type { OpponentTeam } from '../sim/teams'
import { REALISTIC } from './body'
import { GFX } from './gfx'
import { setKeyLight } from './playerlight'
import { OWN_SHADOW } from './shadowproxy'
import { buildWorld, type World } from './world'

/*
 * The stadium (or hall) in the scene, and getting what is new in the scene ready to draw: its
 * shadows on the pitch and the graphics programs, prepared in the background so that nothing
 * freezes the picture.
 */

/** three's compileAsync; WebGPU's also says how many programs it has made of how many (WebGL's doesn't). */
type Compile = (s: THREE.Object3D, c: THREE.Camera, target?: null, progress?: (e: ProgressEvent) => void) => Promise<unknown>

export interface StageHooks {
  camera: THREE.Camera
  /** Player bodies are still coming in. */
  busy(): boolean
  /** The quality level now. */
  level(): number
  /** No play and no walk-out: a slow picture may be drawn. */
  calm(): boolean
  /** Draw the picture with its effects. */
  render(): void
  /** A part of the scenery's loading step is this far (0..1). */
  part(part: 'shadows' | 'everything', fraction: number): void
}

export class Stage {
  world: World
  /** Set once loading is over (game/startup.ts). */
  loadingDone = false
  /** The realistic scenery's files are in: what is prepared and drawn from now on is its own. */
  sceneryIn = !REALISTIC

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly rendererReady: Promise<unknown>,
    opponent: OpponentTeam,
    private readonly hooks: StageHooks,
  ) {
    this.world = buildWorld(scene, opponent)
    // The players' rim light and skin follow the stadium's key light (render/playerlight.ts).
    setKeyLight(scene)
  }

  /** The realistic scenery has come in (its preparations are counted from here on). */
  sceneryArrived(): void {
    this.waitScenery = 0
    this.sceneryIn = true
    this.countFrom = this.preparations.length
  }

  /** Something waits to be prepared: not a moment to measure. */
  get pending(): boolean {
    return this.holdPicture() || this.drawAllAt !== Infinity || this.shadeDue || this.shading > 0
  }

  /** No program is being prepared: the renderer's output target may go. */
  get idle(): boolean {
    return this.compiling.size === 0
  }

  /** Straight after a picture: the stadium's shadows, once it has been on screen. */
  afterPicture(): void {
    if (this.shadeDue && !this.warming && this.drawAllAt === Infinity) this.shadeGround()
  }

  /*
   * The stadium's shadows on the turf, drawn once per stadium (render/groundshade.ts). Only after
   * the new stadium has been on screen once: the first picture of it uploads all of its geometry,
   * which, if the shadow picture did it, froze a built-in chip for over a second.
   */
  private shadeDue = true
  private shading = 0
  /** Settles when the stadium's shadows being drawn now are done (or given up). */
  private shadeDone: Promise<unknown> = Promise.resolve()
  private shadeGround(): void {
    const w = this.world
    this.shadeDue = false
    this.shading++
    this.shadeDone = this.rendererReady
      .then(() => (w === this.world ? w.shadeGround(this.renderer) : false))
      .then(() => {
        if (this.sceneryIn && w === this.world) this.hooks.part('shadows', 1)
      })
      .catch((err) => console.warn('No stadium shadows on the pitch.', err))
      .finally(() => this.shading--)
  }

  /** Build the stadium (or hall) again, e.g. for another opponent's colours, the other field or the weather. */
  rebuild(opponent: OpponentTeam): void {
    const old = this.world
    old.dispose()
    this.world = buildWorld(this.scene, opponent)
    setKeyLight(this.scene)
    this.shadeDue = true
    this.world.setDetail(this.hooks.level())
    this.warmUp()
    // Programs still being prepared for the old stadium upload its textures as they go, after it
    // was taken down: those stayed on the card until the next rebuild (a second copy of the pitch's
    // 4096 texture, 50 MB, when the realistic scenery arrived during the first one; the preparation
    // for the new stadium also brought back the old sun's shadow map, 32 MB). Once the preparations
    // running now are done (the new stadium's too), it is taken down once more, which frees
    // whatever they put back.
    void Promise.allSettled([...this.compiling]).then(() => old.dispose())
  }

  /*
   * New materials (another stadium, the player models, a tennis court) need their graphics programs
   * compiled before they can be drawn. Drawing straight away makes the browser wait for that, which
   * froze the page for a few seconds (e.g. switching between field and hall). Instead the programs
   * are compiled in the background (compileAsync) while the last picture stays on screen; the menu
   * keeps working meanwhile. At most a few seconds, in case the browser never says it is done.
   */
  private warming = 0
  private warmUntil = 0
  /** The program preparations still running (see rebuild). */
  private readonly compiling = new Set<Promise<unknown>>()
  warmUp(): void {
    // A second later: new bodies come in a few per frame (actors.ts), and the drone camera of the
    // menu then shows each player as the model it will have.
    this.drawAllAt = performance.now() + (this.loadingDone ? 1000 : 200)
    this.restStarted = false
    const r = this.renderer as unknown as { compileAsync?: Compile }
    if (!r.compileAsync) return
    this.warming++
    this.warmUntil = performance.now() + 6000
    // (Through the renderer's own output target, which render/post.ts frees again once no
    // preparation is running: `idle`.)
    // Not while the old stadium's shadows are still being drawn: those prepare programs for a picture
    // of their own, and what they freed when the stadium changed (the hall chosen within a second or
    // two of loading, on a slow or busy computer) was still in use here: some thirty programs
    // failed, and the old stadium stayed on the screen.
    // While loading (WebGPU), everything at once, once the bodies are in: nothing is drawn meanwhile,
    // and the picture with everything (drawEverything) can follow straight away.
    const all = GFX.webgpu && !this.loadingDone && this.sceneryIn && REALISTIC
    if (all) this.restStarted = true
    const round = all ? ++this.restRound : 0
    if (all) {
      this.restDone = false
      this.restUntil = performance.now() + 12000
      this.warmUntil = performance.now() + 12000
      // The shadows on the pitch first, while the bodies come in (never beside a preparation: the
      // picture stayed black).
      if (this.shadeDue && this.compiling.size === 0) this.shadeGround()
    }
    const prepare = async () => {
      if (!all) return r.compileAsync!(this.scene, this.hooks.camera, null, this.counter())
      const until = performance.now() + 2000
      // (A few frames in a row: the bodies follow the models, the low-poly ones the level.)
      for (let calm = 0; calm < 4 && performance.now() < until && round === this.restRound; calm = this.hooks.busy() ? 0 : calm + 1) await new Promise((done) => requestAnimationFrame(done))
      // Another preparation was asked for meanwhile (the low-poly models): it does all of this.
      if (round !== this.restRound) return
      const undo = this.revealAll(false)
      try {
        return r.compileAsync!(this.scene, this.hooks.camera, null, this.counter())
      } finally {
        undo()
      }
    }
    const job = this.shading > 0 ? this.shadeDone.then(prepare) : prepare()
    this.compiling.add(job)
    job
      .catch(() => {})
      .finally(() => {
        if (all && round === this.restRound) this.restDone = true
        this.warming = Math.max(0, this.warming - 1)
        this.compiling.delete(job)
      })
  }

  /** Programs made and to make by each preparation while loading, for the loading line: [made, of]. */
  private readonly preparations: Array<[number, number]> = []
  /** The preparations from here on count (the ones for the realistic scenery and after). */
  private countFrom = 0
  /** A preparation's counter (none once loading is over). */
  private counter(): ((e: ProgressEvent) => void) | undefined {
    if (this.loadingDone) return undefined
    const count: [number, number] = [0, 0]
    this.preparations.push(count)
    return (e) => {
      count[0] = e.loaded
      count[1] = e.total
    }
  }

  /** The share of the programs counted so far that have been made. */
  preparedFraction(): number {
    let made = 0
    let of = 0
    for (let i = this.countFrom; i < this.preparations.length; i++) {
      made += this.preparations[i][0]
      of += this.preparations[i][1]
    }
    return of > 0 ? made / of : 0
  }

  /** Still compiling: skip drawing this frame (the last picture stays). */
  holdPicture(): boolean {
    return performance.now() < this.waitScenery || (this.warming > 0 && performance.now() < this.warmUntil)
  }

  /**
   * Until then (ms) nothing is drawn or prepared: the realistic scenery is on its way, and the simpler
   * stadium it replaces took a third of all programs (WebGPU). The page shows the picture it opened with
   * (index.html). 0: not waiting (any more).
   */
  waitScenery = 0

  /*
   * compileAsync only prepares what the camera sees right now, for the screen: not what is hidden
   * (the players' close-up parts, the tunnel, the celebration), not what lies behind the camera, not
   * the shadow pass, and under WebGPU not for the effect chain's own picture either. All of that was
   * still prepared on first sight, mostly as the teams walk out: a freeze of up to a second at the
   * start of every first match (seconds on a built-in graphics chip). So once things are loaded, at
   * a moment play is stopped (the menu, a stoppage), one picture is drawn with everything visible
   * and nothing culled, and straight after it the real picture, in the same frame: the screen only
   * ever shows the real one. That one frame is slow, behind the menu, instead of the match start.
   */
  private drawAllAt = Infinity
  /** Show everything, cull nothing (and let every body cast its own shadow): returns the undo. */
  private revealAll(casters: boolean): () => void {
    const shown: THREE.Object3D[] = []
    const culled: THREE.Object3D[] = []
    const casting: THREE.Object3D[] = []
    this.scene.traverse((o) => {
      // (Not a lamp that is off, world.ts: with one lamp more, every program is another one.)
      if (!o.visible && !(o as THREE.Light).isLight) {
        shown.push(o)
        o.visible = true
      }
      if (o.frustumCulled) {
        culled.push(o)
        o.frustumCulled = false
      }
      // Far players cast their shadow through a stand-in (shadowproxy.ts); close up the pieces of
      // their own bodies do: prepare that shadow pass too (not the brows and lashes, which never do).
      if (casters && o.userData[OWN_SHADOW] && !o.castShadow) {
        casting.push(o)
        o.castShadow = true
      }
    })
    return () => {
      for (const o of shown) o.visible = false
      for (const o of culled) o.frustumCulled = true
      for (const o of casting) o.castShadow = false
    }
  }

  /*
   * Before that one picture, the programs of everything it draws are prepared in the background
   * (compileAsync with everything shown), while the game goes on drawing: otherwise the picture made
   * some 20 of them on the spot (1.6 s of standstill at 3440x1440, then over a second more while
   * the card built them). The picture then only adds the shadow pass, whose programs the players
   * share (render/gfx.ts). It waits for that preparation, at most a few seconds.
   */
  private restRound = 0
  private restStarted = false
  private restDone = false
  private restUntil = 0
  private prepareRest(): void {
    this.restStarted = true
    this.restDone = true
    const r = this.renderer as unknown as { compileAsync?: Compile }
    if (!r.compileAsync) return
    this.restDone = false
    this.restUntil = performance.now() + 8000
    const round = ++this.restRound
    const undo = this.revealAll(false)
    let job: Promise<unknown>
    try {
      // (What to draw is taken at once; only the programs are made later.)
      job = r.compileAsync(this.scene, this.hooks.camera, null, this.counter())
    } finally {
      undo()
    }
    this.compiling.add(job)
    job
      .catch(() => {})
      .finally(() => {
        this.compiling.delete(job)
        if (round === this.restRound) this.restDone = true
      })
  }

  /** Time for the picture with everything (prepared first, see `prepareRest`)? */
  everythingDue(now: number): boolean {
    if (now < this.drawAllAt || (!this.loadingDone && this.hooks.busy()) || !this.hooks.calm()) return false
    if (!this.restStarted) this.prepareRest()
    return this.restDone || now >= this.restUntil
  }

  drawEverything(): void {
    this.drawAllAt = Infinity
    this.restStarted = false
    const undo = this.revealAll(true)
    try {
      this.hooks.render()
    } catch (err) {
      console.warn('Preparing everything for drawing failed; it is prepared on first sight instead.', err)
    } finally {
      undo()
      if (this.sceneryIn) this.hooks.part('everything', 1)
    }
  }
}
