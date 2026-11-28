import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js'
import { mergeParts } from './merge'

/*
 * Rigged player body: Quaternius "Universal Base Characters" (CC0), male base mesh.
 *
 * The base mesh has no clothes, so the kit is painted on in the shader by body region
 * (measured on the rest/T-pose model) and the fabric is "inflated" a little along the
 * normals so it reads as cloth. Bones are driven every frame from the same procedural
 * hockey poses the simple rig used: hips, spine bend/twist, head look, and two-bone IK for
 * arms (hands on the stick) and legs (feet on the turf).
 */

export interface BodyTemplate {
  scene: THREE.Object3D
  hair: THREE.Object3D[]
  skinLight: THREE.Texture
  skinDark: THREE.Texture
  normal: THREE.Texture | null
}

/** Load the player model; `onProgress` gets 0..1 as the files arrive. */
export async function loadBodyTemplate(onProgress?: (fraction: number) => void): Promise<BodyTemplate> {
  const base = `${import.meta.env.BASE_URL}models/ubc/`
  const manager = new THREE.LoadingManager()
  manager.onProgress = (_url, loaded, total) => onProgress?.(total > 0 ? loaded / total : 0)
  const loader = new GLTFLoader(manager)
  const [body, buzzed, parted, long] = await Promise.all(
    ['Superhero_Male_FullBody.gltf', 'Hair_Buzzed.gltf', 'Hair_SimpleParted.gltf', 'Hair_Long.gltf'].map((f) => loader.loadAsync(base + f)),
  )
  const skinLight = await new THREE.TextureLoader(manager).loadAsync(base + 'T_Superhero_Male_Light.jpg')
  skinLight.flipY = false
  skinLight.colorSpace = THREE.SRGBColorSpace
  let skinDark: THREE.Texture = skinLight
  let normal: THREE.Texture | null = null
  body.scene.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined
    if (o.name === 'SuperHero_Male' && m) {
      if (m.map) skinDark = m.map
      normal = m.normalMap
    }
  })
  return { scene: body.scene, hair: [buzzed.scene, parted.scene, long.scene], skinLight, skinDark, normal }
}

export interface BodyLook {
  shirt: number
  stripe?: number
  shorts: number
  socks: number
  shoes: number
  numberTex: THREE.Texture
  numberColor: string
  /** 0..4, light to dark. */
  skin: number
  /** Index into the hairstyles (0 buzzed, 1 parted, 2 long). */
  hair: number
  hairColor: number
  keeper: boolean
}

/* Kit regions measured on the rest pose (metres, model space, character faces +Z, T-pose). */
const REGION_GLSL = /* glsl */ `
float kitRegion(vec3 p) {
  float ax = abs(p.x);
  if (p.y < 0.125) return 5.0;              // shoes
  if (p.y < 0.47) return 4.0;               // socks (shin guards underneath)
  if (p.y < 0.6) return 0.0;                // knees
  if (p.y < 1.03) return ax < 0.32 ? 3.0 : 0.0;   // shorts
  if (ax < 0.36) {
    if (ax >= 0.19 && p.y > 1.33 && p.y < 1.6) return 2.0;  // short sleeves
    if (p.y < 1.5) return 1.0;              // shirt body
  }
  return 0.0;                               // skin
}
`

/*
 * Slimming: the base mesh is a bodybuilder. In the rest pose, pull each part towards its own
 * centre line: torso narrower and flatter, arms (horizontal in the T-pose) and legs thinner.
 * Weights blend smoothly between parts so no seams open up.
 */
