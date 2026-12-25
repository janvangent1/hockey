import * as THREE from 'three'
import { Match } from '../sim/match'
import { PITCH } from '../sim/pitch'
import { stickPoint } from '../sim/player'
import { lookOf } from '../sim/looks'
import type { Player } from '../sim/types'
import type { OpponentTeam } from '../sim/teams'
import { loadBodyLod, loadBodyTemplate, type BodyTemplate } from './body'
import { FAR_LOD_LEVEL, LOD_LEVEL, UBC_LEVEL } from './quality'
import { blobTexture, identityOf, Rig } from './rig'
import { FLUO, glowing } from './glow'
import { Spray } from './spray'
import { Umpire } from './umpire'

/*
 * Everything that moves on the field, drawn from the match each frame: the players (rig.ts), the
 * umpires (umpire.ts), the ball with its trail and shadow, the turf spray (spray.ts), and the rings
 * and markers (the player you steer, the 5 m circle at a restart, the training cones).
 */

const TRAIL = 14
/**
 * From FAR_LOD_LEVEL on, players further from the camera than this (m) are drawn as the low-poly
 * model, and back closer than LOD_NEAR (the gap keeps them from switching back and forth).
 */
const LOD_FAR = 32
const LOD_NEAR = 27
/** New bodies made per frame at most when switching models (the rest follow in the next frames). */
const NEW_BODIES_PER_FRAME = 3

export class Actors {
  private readonly rigs: Rig[]
  private readonly scene: THREE.Scene
  private readonly contact: THREE.MeshBasicMaterial
  private opponent: OpponentTeam
  private template: BodyTemplate | null = null
  /** The female model (girls and women), loaded when such a category is first played. */
  private female: BodyTemplate | null = null
  private umpires: Umpire[] = []
  /** The low-poly realistic models (see `setLevel`), loaded when a device first needs them. */
  private readonly lod: { male: BodyTemplate | null; female: BodyTemplate | null } = { male: null, female: null }
  private readonly lodLoading = { male: false, female: false }
  /** The older Quaternius models, for the lowest levels only (if any, see UBC_LEVEL). */
  private readonly ubc: { male: BodyTemplate | null; female: BodyTemplate | null } = { male: null, female: null }
  private readonly ubcLoading = { male: false, female: false }
  private level = 0
  private newBodies = 0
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
  private readonly trail: THREE.Mesh[] = []
  private readonly trailPos: THREE.Vector3[] = []
  private readonly carried = new THREE.Vector3()
  private readonly tmp = new THREE.Vector3()
  private readonly ballLocal = new THREE.Vector3()
  private spin = 0
  private t = 0

