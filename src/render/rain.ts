import * as THREE from 'three'
import type { Match } from '../sim/match'
import { PITCH } from '../sim/pitch'
import { GFX } from './gfx'

/*
 * Rain, moved entirely on the graphics card: the processor only sets a clock and the camera each
 * frame (this PC is held back by its main thread, not its graphics card).
 *
 *  - Falling streaks in a box that travels with the camera, so it always rains where you look
 *    without filling the whole stadium. Every streak has a fixed random seed; its height comes from
 *    the clock, and each time it lands it starts again at another spot (a golden-ratio step).
 *  - Rings where drops hit the wet turf: small ripples that spread and fade, in a square round the
 *    spot the camera looks at, only on and round the pitch. Slightly bigger far away, so they still
 *    read as a shimmer on the water from the high camera.
 *
 * Positions are anchored in the world and wrapped round the box's centre, so nothing slides along
 * when the camera moves. GLSL for WebGL, nodes for WebGPU, from the same numbers.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const COUNT = 2200
const BOX = { x: 70, y: 34, z: 70 }
const FALL = 17
const STREAK = 0.55
const DRIFT = { x: 1.6, z: 0.8 }
/** Streaks closer to the camera than this fade out (m). */
const NEAR_FADE = [1.5, 6]

const RINGS = 3400
/** Side of the square of ripples (m), and how far round the pitch they still fall. */
const RING_BOX = 56
const RING_MARGIN = { x: 4, z: 3 }
/** How long a ripple spreads (s) and how big it gets (m). */
const RING_LIFE = 0.42
const RING_R0 = 0.015
const RING_R1 = 0.12
/** Ripples fade out between these distances from the camera (m). */
const RING_FADE = [50, 75]

const GOLD_A = 0.6180339
const GOLD_B = 0.7548777

/** GLSL helper: v wrapped into (-size/2, size/2]. */
const WRAP_GLSL = `float wrapC(float v, float size) { return v - size * floor(v / size + 0.5); }`

function wrapNode(T: any, v: any, size: number): any {
  return v.sub(T.floor(v.div(size).add(0.5)).mul(size))
}

export class Rain {
  readonly object: THREE.Group
  private readonly streaks: THREE.LineSegments
  private readonly rings: THREE.Mesh
  private readonly u: { uTime: any; uCam: any; uCenter: any }
  private readonly look = new THREE.Vector3()

  constructor(night: boolean) {
    const T = GFX.webgpu ? (GFX.tsl as any) : null
    this.u = T
      ? { uTime: T.uniform(0), uCam: T.uniform(new THREE.Vector3()), uCenter: T.uniform(new THREE.Vector3()) }
      : { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uCenter: { value: new THREE.Vector3() } }
    this.object = new THREE.Group()
    this.streaks = this.makeStreaks(night)
    this.rings = this.makeRings(night)
    this.object.add(this.streaks, this.rings)
  }

  // ------------------------------------------------------------------ falling streaks