const SLIM_GLSL = /* glsl */ `
vec3 slimBody(vec3 p) {
  float ax = abs(p.x);
  float sx = sign(p.x);
  // Arms and hands stick out sideways in the T-pose; the torso slimming must not touch them.
  float armZone = smoothstep(0.17, 0.27, ax) * smoothstep(1.22, 1.32, p.y);
  float armW = armZone * (1.0 - smoothstep(0.66, 0.72, ax));
  float legW = 1.0 - smoothstep(0.84, 1.0, p.y);
  float torsoW = smoothstep(0.84, 1.0, p.y) * (1.0 - smoothstep(1.5, 1.6, p.y)) * (1.0 - armZone);
  vec3 q = p;
  vec3 legC = vec3(sx * 0.114, p.y, -0.035);
  q = mix(q, legC + (q - legC) * vec3(0.84, 1.0, 0.86), legW);
  vec3 torC = vec3(0.0, p.y, 0.0);
  q = mix(q, torC + (q - torC) * vec3(0.84, 1.0, 0.82), torsoW);
  vec3 armC = vec3(p.x, 1.455, -0.068);
  q = mix(q, armC + (q - armC) * vec3(1.0, 0.72, 0.72), armW);
  // Lower the bulky neck/shoulder muscles a little.
  float trapW = (1.0 - smoothstep(0.08, 0.24, ax)) * smoothstep(1.42, 1.5, p.y) * (1.0 - smoothstep(1.53, 1.6, p.y));
  q.y -= trapW * 0.02;
  return q;
}
`

// Skin tones: which texture and a tint, light to dark.
const SKIN_TONES: { dark: boolean; tint: [number, number, number] }[] = [
  { dark: false, tint: [1.04, 1.0, 0.97] },
  { dark: false, tint: [0.92, 0.82, 0.72] },
  { dark: true, tint: [1.18, 1.08, 0.98] },
  { dark: true, tint: [0.95, 0.9, 0.86] },
  { dark: false, tint: [1.06, 1.0, 0.95] },
]

function kitMaterial(t: BodyTemplate, look: BodyLook): THREE.MeshStandardMaterial {
  const tone = SKIN_TONES[look.skin % SKIN_TONES.length]
  const m = new THREE.MeshStandardMaterial({
    map: tone.dark ? t.skinDark : t.skinLight,
    normalMap: t.normal,
    roughness: 0.68,
    metalness: 0,
  })
  const uniforms = {
    uShirt: { value: new THREE.Color(look.shirt) },
    uStripe: { value: new THREE.Color(look.stripe ?? look.shirt) },
    uHasStripe: { value: look.stripe !== undefined ? 1 : 0 },
    uShorts: { value: new THREE.Color(look.shorts) },
    uSocks: { value: new THREE.Color(look.socks) },
    uShoes: { value: new THREE.Color(look.shoes) },
    uSkinTint: { value: new THREE.Vector3(...tone.tint) },
    uNumber: { value: look.numberTex },
    uNumberColor: { value: new THREE.Color(look.numberColor) },
    uPads: { value: look.keeper ? 1 : 0 },
  }
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vBind;\nuniform float uPads;\n${REGION_GLSL}\n${SLIM_GLSL}`)
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vBind = position;
        {
          // Push cloth out along the rest-pose normal so the kit has a little volume.
          float r = kitRegion(position);
          float inflate = r > 4.5 ? 0.022 : r > 3.5 ? 0.007 + uPads * 0.035 : r > 2.5 ? 0.034 : r > 1.5 ? 0.012 : r > 0.5 ? 0.013 + uPads * 0.02 : 0.0;
          transformed = slimBody(position) + normal * inflate;
        }`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vBind;
        uniform vec3 uShirt; uniform vec3 uStripe; uniform float uHasStripe; uniform vec3 uShorts;
        uniform vec3 uSocks; uniform vec3 uShoes; uniform vec3 uSkinTint;
        uniform sampler2D uNumber; uniform vec3 uNumberColor;
        ${REGION_GLSL}`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float kitR = kitRegion(vBind);
        if (kitR < 0.5) {
          diffuseColor.rgb *= uSkinTint;
        } else {
          vec3 kc;
          if (kitR < 1.5) {
            float st = step(0.5, fract(vBind.x * 9.0 + 0.25));
            kc = mix(uShirt, uStripe, st * uHasStripe);
            // Shirt number on the back.
            if (vBind.z < -0.02) {
              vec2 nuv = vec2(0.5 - vBind.x / 0.27, (vBind.y - 1.1) / 0.27);
              if (nuv.x > 0.0 && nuv.x < 1.0 && nuv.y > 0.0 && nuv.y < 1.0) {
                kc = mix(kc, uNumberColor, texture2D(uNumber, nuv).a);
              }
            }
          } else if (kitR < 2.5) kc = uShirt;
          else if (kitR < 3.5) kc = uShorts;
          else if (kitR < 4.5) kc = uSocks;
          else kc = vBind.y < 0.035 ? vec3(0.93) : uShoes;   // shoe with a white sole
          diffuseColor.rgb = kc;
        }`,
      )
      // Muscle detail from the normal map stays on skin but is mostly hidden under the kit.
      // Muscle detail is softened on skin and nearly gone under the kit.
      .replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * (kitR > 0.5 ? 0.1 : 0.45);')
  }
  m.customProgramCacheKey = () => 'kit-body-v3'
  return m
}

