import * as THREE from 'three'
import { applyBake, exportBakeGroups } from './baked'
import { shadeGround, type SunAt } from './groundshade'
import { followSurface, surface } from './surfaces'
import { GFX } from './gfx'
import { TV_LOOK } from './look'
import { isTouchDevice } from '../input/touch'
import type { Match } from '../sim/match'
import { MODE, PITCH } from '../sim/pitch'
import type { OpponentTeam } from '../sim/teams'
import { WEATHER } from '../sim/weather'
import { Rain } from './rain'
import { realProps } from './props'
import { goalNet } from './scenery'
import { LAMBERT_LEVEL } from './quality'
import { COURT_SPOTS, endGroup, mergeStatic, NORTH, OPP, std, VENUES, type CourtSpot, type Fan, type Updatable, type Venue } from './world-common'
import { pitchTexture, turfNormalMap, turfSheenMap } from './turf'
import { skyDome, skyEnvironment, skyLook } from './sky'
import { addBoards, addCrowd } from './stands'
import { addBoxBenches, addSideline } from './sideline'
import { buildGantoise, waterX } from './club'
import { addSideBoards, buildHall } from './hall'
import { FLUO, fluoMat, glowing } from './glow'
import { useEnvironment } from './envlight'
import { Floodlit, floodPools } from './floodlit'
import { SHADOW_LAYER } from './shadowproxy'
import { wetPlayers } from './wetness'
import { StaticMeshes } from './staticmesh'
import { drawOrder, InstanceCuller, MatteScenery, shadowReceivers, shareInstancePrograms } from './scenerycost'

/** How much of the venue's hemisphere light stays while the environment lights the scene. */
const HEMI_WITH_ENV = 0.1

/*
 * The world round the match: the pitch, the goals, the light and the weather, and the venue,
 * either the Gantoise ground (club.ts) or the indoor hall (hall.ts), with boards and crowd
 * (stands.ts). `buildWorld` puts it all in the scene.
 */

export interface World {
  /** Everything the world put in the scene. */
  readonly root: THREE.Object3D
  /** The tennis and padel courts round the ground (none in the hall). */
  readonly courts: { tennis: CourtSpot[]; padel: CourtSpot[] }
  update(dt: number, match: Match, camera: THREE.Camera): void
  dispose(): void
  /**
   * Lighter drawing for slow computers and tablets (see the automatic quality in main.ts):
   * from level 3 the crowd is hidden, from level 4 the surfaces use a simpler (cheaper) lighting.
   * At the extra "ultra" level (-1, strong graphics cards) shadows get 1.5 times the resolution.
   */
  setDetail(level: number): void
  /**
   * Outdoors under a clear sky: throw the stadium's shadows onto the turf, once (groundshade.ts).
   * Resolves whether it did.
   */
  shadeGround(renderer: THREE.WebGLRenderer): Promise<boolean>
  /**
   * How much of the sun reaches a point (x, height y, z), 0 to 1, from the stadium's shadows
   * thrown on the pitch (groundshade.ts); 1 until they are drawn and when there are none.
   */
  sunAt(x: number, y: number, z: number): number
}

/**
 * The ground's colours and light for the weather (see sim/weather.ts). Rain: a grey sky and a soft,
 * flat light. Evening: a dark sky; the floodlights high above the pitch light the players.
 */