  private makeStreaks(night: boolean): THREE.LineSegments {
    // Both ends of a streak share its seed; `aEnd` tells the top from the bottom.
    const seed = new Float32Array(COUNT * 6)
    const end = new Float32Array(COUNT * 2)
    for (let i = 0; i < COUNT; i++) {
      const s = [Math.random(), Math.random(), Math.random()]
      seed.set(s, i * 6)
      seed.set(s, i * 6 + 3)
      end[i * 2 + 1] = 1
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(seed, 3))
    geo.setAttribute('aEnd', new THREE.BufferAttribute(end, 1))
    const look = { color: night ? 0xc8d6ff : 0xd5dde5, transparent: true, opacity: night ? 0.55 : 0.42, depthWrite: false, fog: false }
    let mat: THREE.Material
    if (GFX.webgpu && GFX.tsl && GFX.gpu) {
      const T = GFX.tsl as any
      const s = T.positionGeometry
      const e = T.attribute('aEnd', 'float')
      const t = T.float(this.u.uTime)
      const fall = s.y.add(t.mul(FALL / BOX.y))
      const cycle = T.floor(fall)
      const y = T.float(1).sub(fall.sub(cycle)).mul(BOX.y)
      const px = T.fract(s.x.add(cycle.mul(GOLD_A))).mul(BOX.x).add(t.mul(DRIFT.x))
      const pz = T.fract(s.z.add(cycle.mul(GOLD_B))).mul(BOX.z).add(t.mul(DRIFT.z))
      const cam = T.vec3(this.u.uCam)
      const x = cam.x.add(wrapNode(T, px.sub(cam.x), BOX.x))
      const z = cam.z.add(wrapNode(T, pz.sub(cam.z), BOX.z))
      // The streak points along the fall, leaning with the wind.
      const m = new (GFX.gpu as any).LineBasicNodeMaterial(look)
      const pos = T.vec3(x.sub(e.mul(DRIFT.x * 0.03)), y.add(e.mul(STREAK)), z.sub(e.mul(DRIFT.z * 0.03)))
      m.positionNode = pos
      // Fine streaks: the tail fades out, and the drops right in front of the lens are left out
      // (they would cross the whole picture as thick white lines).
      const fade = T.float(1).sub(e.mul(0.95)).mul(T.smoothstep(NEAR_FADE[0], NEAR_FADE[1], T.length(pos.sub(cam))))
      m.opacityNode = T.float(look.opacity).mul(T.varying(fade))
      mat = m
    } else {
      const m = new THREE.LineBasicMaterial(look)
      m.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, { uTime: this.u.uTime, uCam: this.u.uCam })
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>\nuniform float uTime; uniform vec3 uCam; attribute float aEnd; varying float vFade;\n${WRAP_GLSL}`)
          .replace(
            '#include <begin_vertex>',
            `float fall = position.y + uTime * ${(FALL / BOX.y).toFixed(6)};
            float cycle = floor(fall);
            float y = (1.0 - (fall - cycle)) * ${BOX.y.toFixed(1)};
            float px = fract(position.x + cycle * ${GOLD_A}) * ${BOX.x.toFixed(1)} + uTime * ${DRIFT.x.toFixed(2)};
            float pz = fract(position.z + cycle * ${GOLD_B}) * ${BOX.z.toFixed(1)} + uTime * ${DRIFT.z.toFixed(2)};
            vec3 transformed = vec3(
              uCam.x + wrapC(px - uCam.x, ${BOX.x.toFixed(1)}) - aEnd * ${(DRIFT.x * 0.03).toFixed(3)},
              y + aEnd * ${STREAK.toFixed(2)},
              uCam.z + wrapC(pz - uCam.z, ${BOX.z.toFixed(1)}) - aEnd * ${(DRIFT.z * 0.03).toFixed(3)});
            vFade = (1.0 - aEnd * 0.95) * smoothstep(${NEAR_FADE[0].toFixed(1)}, ${NEAR_FADE[1].toFixed(1)}, length(transformed - uCam));`,
          )
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying float vFade;')
          .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vFade;')
      }
      m.customProgramCacheKey = () => 'rain-gpu-v2'
      mat = m
    }
    const lines = new THREE.LineSegments(geo, mat)
    lines.frustumCulled = false
    lines.renderOrder = 2
    return lines
  }

  // ------------------------------------------------------------------ ripples on the turf

  private makeRings(night: boolean): THREE.Mesh {
    const geo = new THREE.InstancedBufferGeometry()
    geo.copy(new THREE.PlaneGeometry(1, 1) as unknown as THREE.InstancedBufferGeometry)
    geo.instanceCount = RINGS
    // Per ripple: where (x, z seeds), its own rhythm (period in s) and phase.
    const seed = new Float32Array(RINGS * 4)
    for (let i = 0; i < RINGS; i++) seed.set([Math.random(), Math.random(), 0.55 + Math.random() * 0.5, Math.random()], i * 4)
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4))
    const color = night ? 0xc4d2f0 : 0xd8e2ea
    const opacity = night ? 0.42 : 0.34
    const lim = [PITCH.halfL + RING_MARGIN.x, PITCH.halfW + RING_MARGIN.z]
    let mat: THREE.Material
    if (GFX.webgpu && GFX.tsl && GFX.gpu) {
      const T = GFX.tsl as any
      const s = T.attribute('aSeed', 'vec4')
      const c = T.float(this.u.uTime).div(s.z).add(s.w)
      const cycle = T.floor(c)
      const k = c.sub(cycle).mul(s.z).div(RING_LIFE)
      const centre = T.vec3(this.u.uCenter)
      const px = T.fract(s.x.add(cycle.mul(GOLD_A))).mul(RING_BOX)
      const pz = T.fract(s.y.add(cycle.mul(GOLD_B))).mul(RING_BOX)
      const x = centre.x.add(wrapNode(T, px.sub(centre.x), RING_BOX))
      const z = centre.z.add(wrapNode(T, pz.sub(centre.z), RING_BOX))
      const dist = T.length(T.vec3(x, 0, z).sub(T.vec3(this.u.uCam)))
      const r = T.mix(RING_R0, RING_R1, T.sqrt(T.min(k, 1))).mul(T.clamp(dist.div(18), 1, 3))
      const on = k.lessThan(1).and(T.abs(x).lessThan(lim[0])).and(T.abs(z).lessThan(lim[1]))
      const corner = T.positionGeometry
      const p = T.vec3(x.add(corner.x.mul(r).mul(2)), 0.016, z.sub(corner.y.mul(r).mul(2)))
      // Soft edges of the square, so it never shows as one.
      const edge = T.max(T.abs(x.sub(centre.x)), T.abs(z.sub(centre.z)))
      const fade = T.pow(T.max(T.float(1).sub(k), 0), 1.5)
        .mul(T.float(1).sub(T.smoothstep(RING_FADE[0], RING_FADE[1], dist)))
        .mul(T.float(1).sub(T.smoothstep(RING_BOX * 0.3, RING_BOX * 0.5, edge)))
      const vAlpha = T.varying(fade)
      const vK = T.varying(k)
      const d = T.length(T.uv().sub(0.5)).mul(2)
      const ring = T.smoothstep(0.55, 0.82, d).mul(T.float(1).sub(T.smoothstep(0.82, 1, d)))
      const dot = T.float(1).sub(T.smoothstep(0, 0.45, d)).mul(T.float(1).sub(T.smoothstep(0, 0.3, vK)))
      const m = new (GFX.gpu as any).MeshBasicNodeMaterial({ color, transparent: true, opacity, depthWrite: false })
      m.positionNode = T.select(on, p, T.vec3(0, -50, 0))
      m.opacityNode = T.float(opacity).mul(vAlpha).mul(T.max(ring, dot))
      mat = m
    } else {
      const m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false })
      m.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, this.u)
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>\nuniform float uTime; uniform vec3 uCam; uniform vec3 uCenter; attribute vec4 aSeed; varying float vAlpha; varying float vK; varying vec2 vQuad;\n${WRAP_GLSL}`)
          .replace(
            '#include <begin_vertex>',
            `float c = uTime / aSeed.z + aSeed.w;
            float cycle = floor(c);
            float k = (c - cycle) * aSeed.z / ${RING_LIFE.toFixed(3)};
            float px = fract(aSeed.x + cycle * ${GOLD_A}) * ${RING_BOX.toFixed(1)};
            float pz = fract(aSeed.y + cycle * ${GOLD_B}) * ${RING_BOX.toFixed(1)};
            float x = uCenter.x + wrapC(px - uCenter.x, ${RING_BOX.toFixed(1)});
            float z = uCenter.z + wrapC(pz - uCenter.z, ${RING_BOX.toFixed(1)});
            float dist = length(vec3(x, 0.0, z) - uCam);
            float r = mix(${RING_R0}, ${RING_R1}, sqrt(min(k, 1.0))) * clamp(dist / 18.0, 1.0, 3.0);
            bool on = k < 1.0 && abs(x) < ${lim[0].toFixed(2)} && abs(z) < ${lim[1].toFixed(2)};
            vK = k;
            vQuad = position.xy;
            float edge = max(abs(x - uCenter.x), abs(z - uCenter.z));
            vAlpha = pow(max(1.0 - k, 0.0), 1.5) * (1.0 - smoothstep(${RING_FADE[0].toFixed(1)}, ${RING_FADE[1].toFixed(1)}, dist))
              * (1.0 - smoothstep(${(RING_BOX * 0.3).toFixed(1)}, ${(RING_BOX * 0.5).toFixed(1)}, edge));
            vec3 transformed = on ? vec3(x + position.x * r * 2.0, 0.016, z - position.y * r * 2.0) : vec3(0.0, -50.0, 0.0);`,
          )
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying float vAlpha; varying float vK; varying vec2 vQuad;')
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
            float d = length(vQuad) * 2.0;
            float ring = smoothstep(0.55, 0.82, d) * (1.0 - smoothstep(0.82, 1.0, d));
            float dot0 = (1.0 - smoothstep(0.0, 0.45, d)) * (1.0 - smoothstep(0.0, 0.3, vK));
            diffuseColor.a *= vAlpha * max(ring, dot0);`,
          )
      }
      m.customProgramCacheKey = () => 'rain-rings-v1'
      mat = m
    }
    const mesh = new THREE.Mesh(geo, mat)
    mesh.frustumCulled = false
    // Not merged into the static ground (world-common.ts mergeStatic).
    mesh.userData.dynamic = true
    mesh.renderOrder = 1
    return mesh
  }

  update(dt: number, _match: Match, camera: THREE.Camera): void {
    this.u.uTime.value += dt
    const cam = camera.position
    this.u.uCam.value.copy(cam)
    // Ripples round the spot the camera looks at on the ground (at most 70 m ahead).
    camera.getWorldDirection(this.look)
    const ahead = this.look.y < -0.05 ? Math.min(70, cam.y / -this.look.y) : 20
    this.u.uCenter.value.set(cam.x + this.look.x * ahead, 0, cam.z + this.look.z * ahead)
  }

  setDetail(level: number): void {
    const n = level >= 5 ? COUNT / 4 : level >= 2 ? COUNT / 2 : COUNT
    this.streaks.geometry.setDrawRange(0, n * 2)
    // Ripples: fewer from level 3, none from level 5.
    ;(this.rings.geometry as THREE.InstancedBufferGeometry).instanceCount = level >= 5 ? 0 : level >= 3 ? RINGS / 2 : RINGS
    this.rings.visible = level < 5
  }
}
