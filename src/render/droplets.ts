import * as THREE from 'three'
import { GFX } from './gfx'

/*
 * Water in the air, moved on the graphics card. A water-based hockey pitch is watered before the
 * match and at half-time, so every hard hit throws up a fan of fine droplets and a little mist,
 * a fast ball on the turf draws a thin tail of spray, and running feet kick up a few drops; in the
 * rain all of that is more.
 *
 * Each droplet is one small quad facing the camera. Where it starts, how fast, when, how long it
 * lives and how big it is are written once, when it is thrown (a ring buffer of instances); the
 * flight itself (drag, gravity, landing, fading, the stretch along its motion like a photo's
 * motion blur) is worked out in the vertex shader from the time. So the processor does nothing
 * per droplet per frame, only per throw.
 *
 * Two versions of the material, as everywhere in the game: GLSL (WebGL, a MeshBasicMaterial with
 * its vertex code replaced) and nodes (WebGPU). Both read the same uniforms.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const COUNT = 1536
const GRAVITY = 9.8
/** How much a droplet is drawn longer per m/s of speed (motion blur). */
const STRETCH = 0.55
/** Gravity for mist (it hangs in the air), relative to a droplet's. */
const MIST_GRAVITY = 0.12

export interface FxUniforms {
  uTime: { value: number }
  uRight: { value: THREE.Vector3 }
  uUp: { value: THREE.Vector3 }
  uColor: { value: THREE.Color }
}

export function fxUniforms(): FxUniforms {
  const T = GFX.webgpu ? (GFX.tsl as any) : null
  return T
    ? { uTime: T.uniform(0), uRight: T.uniform(new THREE.Vector3(1, 0, 0)), uUp: T.uniform(new THREE.Vector3(0, 1, 0)), uColor: T.uniform(new THREE.Color(1, 1, 1)) }
    : { uTime: { value: 0 }, uRight: { value: new THREE.Vector3(1, 0, 0) }, uUp: { value: new THREE.Vector3(0, 1, 0) }, uColor: { value: new THREE.Color(1, 1, 1) } }
}

/** Point the uniforms' camera axes at this camera (for quads that face it). */
export function faceCamera(u: FxUniforms, camera: THREE.Camera): void {
  u.uRight.value.setFromMatrixColumn(camera.matrixWorld, 0)
  u.uUp.value.setFromMatrixColumn(camera.matrixWorld, 1)
}

/** One unit quad, drawn `count` times (the instances carry everything else). */
export function quadInstances(count: number): THREE.InstancedBufferGeometry {
  const geo = new THREE.InstancedBufferGeometry()
  geo.copy(new THREE.PlaneGeometry(1, 1) as unknown as THREE.InstancedBufferGeometry)
  geo.instanceCount = count
  return geo
}

/** GLSL: a soft round spot from the quad corner (`vQuad` in -0.5..0.5), with a brighter middle. */
const SPOT_GLSL = `
  float fxD = length(vQuad) * 2.0;
  float fxA = mix(1.0 - smoothstep(0.35, 1.0, fxD), pow(max(0.0, 1.0 - fxD), 2.0), vSoft);
  diffuseColor.rgb *= 0.85 + 0.35 * (1.0 - fxD);
  diffuseColor.a *= vAlpha * fxA;
`

/**
 * WebGL: a basic material whose vertex position comes from `vertex` (GLSL that sets
 * `vec3 transformed`, `vAlpha` and `vSoft`, after `decl`), drawn as soft spots.
 */
export function glslFxMaterial(u: FxUniforms, decl: string, vertex: string, key: string): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false })
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u)
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime; uniform vec3 uRight; uniform vec3 uUp;
        varying vec2 vQuad; varying float vAlpha; varying float vSoft;
        ${decl}`,
      )
      .replace('#include <begin_vertex>', `vec3 transformed = vec3(0.0); vQuad = position.xy; ${vertex}`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uColor; varying vec2 vQuad; varying float vAlpha; varying float vSoft;')
      .replace('#include <color_fragment>', `#include <color_fragment>\ndiffuseColor.rgb *= uColor;\n${SPOT_GLSL}`)
  }
  m.customProgramCacheKey = () => key
  return m
}