export interface BodyPose {
  /** Pelvis position in the player's local frame (+X forward, +Y up, +Z right). */
  hip: THREE.Vector3
  lean: number
  yaw: number
  tilt: number
  headYaw: number
  /** Hand targets [left, right], player-local. */
  hands: [THREE.Vector3, THREE.Vector3]
  /** Foot (shoe centre) targets [left, right], player-local. */
  feet: [THREE.Vector3, THREE.Vector3]
  /** Toe angle per foot in radians (positive = toes up). */
  footPitch?: [number, number]
}

const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _c = new THREE.Vector3()
const _d = new THREE.Vector3()
const _q = new THREE.Quaternion()
const _pw = new THREE.Quaternion()
const _pwi = new THREE.Quaternion()
const _rq = new THREE.Quaternion()
const _rqi = new THREE.Quaternion()
const _e = new THREE.Euler()

const _rootInv = new THREE.Matrix4()
const _m = new THREE.Matrix4()
const _v = new THREE.Vector3()
const _pole = new THREE.Vector3()
const _hip = new THREE.Quaternion()
const _tot = new THREE.Quaternion()
const _step = new THREE.Quaternion()
const _q2 = new THREE.Quaternion()
const _obj = new THREE.Quaternion()

/** Recompute one object's world matrix from its (already fresh) parent. */
function upd(o: THREE.Object3D): void {
  o.updateWorldMatrix(false, false)
}
/** World rotation read straight from the cached world matrix (no scale in this rig). */
function wq(o: THREE.Object3D, out: THREE.Quaternion): THREE.Quaternion {
  return out.setFromRotationMatrix(o.matrixWorld)
}
function wpos(o: THREE.Object3D, out: THREE.Vector3): THREE.Vector3 {
  return out.setFromMatrixPosition(o.matrixWorld)
}
/** Rotate a bone by a world-space rotation; parent must be up to date. */
function rotWorld(bone: THREE.Object3D, delta: THREE.Quaternion): void {
  wq(bone.parent as THREE.Object3D, _pw)
  _pwi.copy(_pw).invert()
  bone.quaternion.premultiply(_pw).premultiply(delta).premultiply(_pwi)
  upd(bone)
}
/** Turn a bone so its child joint points at a world position (bone must be up to date). */
function aimFresh(bone: THREE.Object3D, child: THREE.Object3D, target: THREE.Vector3): void {
  upd(child)
  wpos(bone, _a)
  wpos(child, _b)
  _c.subVectors(_b, _a).normalize()
  _d.subVectors(target, _a).normalize()
  _q.setFromUnitVectors(_c, _d)
  rotWorld(bone, _q)
  upd(child)
}

/** Two-bone IK in a plane given by a pole direction. Writes the middle joint and reachable end. */
function ik(a: THREE.Vector3, target: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3, mid: THREE.Vector3, end: THREE.Vector3): void {
  const dir = _c.subVectors(target, a)
  let dist = dir.length()
  if (dist < 1e-5) dir.set(0, -1, 0)
  else dir.divideScalar(dist)
  dist = Math.min(Math.max(dist, Math.abs(l1 - l2) + 0.02), l1 + l2 - 0.002)
  const cosA = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist)
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA))
  const perp = _d.copy(pole).addScaledVector(dir, -pole.dot(dir))
  if (perp.lengthSq() < 1e-6) perp.set(1, 0, 0)
  perp.normalize()
  mid.copy(a).addScaledVector(dir, l1 * cosA).addScaledVector(perp, l1 * sinA)
  end.copy(a).addScaledVector(dir, dist)
}

