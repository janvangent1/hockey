import * as THREE from 'three'
import { Match } from '../sim/match'
import { MODE, PITCH } from '../sim/pitch'
import { WEATHER } from '../sim/weather'
import { stickPoint } from '../sim/player'
import { lookOf } from '../sim/looks'
import { category } from '../sim/category'
import type { Player } from '../sim/types'
import type { OpponentTeam } from '../sim/teams'
import { loadBodyLod, type BodyKind, type BodyTemplate, type ModelBody } from './body'
import { bodyDetail, FAR_LOD_LEVEL, NO_SHADOW_LEVEL, PIXEL_SCALE } from './quality'
import { ShadowProxy } from './shadowproxy'
import { InstanceBatch } from './batch'
import { blobTexture, identityOf, Rig, sunShadowTexture } from './rig'
import { SUNLIT } from './playerlight'
import { keyLight } from './playerlight'
import { FLUO, glowing } from './glow'
import { Spray } from './spray'
import { GoalFx } from './goalfx'
import { BallTrail } from './trail'
import { BALL_EMISSIVE, BALL_R, ballMesh } from './ball'
import { Umpire } from './umpire'
import { FIGURE_CENTER_Y, FIGURE_RADIUS, skipMatricesWhileHidden } from './cull'

/*
 * Everything that moves on the field, drawn from the match each frame: the players (rig.ts), the
 * umpires (umpire.ts), the ball with its trail and shadow, the turf spray (spray.ts), and the rings
 * and markers (the player you steer, the 5 m circle at a restart, the training cones).
 */

/**
 * The ball is drawn at its real size (73 mm across) up close, and a little bigger the further the
 * camera is, so it stays easy to follow from the wide cameras: radius = distance x BALL_GROWTH, at
 * most the simulation's radius (0.12 m, which the gameplay is tuned on; see sim/ball.ts).
 */
const BALL_GROWTH = 0.0019
/** How fast the drawn ball joins the simulated one after leaving the stick (s, time constant), and the largest gap it bridges (m). */
const RELEASE_FADE = 0.06
const RELEASE_MAX = 1.2
/** New bodies made per frame at most when switching models (the rest follow in the next frames). */
const NEW_BODIES_PER_FRAME = 3
/** Each player's contact shadow: a soft dark disc on the turf, in the player's frame. */
const BLOB = new THREE.PlaneGeometry(1.1, 1.1)
const BLOB_LOCAL = new THREE.Matrix4().makeRotationX(-Math.PI / 2).setPosition(0, 0.02, 0)
const _m = new THREE.Matrix4()
/**
 * Without real-time shadows (from NO_SHADOW_LEVEL, e.g. most built-in graphics chips) each player
 * still casts one on the turf, away from the sun and as long as its height makes it: a soft
 * silhouette from the feet (sunShadowTexture), all players in one draw. Without it the players
 * seemed to float over the pitch in the zoomed-out view. Its feet end at the player's origin.
 */
const SUN_SHADOW = new THREE.PlaneGeometry(0.75, 1).rotateX(-Math.PI / 2).translate(0, 0.021, -0.5)
/** A standing player's height (m) for the shadow's length, and the longest it gets (a low sun). */
const SHADOW_HEIGHT = 1.75
const SHADOW_MAX = 6
const _q = new THREE.Quaternion()
const _s = new THREE.Vector3()
const _s2 = new THREE.Vector3()
const _up = new THREE.Vector3(0, 1, 0)
/** Shadow stand-ins made per frame at most (shadowproxy.ts; the first of a kind merges its geometry). */
const NEW_PROXIES_PER_FRAME = 4
/**
 * The top of a figure's sphere (cull.ts), for the length of its shadow; and a margin round the
 * shadow (m) for its soft edge.
 */
const FIGURE_TOP = FIGURE_CENTER_Y + FIGURE_RADIUS
const SHADOW_EDGE = 0.5
const _frustum = new THREE.Frustum()
const _viewProj = new THREE.Matrix4()
const _centre = new THREE.Vector3()

