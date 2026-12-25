/**
 * Preview of the realistic player model (tools/blender/make_player.py) under the game's light: the
 * same renderer settings, sun, sky light and blue turf as the Gantoise stadium (world-common.ts),
 * with the kit drawn by src/render/kit.ts. Dev only; not part of the build.
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { drawShirt, drawShorts, gantoiseKit } from '../../src/render/kit'

const params = new URLSearchParams(location.search)
const view = params.get('view') ?? 'front'
const shirtNumber = Number(params.get('nr') ?? 17)

const renderer = new THREE.WebGLRenderer({ antialias: true })
renderer.setPixelRatio(Math.min(2, devicePixelRatio))
renderer.setSize(innerWidth, innerHeight)
renderer.outputColorSpace = THREE.SRGBColorSpace
renderer.toneMapping = THREE.ACESFilmicToneMapping
renderer.toneMappingExposure = 0.92
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFShadowMap
document.body.appendChild(renderer.domElement)

const scene = new THREE.Scene()
scene.background = new THREE.Color(0xd8e9f6)
const pmrem = new THREE.PMREMGenerator(renderer)
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
scene.environmentIntensity = 0.35
scene.add(new THREE.HemisphereLight(0xdbeaff, 0x1d3f7c, 1.1))
const sun = new THREE.DirectionalLight(0xfff6e8, 2.4)
sun.position.set(-3, 6.2, 3.4)
sun.castShadow = true
sun.shadow.mapSize.set(2048, 2048)
sun.shadow.camera.left = sun.shadow.camera.bottom = -2
sun.shadow.camera.right = sun.shadow.camera.top = 2
sun.shadow.bias = -0.0004
sun.shadow.normalBias = 0.02
scene.add(sun)
const turf = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: 0x1e60d4, roughness: 0.9 }))
turf.rotation.x = -Math.PI / 2
turf.receiveShadow = true
scene.add(turf)

const camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 0.05, 100)
const views: Record<string, [number[], number[]]> = {
  front: [[1.2, 1.35, 3.6], [0, 0.95, 0]],
  back: [[-1.0, 1.4, -3.6], [0, 0.98, 0]],
  chest: [[0.35, 1.5, 1.35], [0, 1.38, 0]],
  shorts: [[0.45, 0.85, 1.5], [0, 0.72, 0]],
  nape: [[-0.4, 1.6, -1.25], [0, 1.42, 0]],
  side: [[1.4, 1.5, 0.3], [0, 1.38, 0]],
}
const [eye, at] = views[view] ?? views.front
camera.position.fromArray(eye)
camera.lookAt(new THREE.Vector3().fromArray(at))

/** Turn a bone about a world axis (the model's rest pose is an A-pose). */
function turn(bone: THREE.Object3D | undefined, axis: THREE.Vector3, angle: number): void {
  if (!bone?.parent) return
  const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion())
  const q = new THREE.Quaternion().setFromAxisAngle(axis, angle)
  bone.quaternion.premultiply(parent.clone().invert().multiply(q).multiply(parent))
  bone.updateMatrixWorld(true)
}

async function main(): Promise<void> {
  const base = import.meta.env.BASE_URL
  const [gltf, kit] = await Promise.all([new GLTFLoader().loadAsync(`${base}models/mh/male.glb`), gantoiseKit(base)])
  const shirt = new THREE.CanvasTexture(drawShirt(kit, shirtNumber))
  const shorts = new THREE.CanvasTexture(drawShorts(kit, shirtNumber))
  for (const t of [shirt, shorts]) {
    t.colorSpace = THREE.SRGBColorSpace
    t.flipY = false
    t.anisotropy = 8
  }
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh
    if (!m.isMesh) return
    m.castShadow = m.receiveShadow = true
    const mat = m.material as THREE.MeshStandardMaterial
    if (m.name.startsWith('kit_shirt')) {
      m.material = new THREE.MeshStandardMaterial({ map: shirt, roughness: 0.78, side: THREE.DoubleSide })
    } else if (m.name.startsWith('kit_shorts')) {
      m.material = new THREE.MeshStandardMaterial({ map: shorts, roughness: 0.8, side: THREE.DoubleSide })
    } else if (m.name.startsWith('kit_socks')) {
      m.material = new THREE.MeshStandardMaterial({ color: 0xf3f4f6, roughness: 0.85 })
    } else if (mat) {
      // MPFB exports every material as blended; only hair, brows and lashes need their alpha,
      // and those as a cut-off (blending sorts badly and hides them behind the head).
      const strands = /eyebrow|eyelash|short0|ponytail|hair/i.test(m.name)
      mat.transparent = false
      mat.depthWrite = true
      mat.alphaTest = strands ? 0.5 : 0
      mat.alphaToCoverage = strands
      if (strands) mat.side = THREE.DoubleSide
      if ('roughness' in mat) mat.roughness = Math.max(mat.roughness, 0.55)
    }
  })
  scene.add(gltf.scene)
  ;(window as unknown as { model?: THREE.Object3D }).model = gltf.scene
  // Arms down from the A-pose, elbows a little bent.
  const bone = (n: string) => gltf.scene.getObjectByName(n)
  turn(bone('upperarm_l'), new THREE.Vector3(0, 0, 1), -0.75)
  turn(bone('upperarm_r'), new THREE.Vector3(0, 0, 1), 0.75)
  turn(bone('lowerarm_l'), new THREE.Vector3(1, 0, 0), -0.35)
  turn(bone('lowerarm_r'), new THREE.Vector3(1, 0, 0), -0.35)
  ;(window as unknown as { ready?: boolean }).ready = true
}

function frame(): void {
  renderer.render(scene, camera)
  requestAnimationFrame(frame)
}
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight)
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
})
void main()
frame()