  constructor(scene: THREE.Scene, match: Match) {
    const contact = new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false })
    this.contact = contact
    this.scene = scene
    this.opponent = match.opponent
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

    this.ball = new THREE.Mesh(
      new THREE.SphereGeometry(match.ball.radius, 16, 12),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, emissive: 0x222222 }),
    )
    this.ball.castShadow = true
    scene.add(this.ball)
    this.blob = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5), contact.clone())
    this.blob.rotation.x = -Math.PI / 2
    this.blob.position.y = 0.025
    scene.add(this.blob)

    this.spray = new Spray(scene)

    const trailMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, toneMapped: false })
    for (let i = 0; i < TRAIL; i++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(match.ball.radius * (1 - i / TRAIL) * 0.9, 8, 6), trailMat.clone())
      m.visible = false
      scene.add(m)
      this.trail.push(m)
      this.trailPos.push(new THREE.Vector3())
    }
  }

  private makeRig(p: Player): Rig {
    // Until the female model is in, girls are drawn as simple figures (with a skirt).
    const rig = new Rig(p, this.opponent, lookOf(p).female ? this.female : this.template)
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.1), this.contact)
    shadow.rotation.x = -Math.PI / 2
    shadow.position.y = 0.02
    rig.root.add(shadow)
    rig.root.matrixAutoUpdate = false
    this.scene.add(rig.root)
    return rig
  }

  private readonly camPos = new THREE.Vector3(0, 50, 40)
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
    if (level >= FAR_LOD_LEVEL && this.template?.real) this.loadLod(this.template)
  }

  private loadLod(full: BodyTemplate): void {
    const kind = full.kind
    if (this.lod[kind] || this.lodLoading[kind]) return
    this.lodLoading[kind] = true
    loadBodyLod(full)
      .then((t) => (this.lod[kind] = t))
      .catch((err) => {
        console.error('The low-poly player model could not be loaded.', err)
        this.lodLoading[kind] = false
      })
  }

  private loadUbc(kind: 'male' | 'female'): void {
    if (this.ubc[kind] || this.ubcLoading[kind]) return
    this.ubcLoading[kind] = true
    loadBodyTemplate(undefined, kind, true)
      .then((t) => (this.ubc[kind] = t))
      .catch((err) => {
        console.error('The older player model could not be loaded.', err)
        this.ubcLoading[kind] = false
      })
  }

  /**
   * The model a player or umpire at this squared distance from the camera should be drawn with:
   * the realistic one, its low-poly version far away (from FAR_LOD_LEVEL on) or everywhere (from
   * LOD_LEVEL on), or the older model at the lowest levels. `now`: the model it has.
   */
  private modelFor(real: BodyTemplate | null, female: boolean, now: BodyTemplate | null, d2: number): BodyTemplate | null {
    if (!real?.real) return real
    if (this.level < FAR_LOD_LEVEL) return real
    const kind = female ? 'female' : 'male'
    const lod = this.lod[kind]
    if (this.level >= UBC_LEVEL) {
      const ubc = this.ubc[kind]
      if (ubc) return ubc
      this.loadUbc(kind)
    }
    if (!lod) {
      this.loadLod(real)
      return real
    }
    if (this.level >= LOD_LEVEL) return lod
    const far = now === lod ? d2 > LOD_NEAR * LOD_NEAR : d2 > LOD_FAR * LOD_FAR
    return far ? lod : real
  }

  /** Switch to `want` if it differs, within this frame's budget of new bodies. */
  private switchModel(target: { model: BodyTemplate | null; useTemplate(t: BodyTemplate): boolean }, want: BodyTemplate | null): void {
    if (!want || want === target.model || this.newBodies >= NEW_BODIES_PER_FRAME) return
    if (!target.useTemplate(want)) this.newBodies++
  }

  /** Tell the actors where the camera is, so far-away details can be skipped. */
  setCamera(pos: THREE.Vector3): void {
    this.camPos.copy(pos)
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
      this.scene.remove(this.rigs[i].root)
      this.rigs[i] = this.makeRig(p)
    })
  }

  /** Swap every player to the rigged 3D body once the model has loaded. */
  useBodies(template: BodyTemplate, match: Match): void {
    this.template = template
    // Two umpires, one on each side-line, each looking after one half.
    this.umpires = [new Umpire(template, this.scene, 1, -0.18, 0.87), new Umpire(template, this.scene, -1, -0.87, 0.18)]
    match.players.forEach((p, i) => {
      this.scene.remove(this.rigs[i].root)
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
        this.scene.remove(this.rigs[e.player].root)
        this.rigs[e.player] = this.makeRig(p)
        this.spray.burst(this.tmp.set(p.x, 0, p.z), 0, 0, 18, 0)
        continue
      }
      const rig = this.rigs[e.player]
      const fx = Math.cos(p.facing)
      const fz = Math.sin(p.facing)
      if (e.kind === 'save') {
        // Which side of the keeper the ball is on, in the keeper's frame.
        const rz = -(match.ball.x - p.x) * fz + (match.ball.z - p.z) * fx
        rig.start('save', e.power, rz >= 0 ? 1 : -1)
        this.spray.burst(this.tmp.set(match.ball.x, 0, match.ball.z), fx, fz, 14, 2)
        continue
      }
      rig.start(e.kind, e.power, 1, e.lift ?? 0)
      if (e.kind === 'shot' || (e.kind === 'pass' && e.power > 0.45)) {
        this.spray.burst(this.tmp.set(match.ball.x, 0, match.ball.z), fx, fz, 10 + Math.round(e.power * 14), 2 + e.power * 4)
      } else if (e.kind === 'steal' || e.kind === 'tackle') {
        rig.bladeWorld(this.tmp)
        this.spray.burst(this.tmp.set(p.x + fx * 1.4, 0, p.z + fz * 1.4), fx, fz, e.kind === 'steal' ? 16 : 8, 1.5)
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
    m.color.set(glow ? FLUO.yellow : 0xffffff)
    m.emissive.set(glow ? FLUO.yellow : 0x222222)
    m.emissiveIntensity = glow ? 1.1 : 1
    for (const t of this.trail) (t.material as THREE.MeshBasicMaterial).color.set(glow ? FLUO.yellow : 0xffffff)
  }

  /** Rebuild every model so the rig count matches the roster (8-a-side or 11-a-side). */
  fit(match: Match): void {
    while (this.rigs.length > match.players.length) {
      const rig = this.rigs.pop()
      if (rig) this.scene.remove(rig.root)
    }
    for (let i = 0; i < match.players.length; i++) {
      if (this.rigs[i]) this.scene.remove(this.rigs[i].root)
      const rig = this.makeRig(match.players[i])
      if (i < this.rigs.length) this.rigs[i] = rig
      else this.rigs.push(rig)
    }
  }

  /** Rebuild one player's model (multiplayer: the host put a different player in this spot). */
  rebuild(index: number, match: Match): void {
    this.scene.remove(this.rigs[index].root)
    this.rigs[index] = this.makeRig(match.players[index])
  }

  sync(match: Match, dt: number): void {
    this.t += dt
    this.newBodies = 0
    this.dressBall()
    if (match.opponent !== this.opponent) {
      // A different opponent was picked: dress their players in the new kit.
      this.opponent = match.opponent
      match.players.forEach((p, i) => {
        if (p.team !== 1) return
        this.scene.remove(this.rigs[i].root)
        this.rigs[i] = this.makeRig(p)
      })
    }
    this.handleEvents(match)
    const ball = match.ball
    match.players.forEach((p, i) => {
      // A different player in this spot (a new match shuffles the squad and picks another keeper;
      // online the host decides): dress the model for them, so the shirt number is theirs.
      if (this.rigs[i] && this.rigs[i].who !== identityOf(p)) {
        this.scene.remove(this.rigs[i].root)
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
      if (!rig.root.visible) return
      const d2 = this.camPos.distanceToSquared(rig.root.position)
      const female = lookOf(p).female === true
      this.switchModel(rig, this.modelFor(female ? this.female : this.template, female, rig.model, d2))
      rig.update(p, match, dt, this.ballLocal)
      rig.setMask(match.isMasked(i))
      rig.body?.setDetail(d2 < this.detailRange * this.detailRange)

      const isMe = p.index === match.controlled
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
      this.spin += Math.hypot(p.vx, p.vz) * dt
      this.ball.rotation.z = -this.spin / ball.radius
    } else {
      this.ball.position.set(ball.x, ball.y, ball.z)
      const speed = Math.hypot(ball.vx, ball.vz)
      this.spin += speed * dt
      this.ball.rotation.z = -this.spin / ball.radius
    }
    this.blob.position.set(this.ball.position.x, 0.025, this.ball.position.z)
    // Height cues for the high camera: the ball grows a little in the air, its shadow shrinks and fades.
    const air = Math.max(0, this.ball.position.y - 0.12)
    this.ball.scale.setScalar(1 + Math.min(1.2, air * 0.3))
    this.blob.scale.setScalar(Math.max(0.45, 1 - air * 0.12))
    ;(this.blob.material as THREE.MeshBasicMaterial).opacity = Math.max(0.35, 1 - air * 0.15)

    const fast = ball.carrier === null && Math.hypot(ball.vx, ball.vz) > 13
    for (let i = TRAIL - 1; i > 0; i--) this.trailPos[i].copy(this.trailPos[i - 1])
    this.trailPos[0].copy(this.ball.position)
    this.trail.forEach((m, i) => {
      m.visible = fast && i > 0
      m.position.copy(this.trailPos[i])
      ;(m.material as THREE.MeshBasicMaterial).opacity = 0.45 * (1 - i / TRAIL)
    })
    this.spray.update(dt)
    this.syncCones(match)
    for (const u of this.umpires) {
      u.root.visible = true
      this.switchModel(u, this.modelFor(this.template, false, u.model, this.camPos.distanceToSquared(u.root.position)))
      u.update(dt, match)
      u.body.setDetail(this.camPos.distanceToSquared(u.root.position) < this.detailRange * this.detailRange)
    }
  }
}