export class Actors {
  private readonly rigs: Rig[]
  private readonly scene: THREE.Scene
  private readonly contact: THREE.MeshBasicMaterial
  private readonly sunShadow: THREE.MeshBasicMaterial
  private opponent: OpponentTeam
  private template: BodyTemplate | null = null
  /** The female model (girls and women), loaded when such a category is first played. */
  private female: BodyTemplate | null = null
  /**
   * The children's models (boys and girls of the U10 and U12), loaded when such a category is first
   * played. Until then, or when they can't be loaded (an older build), the adults play.
   */
  private readonly young: Record<BodyKind, BodyTemplate | null> = { male: null, female: null }
  private umpires: Umpire[] = []
  /** The low-poly version of each realistic model (see `setLevel`), loaded when a device first needs it. */
  private readonly lod = new Map<BodyTemplate, BodyTemplate>()
  private readonly lodLoading = new Set<BodyTemplate>()
  private readonly lodFailed = new Set<BodyTemplate>()
  private level = 0
  private newBodies = 0
  private newProxies = 0
  /** Each full-detail body's shadow stand-in (null: none could be made for it). */
  private readonly proxies = new WeakMap<ModelBody, ShadowProxy | null>()
  /**
   * The players' sticks and contact shadows, each kind drawn as one instanced mesh (batch.ts)
   * instead of 22 objects (the sticks twice: also in the shadow pass). The stick each rig holds.
   */
  private readonly sticks: InstanceBatch
  private readonly blobs: InstanceBatch
  private readonly stickOf = new WeakMap<Rig, THREE.Mesh>()
  /** The umpire nearest the ball when the whistle went: the camera zooms in on them. */
  private focus: Umpire | null = null
  private readonly ring: THREE.Mesh
  /** Multiplayer: a ring under each other human's player (blue when on your team, red when against). */
  private readonly otherRings: THREE.Mesh[] = []
  private readonly marker: THREE.Mesh
  /** Passing training: a big ring under the team-mate to pass to. */
  private readonly targetRing: THREE.Mesh
  private readonly five: THREE.Mesh
  private readonly ball: THREE.Mesh
  private readonly blob: THREE.Mesh
  private readonly spray: Spray
  private readonly goal = new GoalFx()
  /** The ball hit a goal's back- or side-board this frame (strength 0..1), for the knock sound. */
  readonly knocks: number[] = []
  private readonly trail = new BallTrail()
  private readonly carried = new THREE.Vector3()
  /**
   * Where the drawn ball was against the simulated one when it left the stick, fading out
   * (RELEASE_FADE): carried, it is drawn on the blade, which in a drag flick is drawn back beside
   * the right foot, half a metre from where the simulation lets it go.
   */
  private readonly released = new THREE.Vector3()
  private wasCarried = false
  private readonly tmp = new THREE.Vector3()
  private readonly ballLocal = new THREE.Vector3()
  /** The ball's turn round its axle so far (radians), and its drawn radius. */
  private spin = 0
  private drawnR = BALL_R
  private t = 0