function weatherVenue(v: Venue): Venue {
  if (WEATHER.dusk) {
    // Late afternoon: a low sun behind the main camera's left shoulder (about 18 degrees high),
    // warm orange; long shadows; a blue sky overhead running to peach at the horizon. The sky
    // colours show darker than written (about #2f5a9e and #f2a870), see the night sky below.
    return {
      ...v,
      skyTop: 0x77a0cf,
      skyHorizon: 0xf9d4b1,
      fog: 0xd9b9a0,
      sun: 0xffc083,
      sunIntensity: 4.4,
      sunPos: [-62, 26, -52],
      hemi: 0xc9c0dc,
      hemiIntensity: 0.7,
      env: 0.17,
      fill: 0.18,
      surround: 0x5a7c40,
    }
  }
  if (WEATHER.cloudy) {
    // Dry overcast: as the rain's grey sky (below) but drier and clearer: the turf keeps its dry
    // blue, a little duller without the sun; soft shadows from a sun behind the clouds, the far
    // side of the ground only slightly hazy.
    return {
      ...v,
      turfA: '#225da6',
      turfB: '#215ba2',
      runoff: 0x215ba2,
      skyTop: 0xc6cbd1,
      skyHorizon: 0xdfe2e5,
      fog: 0xbcc2c8,
      sun: 0xeef2f6,
      sunIntensity: 0.9,
      sunPos: [-18, 72, -28],
      hemi: 0xd6dce4,
      hemiIntensity: 0.95,
      env: 0.95,
      fill: 0,
      surround: 0x557a48,
    }
  }
  if (!WEATHER.night && !WEATHER.rain) return v
  // Wet turf is darker and more saturated, as a wet cloth (photos of rain matches).
  const wet = WEATHER.rain ? { turfA: '#0f50ad', turfB: '#0e4da7', runoff: 0x0e4ca3 } : {}
  if (WEATHER.night) {
    return {
      ...v,
      // Under white LED floodlights the turf is a deeper, duller blue than in the sun (frames of
      // evening matches: the camera opens up for a few hundred lux, the colour doesn't come back);
      // the pools in front of the masts brighten it again (floodPools). Wet it is darker still.
      turfA: '#2c5187',
      turfB: '#2b4f83',
      runoff: 0x2b4f83,
      // Wet under the floodlights: darker than dry, and the water brings back a little colour.
      ...(WEATHER.rain ? { turfA: '#1a4584', turfB: '#19437f', runoff: 0x19437f } : {}),
      // Not black: a deep blue sky, paler towards the horizon where the town's light glows. (The
      // sky shader shows these darker than written, as if they were linear: they show as about
      // #0c1630 and #26304a; low rain clouds catch more of the light.)
      skyTop: WEATHER.rain ? 0x5d6678 : 0x3d5378,
      skyHorizon: WEATHER.rain ? 0x7c8393 : 0x6c7893,
      // Beyond the floodlit pitch the night takes over (the fog darkens the trees and buildings),
      // in the colour the sky shows at the horizon.
      fog: WEATHER.rain ? 0x30374a : 0x232d48,
      sun: 0xf2f5ff,
      sunIntensity: WEATHER.rain ? 2.0 : 2.2,
      // The floodlights stand along both sides; together they light from high above.
      sunPos: [6, 78, -20],
      hemi: 0x9db0dc,
      hemiIntensity: 0.34,
      env: 0.6,
      fill: 1.0,
      surround: 0x22301f,
    }
  }
  // Overcast rain: the light comes from the whole grey sky, a weak sun overhead gives faint shadows.
  return {
    ...v,
    ...wet,
    // A bright, even grey (shown as about #8a929c overhead and #b4bac0 at the horizon, see above),
    // fading into the mist where the far side of the ground disappears.
    skyTop: 0xc2c7cd,
    skyHorizon: 0xdbdee1,
    fog: 0xaeb4bb,
    sun: 0xe6ecf2,
    sunIntensity: 0.6,
    sunPos: [-6, 80, -14],
    hemi: 0xd0d8e2,
    hemiIntensity: 0.95,
    env: 0.95,
    fill: 0,
    surround: 0x4c6e40,
  }
}

/**
 * Glow-in-the-dark (glow.ts): the hall with its lights out. Only the blacklights shine, a dim
 * violet light from above; the floor is near black and its lines are fluo tape.
 */
function glowVenue(v: Venue): Venue {
  return {
    ...v,
    turfA: '#1b1640',
    turfB: '#1b1640',
    runoff: 0x0e0b22,
    surround: 0x08071a,
    skyTop: 0x05040f,
    skyHorizon: 0x0b0922,
    fog: 0x0b0922,
    sun: 0x7d55ff,
    sunIntensity: 0.75,
    hemi: 0x6a45ff,
    hemiIntensity: 0.45,
    // Only the ring of blacklight tubes (envlight.ts).
    env: 1,
    fill: 0.25,
    lines: '#f2ff4a',
  }
}

