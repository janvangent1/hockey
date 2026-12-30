/**
 * Drawing tennis and padel on one of the real courts of the Gantoise ground: the players (the
 * same figures as in hockey, with a racket instead of a stick), their swings, the ball with its
 * shadow, a ring where the ball will land, and the camera behind the player.
 */
import * as THREE from 'three'
import { ModelBody, type BodyTemplate } from '../render/body'
import { SKIN_TONES } from '../sim/looks'
import { footPhase, legPhase, strideFor, type FootPhase, type Stride } from '../render/gait'
import { HAIR, KITS } from '../render/rig'
import type { CourtSpot } from '../render/world-common'
import type { OpponentTeam } from '../sim/teams'
import { FULL_CHARGE, type RacketGame, type RPlayer, type Sport } from './sim'

/** The ball is drawn this much bigger than it is, so it is easy to follow. */
const BALL_SCALE = 1.7

const UP = new THREE.Vector3(0, 1, 0)
const _m = new THREE.Matrix4()
const _x = new THREE.Vector3()
const _y = new THREE.Vector3()
const _z = new THREE.Vector3()
const _v = new THREE.Vector3()

/** A racket along +y: handle from the origin, the head further up. Tennis strung, padel solid. */
function racketMesh(sport: Sport, color: number): THREE.Group {
  const g = new THREE.Group()
  const frame = new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.2 })
  const grip = new THREE.MeshStandardMaterial({ color: 0x1b1b1b, roughness: 0.8 })
  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.018, 0.2, 8), grip)
  handle.position.y = 0.1
  g.add(handle)
  if (sport === 'tennis') {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.011, 6, 24), frame)
    ring.scale.set(1, 1.25, 1)
    ring.position.y = 0.43
    g.add(ring)
    const strings = new THREE.Mesh(
      new THREE.CircleGeometry(0.125, 20),
      new THREE.MeshStandardMaterial({ color: 0xf1f1e8, roughness: 0.6, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
    )
    strings.scale.set(1, 1.25, 1)
    strings.position.y = 0.43
    g.add(strings)
    const throat = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.13, 6), frame)
    throat.position.y = 0.24
    g.add(throat)
  } else {
    const head = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.035, 20), frame)
    head.rotation.x = Math.PI / 2
    head.scale.set(1, 1, 1.15)
    head.position.y = 0.37
    g.add(head)
    const throat = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.1, 0.035), frame)
    throat.position.y = 0.22
    g.add(throat)
  }
  g.traverse((o) => (o.castShadow = true))
  return g
}

/** A plain figure for when the player model is not loaded (?simpel or a slow start). */
function simpleFigure(shirt: number, shorts: number): THREE.Group {
  const g = new THREE.Group()
  const m = (c: number) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7 })
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.15, 0.6, 10), m(shirt))
  torso.position.y = 1.2
  const hips = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.25, 10), m(shorts))
  hips.position.y = 0.85
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 10), m(0xe2b48c))
  head.position.y = 1.64
  for (const o of [torso, hips, head]) {
    o.castShadow = true
    g.add(o)
  }
  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.05, 0.75, 8), m(0xe2b48c))
    leg.position.set(0, 0.37, s * 0.1)
    leg.castShadow = true
    g.add(leg)
  }
  return g
}

/** One swing key frame: right-hand position and the racket's direction (player-local: +x forward, +z right). */
type Key = [number, number, number, number, number, number]
const READY: Key = [0.32, 1.0, 0.22, 0.35, 0.75, -0.3]
const SWINGS: Record<'fore' | 'back' | 'over' | 'under', [Key, Key, Key]> = {
  fore: [
    [-0.25, 1.05, 0.55, -0.6, 0.5, 0.45],
    [0.45, 1.0, 0.45, 0.15, 0.25, 0.95],
    [0.3, 1.45, -0.35, -0.2, 0.9, -0.3],
  ],
  back: [
    [-0.15, 1.05, -0.45, -0.6, 0.4, -0.5],
    [0.45, 1.0, -0.35, 0.15, 0.25, -0.95],
    [0.25, 1.4, 0.4, 0.1, 0.9, 0.4],
  ],
  over: [
    [-0.1, 1.7, 0.35, -0.5, -0.6, 0.2],
    [0.3, 2.15, 0.25, 0.3, 0.95, 0],
    [0.35, 0.95, -0.3, 0.4, -0.6, -0.4],
  ],
  under: [
    [-0.3, 0.7, 0.45, -0.5, -0.4, 0.3],
    [0.4, 0.75, 0.4, 0.4, -0.1, 0.9],
    [0.35, 1.35, -0.2, 0.1, 0.9, -0.2],
  ],
}

