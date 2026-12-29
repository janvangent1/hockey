import * as THREE from 'three'
import { GFX } from './gfx'
import { instanceRoom } from './scenerycost'

/*
 * The stadium's shadows on the pitch: the floodlight masts, the ball-stop fences, the boards, the
 * dugouts, the stands and the trees, as the sun throws them onto the turf and the run-off.
 *
 * In the zoomed-out view (where most matches are played) the turf was one evenly lit sheet: real
 * shadows come only from the goals and the players (the stadium casts none in the shadow pass, far
 * too costly). The sun stands still during a match, so its shadows on the ground never change:
 * they are drawn once, when the stadium is built, and painted into the turf's own texture. In the
 * game that costs nothing at all, on every quality level, with every lighting.
 *
 * Drawing them: one picture of the stadium from straight above, everything black on white, with a
 * camera that slides each point along the sun's rays down to the ground (a point at height y
 * moves y * horizontal/vertical of the sun's direction away from it). Its depth is the height, so
 * what lies on the ground itself (under GROUND_CLEAR) falls outside it and throws nothing. Glass
 * and fencing (see-through materials) throw a partial shadow; leaves and wire mesh by their
 * texture's holes. The picture is read back and multiplied into the pitch's texture, and becomes
 * the run-off's texture.
 */

/** What lies lower than this (m) is on the ground and throws no shadow. */
const GROUND_CLEAR = 0.12
/** The highest point that throws one (m): the tops of the masts and the trees. */
const TOP = 90
/** Pixels across the shadow picture (the run-off's length); about 10 cm each. */
const WIDTH = 1024
/**
 * How dark the turf is in full shadow, on the texture's own (sRGB) scale: 0.7 there is about
 * 45% of the light in linear terms, the sky's light without the sun's, matching the real-time
 * shadows of the goals and the players on the same turf.
 */
const SHADE = 0.66
/**
 * The sun is half a degree across: a shadow's edge blurs by about 1 cm per metre of height (20 cm
 * under a mast's lamps). A blur of this many pixels (10 cm each) each way stands in for it.
 */
const SOFT = 1

/** An orthographic camera from above whose picture is the ground with every shadow thrown on it. */
class SunProjection extends THREE.Camera {
  constructor(
    private area: Area,
    private readonly toSun: THREE.Vector3,
  ) {
    super()
    this.coordinateSystem = GFX.webgpu ? THREE.WebGPUCoordinateSystem : THREE.WebGLCoordinateSystem
    this.updateProjectionMatrix()
  }

  /** Look at another area (the same camera, so that what three prepared for it is used again). */
  show(area: Area): void {
    this.area = area
    this.updateProjectionMatrix()
  }

  /** Called by the WebGPU renderer too, when it sets the coordinate system it works in. */
  updateProjectionMatrix(): void {
    const kx = this.toSun.x / this.toSun.y
    const kz = this.toSun.z / this.toSun.y
    const span = TOP - GROUND_CLEAR
    const { halfX, halfZ } = this.area
    // Depth: the top at the near end, the ground at the far end, lower than that outside.
    const webgpu = this.coordinateSystem === THREE.WebGPUCoordinateSystem
    const dz = webgpu ? -1 / span : -2 / span
    const z0 = webgpu ? 1 + GROUND_CLEAR / span : 1 + (2 * GROUND_CLEAR) / span
    // prettier-ignore
    this.projectionMatrix.set(
      1 / halfX, -kx / halfX, 0, 0,
      0, -kz / halfZ, 1 / halfZ, 0,
      0, dz, 0, z0,
      0, 0, 0, 1,
    )
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert()
  }
}

/**
 * The black stand-in for a material: solid, see-through by its opacity, or by its texture's holes.
 * Shared by every material that gives the same one (`made`, by what makes it differ): each new
 * material is a program of its own to prepare, which took a second on a built-in chip.
 */