export function buildWorld(scene: THREE.Scene, opponent: OpponentTeam): World {
  const glow = glowing()
  const v = MODE.indoor ? (glow ? glowVenue(VENUES.hall) : VENUES.hall) : weatherVenue(VENUES.gantoise)
  // The light from the sky and its reflections (envlight.ts): a real sky by day, an overcast in
  // the rain, the floodlights in the evening, the lamps of the hall (almost none in the dark one).
  useEnvironment(scene, glow ? 'glow' : MODE.indoor ? 'hall' : WEATHER.night ? 'night' : WEATHER.rain || WEATHER.cloudy ? 'rain' : 'day')
  scene.environmentIntensity = v.env
  OPP.shirt = opponent.shirt
  OPP.text = opponent.name.toUpperCase()
  OPP.fg = opponent.number
  OPP.shorts = opponent.shorts
  OPP.socks = opponent.socks
  const root = new THREE.Group()
  scene.add(root)
  COURT_SPOTS.tennis = []
  COURT_SPOTS.padel = []
  scene.background = new THREE.Color(v.skyHorizon)
  // Rain hangs in the air: the far side of the ground fades into a grey mist. At night the dark
  // closes in beyond the floodlit pitch.
  const [fogNear, fogFar] = MODE.indoor ? [150, 360] : WEATHER.night ? (WEATHER.rain ? [35, 200] : [45, 240]) : WEATHER.rain ? [55, 250] : WEATHER.cloudy ? [90, 330] : [150, 360]
  scene.fog = new THREE.Fog(v.fog, fogNear, fogFar)
  // Clouds outdoors (sky.ts), at night a dim deck lit from below by the town; none in the hall.
  const clouds = !MODE.indoor ? skyLook(WEATHER.rain, WEATHER.night, WEATHER.dusk, WEATHER.cloudy) : null
  root.add(skyDome(v, clouds))

  // The sky's light now comes from the environment (whose ground is the blue turf, so the players'
  // undersides still turn a little blue). The hemisphere light stays for the cheap stadium
  // materials from LAMBERT_LEVEL, which don't take the environment (see setDetail).
  const hemi = new THREE.HemisphereLight(v.hemi, 0x1d3f7c, v.hemiIntensity * HEMI_WITH_ENV)
  root.add(hemi)
  const sun = new THREE.DirectionalLight(v.sun, v.sunIntensity)
  sun.position.set(...v.sunPos)
  sun.castShadow = true
  sun.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP)
  sun.shadow.camera.left = -62
  sun.shadow.camera.right = 62
  sun.shadow.camera.top = 48
  sun.shadow.camera.bottom = -48
  sun.shadow.camera.near = 20
  sun.shadow.camera.far = 200
  sun.shadow.bias = -0.0004
  sun.shadow.normalBias = 0.03
  sun.shadow.radius = TV_LOOK && !MODE.indoor ? 1.2 : 3
  // The players' shadow stand-ins (shadowproxy.ts) are on a layer only this camera draws.
  sun.shadow.camera.layers.enable(SHADOW_LAYER)
  // Under a grey sky the shadows are faint; under the floodlights each mast's shadow is one of several.
  if (!MODE.indoor) sun.shadow.intensity = (WEATHER.rain || WEATHER.cloudy) && !WEATHER.night ? 0.4 : WEATHER.night ? 0.7 : 1
  root.add(sun)
  root.add(sun.target)
  const fitShadow = shadowFitter(sun, v.sunPos)
  const fill = new THREE.DirectionalLight(glow ? 0x8a5cff : !MODE.indoor && WEATHER.night ? 0xf2f5ff : 0xbcd4ff, v.fill)
  // In the evening it is the floodlights on the far side (the sun stands for the near ones).
  if (!MODE.indoor && WEATHER.night) fill.position.set(-8, 45, 75)
  // A low sun: the blue sky opposite it lights the shaded sides.
  else if (!MODE.indoor && WEATHER.dusk) fill.position.set(55, 35, 50)
  else fill.position.set(40, 30, -30)
  // A light of strength 0 is still worked out for every pixel.
  fill.visible = v.fill > 0
  root.add(fill)

  // Outdoors the land ends at the quay of the Watersportbaan, east of the pitch; the water starts there.
  const landEast = MODE.indoor ? 350 : waterX()
  // Outdoors a real lawn (a CC0 photo texture, surfaces.ts) in the colour the venue asks for.
  const groundMat = MODE.indoor ? std(v.surround, 1) : surface('lawn', { color: v.surround, tile: 5, roughness: 1, normalScale: 0.6 })
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(350 + landEast, 700), groundMat)
  ground.rotation.x = -Math.PI / 2
  ground.position.set((landEast - 350) / 2, -0.05, 0)
  ground.receiveShadow = true
  root.add(ground)

  const runoffSize = [PITCH.length + (MODE.indoor ? 16 : 10), PITCH.width + (MODE.indoor ? 14 : 9)] as const
  const runoff = new THREE.Mesh(new THREE.PlaneGeometry(...runoffSize), std(v.runoff, 0.9))
  runoff.rotation.x = -Math.PI / 2
  runoff.position.y = -0.02
  runoff.receiveShadow = true
  root.add(runoff)

  const sheen = MODE.indoor || isTouchDevice() ? null : turfSheenMap()
  const pitchMap = pitchTexture(v)
  // Under the floodlights the turf is brightest in front of the masts.
  const floodlit = !MODE.indoor && WEATHER.night
  // At dusk the floodlights are on too, as clubs switch them on before the sun is gone; the low
  // sun still lights most of the pitch, so their pools show only faintly.
  const dusk = !MODE.indoor && WEATHER.dusk
  if (floodlit || dusk) floodPools(pitchMap, floodlit ? 1 : 0.35)
  const pitch = new THREE.Mesh(
    new THREE.PlaneGeometry(PITCH.length, PITCH.width),
    new THREE.MeshStandardMaterial({
      map: pitchMap,
      // Water-based hockey turf has a soft sheen where the sun catches it; in the rain it shines.
      // Outdoors on computers the sheen comes in patches (turfSheenMap: 0.7 to 1, 0.85 on average).
      // The hall's floor is a smooth sheet with a satin shine: the lamps show in it.
      roughness: (MODE.indoor ? 0.42 : WEATHER.rain ? 0.34 : 0.66) / (sheen ? 0.85 : 1),
      roughnessMap: sheen,
      normalMap: turfNormalMap(),
      normalScale: new THREE.Vector2(0.32, 0.32),
    }),
  )
  // At night the turf mirrors the dark sky; the lamps' own glints are drawn by Floodlit.
  if (floodlit) (pitch.material as THREE.MeshStandardMaterial).envMapIntensity = WEATHER.rain ? 0.6 : 0.4
  if (glow) {
    // The fluo tape of the lines lights up (and the dark floor a very little).
    const m = pitch.material as THREE.MeshStandardMaterial
    m.emissiveMap = m.map
    m.emissive = new THREE.Color(0xffffff)
    m.emissiveIntensity = 0.85
  }
  pitch.rotation.x = -Math.PI / 2
  pitch.receiveShadow = true
  root.add(pitch)

  // The realistic net (scenery.ts) with the realistic scenery; the fluo goals keep their glowing lines.
  addGoals(root, glow, !glow && realProps() !== null)
  addCornerFlags(root)
  const fans: Fan[] = []
  const parts: Updatable[] = []
  if (MODE.indoor) {
    addSideBoards(root)
    buildHall(root, fans)
  } else {
    parts.push(addBoards(root, v))
    // The water mirrors the sky, and low above the horizon the trees round it (sky.ts).
    parts.push(...buildGantoise(root, fans, realProps() ? skyEnvironment(v, clouds, 0.1) : null))
  }
  // Only the goals cast real shadows; stands, buildings, trees and fences don't need the
  // shadow pass (it was a large share of the drawing work).
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !o.userData.keepShadow) o.castShadow = false
  })
  parts.push(addCrowd(root, fans.filter((f) => !f.end)))
  // The substitutes, staff, officials and ball kids (sideline.ts), with the realistic scenery.
  // At the lighter levels (and until that has loaded) box figures on the benches, like the crowd's.
  parts.push(addSideline(root) ?? addBoxBenches(root))
  if (!MODE.indoor && WEATHER.rain) {
    // Left alone by the merging below (lines, and ripples marked dynamic): moved on the graphics card.
    const rain = new Rain(WEATHER.night)
    root.add(rain.object)
    parts.push(rain)
  }
  if (floodlit || dusk || (!MODE.indoor && WEATHER.rain)) {
    // Glare round the lamp heads, their glints in the turf, the players' several shadows. On a
    // dark, rainy day and at dusk the floodlights are on too (glare and glints, no shadows of their own).
    const lights = new Floodlit(WEATHER.rain, WEATHER.night, 32, dusk)
    root.add(lights.object)
    parts.push({ update: (_dt, match, camera) => lights.update(match, camera), setDetail: (level) => lights.setDetail(level) })
  }
  for (const side of [1, -1]) {
    const endFans = fans.filter((f) => f.end === side)
    if (endFans.length) parts.push(addCrowd(endGroup(root, side), endFans))
  }
  // At night the trees round the ground get only the floodlights' spill: dark against the sky.
  if (floodlit) {
    root.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined
      if (mat && (mat.name === 'treeLeaves' || mat.name === 'treeBark') && !mat.userData.night) {
        mat.color.multiplyScalar(0.5)
        mat.userData.night = true
      }
    })
  }
  mergeStatic(root)
  const ends = root.children.filter((c) => c.userData.occluder) as THREE.Group[]
  for (const g of ends) mergeStatic(g)
  root.traverse((o) => {
    if (o.userData.separate) mergeStatic(o as THREE.Group)
  })
  // Baked shading for the club buildings, when it has arrived and still fits (baked.ts).
  // A closed-in corner loses the sky light and part of the sun's (baked.ts): less at night.
  const shadeStrength = 0.9 * v.hemiIntensity + 0.25 * v.sunIntensity
  const baked: Record<string, boolean> = {}
  let disposed = false
  // The same picture with less work (scenerycost.ts); again for the baked buildings as they arrive.
  const matte = new MatteScenery(scene, [runoff.material as THREE.Material])
  const lighten = (o: THREE.Object3D) => {
    o.updateMatrixWorld(true)
    drawOrder(o)
    shadowReceivers(o)
    matte.apply(o)
  }
  root.traverse((o) => {
    const id = o.userData.bake
    if (typeof id !== 'string') return
    o.userData.bakePending = true
    void applyBake(o as THREE.Group, id, shadeStrength).then((ok) => {
      baked[id] = ok
      o.userData.bakePending = false
      if (!disposed) lighten(o)
    })
  })
  lighten(root)
  shareInstancePrograms(root)
  const culler = new InstanceCuller(root)
  if (import.meta.env.DEV) Object.assign(window, { bakeExport: () => exportBakeGroups(root), baked, worldRoot: root, lights: { sun, hemi, fill } })

  let simple = false
  let shaded = false
  // Still scenery skips WebGPU three.js's per-object change check (its own, cheaper one instead).
  const statics = GFX.webgpu ? new StaticMeshes(root, scene) : null
  if (import.meta.env.DEV) Object.assign(window, { statics })
  // Players are wet in the rain (wetness.ts); checked now and then, as players come and go.
  const wet = !MODE.indoor && WEATHER.rain
  let wetCheck = 0
  let sunAt: SunAt | null = null
  const world: World = {
    root,
    courts: { tennis: [...COURT_SPOTS.tennis], padel: [...COURT_SPOTS.padel] },
    setDetail(level) {
      for (const p of parts) p.setDetail?.(level)
      // The cheap materials take no light from the environment: the hemisphere light takes over
      // (the players keep theirs, so the environment only gets weaker).
      const cheap = level >= LAMBERT_LEVEL
      hemi.intensity = v.hemiIntensity * (cheap ? 0.85 : HEMI_WITH_ENV)
      scene.environmentIntensity = v.env * (cheap ? 0.4 : 1)
      // Sharper shadows at ultra (WebGL): the shadow map is made again at the new size. 3072 (2.25
      // times the texels) rather than 4096 (4 times): most of the gain for about half the extra
      // work. WebGPU keeps one size: resizing its shadow map (three r187) leaves the lighting
      // reading the old, destroyed depth texture (no shadows, a GPU error every frame).
      const shadowSize = level < 0 && !GFX.webgpu ? 3072 : SHADOW_MAP
      if (sun.shadow.mapSize.x !== shadowSize) {
        sun.shadow.mapSize.set(shadowSize, shadowSize)
        sun.shadow.map?.dispose()
        sun.shadow.map = null
      }
      root.traverse((o) => {
        if (o.userData.crowd) o.visible = level < LAMBERT_LEVEL
      })
      if (level < LAMBERT_LEVEL || simple) return
      // Physically based materials cost a lot per pixel on old graphics chips; Lambert is cheap.
      simple = true
      root.traverse((o) => {
        const m = o as THREE.Mesh
        if (!m.isMesh || o.userData.crowd) return
        const swap = (mat: THREE.Material): THREE.Material => {
          const std = mat as THREE.MeshStandardMaterial
          if (!std.isMeshStandardMaterial && !std.userData.matte) return mat
          const lam = new THREE.MeshLambertMaterial({
            color: std.color,
            map: std.map,
            transparent: std.transparent,
            opacity: std.opacity,
            side: std.side,
            vertexColors: std.vertexColors,
            emissive: std.emissive,
            emissiveMap: std.emissiveMap,
            aoMap: std.aoMap,
            aoMapIntensity: std.aoMapIntensity,
            // The baked shading (a light map of negative strength, baked.ts) on WebGL only: the
            // WebGPU version of this material takes away several times more and turns it black.
            lightMap: GFX.webgpu ? null : std.lightMap,
            lightMapIntensity: std.lightMapIntensity,
            alphaTest: std.alphaTest,
            depthWrite: std.depthWrite,
          })
          lam.name = std.name
          // A photo texture still on its way reaches the cheap version too.
          followSurface(std, lam)
          std.dispose()
          return lam
        }
        m.material = Array.isArray(m.material) ? m.material.map(swap) : swap(m.material)
      })
    },
    update(dt, match, camera) {
      for (const p of parts) p.update(dt, match, camera)
      wetCheck -= dt
      if (wetCheck <= 0) {
        wetCheck = 1.5
        wetPlayers(scene, wet)
      }
      fitShadow(camera)
      // Hide whatever stands between a camera behind the goal and the pitch.
      for (const g of ends) g.visible = camera.position.x * g.userData.occluder < PITCH.halfL + 3
      matte.follow()
      culler.update(camera)
      // Last: whatever the parts above changed this frame is drawn with the normal checks.
      statics?.update()
    },
    shadeGround(renderer) {
      // Only a clear sky's sun throws clear shadows (the floodlights at night many faint ones).
      if (MODE.indoor || glow || WEATHER.night || WEATHER.rain || WEATHER.cloudy || shaded) return Promise.resolve(false)
      shaded = true
      return shadeGround(renderer, root, sun, { pitch: { texture: pitchMap, length: PITCH.length, width: PITCH.width }, runoff: { mesh: runoff, length: runoffSize[0], width: runoffSize[1] } }, `${WEATHER.id}|${realProps() !== null}`, () => disposed).then((at) => {
        if (at) sunAt = at
        return at !== null
      })
    },
    sunAt(x, y, z) {
      // The shadows' own strength (fainter under a grey sky) as on the real-time ones.
      return sunAt ? 1 - sun.shadow.intensity * (1 - sunAt(x, y, z)) : 1
    },
    dispose() {
      disposed = true
      statics?.dispose()
      scene.remove(root)
      // Everything on the graphics card goes: the sun's shadow map (a light keeps its own, about
      // 17 MB each), instance buffers, and every texture of every material (light maps, normal
      // maps, ...), not just the colour map. Each rebuild used to leave about 50 MB behind, which
      // filled a 4 GB card after a few quality switches. A texture that the next stadium shares is
      // simply uploaded again; only rendered textures (the sky light, kept in envlight.ts) stay.
      const keep = scene.environment
      root.traverse((o) => {
        const light = o as THREE.DirectionalLight
        if (light.isLight) light.dispose()
        const m = o as THREE.Mesh
        if (m.geometry) m.geometry.dispose()
        if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose()
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []
        for (const mat of mats) {
          for (const key in mat) {
            const tex = (mat as unknown as Record<string, unknown>)[key] as THREE.Texture | null
            if (tex && tex.isTexture && tex !== keep && !(tex as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture) tex.dispose()
          }
          mat.dispose()
        }
      })
    },
  }
  if (import.meta.env.DEV) Object.assign(window, { world })
  return world
}