const DRIVEN = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head', 'upperarm_l', 'lowerarm_l', 'hand_l', 'upperarm_r', 'lowerarm_r', 'hand_r', 'thigh_l', 'calf_l', 'foot_l', 'thigh_r', 'calf_r', 'foot_r']
const FINGERS = ['index', 'middle', 'ring', 'pinky']

export class ModelBody {
  readonly object: THREE.Object3D
  /** Height of the pelvis joint when standing, in metres. */
  readonly hipHeight: number
  private readonly bones = new Map<string, THREE.Bone>()
  private readonly rest = new Map<string, THREE.Quaternion>()
  private readonly restPelvis = new THREE.Vector3()
  private readonly footRest: [THREE.Quaternion, THREE.Quaternion]
  private readonly upperArm: number
  private readonly foreArm: number
  private readonly thigh: number
  private readonly shin: number
  private readonly ankleH: number
  private readonly mid = new THREE.Vector3()
  private readonly end = new THREE.Vector3()
  private readonly tmp = new THREE.Vector3()
  /** Eyes and eyebrows: only worth drawing when the camera is close. */
  private readonly detail: THREE.Object3D[] = []
  private detailOn = true
  /** Model object down to the pelvis's parent: refreshed once per pose. */
  private readonly chain: THREE.Object3D[] = []
  /** Shoulder joints [left, right] in the player's frame, from the last pose. */
  readonly shoulders: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(0.1, 1.3, -0.2), new THREE.Vector3(0.1, 1.3, 0.2)]
  /** Shoulder-to-wrist length plus the half fist that wraps the stick. */
  get armReach(): number {
    return this.upperArm + this.foreArm + 0.06
  }

  constructor(t: BodyTemplate, look: BodyLook) {
    this.object = SkeletonUtils.clone(t.scene)
    this.object.traverse((o) => {
      if ((o as THREE.Bone).isBone) this.bones.set(o.name, o as THREE.Bone)
      const mesh = o as THREE.SkinnedMesh
      if (!mesh.isMesh) return
      // Only the body casts a shadow; eyes and eyebrows are too small to matter.
      mesh.castShadow = o.name === 'SuperHero_Male'
      mesh.frustumCulled = false
      if (o.name === 'SuperHero_Male') mesh.material = kitMaterial(t, look)
      else this.detail.push(mesh)
      if (o.name === 'Eyebrows') {
        const m = (mesh.material as THREE.MeshStandardMaterial).clone()
        m.map = null
        m.color.setHex(look.hairColor)
        mesh.material = m
      }
    })
    this.object.updateMatrixWorld(true)
    const bone = (n: string) => {
      const b = this.bones.get(n)
      if (!b) throw new Error(`model is missing bone ${n}`)
      return b
    }
    const wp = (n: string) => bone(n).getWorldPosition(new THREE.Vector3())
    this.upperArm = wp('upperarm_l').distanceTo(wp('lowerarm_l'))
    this.foreArm = wp('lowerarm_l').distanceTo(wp('hand_l'))
    this.thigh = wp('thigh_l').distanceTo(wp('calf_l'))
    this.shin = wp('calf_l').distanceTo(wp('foot_l'))
    this.ankleH = wp('foot_l').y
    this.hipHeight = wp('pelvis').y
    this.restPelvis.copy(bone('pelvis').position)
    for (let o: THREE.Object3D | null = bone('pelvis').parent; o && o !== this.object; o = o.parent) this.chain.unshift(o)
    this.chain.unshift(this.object)
    this.footRest = [bone('foot_l').getWorldQuaternion(new THREE.Quaternion()), bone('foot_r').getWorldQuaternion(new THREE.Quaternion())]
    for (const n of DRIVEN) this.rest.set(n, bone(n).quaternion.clone())

    // Hands closed round the stick: curl each finger joint.
    for (const side of ['l', 'r']) {
      for (const f of FINGERS) {
        for (const j of ['01', '02', '03']) {
          const b = this.bones.get(`${f}_${j}_${side}`)
          // Natural grip: knuckle ~70°, middle joint ~80°, tip ~45° (local X bends towards the palm).
          if (b) b.quaternion.multiply(_q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), j === '01' ? 1.2 : j === '02' ? 1.4 : 0.8))
        }
      }
      const thumb = this.bones.get(`thumb_02_${side}`)
      if (thumb) thumb.quaternion.multiply(_q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.35))
    }

    // Hair (authored in model space) follows the head bone.
    const head = bone('Head')
    const headRest = head.matrixWorld.clone().invert()
    const hair = SkeletonUtils.clone(t.hair[look.hair % t.hair.length])
    hair.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      const m = (mesh.material as THREE.MeshStandardMaterial).clone()
      m.map = null
      m.color.setHex(look.hairColor)
      m.roughness = 0.8
      mesh.material = m
      mesh.castShadow = false
    })
    const attach = new THREE.Group()
    attach.matrixAutoUpdate = false
    attach.matrix.copy(headRest)
    attach.add(hair)
    if (look.keeper) attach.add(keeperHelmet(look.shirt))
    head.add(attach)

    // Real shoes on both feet (authored in model space, carried by the foot bones).
    for (const s of ['l', 'r'] as const) {
      const foot = bone(`foot_${s}`)
      const holder = new THREE.Group()
      holder.matrixAutoUpdate = false
      holder.matrix.copy(foot.matrixWorld).invert()
      holder.add(shoe(s === 'l' ? 1 : -1, look.shoes, look.keeper))
      foot.add(holder)
    }

    // Face +X like the rest of the game (the model faces +Z).
    this.object.rotation.y = Math.PI / 2
  }

  /** Show or hide the small face details (eyes, eyebrows) depending on camera distance. */
  setDetail(on: boolean): void {
    if (on === this.detailOn) return
    this.detailOn = on
    for (const o of this.detail) o.visible = on
  }

  pose(root: THREE.Object3D, p: BodyPose): void {
    const b = (n: string) => this.bones.get(n) as THREE.Bone
    for (const [n, q] of this.rest) b(n).quaternion.copy(q)
    b('pelvis').position.copy(this.restPelvis)
    // Refresh only the transforms this pose needs, each once, parents first.
    upd(root)
    for (const o of this.chain) upd(o)
    wq(root, _rq)
    _rqi.copy(_rq).invert()
    _rootInv.copy(root.matrixWorld).invert()
    const toLocal = (v: THREE.Vector3) => v.applyMatrix4(_rootInv)
    const toWorld = (v: THREE.Vector3) => v.applyMatrix4(root.matrixWorld)
    /** A rotation given in the player's frame, converted to world space. */
    const local = (x: number, y: number, z: number, out: THREE.Quaternion) => {
      _e.set(x, y, z, 'YZX')
      return out.setFromEuler(_e).premultiply(_rq).multiply(_rqi)
    }

    // Hips: place the pelvis, then bend and twist the spine over three vertebrae.
    const pelvis = b('pelvis')
    const parent = pelvis.parent as THREE.Object3D
    pelvis.position.copy(toWorld(this.tmp.copy(p.hip)).applyMatrix4(_m.copy(parent.matrixWorld).invert()))
    upd(pelvis)
    local(0, p.yaw * 0.3, -p.lean * 0.3, _hip)
    rotWorld(pelvis, _hip)
    local(p.tilt, p.yaw, -p.lean, _tot)
    _tot.multiply(_hip.invert())
    _step.identity().slerp(_tot, 1 / 3)
    for (const n of ['spine_01', 'spine_02', 'spine_03']) rotWorld(b(n), _step)
    // Head stays more upright than the back and turns towards the ball.
    rotWorld(b('neck_01'), local(0, p.headYaw * 0.4, p.lean * 0.3, _q2))
    rotWorld(b('Head'), local(0, p.headYaw * 0.6, p.lean * 0.3, _q2))

    // Arms: shoulders from the posed spine, elbows bend outwards and down.
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? 'l' : 'r'
      const side = i === 0 ? -1 : 1
      upd(b(`clavicle_${s}`))
      const upper = b(`upperarm_${s}`)
      upd(upper)
      const sh = toLocal(wpos(upper, this.shoulders[i]))
      // Aim the wrist a fist's width short of the grip point so the fist closes on the stick.
      const target = this.tmp.copy(p.hands[i])
      const back = _v.copy(sh).sub(target)
      target.addScaledVector(back.normalize(), Math.min(0.07, sh.distanceTo(target)))
      ik(sh, target, this.upperArm, this.foreArm, _pole.set(-0.35, -0.5, side * 0.9), this.mid, this.end)
      aimFresh(upper, b(`lowerarm_${s}`), toWorld(this.mid))
      aimFresh(b(`lowerarm_${s}`), b(`hand_${s}`), toWorld(this.end))
    }

    // Legs: knees bend forwards; the ankle sits above and a little behind the shoe centre.
    wq(this.object, _obj)
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? 'l' : 'r'
      const side = i === 0 ? -1 : 1
      const thigh = b(`thigh_${s}`)
      upd(thigh)
      const hip = toLocal(wpos(thigh, _v))
      const ankle = this.tmp.copy(p.feet[i])
      ankle.x -= 0.06
      ankle.y += this.ankleH - 0.045
      ik(hip, ankle, this.thigh, this.shin, _pole.set(1, 0, side * 0.15), this.mid, this.end)
      aimFresh(thigh, b(`calf_${s}`), toWorld(this.mid))
      const foot = b(`foot_${s}`)
      aimFresh(b(`calf_${s}`), foot, toWorld(this.end))
      // Feet point the way the player faces, rolling from heel to toe with the step.
      wq(foot.parent as THREE.Object3D, _pw)
      foot.quaternion.copy(_pw.invert()).multiply(local(0, 0, p.footPitch?.[i] ?? 0, _q)).multiply(_obj).multiply(this.footRest[i])
      upd(foot)
    }
  }

}

