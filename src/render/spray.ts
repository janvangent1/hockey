import * as THREE from 'three'
import type { Match } from '../sim/match'
import { MODE } from '../sim/pitch'
import { WEATHER } from '../sim/weather'
import { Droplets } from './droplets'
import { LITE_LEVEL, LAMBERT_LEVEL } from './quality'

/*
 * The water on the turf. Hockey is played on a watered pitch (sprinkled before the match and at
 * half-time), so the ball, the sticks and the feet throw up water: a fan of fine droplets and a
 * puff of mist on a hard hit, a splash where a lifted ball lands, a thin tail behind a fast ball
 * on the turf, a few drops at every running step, and in the rain drops bouncing off the players.
 * More when it rains, nothing in the hall (a dry floor). The droplets fly on the graphics card
 * (droplets.ts); here only what is thrown, when.
 */

/** How wet the pitch is: watered (dry weather) or rained on. */
const WATERED = 0.55
const RAINED = 1
/** Players further from the camera than this (m) throw no step drops: too small to see. */
const STEP_RANGE = 32
const rand = (a: number, b: number) => a + Math.random() * (b - a)

export class Spray {
  private readonly drops = new Droplets()
  /** 1 at full quality, less on slow devices (fewer droplets per throw). */
  private amount = 1
  /** Running steps on (they are many small throws). */
  private steps = true
  private wet = WATERED
  private readonly light = new THREE.Color()
  private stride: number[] = []
  private rollAcc = 0
  private dripAcc = 0
  private prevY = 0
  private prevVy = 0
  private prevMatch: Match | null = null

  constructor(scene: THREE.Scene) {
    scene.add(this.drops.mesh)
  }

  setLevel(level: number): void {
    this.amount = level >= LAMBERT_LEVEL ? 0.3 : level >= LITE_LEVEL ? 0.6 : 1
    this.steps = level < LITE_LEVEL
  }

  private count(n: number): number {
    const c = n * this.wet * this.amount
    // Round at random, so small counts still come out right on average.
    return Math.floor(c) + (Math.random() < c - Math.floor(c) ? 1 : 0)
  }

  /**
   * A hit, push or save from the turf at (x, z) towards (dirX, dirZ): droplets fanning out forward
   * and up, and a little mist. `power` 0..1, `lift` 0..1 (a raised ball throws them higher).
   */
  hit(x: number, z: number, dirX: number, dirZ: number, power: number, lift = 0): void {
    if (this.wet <= 0) return
    const n = this.count(8 + 26 * power)
    const heading = Math.atan2(dirZ, dirX)
    for (let i = 0; i < n; i++) {
      const a = heading + rand(-0.6, 0.6) * (1.2 - power * 0.5)
      const h = (1.5 + 6.5 * power) * rand(0.3, 1)
      this.drops.throw({
        x: x + rand(-0.05, 0.05),
        y: 0.03,
        z: z + rand(-0.05, 0.05),
        vx: Math.cos(a) * h,
        vy: (0.9 + 2.8 * power) * rand(0.35, 1) + lift * rand(0.5, 2.5),
        vz: Math.sin(a) * h,
        life: rand(0.45, 0.9),
        size: rand(0.011, 0.022),
        drag: rand(1.2, 2.2),
        grow: 0,
        opacity: 0.9,
      })
    }
    const m = this.count(2 + 5 * power)
    for (let i = 0; i < m; i++) {
      const a = heading + rand(-0.5, 0.5)
      const h = (0.6 + 2.4 * power) * rand(0.4, 1)
      this.drops.throw({
        x,
        y: 0.06,
        z,
        vx: Math.cos(a) * h,
        vy: rand(0.2, 0.7),
        vz: Math.sin(a) * h,
        life: rand(0.6, 1.1),
        size: rand(0.06, 0.1),
        drag: 3,
        grow: rand(0.5, 0.9),
        opacity: 0.16 + 0.1 * power,
      })
    }
  }