/** The sun's shadow map size (texels a side); ?schaduwkaart=1024 to compare (measuring). */
const SHADOW_MAP = Number(new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('schaduwkaart')) || 2048

/**
 * The sun's shadow map covers only the part of the field the camera shows, instead of the whole
 * field: the same map then gives much sharper player shadows (2 to 4 times in close views).
 * The covered box moves in whole shadow-map texels, so the shadow edges don't crawl.
 */
function shadowFitter(sun: THREE.DirectionalLight, sunPos: [number, number, number]): (camera: THREE.Camera) => void {
  const toSun = new THREE.Vector3(...sunPos).normalize()
  const DIST = 100
  // The light's own axes (fixed, since the sun doesn't move).
  const axes = new THREE.Object3D()
  axes.position.copy(toSun)
  axes.lookAt(0, 0, 0)
  axes.updateMatrixWorld(true)
  const right = new THREE.Vector3().setFromMatrixColumn(axes.matrixWorld, 0)
  const up = new THREE.Vector3().setFromMatrixColumn(axes.matrixWorld, 1)
  const corners: [number, number][] = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [0, 1]]
  const foot = corners.map(() => new THREE.Vector3())
  const center = new THREE.Vector3()
  const pt = new THREE.Vector3()
  const dir = new THREE.Vector3()
  const cam = sun.shadow.camera
  return (camera) => {
    const size = sun.shadow.mapSize.x
    const limX = PITCH.halfL + 6
    const limZ = PITCH.halfW + 6
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    // Where the edges of the view meet the ground (looking above the horizon: up to 90 m away).
    corners.forEach(([x, y], i) => {
      pt.set(x, y, 0.5).unproject(camera)
      dir.subVectors(pt, camera.position).normalize()
      const t = dir.y < -0.01 ? Math.min(90, -camera.position.y / dir.y) : 90
      const f = foot[i].copy(camera.position).addScaledVector(dir, t)
      f.x = Math.max(-limX, Math.min(limX, f.x))
      f.z = Math.max(-limZ, Math.min(limZ, f.z))
      f.y = 0
      minX = Math.min(minX, f.x)
      maxX = Math.max(maxX, f.x)
      minZ = Math.min(minZ, f.z)
      maxZ = Math.max(maxZ, f.z)
    })
    center.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2)
    // Size in the light's view, with room for players just outside the view casting into it.
    let hx = 0
    let hy = 0
    for (const f of foot) {
      pt.subVectors(f, center)
      hx = Math.max(hx, Math.abs(pt.dot(right)))
      hy = Math.max(hy, Math.abs(pt.dot(up)))
    }
    // Whole 4 m steps: the texel size only changes now and then.
    hx = Math.max(16, Math.ceil((hx + 4) / 4) * 4)
    hy = Math.max(16, Math.ceil((hy + 4) / 4) * 4)
    // Move the box in whole texels.
    const tx = (2 * hx) / size
    const ty = (2 * hy) / size
    const cr = center.dot(right)
    const cu = center.dot(up)
    center.addScaledVector(right, Math.round(cr / tx) * tx - cr).addScaledVector(up, Math.round(cu / ty) * ty - cu)
    sun.target.position.copy(center)
    sun.position.copy(center).addScaledVector(toSun, DIST)
    if (cam.right !== hx || cam.top !== hy) {
      cam.left = -hx
      cam.right = hx
      cam.top = hy
      cam.bottom = -hy
      cam.updateProjectionMatrix()
    }
  }
}