function shadowMaterial(m: THREE.Material, cache: Map<THREE.Material, THREE.Material | null>, made: Map<string, THREE.Material>): THREE.Material | null {
  let s = cache.get(m)
  if (s !== undefined) return s
  const std = m as THREE.MeshStandardMaterial
  if (!m.visible || m.blending !== THREE.NormalBlending || m.colorWrite === false) s = null
  else {
    const holes = std.map && (m.alphaTest > 0 || m.transparent) ? std.map : null
    const opacity = m.transparent ? Math.round(m.opacity * 20) / 20 : 1
    const key = `${holes?.id}|${std.alphaMap?.id}|${m.alphaTest}|${m.transparent}|${opacity}`
    s = made.get(key) ?? null
    if (s) {
      cache.set(m, s)
      return s
    }
    const basic = new THREE.MeshBasicMaterial({
      color: 0x000000,
      map: holes,
      alphaMap: std.alphaMap ?? null,
      alphaTest: m.alphaTest,
      transparent: m.transparent,
      opacity,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      fog: false,
    })
    s = basic
    made.set(key, basic)
  }
  cache.set(m, s)
  return s
}

export interface GroundShadeTarget {
  /** The pitch's canvas texture (its canvas covers the pitch), and the pitch's size (m). */
  pitch: { texture: THREE.CanvasTexture; length: number; width: number }
  /**
   * The run-off and its size (m): it gets the shadow picture as its texture (on whatever material
   * it has by then: the cheap lighting swaps them, see world.ts setDetail).
   */
  runoff: { mesh: THREE.Mesh; length: number; width: number }
}

/** A ground area round the pitch's centre (m each way). */
interface Area {
  halfX: number
  halfZ: number
}

/** A shadow picture of an area, and how lit each of its pixels is (0 in full shadow, 1 in the sun). */
interface Drawn {
  canvas: HTMLCanvasElement
  lit: Float32Array
  area: Area
}

/**
 * The lawn round the stadium, with the shadows of the trees, the stands, the clubhouse and the
 * houses on it (the run-off's picture covers only the run-off): about 30 cm a pixel.
 */
const LAWN: Area = { halfX: 150, halfZ: 120 }
/** Its height: between the lawn (-0.05) and the run-off (-0.02), which covers it. */
const LAWN_SHADE_Y = -0.035

/**
 * The shadow pictures drawn so far, by what they were drawn for (the weather, the scenery; a few,
 * 5 MB each): a stadium built again for another opponent or quality level has the same
 * shadows, and only paints them.
 */
const drawn = new Map<string, Drawn>()

/** How much of the sun reaches a point above the ground, from the stadium's shadows (see `sunAt`). */
export type SunAt = (x: number, y: number, z: number) => number

/**
 * Throw the stadium's shadows onto the turf and the run-off (see the top). `root` holds the
 * stadium; everything else in the scene (the players, the ball) is left out. `key` names what the
 * shadows depend on (see `drawn`). Resolves to how much sun reaches a point (`sunAt`), or null
 * when `stale()` says the stadium was taken down meanwhile (nothing changed then).
 */
export async function shadeGround(renderer: THREE.WebGLRenderer, root: THREE.Object3D, sun: THREE.DirectionalLight, target: GroundShadeTarget, key: string, stale: () => boolean): Promise<SunAt | null> {
  const names = [key, `${key}|lawn`]
  if (!names.every((name) => drawn.has(name))) {
    const made = await drawShades(renderer, root, sun, [{ halfX: target.runoff.length / 2, halfZ: target.runoff.width / 2 }, LAWN], stale)
    names.forEach((name, i) => {
      const d = made[i]
      if (d) drawn.set(name, d)
    })
  }
  const [shade, lawn] = names.map((name) => drawn.get(name) ?? null)
  if (!shade || stale()) return null
  paint(shade.canvas, target)
  if (lawn) root.add(lawnShade(lawn))
  return sunAt(lawn ? [shade, lawn] : [shade], sun)
}

