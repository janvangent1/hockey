import type * as THREE from 'three'

type Gpu = typeof import('three/webgpu')
type Tsl = typeof import('three/tsl')

/*
 * WebGPU: the bone matrices of all players in one storage buffer, each skeleton in its own stretch of it.
 *
 * three.js (r187) offers two ways. A uniform buffer per skinned mesh: a realistic player has about 7
 * meshes on one shared skeleton (render/body.ts), so 24 players cost some 180 uploads of 3.4 kB a
 * frame. Or a small texture per skeleton, uploaded once a frame, which the game used until now. On a
 * built-in chip the speed of those textures turned out to depend on where they happened to land in
 * memory, which was decided while loading: on an Intel UHD (1920x1080, level 0) a picture took 24 ms
 * or 40 to 50 ms for the whole visit, and making the textures again flipped one into the other. The
 * slow case was the usual one on a first visit over the internet.
 *
 * A buffer is read in a straight line and has no such luck in it. The matrices of a point are also read
 * once for its position and normal together, not once for each. The same matrices in the same order, so
 * the same picture.
 */

/** Room per skeleton (the players have 53 bones), and for how many skeletons. */
const BONES = 72
const SLOTS = 160
const SLOT_FLOATS = BONES * 16

/** Which skeleton has which stretch. */
export class BoneSlots {
  private readonly of = new WeakMap<object, number>()
  private readonly holder: (WeakRef<object> | null)[]
  private readonly usedAt: number[]
  private used = 0

  constructor(count: number) {
    this.holder = new Array(count).fill(null)
    this.usedAt = new Array(count).fill(-Infinity)
  }

  /** The stretch of `skeleton` in frame `frame`: its own, a free one, or the one unused the longest. */
  take(skeleton: object, frame: number): number {
    let slot = this.of.get(skeleton)
    if (slot === undefined || this.holder[slot]?.deref() !== skeleton) {
      slot = this.used < this.holder.length ? this.used++ : this.usedAt.indexOf(Math.min(...this.usedAt))
      this.holder[slot] = new WeakRef(skeleton)
      this.of.set(skeleton, slot)
    }
    this.usedAt[slot] = frame
    return slot
  }
}

export function bonesInOneBuffer(g: Gpu, t: Tsl): void {
  const attribute = new g.StorageBufferAttribute(new Float32Array(SLOTS * SLOT_FLOATS), 16)
  const matrices = t.storage(attribute, 'mat4', SLOTS * BONES).toReadOnly()
  const slots = new BoneSlots(SLOTS)
  const updated = new WeakMap<object, number>()

  /** Work out this skeleton's matrices, once a frame, and give the place of its first one. */
  const place = (skeleton: THREE.Skeleton, frame: number): number => {
    const slot = slots.take(skeleton, frame)
    if (updated.get(skeleton) !== frame) {
      updated.set(skeleton, frame)
      skeleton.update()
      const from = slot * SLOT_FLOATS
      const count = skeleton.bones.length * 16
      ;(attribute.array as Float32Array).set(skeleton.boneMatrices!.subarray(0, count), from)
      attribute.addUpdateRange(from, count)
      attribute.needsUpdate = true
    }
    return slot * BONES
  }

  const skin = t.Fn(() => {
    const first = t.uniform(0, 'uint').onObjectUpdate(((frame: { object: THREE.SkinnedMesh; frameId: number }) => place(frame.object.skeleton, frame.frameId)) as never)
    const index = t.attribute('skinIndex', 'uvec4' as never) as any // eslint-disable-line @typescript-eslint/no-explicit-any
    const weight = t.attribute('skinWeight', 'vec4' as never) as any // eslint-disable-line @typescript-eslint/no-explicit-any
    const bone = (c: 'x' | 'y' | 'z' | 'w') => (matrices.element(first.add(index[c])) as any).mul(weight[c]) // eslint-disable-line @typescript-eslint/no-explicit-any
    const sum = bone('x').add(bone('y')).add(bone('z')).add(bone('w'))
    const whole = t.reference('bindMatrixInverse', 'mat4', null as never).mul(sum).mul(t.reference('bindMatrix', 'mat4', null as never)).toVar()
    t.positionLocal.assign(whole.mul(t.vec4(t.positionLocal, 1)).xyz)
    t.normalLocal.assign(t.mat3(whole).mul(t.normalLocal))
  }, 'void')

  // three skins a mesh in NodeMaterial.setupPosition. Here it is done just before, and three is shown
  // the same mesh as one without bones (only there: the rest of the program is made for the real one).
  interface Builder { object: THREE.SkinnedMesh; geometry: THREE.BufferGeometry }
  const proto = g.NodeMaterial.prototype as unknown as { setupPosition(this: unknown, b: Builder): unknown }
  const own = proto.setupPosition
  proto.setupPosition = function (builder) {
    const { object, geometry } = builder
    const fits = object.isSkinnedMesh === true && object.skeleton.bones.length <= BONES
    if (!fits || !geometry.attributes.normal || geometry.attributes.tangent || Object.keys(geometry.morphAttributes).length) return own.call(this, builder)
    skin()
    builder.object = Object.create(object, { isSkinnedMesh: { value: false } }) as THREE.SkinnedMesh
    try {
      return own.call(this, builder)
    } finally {
      builder.object = object
    }
  }
}