  constructor(scene: THREE.Scene, match: Match) {
    const contact = new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false })
    this.contact = contact
    this.sunShadow = new THREE.MeshBasicMaterial({ map: sunShadowTexture(), transparent: true, depthWrite: false })
    this.scene = scene
    this.opponent = match.opponent
    this.sticks = new InstanceBatch(scene, (m) => (m.castShadow = true))
    this.blobs = new InstanceBatch(scene)
    this.rigs = match.players.map((p) => this.makeRig(p))

    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.6, 0.74, 40),
      new THREE.MeshBasicMaterial({ color: 0xffe08a, side: THREE.DoubleSide, transparent: true, depthWrite: false, toneMapped: false }),
    )
    this.ring.rotation.x = -Math.PI / 2
    this.ring.renderOrder = 1
    scene.add(this.ring)
    // Up to three other humans (2 against 2).
    const otherRing = new THREE.RingGeometry(0.6, 0.74, 40)
    for (let k = 0; k < 3; k++) {
      const ring = new THREE.Mesh(
        otherRing,
        new THREE.MeshBasicMaterial({ color: 0x7fd0ff, side: THREE.DoubleSide, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.renderOrder = 1
      ring.visible = false
      scene.add(ring)
      this.otherRings.push(ring)
    }

    this.targetRing = new THREE.Mesh(
      new THREE.RingGeometry(0.85, 1.15, 40),
      new THREE.MeshBasicMaterial({ color: 0xffd400, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false }),
    )
    this.targetRing.rotation.x = -Math.PI / 2
    this.targetRing.renderOrder = 1
    this.targetRing.visible = false
    scene.add(this.targetRing)

    const cone = new THREE.ConeGeometry(0.17, 0.32, 3)
    cone.rotateX(Math.PI)
    this.marker = new THREE.Mesh(cone, new THREE.MeshBasicMaterial({ color: 0xff7a59, toneMapped: false }))
    scene.add(this.marker)

    this.five = new THREE.Mesh(
      new THREE.RingGeometry(4.9, 5.05, 64),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false }),
    )
    this.five.rotation.x = -Math.PI / 2
    this.five.position.y = 0.05
    scene.add(this.five)

    this.ball = ballMesh(BALL_R)
    this.ball.castShadow = true
    scene.add(this.ball)
    this.blob = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), contact.clone())
    this.blob.rotation.x = -Math.PI / 2
    this.blob.position.y = 0.025
    scene.add(this.blob)

    this.spray = new Spray(scene)

    scene.add(this.trail.mesh)
  }

  /** Take a player's model out of the scene for good and free what was made for it. */
  private dropRig(rig: Rig | undefined): void {
    if (!rig) return
    this.scene.remove(rig.root)
    rig.dispose()
  }

  /**
   * The model a player of this category is drawn with: the children's in the youth categories
   * (the adults' until it is in), else the men's or the women's.
   */
  private playerModel(female: boolean): BodyTemplate | null {
    const adult = female ? this.female : this.template
    if (category().age === 'senior') return adult
    return this.young[female ? 'female' : 'male'] ?? adult
  }

  private makeRig(p: Player): Rig {
    // Until the female model is in, girls are drawn as simple figures (with a skirt).
    const rig = new Rig(p, this.opponent, this.playerModel(lookOf(p).female))
    // The stick is drawn with the others (one batch per stick colour); the rig still moves its
    // holder. The fluo stick (three materials) stays a mesh of its own.
    const stick = rig.stick.children[0] as THREE.Mesh | undefined
    if (stick?.isMesh && !Array.isArray(stick.material) && rig.stick.children.length === 1) {
      rig.stick.remove(stick)
      stick.updateMatrix()
      this.stickOf.set(rig, stick)
    }
    rig.root.matrixAutoUpdate = false
    skipMatricesWhileHidden(rig.root)
    this.scene.add(rig.root)
    return rig
  }

  private readonly camPos = new THREE.Vector3(0, 50, 40)
  private tall = Infinity
  private readonly cones: THREE.Mesh[] = []
  private conesKey = ''

  private readonly coneMats = {
    open: new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.5 }),
    done: new THREE.MeshStandardMaterial({ color: 0x3ad16b, roughness: 0.5 }),
    missed: new THREE.MeshStandardMaterial({ color: 0xe23b3b, roughness: 0.5 }),
  }
  private startLine: THREE.Mesh | null = null

  /**
   * Training: the gates (two cones each: orange to do, green when gone through, red when missed)
   * and the white start line. Shown only during a training session.
   */
  private syncCones(match: Match): void {
    const key = match.training ? match.cones.map((c) => `${c.x.toFixed(1)},${c.z.toFixed(1)}`).join(';') : ''
    if (key !== this.conesKey) {
      this.conesKey = key
      for (const c of this.cones) this.scene.remove(c)
      this.cones.length = 0
      if (this.startLine) this.scene.remove(this.startLine)
      this.startLine = null
      if (match.training) {
        const geo = new THREE.ConeGeometry(0.22, 0.6, 14)
        geo.translate(0, 0.3, 0)
        for (const c of match.cones) {
          for (const side of [-1, 1]) {
            const m = new THREE.Mesh(geo, this.coneMats.open)
            m.position.set(c.x, 0, c.z + side * Match.GATE_HALF)
            m.castShadow = true
            this.scene.add(m)
            this.cones.push(m)
          }
        }
        const line = new THREE.Mesh(
          new THREE.PlaneGeometry(0.25, PITCH.halfW * 1.2),
          new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false }),
        )
        line.rotation.x = -Math.PI / 2
        line.position.set(match.trainingLine, 0.03, 0)
        line.renderOrder = 1
        this.scene.add(line)
        this.startLine = line
      }
    }
    if (!match.training) return
    match.cones.forEach((c, i) => {
      const mat = this.coneMats[c.state]
      this.cones[i * 2].material = mat
      this.cones[i * 2 + 1].material = mat
    })
  }

  /** Players closer to the camera than this (m) get their full detail (lowered on slow devices). */
  detailRange = 15

  /**
   * The automatic quality level (render/quality.ts): from FAR_LOD_LEVEL on, players and umpires
   * far from the camera are drawn as the low-poly model, from LOD_LEVEL on all of them.
   */
  setLevel(level: number): void {
    this.level = level
    this.spray.setLevel(level)
    if (level >= FAR_LOD_LEVEL && this.template?.real) this.loadLod(this.template)
    for (const t of [this.young.male, this.young.female]) if (level >= FAR_LOD_LEVEL && t?.real && category().age !== 'senior') this.loadLod(t)
  }

  /**
   * Still changing what is drawn: the player model or the low-poly one is loading, or the last
   * frame swapped bodies or shadow stand-ins (a few per frame). The start check waits for this.
   */
  get busy(): boolean {
    let loading = false
    for (const t of this.lodLoading) loading ||= !this.lod.has(t) && !this.lodFailed.has(t)
    return (!this.template && !this.simple) || loading || this.newBodies > 0 || this.newProxies > 0
  }

  /** No player model is coming (?simpel, or it could not be loaded): the simple players stay. */
  simple = false

  /** A model loaded later (the low-poly one): stage.ts prepares its programs behind the menu. */
  onModelLoaded: (() => void) | null = null

  private loadLod(full: BodyTemplate): void {
    if (this.lod.has(full) || this.lodLoading.has(full)) return
    this.lodLoading.add(full)
    loadBodyLod(full)
      .then((t) => {
        this.lod.set(full, t)
        this.onModelLoaded?.()
      })
      // (Not tried again: the full model is drawn instead.)
      .catch((err) => {
        this.lodFailed.add(full)
        console.error('The low-poly player model could not be loaded.', err)
      })
  }

  /**
   * The model a player or umpire at this squared distance from the camera should be drawn with:
   * the realistic one or its low-poly version (see `bodyDetail`). `now`: the model it has.
   */
  private modelFor(real: BodyTemplate | null, now: BodyTemplate | null, d2: number): BodyTemplate | null {
    if (!real?.real) return real
    const lod = this.lod.get(real)
    const want = bodyDetail(this.level, d2, now !== null && now === lod, this.tall)
    if (want === 'full') return real
    if (!lod) this.loadLod(real)
    return lod ?? real
  }

  /** How tall a player at this squared distance stands in the picture as drawn (pixels). */
  private pixels(d2: number): number {
    return (this.tall * PIXEL_SCALE[Math.max(0, this.level)]) / Math.sqrt(Math.max(1, d2))
  }

  /** Switch to `want` if it differs, within this frame's budget of new bodies. */
  private switchModel(target: { model: BodyTemplate | null; useTemplate(t: BodyTemplate): boolean }, want: BodyTemplate | null): void {
    if (!want || want === target.model || this.newBodies >= NEW_BODIES_PER_FRAME) return
    if (!target.useTemplate(want)) this.newBodies++
  }

  /**
   * With shadows on, a full-detail body away from the camera casts its shadow with one stand-in
   * mesh instead of all its pieces (shadowproxy.ts). `model`: the model the body was made from.
   */
  private shadowProxy(body: ModelBody | null, model: BodyTemplate | null, who: 'player' | 'keeper' | 'umpire', d2: number): void {
    if (!body || !model?.real || model.lod || this.level >= NO_SHADOW_LEVEL) return
    let proxy = this.proxies.get(body)
    if (proxy === undefined) {
      const lod = this.lod.get(model)
      if (!lod) {
        this.loadLod(model)
        return
      }
      if (this.newProxies >= NEW_PROXIES_PER_FRAME) return
      this.newProxies++
      // The low-poly twin of the model the body was made from (the keeper and the umpire have their own).
      const twin = who === 'keeper' ? lod.real?.keeper.scene : who === 'umpire' ? lod.real?.umpire?.scene : lod.scene
      proxy = twin ? ShadowProxy.make(body.object, twin) : null
      this.proxies.set(body, proxy)
    }
    proxy?.update(d2)
  }

  /**
   * Tell the actors where the camera is, so far-away details can be skipped. `tall`: see `bodyDetail`.
   */
  setCamera(pos: THREE.Vector3, tall: number): void {
    this.camPos.copy(pos)
    this.tall = tall
  }

  /** Where the camera should look while an umpire signals, or null. */
  umpireFocus(): { x: number; z: number; side: number } | null {
    const u = this.focus
    if (!u || !u.signalling) return null
    return { x: u.x, z: u.z, side: u.side }
  }

  /** The female model has loaded: girls and women get it. */
  useFemale(template: BodyTemplate, match: Match): void {
    this.female = template
    match.players.forEach((p, i) => {
      if (!lookOf(p).female) return
      this.dropRig(this.rigs[i])
      this.rigs[i] = this.makeRig(p)
    })
  }

  /** A children's model has loaded: the boys or the girls of a youth category get it. */
  useYoung(template: BodyTemplate, match: Match): void {
    this.young[template.kind] = template
    if (category().age === 'senior') return
    match.players.forEach((p, i) => {
      if (lookOf(p).female !== (template.kind === 'female')) return
      this.dropRig(this.rigs[i])
      this.rigs[i] = this.makeRig(p)
    })
  }

  /** Swap every player to the rigged 3D body once the model has loaded. */
  useBodies(template: BodyTemplate, match: Match): void {
    this.template = template
    // Two umpires, one on each side-line, each looking after one half.
    this.umpires = [new Umpire(template, this.scene, 1, -0.18, 0.87), new Umpire(template, this.scene, -1, -0.87, 0.18)]
    for (const u of this.umpires) skipMatricesWhileHidden(u.root)
    match.players.forEach((p, i) => {
      this.dropRig(this.rigs[i])
      this.rigs[i] = this.makeRig(p)
    })
  }

  private handleEvents(match: Match): void {
    for (const e of match.events) {
      if (e.kind === 'board' || e.kind === 'call') continue
      if (e.kind === 'whistle') {
        for (const u of this.umpires) u.whistle(e, match)
        let best = Infinity
        for (const u of this.umpires) {
          const d = Math.abs(u.x - match.ball.x) + Math.abs(u.z - match.ball.z) * 0.2
          if (d < best) {
            best = d
            this.focus = u
          }
        }
        continue
      }
      const p = match.players[e.player]
      if (e.kind === 'sub') {
        // A substitute came on: rebuild the model with the new player's number, skin and hair.
        this.dropRig(this.rigs[e.player])
        this.rigs[e.player] = this.makeRig(p)
        continue
      }
      const rig = this.rigs[e.player]
      const fx = Math.cos(p.facing)
      const fz = Math.sin(p.facing)
      // A keeper stopping a fast ball (on the stick or the pads) goes for it as for a save.
      const keeperStop = e.kind === 'trap' && p.role === 'GK' && e.power > 0.55 && e.x !== undefined
      if (e.kind === 'save' || e.kind === 'dive' || keeperStop) {
        // Where the ball passed the keeper, in the keeper's frame (+ = their right).
        const bx = e.x ?? match.ball.x
        const bz = e.z ?? match.ball.z
        const rz = -(bx - p.x) * fz + (bz - p.z) * fx
        rig.keeperSave(rz >= 0 ? 1 : -1, Math.abs(rz), e.lift ?? 0, e.power)
        if (e.kind === 'save') this.spray.splash(match.ball.x, match.ball.z, -fx, -fz, 0.3 + 0.5 * e.power)
        continue
      }
      rig.start(e.kind, e.power, 1, e.lift ?? 0)
      if (e.kind === 'shot' || (e.kind === 'pass' && e.power > 0.45)) {
        this.spray.hit(match.ball.x, match.ball.z, fx, fz, e.power, e.lift ?? 0)
      } else if (e.kind === 'steal' || e.kind === 'tackle') {
        rig.bladeWorld(this.tmp)
        this.spray.hit(p.x + fx * 1.4, p.z + fz * 1.4, fx, fz, e.kind === 'steal' ? 0.35 : 0.2)
      }
      if (e.kind === 'steal' && e.victim !== undefined) this.rigs[e.victim].start('robbed', 0, 1)
    }
    match.events.length = 0
  }

  /** In or out of the fluo hall: the ball (and its trail) in fluo yellow that gives its own light. */
  private ballGlow: boolean | null = null
  private dressBall(): void {
    const glow = glowing()
    if (glow === this.ballGlow) return
    this.ballGlow = glow
    const m = this.ball.material as THREE.MeshStandardMaterial
    m.color.set(glow ? FLUO.yellow : 0xf6f6f3)
    m.emissive.set(glow ? FLUO.yellow : BALL_EMISSIVE)
    m.emissiveIntensity = glow ? 1.1 : 1
    this.trail.material.color.set(glow ? FLUO.yellow : 0xffffff)
  }

  /** Rebuild every model so the rig count matches the roster (8-a-side or 11-a-side). */
  fit(match: Match): void {
    while (this.rigs.length > match.players.length) {
      const rig = this.rigs.pop()
      if (rig) this.dropRig(rig)
    }
    for (let i = 0; i < match.players.length; i++) {
      if (this.rigs[i]) this.dropRig(this.rigs[i])
      const rig = this.makeRig(match.players[i])
      if (i < this.rigs.length) this.rigs[i] = rig
      else this.rigs.push(rig)
    }
  }

  /** Rebuild one player's model (multiplayer: the host put a different player in this spot). */
  rebuild(index: number, match: Match): void {
    this.dropRig(this.rigs[index])
    this.rigs[index] = this.makeRig(match.players[index])
  }

  sync(match: Match, dt: number): void {
    this.t += dt
    this.newBodies = 0
    this.newProxies = 0
    this.sticks.begin()
    this.blobs.begin()
    // The sun's shadows when there are no real ones (see SUN_SHADOW); not under the floodlights,
    // which draw several of their own (floodlit.ts).
    const key = keyLight()
    const sunShadows = this.level >= NO_SHADOW_LEVEL && !WEATHER.night && !MODE.indoor && key.dir.y > 0.05
    if (sunShadows) {
      const flat = Math.hypot(key.dir.x, key.dir.z)
      _q.setFromAxisAngle(_up, Math.atan2(key.dir.x, key.dir.z))
      _s.set(1, 1, Math.min(SHADOW_MAX, (SHADOW_HEIGHT * flat) / key.dir.y))
      this.sunShadow.opacity = key.shadow
    }
    this.dressBall()
    if (match.opponent !== this.opponent) {
      // A different opponent was picked: dress their players in the new kit.
      this.opponent = match.opponent
      match.players.forEach((p, i) => {
        if (p.team !== 1) return
        this.dropRig(this.rigs[i])
        this.rigs[i] = this.makeRig(p)
      })
    }
    this.handleEvents(match)
    const ball = match.ball
    match.players.forEach((p, i) => {
      // A different player in this spot (a new match shuffles the squad and picks another keeper;
      // online the host decides): dress the model for them, so the shirt number is theirs.
      if (this.rigs[i] && this.rigs[i].who !== identityOf(p)) {
        this.dropRig(this.rigs[i])
        this.rigs[i] = this.makeRig(p)
      }
      const rig = this.rigs[i]
      // Ball position in this player's frame, for head tracking.
      const c = Math.cos(p.facing)
      const s = Math.sin(p.facing)
      const bx = ball.x - p.x
      const bz = ball.z - p.z
      this.ballLocal.set(bx * c + bz * s, 0, -bx * s + bz * c)
      rig.root.visible = !match.isParked(i)
      // The bench leaves the scene: three updates the matrices of every bone of a hidden player
      // too, each frame (about 75 objects a player).
      if (!rig.root.visible) {
        if (rig.root.parent) this.scene.remove(rig.root)
        return
      }
      if (!rig.root.parent) this.scene.add(rig.root)
      const d2 = this.camPos.distanceToSquared(rig.root.position)
      this.switchModel(rig, this.modelFor(this.playerModel(lookOf(p).female === true), rig.model, d2))
      rig.update(p, match, dt, this.ballLocal)
      rig.setMask(match.isMasked(i))
      rig.body?.setDetail(d2 < this.detailRange * this.detailRange)
      rig.body?.setPixels(this.pixels(d2))
      this.shadowProxy(rig.body, rig.model, p.role === 'GK' ? 'keeper' : 'player', d2)
      rig.root.userData[SUNLIT] = this.sunAt(p.x, CHEST, p.z)
      const stick = this.stickOf.get(rig)
      if (stick) {
        // The stick's place in the world: its holder in the player's frame (rolled in a keeper's
        // dive), up to the player's root. Each of those keeps its own matrix up to date.
        rig.stick.updateMatrix()
        _m.multiplyMatrices(rig.stick.matrix, stick.matrix)
        for (let o = rig.stick.parent; o && o !== this.scene; o = o.parent) _m.premultiply(o.matrix)
        this.sticks.add(stick.geometry, stick.material as THREE.Material, _m)
      }
      // (A child's shadows are a child's size.)
      const size = rig.size
      this.blobs.add(BLOB, this.contact, _m.multiplyMatrices(rig.root.matrix, BLOB_LOCAL).scale(_s2.setScalar(size)))
      if (sunShadows) this.blobs.add(SUN_SHADOW, this.sunShadow, _m.compose(rig.root.position, _q, _s2.copy(_s).multiplyScalar(size)))

      const isMe = p.index === match.controlled
      // Always posed (see `pose`): the players people steer (their aim arrow reaches further than
      // the figure) and the one with the ball.
      this.mustPose[i] = isMe || ball.carrier === i || match.others.some((h) => h.controlled === i)
      const charging = isMe && (match.charging || match.passCharging)
      // The arrow shows where the ball will go: with the ball, while charging, and when taking a set piece.
      rig.aim.visible = isMe && (p.hasBall || charging || match.isTaking(i))
      if (rig.aim.visible) {
        rig.pointAim(charging ? match.mouseAim : null)
        const power = match.charging ? match.shotPower : match.passCharging ? match.passPower : 0
        rig.aim.scale.set(1 + power * 2.6, 1, 1 + power * 0.4)
        ;(rig.aim.material as THREE.MeshBasicMaterial).color.setHex(match.charging ? 0xff6b3d : 0xffe08a)
      }
    })

    this.sticks.end()
    this.blobs.end()

    const me = match.players[match.controlled]
    // Not during the walk-out and the goal celebration: nothing to steer then.
    const ceremony = match.introAt >= 0 || match.celebrating
    this.ring.visible = !ceremony
    this.marker.visible = !ceremony
    const pulse = 1 + Math.sin(this.t * 6) * 0.06
    this.ring.position.set(me.x, 0.04, me.z)
    this.ring.scale.setScalar(pulse)
    this.marker.position.set(me.x, 2.3 + Math.sin(this.t * 4) * 0.07, me.z)
    this.marker.rotation.y += dt * 2
    // Passing training: who to pass to. "Mijn speler" with the ball: the team-mate who is free.
    const target = match.session?.target ?? match.askingFor
    this.targetRing.visible = target >= 0 && !match.session?.paused
    if (this.targetRing.visible) {
      const t = match.players[target]
      this.targetRing.position.set(t.x, 0.05, t.z)
      this.targetRing.scale.setScalar(1 + Math.sin(this.t * 7) * 0.1)
    }
    const others = match.others.filter((h) => h.controlled >= 0)
    this.otherRings.forEach((ring, k) => {
      const other = others[k]
      ring.visible = other !== undefined && !ceremony
      if (!other) return
      const o = match.players[other.controlled]
      ring.position.set(o.x, 0.04, o.z)
      ;(ring.material as THREE.MeshBasicMaterial).color.setHex(o.team === me.team ? 0x7fd0ff : 0xff5a5a)
    })

    // The distance to keep: 5 m outdoors, 3 m indoors; 5 m from the injector at a penalty corner.
    const mark = match.restartKind() === 'stroke' ? null : match.setPieceMark()
    this.five.visible = mark !== null
    if (mark) {
      this.five.position.set(mark.x, 0.05, mark.z)
      this.five.scale.setScalar((match.restartKind() === 'corner' ? PITCH.five : PITCH.freeDist) / 5)
    }

    if (ball.carrier !== null) {
      // The ball rides on the blade, so dribbling is visible.
      this.rigs[ball.carrier].bladeWorld(this.carried)
      const p = match.players[ball.carrier]
      const sp = stickPoint(p)
      // Keep within a few cm of the sim position along the facing line.
      this.carried.x += (sp.x - this.carried.x) * 0.35
      this.carried.z += (sp.z - this.carried.z) * 0.12
      this.ball.position.copy(this.carried)
      this.spin += (Math.hypot(p.vx, p.vz) * dt) / this.drawnR
      // (Against the ball as it lies now: once played, it has moved on already in its first step.)
      this.released.set(this.carried.x - ball.x, this.carried.y - ball.y, this.carried.z - ball.z)
      this.wasCarried = true
    } else {
      if (this.wasCarried) {
        // Not over a jump of the ball itself (put down for a restart).
        if (this.released.lengthSq() > RELEASE_MAX * RELEASE_MAX) this.released.set(0, 0, 0)
        this.wasCarried = false
      } else this.released.multiplyScalar(Math.exp(-dt / RELEASE_FADE))
      this.ball.position.set(ball.x, ball.y, ball.z).add(this.released)
      this.spin += (Math.hypot(ball.vx, ball.vz) * dt) / this.drawnR
    }
    // After a goal the drawn ball flies on into the net (goalfx.ts).
    const inGoal = this.goal.update(match, dt)
    if (inGoal) {
      this.ball.position.copy(inGoal)
      this.spin += this.goal.rolled / this.drawnR
    }
    for (const h of this.goal.hits) {
      this.spray.splash(h.x, h.z, 0, 0, h.power, h.y)
      if (h.board) this.knocks.push(h.power)
    }
    this.goal.hits.length = 0
    this.ball.rotation.z = -this.spin
    // Drawn at its real size near the camera, a little bigger far away (BALL_GROWTH); resting on
    // the turf: the simulation keeps the centre at its own radius above the ground.
    this.drawnR = Math.min(ball.radius, Math.max(BALL_R, this.camPos.distanceTo(this.ball.position) * BALL_GROWTH))
    const air = Math.max(0, this.ball.position.y - ball.radius)
    this.ball.position.y += this.drawnR - ball.radius
    const size = this.drawnR / BALL_R
    this.blob.position.set(this.ball.position.x, 0.025, this.ball.position.z)
    // Height cues for the high camera: the ball grows a little in the air, its shadow shrinks and fades.
    this.ball.scale.setScalar(size * (1 + Math.min(1.2, air * 0.3)))
    this.blob.scale.setScalar((this.drawnR / ball.radius) * Math.max(0.45, 1 - air * 0.12))
    ;(this.blob.material as THREE.MeshBasicMaterial).opacity = Math.max(0.35, 1 - air * 0.15)

    const fast = ball.carrier === null && Math.hypot(ball.vx, ball.vz) > 13
    this.trail.update(this.ball.position, fast && !inGoal, this.drawnR * 0.9, this.camPos)
    this.spray.update(dt, match, this.camPos)
    this.syncCones(match)
    // Girls' and women's matches have women umpiring (when the women's model has an umpire: older builds don't).
    const umpires = category().girls && this.female?.real?.umpire ? this.female : this.template
    for (const u of this.umpires) {
      u.root.visible = true
      this.switchModel(u, this.modelFor(umpires, u.model, this.camPos.distanceToSquared(u.root.position)))
      u.update(dt, match)
      const d2 = this.camPos.distanceToSquared(u.root.position)
      u.body.setDetail(d2 < this.detailRange * this.detailRange)
      u.body.setPixels(this.pixels(d2))
      this.shadowProxy(u.body, u.model, 'umpire', d2)
      u.root.userData[SUNLIT] = this.sunAt(u.root.position.x, CHEST, u.root.position.z)
    }
  }

  /** Per player: posed whether the camera sees them or not (set in `sync`). */
  private readonly mustPose: boolean[] = []
  /** Pose every figure, also those off camera (for comparing). */
  poseAll = false

  /**
   * After `sync`, once this frame's camera is set: put the poses on the bodies of the figures the
   * camera may show, and hide the others. In close cameras (the line-up, a celebration, replays)
   * most of the 24 figures are off screen, and posing a body (its IK and some 65 bone matrices)
   * is most of what a figure costs. A figure counts as seen when the sphere that holds any pose
   * (cull.ts), or its shadow on the turf, reaches into the view; hidden, it is not drawn in any
   * pass (nor its shadow), and three leaves its matrices alone (cull.ts skipMatricesWhileHidden).
   * Everything else about it went on in `sync` (its place, stride, actions, smoothing), so it is
   * posed right in the frame it comes into view.
   */
  pose(camera: THREE.Camera): void {
    camera.updateMatrixWorld()
    _viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    _frustum.setFromProjectionMatrix(_viewProj, camera.coordinateSystem, camera.reversedDepth)
    // The sun's shadow of the top of the sphere: how far it falls from the figure on the turf.
    // (A low sun, or none: every figure is posed.)
    const key = keyLight().dir
    const shadows = this.level < NO_SHADOW_LEVEL
    const cull = !this.poseAll && (!shadows || key.y > 0.1)
    const sx = shadows ? (-key.x / key.y) * FIGURE_TOP : 0
    const sz = shadows ? (-key.z / key.y) * FIGURE_TOP : 0
    const half = Math.hypot(sx, sz, FIGURE_CENTER_Y) / 2
    const radius = shadows ? FIGURE_RADIUS + half + SHADOW_EDGE : FIGURE_RADIUS
    /** The figure at (x, z), or its shadow, may be in view. */
    const seen = (x: number, z: number) => {
      // A sphere round the figure and its shadow: centred halfway from the figure's centre to
      // the shadow's end, it holds the figure's sphere and every point of the shadow.
      if (shadows) _centre.set(x + sx / 2, FIGURE_CENTER_Y / 2, z + sz / 2)
      else _centre.set(x, FIGURE_CENTER_Y, z)
      // Only the four sides of the view (not its near and far ends).
      const planes = _frustum.planes
      for (let i = 0; i < 4; i++) if (planes[i].distanceToPoint(_centre) < -radius) return false
      return true
    }
    for (let i = 0; i < this.rigs.length; i++) {
      const rig = this.rigs[i]
      // (Benched players are out of the scene, see `sync`.)
      if (!rig?.root.parent) continue
      const show = !cull || this.mustPose[i] === true || seen(rig.root.position.x, rig.root.position.z)
      rig.root.visible = show
      if (show) rig.finishPose()
    }
    for (const u of this.umpires) {
      const show = !cull || seen(u.root.position.x, u.root.position.z)
      u.root.visible = show
      if (show) u.finishPose()
    }
  }

  /** How much sun reaches a point (main.ts: the stadium's shadows, world.ts `sunAt`). */
  sunAt: (x: number, y: number, z: number) => number = () => 1
}

/** The height (m) at which a figure counts as in the sun or in the stadium's shadow. */
const CHEST = 1.1