/**
 * The lawn's shadows: its own material is a photo tiled over the whole ground, so they lie on it
 * as a sheet of their own that multiplies what is under it (white where the sun falls), as the
 * pitch's texture is multiplied (the same darkness in full shadow).
 */
function lawnShade(lawn: Drawn): THREE.Mesh {
  const map = new THREE.CanvasTexture(lawn.canvas)
  map.colorSpace = THREE.SRGBColorSpace
  map.flipY = false
  map.anisotropy = 8
  const sheet = new THREE.Mesh(
    new THREE.PlaneGeometry(lawn.area.halfX * 2, lawn.area.halfZ * 2),
    new THREE.MeshBasicMaterial({
      map,
      blending: THREE.MultiplyBlending,
      premultipliedAlpha: true,
      transparent: true,
      depthWrite: false,
      // (Multiplied: the fog and the tone mapping are in what lies under it already.)
      fog: false,
      toneMapped: false,
    }),
  )
  sheet.name = 'lawn shade'
  sheet.rotation.x = -Math.PI / 2
  sheet.position.y = LAWN_SHADE_Y
  // Before the other see-through things (the glass, the fences): it lies under them.
  sheet.renderOrder = -1
  return sheet
}

/**
 * How much of the sun reaches a point at height y above (x, z): the stadium casts no real-time
 * shadows (see the top), so the players would stand in the sun in the middle of a stand's long
 * shadow. A point is lit where the ground point its sunbeam would reach lies lit (as if nothing
 * stood between the two, true for a player away from the stands). Outside the picture: in the sun.
 */
function sunAt(pictures: Drawn[], sun: THREE.DirectionalLight): SunAt {
  const toSun = sun.position.clone().sub(sun.target.position).normalize()
  const kx = toSun.x / toSun.y
  const kz = toSun.z / toSun.y
  return (x, y, z) => {
    const gx = x - kx * y
    const gz = z - kz * y
    // The sharpest picture that covers the point.
    for (const { canvas, lit, area } of pictures) {
      const px = Math.floor(((gx + area.halfX) / (2 * area.halfX)) * canvas.width)
      // (+z at the top, as on the pitch's canvas.)
      const py = Math.floor(((area.halfZ - gz) / (2 * area.halfZ)) * canvas.height)
      if (px >= 0 && py >= 0 && px < canvas.width && py < canvas.height) return lit[py * canvas.width + px]
    }
    return 1
  }
}

/**
 * The shadow pictures of some areas, the last one the largest (its programs serve them all), with
 * the shade on the texture's scale, +z at the top.
 */