/** WebGPU: the same, from node expressions for the position, the alpha and the softness. */
export function nodeFxMaterial(u: FxUniforms, position: any, alpha: any, soft: any): THREE.Material {
  const T = GFX.tsl as any
  const m = new (GFX.gpu as any).MeshBasicNodeMaterial({ color: 0xffffff, transparent: true, depthWrite: false })
  const vAlpha = T.varying(alpha)
  const vSoft = T.varying(soft)
  const d = T.length(T.uv().sub(0.5)).mul(2)
  const hard = T.float(1).sub(T.smoothstep(0.35, 1, d))
  const softSpot = T.pow(T.max(0, T.float(1).sub(d)), 2)
  m.positionNode = position
  m.colorNode = T.vec3(u.uColor).mul(T.float(0.85).add(T.float(0.35).mul(T.float(1).sub(d))))
  m.opacityNode = vAlpha.mul(T.mix(hard, softSpot, vSoft))
  return m
}

/**
 * GLSL for the flight of a thrown droplet: start `s.xyz` at time `s.w`, speed `v.xyz`, life `v.w`,
 * look `l` = (size, drag, growth per second, opacity). Growth > 0 marks mist: soft, slow to fall.
 */
const FLIGHT_GLSL = `
  float age = uTime - aStart.w;
  float life = aVel.w;
  float mist = aLook.z > 0.0 ? 1.0 : 0.0;
  float k = max(aLook.y, 0.05);
  float e = exp(-k * age);
  float s = (1.0 - e) / k;
  float g = ${GRAVITY.toFixed(2)} * mix(1.0, ${MIST_GRAVITY.toFixed(2)}, mist);
  vec3 p = aStart.xyz + aVel.xyz * s;
  p.y -= g / k * (age - s);
  float rawY = p.y;
  p.y = max(p.y, 0.012);
  vec3 vel = vec3(aVel.x * e, aVel.y * e - g * s, aVel.z * e);
  vec3 back = normalize(cross(uRight, uUp));
  vec3 vp = vel - back * dot(vel, back);
  float sp = length(vp);
  vec3 dir = sp > 0.001 ? vp / sp : uUp;
  vec3 side = normalize(cross(dir, back));
  float size = aLook.x * (1.0 + aLook.z * age);
  float len = 1.0 + sp * ${STRETCH.toFixed(2)} * (1.0 - mist);
  bool alive = age >= 0.0 && age <= life;
  float f = clamp(age / life, 0.0, 1.0);
  float fade = mix(1.0 - f, (1.0 - f) * (1.0 - f) * smoothstep(0.0, 0.12, age), mist);
  vAlpha = aLook.w * fade * clamp(1.0 + rawY * 30.0, 0.0, 1.0);
  vSoft = mist;
  transformed = alive ? p + side * position.x * size + dir * position.y * size * len : vec3(0.0, -50.0, 0.0);
`

function flightNodes(u: FxUniforms): { position: any; alpha: any; soft: any } {
  const T = GFX.tsl as any
  const start = T.attribute('aStart', 'vec4')
  const vel0 = T.attribute('aVel', 'vec4')
  const look = T.attribute('aLook', 'vec4')
  const corner = T.positionGeometry
  const age = T.float(u.uTime).sub(start.w)
  const life = vel0.w
  const mist = T.select(look.z.greaterThan(0), 1, 0)
  const k = T.max(look.y, 0.05)
  const e = T.exp(k.negate().mul(age))
  const s = T.float(1).sub(e).div(k)
  const g = T.float(GRAVITY).mul(T.mix(1, MIST_GRAVITY, mist))
  const raw = start.xyz.add(vel0.xyz.mul(s)).sub(T.vec3(0, g.div(k).mul(age.sub(s)), 0))
  const p = T.vec3(raw.x, T.max(raw.y, 0.012), raw.z)
  const vel = T.vec3(vel0.x.mul(e), vel0.y.mul(e).sub(g.mul(s)), vel0.z.mul(e))
  const right = T.vec3(u.uRight)
  const up = T.vec3(u.uUp)
  const back = T.normalize(T.cross(right, up))
  const vp = vel.sub(back.mul(T.dot(vel, back)))
  const sp = T.length(vp)
  const dir = T.select(sp.greaterThan(0.001), vp.div(T.max(sp, 0.001)), up)
  const side = T.normalize(T.cross(dir, back))
  const size = look.x.mul(T.float(1).add(look.z.mul(age)))
  const len = T.float(1).add(sp.mul(STRETCH).mul(T.float(1).sub(mist)))
  const alive = age.greaterThanEqual(0).and(age.lessThanEqual(life))
  const f = T.clamp(age.div(life), 0, 1)
  const fade = T.mix(T.float(1).sub(f), T.float(1).sub(f).mul(T.float(1).sub(f)).mul(T.smoothstep(0, 0.12, age)), mist)
  const alpha = look.w.mul(fade).mul(T.clamp(raw.y.mul(30).add(1), 0, 1))
  const position = T.select(alive, p.add(side.mul(corner.x).mul(size)).add(dir.mul(corner.y).mul(size).mul(len)), T.vec3(0, -50, 0))
  return { position, alpha, soft: mist }
}