function addGoals(root: THREE.Group, glow = false, real = false): void {
  // Glow-in-the-dark: white posts glow violet under the blacklight.
  const white = glow ? fluoMat(FLUO.white, 0.55, 0.4) : std(0xf6f6f6, 0.4)
  const board = std(0x13233f, 0.7)
  const netMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 })
  const W = PITCH.goalWidth
  const H = PITCH.goalHeight
  const D = PITCH.goalDepth
  const t = 0.05
  for (const sign of [1, -1]) {
    const group = new THREE.Group()
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
      mesh.position.set(x, y, z)
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.userData.keepShadow = true
      group.add(mesh)
    }
    box(t, H, t, 0, H / 2, PITCH.post, white)
    box(t, H, t, 0, H / 2, -PITCH.post, white)
    box(t, t, W + t, 0, H, 0, white)
    box(t * 0.6, H * 0.9, t * 0.6, sign * D, (H * 0.9) / 2, PITCH.post, white)
    box(t * 0.6, H * 0.9, t * 0.6, sign * D, (H * 0.9) / 2, -PITCH.post, white)
    // Back-board and side-boards (46 cm tall, as on a real hockey goal).
    box(0.04, 0.46, W, sign * D, 0.23, 0, board)
    box(D, 0.46, 0.04, (sign * D) / 2, 0.23, PITCH.post, board)
    box(D, 0.46, 0.04, (sign * D) / 2, 0.23, -PITCH.post, board)

    if (real) {
      group.add(goalNet(sign, PITCH.post, H, D, H * 0.9, 0.46))
      group.position.set(sign * PITCH.halfL, 0, 0)
      root.add(group)
      continue
    }
    const pts: number[] = []
    const seg = (a: THREE.Vector3, b: THREE.Vector3) => pts.push(a.x, a.y, a.z, b.x, b.y, b.z)
    const step = 0.16
    const backH = H * 0.9
    const roofAt = (u: number) => H + (backH - H) * u
    for (let z = -PITCH.post; z <= PITCH.post + 1e-3; z += step) {
      seg(new THREE.Vector3(sign * D, 0.46, z), new THREE.Vector3(sign * D, backH, z))
      seg(new THREE.Vector3(0, H, z), new THREE.Vector3(sign * D, backH, z))
    }
    for (let y = 0.46; y <= backH + 1e-3; y += step) {
      seg(new THREE.Vector3(sign * D, y, -PITCH.post), new THREE.Vector3(sign * D, y, PITCH.post))
    }
    for (let u = 0; u <= 1 + 1e-3; u += step / D) {
      const x = sign * D * u
      seg(new THREE.Vector3(x, roofAt(u), -PITCH.post), new THREE.Vector3(x, roofAt(u), PITCH.post))
      for (const z of [PITCH.post, -PITCH.post]) seg(new THREE.Vector3(x, 0.46, z), new THREE.Vector3(x, roofAt(u), z))
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    group.add(new THREE.LineSegments(geo, netMat))
    group.position.set(sign * PITCH.halfL, 0, 0)
    root.add(group)
  }
}

function addCornerFlags(root: THREE.Group): void {
  const pole = new THREE.CylinderGeometry(0.02, 0.02, 1.4, 6)
  const poleMat = std(0xffffff, 0.5)
  const flagGeo = new THREE.PlaneGeometry(0.4, 0.3)
  for (const sx of [1, -1]) {
    for (const sz of [1, -1]) {
      const g = new THREE.Group()
      const p = new THREE.Mesh(pole, poleMat)
      p.position.y = 0.7
      p.castShadow = true
      g.add(p)
      const flag = new THREE.Mesh(flagGeo, new THREE.MeshStandardMaterial({ color: sx > 0 ? OPP.shirt : NORTH, side: THREE.DoubleSide }))
      flag.position.set(0.2, 1.22, 0)
      g.add(flag)
      g.position.set(sx * (PITCH.halfL + 0.4), 0, sz * (PITCH.halfW + 0.4))
      root.add(g)
    }
  }
}