async function drawShades(renderer: THREE.WebGLRenderer, root: THREE.Object3D, sun: THREE.DirectionalLight, areas: Area[], stale: () => boolean): Promise<Array<Drawn | null>> {
  const toSun = sun.position.clone().sub(sun.target.position).normalize()
  if (toSun.y < 0.1) return []
  const targets = areas.map(({ halfX, halfZ }) => {
    const height = Math.round((WIDTH * halfZ) / halfX)
    return GFX.webgpu ? new THREE.RenderTarget(WIDTH, height, { depthBuffer: false }) : new THREE.WebGLRenderTarget(WIDTH, height, { depthBuffer: false })
  })
  const last = areas.length - 1
  const camera = new SunProjection(areas[last], toSun)

  // Only the stadium's still parts, each as a stand-in of its own in a scene of its own (the same
  // geometry where it stands, in its black material): the stadium itself is left as it is, so its
  // own programs stay as they are, and the stand-ins' programs can be prepared in the background.
  const cache = new Map<THREE.Material, THREE.Material | null>()
  const made = new Map<string, THREE.Material>()
  const stage = new THREE.Scene()
  const visit = (o: THREE.Object3D): void => {
    // Trees and cars out of the picture just now (scenerycost.ts) throw their shadow all the same.
    if (!o.visible && !o.userData.allInstances) return
    take(o)
    for (const c of o.children) visit(c)
  }
  const take = (o: THREE.Object3D): void => {
    const mesh = o as THREE.Mesh
    // Skip: sprites, lines and points; what moves (people with bones); what already throws a real
    // shadow (the goals); and the sky (a dome round everything).
    if (!mesh.isMesh || (o as THREE.SkinnedMesh).isSkinnedMesh || o.castShadow) return
    const geometry = mesh.geometry
    if (geometry && !geometry.boundingSphere) geometry.computeBoundingSphere()
    if ((geometry?.boundingSphere?.radius ?? 0) > 150) return
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    const black = mats.map((m) => shadowMaterial(m, cache, made))
    if (black.every((b) => b === null)) return
    const stand = black.map((b) => b ?? INVISIBLE)
    const material = Array.isArray(mesh.material) ? stand : stand[0]
    const many = mesh as THREE.InstancedMesh
    let copy: THREE.Mesh
    if (many.isInstancedMesh) {
      const all = many.userData.allInstances as Float32Array | undefined
      const count = all ? all.length / 16 : many.count
      const m = new THREE.InstancedMesh(geometry, material, count)
      if (all) {
        // (A round size: see shareInstancePrograms.)
        const array = new Float32Array(instanceRoom(count) * 16)
        array.set(all)
        m.instanceMatrix = new THREE.InstancedBufferAttribute(array, 16)
      } else m.instanceMatrix = many.instanceMatrix
      if (many.boundingSphere) m.boundingSphere = many.boundingSphere
      copy = m
    } else copy = new THREE.Mesh(geometry, material)
    copy.matrixAutoUpdate = false
    copy.matrix.copy(mesh.matrixWorld)
    copy.frustumCulled = mesh.frustumCulled
    stage.add(copy)
  }
  visit(root)

  const before = renderer.getRenderTarget()
  const clear = new THREE.Color()
  renderer.getClearColor(clear)
  const alpha = renderer.getClearAlpha()
  const autoClear = renderer.autoClear
  let ok = true
  try {
    // The stand-ins' programs first, in the background (made at once, they stopped the picture
    // for a second or more). The target is taken when the preparation starts.
    const prepare = (renderer as unknown as { compileAsync?: (s: THREE.Object3D, c: THREE.Camera) => Promise<unknown> }).compileAsync
    if (prepare) {
      renderer.setRenderTarget(targets[last] as THREE.WebGLRenderTarget)
      const job = prepare.call(renderer, stage, camera)
      renderer.setRenderTarget(before)
      await job
    }
    if (stale()) ok = false
    else {
      renderer.setClearColor(0xffffff, 1)
      renderer.autoClear = true
      targets.forEach((rt, i) => {
        camera.show(areas[i])
        renderer.setRenderTarget(rt as THREE.WebGLRenderTarget)
        renderer.render(stage, camera)
      })
    }
  } catch (err) {
    console.warn('The stadium shadows on the pitch could not be drawn.', err)
    ok = false
  } finally {
    renderer.setRenderTarget(before)
    renderer.setClearColor(clear, alpha)
    renderer.autoClear = autoClear
    // What three keeps for each stand-in goes with it (not the shared geometry or instances).
    for (const c of stage.children) c.dispatchEvent({ type: 'dispose' } as never)
    for (const m of made.values()) m.dispose()
  }
  if (!ok) {
    for (const rt of targets) rt.dispose()
    return []
  }
  return Promise.all(targets.map((rt, i) => readShade(renderer, rt, areas[i], stale)))
}