export interface Throw {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  life: number
  size: number
  drag: number
  /** Growth of the size per second; above 0 for mist. */
  grow: number
  opacity: number
}

export class Droplets {
  readonly mesh: THREE.Mesh
  readonly u = fxUniforms()
  private readonly start: THREE.InstancedBufferAttribute
  private readonly vel: THREE.InstancedBufferAttribute
  private readonly look: THREE.InstancedBufferAttribute
  private next = 0
  /** Droplets thrown since the last upload, from `from` on in the ring (only those are sent). */
  private from = 0
  private thrown = 0

  constructor() {
    const geo = quadInstances(COUNT)
    // Everything starts long dead (thrown at time -100 with a life of 0).
    const start = new Float32Array(COUNT * 4)
    for (let i = 0; i < COUNT; i++) start[i * 4 + 3] = -100
    this.start = new THREE.InstancedBufferAttribute(start, 4)
    this.vel = new THREE.InstancedBufferAttribute(new Float32Array(COUNT * 4), 4)
    this.look = new THREE.InstancedBufferAttribute(new Float32Array(COUNT * 4), 4)
    for (const a of [this.start, this.vel, this.look]) a.setUsage(THREE.DynamicDrawUsage)
    geo.setAttribute('aStart', this.start)
    geo.setAttribute('aVel', this.vel)
    geo.setAttribute('aLook', this.look)
    let mat: THREE.Material
    if (GFX.webgpu && GFX.tsl && GFX.gpu) {
      const n = flightNodes(this.u)
      mat = nodeFxMaterial(this.u, n.position, n.alpha, n.soft)
    } else {
      mat = glslFxMaterial(this.u, 'attribute vec4 aStart; attribute vec4 aVel; attribute vec4 aLook;', FLIGHT_GLSL, 'droplets-v1')
    }
    this.mesh = new THREE.Mesh(geo, mat)
    this.mesh.frustumCulled = false
    // After the turf and the players, so the see-through drops lie over them.
    this.mesh.renderOrder = 3
    // Face whichever camera draws them (also right after a camera cut).
    this.mesh.onBeforeRender = (_r, _s, camera) => faceCamera(this.u, camera)
  }

  /** Seconds on the effects clock (it follows slow motion and stops in a pause). */
  get time(): number {
    return this.u.uTime.value
  }

  throw(t: Throw): void {
    const i = this.next
    this.next = (this.next + 1) % COUNT
    if (this.thrown === 0) this.from = i
    this.thrown++
    const o = i * 4
    const s = this.start.array as Float32Array
    const v = this.vel.array as Float32Array
    const l = this.look.array as Float32Array
    s[o] = t.x
    s[o + 1] = t.y
    s[o + 2] = t.z
    s[o + 3] = this.u.uTime.value
    v[o] = t.vx
    v[o + 1] = t.vy
    v[o + 2] = t.vz
    v[o + 3] = t.life
    l[o] = t.size
    l[o + 1] = t.drag
    l[o + 2] = t.grow
    l[o + 3] = t.opacity
  }

  update(dt: number, light: THREE.Color): void {
    this.u.uTime.value += dt
    this.u.uColor.value.copy(light)
    if (this.thrown === 0) return
    const n = Math.min(this.thrown, COUNT)
    this.thrown = 0
    for (const a of [this.start, this.vel, this.look]) {
      a.clearUpdateRanges()
      if (n < COUNT) {
        // The new ones, in one piece or two when they run past the end of the ring.
        const first = Math.min(n, COUNT - this.from)
        a.addUpdateRange(this.from * 4, first * 4)
        if (first < n) a.addUpdateRange(0, (n - first) * 4)
      }
      a.needsUpdate = true
    }
  }
}