function smooth(u: number): number {
  return u * u * (3 - 2 * u)
}

function mixKey(a: Key, b: Key, u: number, out: number[]): void {
  const e = smooth(Math.max(0, Math.min(1, u)))
  for (let i = 0; i < 6; i++) out[i] = a[i] + (b[i] - a[i]) * e
}

/** Where the swing is: ready -> back -> contact (at 40%) -> follow-through. */
function swingKey(kind: 'fore' | 'back' | 'over' | 'under', u: number, out: number[]): void {
  const [back, hit, follow] = SWINGS[kind]
  if (u < 0.15) mixKey(READY, back, u / 0.15, out)
  else if (u < 0.4) mixKey(back, hit, (u - 0.15) / 0.25, out)
  else mixKey(hit, follow, (u - 0.4) / 0.6, out)
}

class Figure {
  readonly root = new THREE.Group()
  private readonly body: ModelBody | null
  private readonly racket: THREE.Group
  private gait = 0
  private readonly hip = new THREE.Vector3()
  private readonly hands: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()]
  private readonly feet: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()]
  private readonly footPitch: [number, number] = [0, 0]
  private readonly shaft = new THREE.Vector3()
  private readonly palms: [THREE.Vector3 | null, THREE.Vector3 | null] = [null, null]
  private readonly palmUp = new THREE.Vector3(0, 1, 0)
  private readonly key: number[] = [...READY]
  private readonly stride: Stride = { rate: 0, duty: 0, reach: 0, lift: 0 }
  private readonly phases: [FootPhase, FootPhase] = [
    { along: 0, up: 0, pitch: 0, load: 0 },
    { along: 0, up: 0, pitch: 0, load: 0 },
  ]
  private twist = 0

  constructor(parent: THREE.Object3D, sport: Sport, template: BodyTemplate | null, look: { shirt: number; stripe?: number; shorts: number; socks: number; shoes: number; number: string }, index: number) {
    this.root.matrixAutoUpdate = false
    parent.add(this.root)
    const blank = new THREE.CanvasTexture(document.createElement('canvas'))
    if (template) {
      this.body = new ModelBody(template, {
        shirt: look.shirt,
        stripe: look.stripe,
        shorts: look.shorts,
        socks: look.socks,
        shoes: look.shoes,
        numberTex: blank,
        numberColor: look.number,
        skin: SKIN_TONES[(index * 3 + 1) % 5],
        hair: (['buzzed', 'parted', 'long'] as const)[index % 3],
        hairColor: HAIR[(index * 2 + 1) % HAIR.length],
        keeper: false,
      })
      this.root.add(this.body.object)
    } else {
      this.body = null
      this.root.add(simpleFigure(look.shirt, look.shorts))
    }
    this.racket = racketMesh(sport, index % 2 ? 0x1d3f7c : 0xd23b4a)
    this.root.add(this.racket)
  }

  update(p: RPlayer, swing: number, tossing: boolean, ballLocal: THREE.Vector3, dt: number, overhead: boolean, underhand: boolean): void {
    // Place and turn the player.
    this.root.position.set(p.x, 0, p.z)
    this.root.rotation.set(0, -p.facing, 0)
    this.root.updateMatrix()
    const speed = Math.hypot(p.vx, p.vz)
    const k = Math.min(1, speed / 2)
    strideFor(speed, this.stride)
    this.gait += this.stride.rate * dt * Math.PI * 2
    const c = Math.cos(p.facing)
    const s = Math.sin(p.facing)
    // Velocity in the player's own frame (+x forward, +z right).
    const fwd = speed > 0.05 ? (p.vx * c + p.vz * s) / speed : 0
    const right = speed > 0.05 ? (-p.vx * s + p.vz * c) / speed : 0
    let dip = 0
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1
      const f = footPhase(legPhase(this.gait, i), this.stride, this.phases[i])
      const along = f.along * k
      this.feet[i].set(fwd * along + (i === 0 ? 0.05 : -0.05), 0.045 + f.up * k, side * 0.2 + right * along)
      this.footPitch[i] = f.pitch * k
      dip = Math.max(dip, f.load * k)
    }

    // The racket: ready in front, or along the swing.
    const forehand = ballLocal.z >= -0.1
    if (tossing) swingKey('over', 0.1, this.key)
    else if (swing >= 0) swingKey(overhead ? 'over' : underhand ? 'under' : forehand ? 'fore' : 'back', swing, this.key)
    else {
      const e = Math.min(1, dt * 10)
      for (let i = 0; i < 6; i++) this.key[i] += (READY[i] - this.key[i]) * e
    }
    const twistGoal = swing >= 0 ? (forehand ? 0.55 - swing * 1.1 : -0.5 + swing * 1.0) : 0
    this.twist += (twistGoal - this.twist) * Math.min(1, dt * 14)
    const grip = this.hands[1].set(this.key[0], this.key[1], this.key[2])
    this.shaft.set(this.key[3], this.key[4], this.key[5]).normalize()
    this.placeRacket(grip, this.shaft)
    // Left hand: tosses the ball up for a serve, otherwise out in front for balance.
    if (tossing) {
      this.hands[0].set(0.3, 1.9, -0.05)
      this.palms[0] = this.palmUp
    } else {
      this.hands[0].set(0.25 + 0.1 * Math.sin(this.gait) * k, 1.0, -0.32)
      this.palms[0] = null
    }

    if (!this.body) return
    const crouch = swing >= 0 ? 0.08 : 0.05
    this.hip.set(0, this.body.hipHeight - crouch - dip * 0.02, 0)
    this.body.pose(this.root, {
      hip: this.hip,
      lean: 0.12 + 0.06 * k,
      yaw: this.twist,
      tilt: 0,
      headYaw: Math.max(-0.9, Math.min(0.9, Math.atan2(-ballLocal.z, Math.max(0.3, ballLocal.x)))),
      hands: this.hands,
      feet: this.feet,
      footPitch: this.footPitch,
      shaft: this.shaft,
      // Left hand open (it tosses the ball and balances); right hand round the racket handle.
      grip: [0, 1],
      palms: this.palms,
    })
  }

  /** The racket with its handle in the hand and its head along `dir`, face turned forward. */
  private placeRacket(hand: THREE.Vector3, dir: THREE.Vector3): void {
    _y.copy(dir)
    // Face normal: forward (+x), square to the shaft.
    _z.set(1, 0, 0).addScaledVector(_y, -_y.x)
    if (_z.lengthSq() < 1e-4) _z.set(0, 0, 1)
    _z.normalize()
    _x.crossVectors(_y, _z)
    _m.makeBasis(_x, _y, _z)
    this.racket.quaternion.setFromRotationMatrix(_m)
    // Butt of the handle a little below the hand.
    this.racket.position.copy(hand).addScaledVector(_y, -0.07)
  }
}