/** A shadow picture read back from the card, softened, on the texture's scale. */
async function readShade(renderer: THREE.WebGLRenderer, rt: THREE.RenderTarget, area: Area, stale: () => boolean): Promise<Drawn | null> {
  const { height } = rt
  let pixels: ArrayLike<number>
  try {
    // (The two renderers differ here: WebGL fills a buffer it is given, WebGPU returns one.)
    const read = renderer.readRenderTargetPixelsAsync as unknown as (rt: THREE.RenderTarget, x: number, y: number, w: number, h: number, buffer?: Uint8Array) => Promise<ArrayLike<number>>
    pixels = GFX.webgpu ? await read.call(renderer, rt, 0, 0, WIDTH, height) : await read.call(renderer, rt, 0, 0, WIDTH, height, new Uint8Array(WIDTH * height * 4))
  } catch (err) {
    console.warn('The stadium shadows on the pitch could not be read back.', err)
    return null
  } finally {
    rt.dispose()
  }
  if (stale()) return null

  // The shade on the texture's scale, the ground's far side (+z) at the top as on the pitch's
  // canvas. WebGL reads the bottom row first, WebGPU the top one.
  const shade = document.createElement('canvas')
  shade.width = WIDTH
  shade.height = height
  const ctx = shade.getContext('2d')
  if (!ctx) return null
  const image = ctx.createImageData(WIDTH, height)
  const out = image.data
  const lit = new Float32Array(WIDTH * height)
  for (let y = 0; y < height; y++) {
    const row = GFX.webgpu ? y : height - 1 - y
    for (let x = 0; x < WIDTH; x++) lit[y * WIDTH + x] = pixels[(row * WIDTH + x) * 4] / 255
  }
  soften(lit, WIDTH, height, SOFT)
  for (let i = 0; i < lit.length; i++) {
    const v = Math.round(255 * (SHADE + (1 - SHADE) * lit[i]))
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v
    out[i * 4 + 3] = 255
  }
  ctx.putImageData(image, 0, 0)
  return { canvas: shade, lit, area }
}

/** The shadow picture into the pitch's texture, and as the run-off's. */
function paint(shade: HTMLCanvasElement, target: GroundShadeTarget): void {
  const halfX = target.runoff.length / 2
  const halfZ = target.runoff.width / 2
  const height = shade.height
  const pitchCanvas = target.pitch.texture.image as HTMLCanvasElement
  const pctx = pitchCanvas.getContext('2d')
  if (pctx) {
    const sx = ((halfX - target.pitch.length / 2) / (2 * halfX)) * WIDTH
    const sy = ((halfZ - target.pitch.width / 2) / (2 * halfZ)) * height
    const sw = (target.pitch.length / (2 * halfX)) * WIDTH
    const sh = (target.pitch.width / (2 * halfZ)) * height
    pctx.save()
    pctx.globalCompositeOperation = 'multiply'
    pctx.imageSmoothingEnabled = true
    pctx.imageSmoothingQuality = 'high'
    pctx.drawImage(shade, sx, sy, sw, sh, 0, 0, pitchCanvas.width, pitchCanvas.height)
    pctx.restore()
    target.pitch.texture.needsUpdate = true
  }

  // The run-off: the picture is its texture, under its own colour.
  const map = new THREE.CanvasTexture(shade)
  map.colorSpace = THREE.SRGBColorSpace
  map.flipY = false
  map.anisotropy = 8
  const material = target.runoff.mesh.material as THREE.MeshStandardMaterial
  material.map = map
  material.needsUpdate = true
}

/** A box blur of `r` pixels each way, along the rows and then the columns (edges held). */
function soften(a: Float32Array, w: number, h: number, r: number): void {
  const line = new Float32Array(Math.max(w, h))
  const pass = (count: number, length: number, at: (i: number, k: number) => number) => {
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < length; k++) line[k] = a[at(i, k)]
      let sum = 0
      for (let k = -r; k <= r; k++) sum += line[Math.min(length - 1, Math.max(0, k))]
      for (let k = 0; k < length; k++) {
        a[at(i, k)] = sum / (2 * r + 1)
        sum += line[Math.min(length - 1, k + r + 1)] - line[Math.max(0, k - r)]
      }
    }
  }
  pass(h, w, (y, x) => y * w + x)
  pass(w, h, (x, y) => y * w + x)
}

/** For a part of a mesh that throws no shadow (its other parts do). */
const INVISIBLE = new THREE.MeshBasicMaterial({ visible: false })