  /** A splash all round (a lifted ball landing, a stick sweeping the turf). `power` 0..1. */
  splash(x: number, z: number, vx: number, vz: number, power: number): void {
    if (this.wet <= 0) return
    const n = this.count(5 + 14 * power)
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2
      const h = rand(0.4, 1.6) * (0.6 + power)
      this.drops.throw({
        x,
        y: 0.03,
        z,
        vx: Math.cos(a) * h + vx * rand(0.1, 0.4),
        vy: rand(0.8, 2.4) * (0.6 + power * 0.6),
        vz: Math.sin(a) * h + vz * rand(0.1, 0.4),
        life: rand(0.4, 0.7),
        size: rand(0.01, 0.018),
        drag: 1.5,
        grow: 0,
        opacity: 0.85,
      })
    }
    if (power > 0.4) {
      const m = this.count(3)
      for (let i = 0; i < m; i++) {
        this.drops.throw({ x, y: 0.05, z, vx: vx * 0.12 + rand(-0.4, 0.4), vy: rand(0.2, 0.5), vz: vz * 0.12 + rand(-0.4, 0.4), life: rand(0.5, 0.9), size: 0.07, drag: 3, grow: 0.6, opacity: 0.14 })
      }
    }
  }

  update(dt: number, match: Match, camera: THREE.Camera): void {
    const outdoor = !MODE.indoor
    this.wet = outdoor ? (WEATHER.rain ? RAINED : WATERED) : 0
    this.drops.mesh.visible = outdoor
    // Water catches the light: a touch blue-white, dimmer under a grey sky, bright in floodlights.
    const k = WEATHER.night ? (WEATHER.rain ? 0.72 : 0.78) : WEATHER.rain ? 0.8 : 0.97
    this.light.setRGB(0.93 * k, 0.97 * k, k)
    this.drops.update(dt, camera, this.light)
    if (!outdoor || dt <= 0) return
    if (match !== this.prevMatch) {
      // Another match shown (a replay starts or ends): its ball did not move from the last one.
      this.prevMatch = match
      this.prevY = match.ball.y
      this.prevVy = 0
    }
    this.ballWater(dt, match)
    if (this.steps) this.feet(dt, match, camera)
    if (WEATHER.rain) this.drips(dt, match, camera)
  }

  /** A lifted ball landing splashes; a fast ball on the turf draws a thin tail of spray. */
  private ballWater(dt: number, match: Match): void {
    const b = match.ball
    const onGround = b.y <= b.radius + 0.02
    if (b.carrier === null && onGround && this.prevY > b.radius + 0.06 && this.prevVy < -1.5) {
      this.splash(b.x, b.z, b.vx, b.vz, Math.min(1, -this.prevVy / 8))
    }
    this.prevY = b.y
    this.prevVy = b.vy
    const speed = Math.hypot(b.vx, b.vz)
    if (b.carrier !== null || !onGround || speed < 7 || match.phase === 'goal') {
      this.rollAcc = 0
      return
    }
    this.rollAcc += (speed - 7) * 3.2 * this.wet * this.amount * dt
    const ux = b.vx / speed
    const uz = b.vz / speed
    while (this.rollAcc >= 1) {
      this.rollAcc -= 1
      const back = rand(0, speed * dt)
      this.drops.throw({
        x: b.x - ux * back,
        y: 0.02,
        z: b.z - uz * back,
        vx: ux * speed * rand(0.05, 0.25) + rand(-0.4, 0.4),
        vy: rand(0.5, 1.5),
        vz: uz * speed * rand(0.05, 0.25) + rand(-0.4, 0.4),
        life: rand(0.3, 0.5),
        size: rand(0.008, 0.014),
        drag: 2,
        grow: 0,
        opacity: 0.8,
      })
    }
  }

  /** Every running step kicks a few drops backwards off the wet turf. */
  private feet(dt: number, match: Match, camera: THREE.Camera): void {
    const cam = camera.position
    match.players.forEach((p, i) => {
      const speed = Math.hypot(p.vx, p.vz)
      if (speed < 2.5 || match.isParked(i)) return
      const was = this.stride[i] ?? Math.random()
      // Steps per second grow with speed (about 3 at a sprint).
      const now = was + (1.4 + speed * 0.22) * dt
      this.stride[i] = now % 2
      if (Math.floor(now) === Math.floor(was)) return
      if ((p.x - cam.x) ** 2 + (p.z - cam.z) ** 2 > STEP_RANGE * STEP_RANGE) return
      const ux = p.vx / speed
      const uz = p.vz / speed
      // Left and right foot by turns, a little behind the hips.
      const side = Math.floor(now) % 2 === 0 ? 0.12 : -0.12
      const fx = p.x - ux * 0.1 - uz * side
      const fz = p.z - uz * 0.1 + ux * side
      const n = this.count(1 + 3 * Math.min(1, speed / 6))
      for (let k = 0; k < n; k++) {
        const back = rand(0.5, 1.6)
        this.drops.throw({
          x: fx,
          y: 0.03,
          z: fz,
          vx: -ux * back + rand(-0.35, 0.35),
          vy: rand(0.5, 1.4),
          vz: -uz * back + rand(-0.35, 0.35),
          life: rand(0.3, 0.5),
          size: rand(0.008, 0.013),
          drag: 1.5,
          grow: 0,
          opacity: 0.7,
        })
      }
    })
  }

  /** In the rain, drops burst on heads and shoulders. */
  private drips(dt: number, match: Match, camera: THREE.Camera): void {
    const cam = camera.position
    this.dripAcc += match.players.length * 2.2 * this.amount * dt
    while (this.dripAcc >= 1) {
      this.dripAcc -= 1
      const i = Math.floor(Math.random() * match.players.length)
      const p = match.players[i]
      if (match.isParked(i) || (p.x - cam.x) ** 2 + (p.z - cam.z) ** 2 > STEP_RANGE * STEP_RANGE) continue
      const y = rand(1.35, 1.72)
      const a = Math.random() * Math.PI * 2
      for (let k = 0; k < 2; k++) {
        const h = rand(0.3, 0.9)
        this.drops.throw({
          x: p.x + Math.cos(a) * 0.12,
          y,
          z: p.z + Math.sin(a) * 0.12,
          vx: Math.cos(a + rand(-0.8, 0.8)) * h + p.vx * 0.9,
          vy: rand(0.4, 1.1),
          vz: Math.sin(a + rand(-0.8, 0.8)) * h + p.vz * 0.9,
          life: rand(0.25, 0.4),
          size: rand(0.007, 0.011),
          drag: 1,
          grow: 0,
          opacity: 0.75,
        })
      }
    }
  }
}