export class RacketView {
  /** The court's frame in the world: everything below moves with it. */
  readonly root = new THREE.Group()
  private readonly figures: Figure[] = []
  private readonly ball: THREE.Mesh
  private readonly shadow: THREE.Mesh
  private readonly ring: THREE.Mesh
  /** Under the player's own figure, so it is clear who you are (padel has two in the same kit). */
  private readonly meRing: THREE.Mesh
  /** Where to stand for the coming ball (easy and normal, when running yourself): a blue ring. */
  private readonly guide: THREE.Mesh
  private t = 0
  /** While the button is held: the ball's path (dashed) and where it will land, coloured by power. */
  private readonly aimLine: THREE.Line
  private readonly aimSpot: THREE.Mesh
  private readonly aimPts: { x: number; y: number; z: number }[] = []
  private readonly aimColor = new THREE.Color()
  private readonly ballLocal = new THREE.Vector3()
  private readonly camPos = new THREE.Vector3()
  private readonly camLook = new THREE.Vector3()
  private placed = false

  constructor(
    scene: THREE.Scene,
    private readonly game: RacketGame,
    spot: CourtSpot,
    template: BodyTemplate | null,
    opponent: OpponentTeam,
  ) {
    this.root.position.set(spot.x, 0, spot.z)
    this.root.rotation.y = spot.rotY
    scene.add(this.root)
    const home = KITS.north
    game.players.forEach((p, i) => {
      const look =
        p.team === 0
          ? { shirt: home.shirt, stripe: home.stripe, shorts: home.shorts, socks: home.socks, shoes: 0x1f3a66, number: home.number }
          : { shirt: opponent.shirt, shorts: opponent.shorts, socks: opponent.socks, shoes: 0x1d1d1d, number: opponent.number }
      this.figures.push(new Figure(this.root, game.sport, template, look, i))
    })
    const r = game.court.ballR * BALL_SCALE
    this.ball = new THREE.Mesh(
      new THREE.SphereGeometry(r, 14, 10),
      new THREE.MeshStandardMaterial({ color: 0xd9f041, roughness: 0.55, emissive: 0x3a4410 }),
    )
    this.ball.castShadow = true
    this.root.add(this.ball)
    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(r * 1.2, 16),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }),
    )
    this.shadow.rotation.x = -Math.PI / 2
    this.root.add(this.shadow)
    // Where the ball will land when it is coming to you: a soft yellow ring.
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.22, 0.3, 24),
      new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide }),
    )
    this.ring.rotation.x = -Math.PI / 2
    this.ring.position.y = 0.02
    this.root.add(this.ring)
    this.meRing = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.5, 32),
      new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide }),
    )
    this.meRing.rotation.x = -Math.PI / 2
    this.root.add(this.meRing)
    this.guide = new THREE.Mesh(
      new THREE.RingGeometry(0.34, 0.46, 32),
      new THREE.MeshBasicMaterial({ color: 0x6cc0f0, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }),
    )
    this.guide.rotation.x = -Math.PI / 2
    this.guide.visible = false
    this.root.add(this.guide)
    const lineGeo = new THREE.BufferGeometry()
    lineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(130 * 3), 3))
    this.aimLine = new THREE.Line(
      lineGeo,
      new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.35, gapSize: 0.22, transparent: true, opacity: 0.9, depthTest: false }),
    )
    // Dashes need distances along the line; give them now, as the graphics can be prepared before
    // the first aim (see warmUp in render/stage.ts).
    this.aimLine.computeLineDistances()
    this.aimLine.frustumCulled = false
    this.aimLine.renderOrder = 5
    this.root.add(this.aimLine)
    this.aimSpot = new THREE.Mesh(
      new THREE.RingGeometry(0.3, 0.45, 32),
      new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }),
    )
    this.aimSpot.rotation.x = -Math.PI / 2
    this.root.add(this.aimSpot)
  }

  update(dt: number): void {
    const g = this.game
    const b = g.ball
    const shownBall = b.live || g.phase === 'serve'
    this.ball.visible = shownBall
    this.shadow.visible = shownBall
    this.ball.position.set(b.x, b.y, b.z)
    this.shadow.position.set(b.x, 0.015, b.z)
    this.shadow.scale.setScalar(Math.max(0.5, 1.4 - b.y * 0.25))
    ;(this.shadow.material as THREE.MeshBasicMaterial).opacity = Math.max(0.1, 0.35 - b.y * 0.05)
    const land = g.landing()
    // Only for a ball coming to this screen's side.
    this.ring.visible = land !== null && b.vz * (g.me.team === 0 ? 1 : -1) < 0
    if (land) this.ring.position.set(land.x, 0.02, land.z)
    this.meRing.position.set(g.me.x, 0.025, g.me.z)
    this.t += dt
    const spot = g.guideSpot()
    this.guide.visible = spot !== null
    if (spot) {
      this.guide.position.set(spot.x, 0.03, spot.z)
      this.guide.scale.setScalar(1 + Math.sin(this.t * 8) * 0.08)
    }
    // Aim: the planned flight and its landing spot; yellow at low power, red at full power.
    const ch = g.charge
    this.aimLine.visible = ch !== null
    this.aimSpot.visible = ch !== null
    if (ch) {
      const power = Math.min(1, ch.t / FULL_CHARGE)
      this.aimColor.setRGB(1, 0.88 - 0.6 * power, 0.54 - 0.45 * power)
      ;(this.aimSpot.material as THREE.MeshBasicMaterial).color.copy(this.aimColor)
      ;(this.aimLine.material as THREE.LineDashedMaterial).color.copy(this.aimColor)
      this.aimSpot.position.set(ch.x, 0.03, ch.z)
      this.aimSpot.scale.setScalar(0.8 + 0.6 * power)
      const pts = g.aimPath(this.aimPts)
      const pos = this.aimLine.geometry.getAttribute('position') as THREE.BufferAttribute
      const n = Math.min(pts.length, 130)
      for (let i = 0; i < n; i++) pos.setXYZ(i, pts[i].x, pts[i].y, pts[i].z)
      pos.needsUpdate = true
      this.aimLine.geometry.setDrawRange(0, n)
      this.aimLine.computeLineDistances()
    }

    g.players.forEach((p, i) => {
      // The ball in this player's frame, for which side to swing on and where to look.
      const c = Math.cos(p.facing)
      const s = Math.sin(p.facing)
      const dx = b.x - p.x
      const dz = b.z - p.z
      this.ballLocal.set(dx * c + dz * s, b.y, -dx * s + dz * c)
      const tossing = p.toss !== null && g.phase === 'serve'
      const kind = p.swing?.kind
      const overhead = kind === 'smash' || (kind === 'serve' && g.sport === 'tennis')
      const underhand = kind === 'serve' && g.sport === 'padel'
      this.figures[i].update(p, g.swingPhase(p), tossing && g.sport === 'tennis', this.ballLocal, dt, overhead, underhand)
    })
  }

  /** Behind the player's baseline, a little above head height, following the player sideways. */
  updateCamera(cam: THREE.PerspectiveCamera, dt: number): void {
    const g = this.game
    const c = g.court
    const me = g.me
    // Inside the fence (tennis) or just behind the back glass (padel), high enough to see the
    // whole player and the other side.
    const back = c.sport === 'padel' ? c.halfLen + 5 : c.halfLen + 5.8
    const height = c.sport === 'padel' ? 6 : 5.8
    // Behind this screen's own baseline (online, a player on the far side looks the other way).
    const dir = me.team === 0 ? 1 : -1
    _v.set(me.x * 0.5, height, -dir * back)
    this.root.localToWorld(_v)
    const k = !this.placed || dt === 0 ? 1 : 1 - Math.exp(-4 * dt)
    this.camPos.lerp(_v, k)
    // Aimed short of the net: the player stays whole in the lower part of the picture.
    _v.set(me.x * 0.3, 0, -dir * (c.sport === 'padel' ? 4.5 : 6))
    this.root.localToWorld(_v)
    this.camLook.lerp(_v, k)
    this.placed = true
    cam.position.copy(this.camPos)
    cam.up.copy(UP)
    cam.lookAt(this.camLook)
  }

  dispose(): void {
    this.root.parent?.remove(this.root)
    this.root.traverse((o) => {
      const m = o as THREE.Mesh
      if (m.geometry) m.geometry.dispose()
    })
  }
}