/** A trainer: coloured upper, white sole, laces. `side` is +1 for the left foot (+x). */
function shoe(side: number, color: number, keeper: boolean): THREE.Object3D {
  const g = new THREE.Group()
  const k = keeper ? 1.25 : 1
  const x = side * 0.114
  const upperMat = new THREE.MeshStandardMaterial({ color, roughness: 0.5 })
  const upper = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), upperMat)
  upper.scale.set(0.058 * k, 0.05 * k, 0.15)
  upper.position.set(x, 0.058, 0.025)
  upper.castShadow = true
  g.add(upper)
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.05 * k, 0.056 * k, 0.07, 12), upperMat)
  collar.position.set(x, 0.09, -0.07)
  g.add(collar)
  const sole = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 8), new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.6 }))
  sole.scale.set(0.062 * k, 0.018, 0.158)
  sole.position.set(x, 0.016, 0.025)
  g.add(sole)
  const laces = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.008, 0.09), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 }))
  laces.position.set(x, 0.1, 0.035)
  laces.rotation.x = -0.45
  g.add(laces)
  // One draw call per shoe instead of four.
  mergeParts(g, 0.5)
  return g
}

function keeperHelmet(color: number): THREE.Object3D {
  const g = new THREE.Group()
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(0.15, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.6),
    new THREE.MeshStandardMaterial({ color, roughness: 0.3 }),
  )
  shell.position.set(0, 1.72, -0.01)
  shell.castShadow = true
  g.add(shell)
  const cage = new THREE.Mesh(
    new THREE.SphereGeometry(0.155, 12, 10, Math.PI / 2 - Math.PI / 2.4, Math.PI / 1.2, Math.PI * 0.32, Math.PI * 0.45),
    new THREE.MeshStandardMaterial({ color: 0xdddddd, wireframe: true }),
  )
  cage.position.set(0, 1.7, 0.01)
  g.add(cage)
  return g
}
