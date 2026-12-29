import * as THREE from 'three'
import { category } from '../sim/category'
import { GFX } from './gfx'
import { MODE, PITCH } from '../sim/pitch'
import { WEATHER } from '../sim/weather'
import { SKIN_TONES } from '../sim/looks'
import { canvas2d, mulberry32, NORTH, OPP, std, type Updatable } from './world-common'
import { realProps, type SideFigure } from './props'
import { DUGOUT_WIDTH, DUGOUT_XS, dugoutSeats, dugoutZ } from './scenery'
import { crowdBounce } from './stands'
import { FACE_FRAGMENT, FACE_VARYINGS, FACE_VERTEX, withFace } from './crowdface'
import { FLUO_KITS, glowing } from './glow'
import { BENCH_OUT, BENCH_SEAT_H, BENCH_SEATS, BENCH_XS } from './hall'

/*
 * Life on the side-line, with the realistic scenery: the substitutes and staff of both teams in
 * the dugouts, the officials at the jury table between them, and behind each goal two ball kids
 * and a photographer. In the hall: both teams on the chairs before the stand. The people are the spectators' low-poly MakeHuman figures in the poses of
 * the bench (tools/blender/make_sideline.py), one instanced mesh per figure, coloured and moved on
 * the graphics card like the crowd (stands.ts): the CPU only sets a few numbers per frame.
 *
 * When a team scores, its substitutes jump up in front of their dugout with the arms in the air
 * and its coaches cheer. The standing substitutes are a second set of instances that the shader
 * shows only then (and the sitting ones are folded away), so nothing is rebuilt.
 */

/** Gantoise's kit (rig.ts KITS.north): light blue with white stripes, white shorts and socks. */
const HOME_KIT = { shirt: NORTH, shorts: 0xffffff, socks: 0xffffff }
/** Substitutes warming up and ball kids wear fluo bibs over the kit. */
const BIB = [0xff7a1a, 0xd8f02a]
const STAFF_HOME = 0x1f2a44
const DARK = 0x1d1f26

/** What a person does, for the shader (see the material). */
const enum Role {
  /** Always there. */
  Always = 0,
  /** A substitute on a seat: there while the bench has this many players, folded away while the team celebrates. */
  Seated = 1,
  /** The same substitute standing in front of the dugout: there only while the team celebrates. */
  Celebrating = 2,
  /** A substitute warming up: there while the bench has this many players. */
  Bench = 3,
}

interface Person {
  body: SideFigure['body']
  pose: SideFigure['pose']
  x: number
  y: number
  z: number
  /** Which way they face (radians about y; 0 faces +z). */
  rot: number
  /** 0 or 1 for a team (they cheer for it), -1 for nobody's. */
  team: number
  shirt: number
  /** Long sleeves (the forearms in the shirt's colour), else bare forearms. */
  long: boolean
  pants: number
  socks: number
  /** Trousers: the knees and the socks take the trousers' colour. */
  trousers: boolean
  striped: boolean
  role: Role
  /** The place on the bench (a substitute is there while the bench has more players than this). */
  slot: number
  /** How high they jump when cheering (0 = only the arms go up). */
  jump: number
  /** White shoes (or camera), else dark. */
  whiteShoes: boolean
}

const teamKit = (home: boolean) => (home ? HOME_KIT : { shirt: OPP.shirt, shorts: OPP.shorts, socks: OPP.socks })
/** The staff's jackets: navy, or a dark shade of the visitors' colour. */
const staffColour = (home: boolean): number => (home ? STAFF_HOME : new THREE.Color(OPP.shirt).multiplyScalar(0.35).getHex())
/** The substitutes are of the category being played: girls or boys, children up to U12. */
function substituteBody(): SideFigure['body'] {
  const cat = category()
  return cat.age === 'senior' ? (cat.girls ? 'female' : 'male') : cat.girls ? 'kidgirl' : 'kid'
}

/** Floats per person in the instance buffer (see `addSideline`). */
const STRIDE = 24

/** The three numbers the crowd has, and the size of each team's bench. */
type SideUniforms = Record<'uTime' | 'uExcite' | 'uCheer' | 'uBench0' | 'uBench1', { value: number }>

/**
 * The people along the side-line of the field or the hall, with the realistic scenery; null
 * otherwise (the older looks have nobody there).
 */
export function addSideline(root: THREE.Group): Updatable | null {
  const props = realProps()
  if (!props || !props.sideline.length) return null
  const rand = mulberry32(417)
  const wet = WEATHER.rain || WEATHER.night
  const people: Person[] = []
  const hairs = [0x16110d, 0x2b1d14, 0x47301f, 0x6b4a2e, 0xa98455, 0x8f8a84]
  const base = (p: Partial<Person> & Pick<Person, 'body' | 'pose' | 'x' | 'y' | 'z' | 'rot'>): Person => ({
    team: -1, shirt: DARK, long: true, pants: DARK, socks: DARK, trousers: true, striped: false,
    role: Role.Always, slot: 0, jump: 0, whiteShoes: false, ...p,
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const T = GFX.webgpu ? (GFX.tsl as any) : null
  const uniforms: SideUniforms = T
    ? { uTime: T.uniform(0), uExcite: T.uniform(0), uCheer: T.uniform(-1), uBench0: T.uniform(4), uBench1: T.uniform(4) }
    : { uTime: { value: 0 }, uExcite: { value: 0 }, uCheer: { value: -1 }, uBench0: { value: 4 }, uBench1: { value: 4 } }
  const material = sidelineMaterial(uniforms, T)

  if (MODE.indoor) hallBenches()
  else fieldSides()

  /**
   * In the hall: both teams on the chairs along the far side (hall.ts), facing the field (+z), with
   * the team manager on the outermost chair and the coaches standing at the ends of the bench.
   */
  function hallBenches(): void {
    const glow = glowing()
    const z = -(PITCH.halfW + BENCH_OUT)
    const jitter = (a: number) => (rand() - 0.5) * a
    BENCH_XS.forEach((bx, team) => {
      const home = team === 0
      const kit = glow ? (home ? FLUO_KITS.home : FLUO_KITS.away) : teamKit(home)
      const staff = staffColour(home)
      const body = substituteBody()
      // The way to the middle of the field: the substitutes sit from that end on.
      const inner = -Math.sign(bx)
      for (let slot = 0; slot < BENCH_SEATS.length - 1; slot++) {
        const x = bx + inner * BENCH_SEATS[BENCH_SEATS.length - 1 - slot]
        const kitOf = { team, shirt: kit.shirt, long: false, pants: kit.shorts, socks: kit.socks, trousers: false, striped: home && !glow, slot, whiteShoes: rand() < 0.5 }
        people.push(base({ ...kitOf, body, pose: 'sit', x: x + jitter(0.04), y: BENCH_SEAT_H, z: z - 0.08, rot: jitter(0.3), role: Role.Seated }))
        // Standing in front of the chairs when the team scores.
        people.push(base({ ...kitOf, body, pose: 'stand', x: x + jitter(0.2), y: 0, z: z + 0.6 + rand() * 0.25, rot: jitter(0.7), role: Role.Celebrating, jump: 1 }))
      }
      people.push(base({ team, body: 'female', pose: 'sit', x: bx + inner * BENCH_SEATS[0], y: BENCH_SEAT_H, z: z - 0.08, rot: jitter(0.2), shirt: staff, pants: DARK }))
      people.push(base({ team, body: 'male', pose: 'fold', x: bx + inner * 2.6, y: 0, z: z + 0.15, rot: jitter(0.3), shirt: staff, pants: DARK, jump: 0.25 }))
      people.push(base({ team, body: 'male', pose: 'hips', x: bx - inner * 2.6, y: 0, z: z + 0.1, rot: jitter(0.3) + inner * 0.3, shirt: staff, pants: 0x2a2d33, jump: 0.25 }))
    })
  }

  /** Outdoors: the dugouts, the jury table, and the ball kids and photographers behind the goals. */
  function fieldSides(): void {
    const halfW = PITCH.halfW
    const dz = dugoutZ(halfW)
    const seats = dugoutSeats(DUGOUT_WIDTH)
    const toPitch = Math.PI
    const jitter = (a: number) => toPitch + (rand() - 0.5) * a

    // --- The two dugouts: Gantoise at -x (on the right, seen from the main stand), the visitors at +x.
    DUGOUT_XS.forEach((dx, team) => {
      const home = team === 0
      const kit = teamKit(home)
      // In the rain and at night the substitutes keep the sleeves of their training tops down.
      const long = wet
      const staff = staffColour(home)
      // The dugout is turned to face the pitch: its local x runs the other way.
      const seatX = (i: number) => dx - seats[i]
      const subBody = substituteBody()
      const sub = (slot: number, seat: number): void => {
        const kitOf = { team, shirt: kit.shirt, long, pants: kit.shorts, socks: kit.socks, trousers: false, striped: home, slot }
        people.push(base({ ...kitOf, body: subBody, pose: 'sit', x: seatX(seat) + (rand() - 0.5) * 0.04, y: 0.48, z: dz + 0.3, rot: jitter(0.25), role: Role.Seated }))
        // Standing in front of the dugout when the team scores.
        people.push(base({ ...kitOf, body: subBody, pose: 'stand', x: dx + (slot - 1.5) * 0.85 + (rand() - 0.5) * 0.3, y: 0, z: dz - 1.15 - rand() * 0.4, rot: jitter(0.7), role: Role.Celebrating, jump: 1, whiteShoes: rand() < 0.4 }))
      }
      // Four substitutes on the seats (from the middle of the dugout, as many as the bench has).
      ;[3, 5, 4, 6].forEach((seat, slot) => sub(slot, home ? seat : seats.length - 1 - seat))
      // The fifth warms up beside the dugout in a bib.
      const outer = dx + Math.sign(dx) * (DUGOUT_WIDTH / 2 + 0.9)
      people.push(base({
        team, body: subBody, pose: 'stand', x: outer, y: 0, z: dz - 0.4, rot: jitter(0.4) - Math.sign(dx) * 0.5,
        shirt: BIB[team], long: wet, pants: kit.shorts, socks: kit.socks, trousers: false,
        role: Role.Bench, slot: 4, jump: 1, whiteShoes: true,
      }))
      // The team manager on the seat at the end, in the staff jacket.
      people.push(base({ team, body: 'female', pose: 'sit', x: seatX(home ? 8 : 1), y: 0.48, z: dz + 0.3, rot: jitter(0.2), shirt: staff, pants: DARK }))
      // The head coach in front of the dugout, arms folded; the assistant, hands on the hips, at
      // the end nearer the middle.
      const inner = -Math.sign(dx)
      people.push(base({ team, body: 'male', pose: 'fold', x: dx + inner * 0.6, y: 0, z: dz - 1.25, rot: jitter(0.3) + inner * 0.25, shirt: staff, pants: DARK, jump: 0.25 }))
      people.push(base({ team, body: 'male', pose: 'hips', x: dx + inner * (DUGOUT_WIDTH / 2 + 0.5), y: 0, z: dz - 0.9, rot: jitter(0.3) + inner * 0.4, shirt: staff, pants: 0x2a2d33, jump: 0.25 }))
    })

    // --- The jury table between the dugouts: two officials behind it, facing the pitch.
    const tableZ = dz + 0.05
    const officials: [SideFigure['body'], number][] = [['male', 0x2b3a55], ['female', 0x6b6f76]]
    officials.forEach(([body, jacket], i) => {
      people.push(base({ body, pose: 'table', x: (i - 0.5) * 0.85, y: 0.47, z: tableZ + 0.62, rot: toPitch, shirt: jacket, pants: DARK }))
    })
    root.add(juryTable(tableZ))

    // --- Behind each goal: two ball kids in the club kit with a bib, and a photographer kneeling
    // beside the goal. Low and in front of the boards, so they never block the view from behind
    // the goal: in the same meshes as everyone else (fewer draw calls), not in the end groups.
    for (const side of [1, -1]) {
      const x = side * (PITCH.halfL + 3.2)
      const face = Math.atan2(-side, 0)
      for (const zSide of [-1, 1]) {
        const girl = rand() < 0.5
        people.push(base({
          body: girl ? 'kidgirl' : 'kid', pose: 'stand', x: x + (rand() - 0.5) * 0.6, y: 0, z: zSide * (8.5 + rand() * 3), rot: face + (rand() - 0.5) * 0.6,
          shirt: BIB[1], long: wet, pants: HOME_KIT.shorts, socks: HOME_KIT.socks, trousers: false, whiteShoes: rand() < 0.5,
        }))
      }
      people.push(base({ body: 'male', pose: 'kneel', x: side * (PITCH.halfL + 2.1), y: 0, z: side * 5.2, rot: face - side * 0.35, shirt: 0x24262b, pants: 0x2c3038 }))
    }
  }

  /** Draw these people: one instanced mesh per figure they use. */
  function instance(parent: THREE.Object3D, list: Person[]): void {
    const groups = new Map<SideFigure, Person[]>()
    for (const p of list) {
      const fig =
        props!.sideline.find((f) => f.body === p.body && f.pose === p.pose) ??
        props!.sideline.find((f) => f.pose === p.pose) ??
        props!.sideline[0]
      groups.set(fig, [...(groups.get(fig) ?? []), p])
    }
    const color = new THREE.Color()
    const dummy = new THREE.Object3D()
    for (const [fig, group] of groups) {
      const n = group.length
      const geo = fig.geometry.clone()
      // Everything per person in one buffer (WebGPU allows only 8 vertex buffers per mesh):
      // shirt, trousers, skin, hair, socks (rgb each), then phase, team, stripes, trousers, then
      // role, slot, flags (1 white shoes, 2 long sleeves), jump. WebGL has 16 attributes in all.
      const buf = new THREE.InstancedInterleavedBuffer(new Float32Array(n * STRIDE), STRIDE, 1)
      const at = (size: number, offset: number) => new THREE.InterleavedBufferAttribute(buf, size, offset)
      const a = { shirt: at(3, 0), pants: at(3, 3), skin: at(3, 6), hair: at(3, 9), socks: at(3, 12), misc: at(4, 15), role: at(4, 19) }
      const set = (attr: THREE.InterleavedBufferAttribute, i: number, hex: number) => {
        color.setHex(hex)
        attr.setXYZ(i, color.r, color.g, color.b)
      }
      const mesh = new THREE.InstancedMesh(geo, material, n)
      group.forEach((p, i) => {
        const skin = SKIN_TONES[Math.floor(rand() * SKIN_TONES.length)]
        set(a.shirt, i, p.shirt)
        set(a.pants, i, p.pants)
        set(a.skin, i, skin)
        // Grey (the last) only for the staff: the players and ball kids are too young for it.
        set(a.hair, i, hairs[Math.floor(rand() * (p.trousers ? hairs.length : hairs.length - 1))])
        set(a.socks, i, p.socks)
        a.misc.setXYZW(i, rand() * 6.28, p.team, p.striped ? 1 : 0, p.trousers ? 1 : 0)
        a.role.setXYZW(i, p.role, p.slot, (p.whiteShoes ? 1 : 0) + (p.long ? 2 : 0), p.jump)
        const grow = (p.body.startsWith('kid') ? 0.97 : 0.95) + rand() * 0.1
        dummy.position.set(p.x, p.y, p.z)
        dummy.rotation.set(0, p.rot, 0)
        dummy.scale.set(grow * (0.96 + rand() * 0.08), grow, grow)
        dummy.updateMatrix()
        mesh.setMatrixAt(i, dummy.matrix)
      })
      geo.setAttribute('aShirt', a.shirt)
      geo.setAttribute('aPants', a.pants)
      geo.setAttribute('aSkin', a.skin)
      geo.setAttribute('aHair', a.hair)
      geo.setAttribute('aSocks', a.socks)
      geo.setAttribute('aMisc', a.misc)
      geo.setAttribute('aRole', a.role)
      mesh.computeBoundingSphere()
      // Hidden with the crowd on the cheapest settings, and kept out of the Lambert swap (world.ts).
      mesh.userData.crowd = true
      parent.add(mesh)
    }
  }
  instance(root, people)

  let excite = 0
  return {
    update(dt, match) {
      uniforms.uTime.value += dt
      uniforms.uBench0.value = match.bench.length
      uniforms.uBench1.value = match.benchOpp.length
      if (match.phase === 'goal') {
        uniforms.uCheer.value = match.goalTeam
        excite = Math.min(1, excite + dt * 3)
      } else {
        excite = Math.max(0, excite - dt * 0.6)
        if (excite === 0) uniforms.uCheer.value = -1
      }
      uniforms.uExcite.value = excite
    },
  }
}

/**
 * The teams on their benches, on the field and in the hall, as plain box figures: for the quality
 * levels where the spectators are boxes too. One instanced mesh of boxes that stands still (one
 * draw, some 1000 triangles, nothing per frame).
 */
export function addBoxBenches(root: THREE.Group): Updatable {
  const rand = mulberry32(418)
  const glow = glowing()
  const child = category().age === 'senior' ? 1 : 0.82
  const hairs = [0x16110d, 0x2b1d14, 0x47301f, 0x6b4a2e, 0xa98455]
  /** Which way they face along z: the hall's benches are on the other side of the field. */
  const ahead = MODE.indoor ? 1 : -1
  /** Each box: middle and size, colour, the team and the place on the bench (-1: staff, always there). */
  const boxes: { at: number[]; size: number[]; color: number; team: number; slot: number }[] = []
  type Clothes = { shirt: number; shorts: number; socks: number }
  /** Someone on the seat at x, z, or standing there. */
  const person = (team: number, x: number, z: number, slot: number, sitting: boolean, { shirt, shorts, socks }: Clothes) => {
    const k = slot < 0 ? 1 : child
    const skin = SKIN_TONES[Math.floor(rand() * SKIN_TONES.length)]
    const hip = sitting ? BENCH_SEAT_H : 0.88 * k
    const add = (y: number, forward: number, w: number, h: number, d: number, color: number) =>
      boxes.push({ at: [x, y, z + ahead * forward], size: [w * k, h, d], color, team, slot })
    add(hip + 0.3 * k, -0.06, 0.4, 0.6 * k, 0.24, shirt)
    add(hip + 0.73 * k, -0.05, 0.19, 0.24 * k, 0.21, skin)
    add(hip + 0.86 * k, -0.06, 0.21, 0.07 * k, 0.23, hairs[Math.floor(rand() * hairs.length)])
    if (sitting) {
      add(hip + 0.07, 0.14, 0.36, 0.14, 0.44, shorts)
      add(hip / 2, 0.3, 0.32, hip, 0.13, socks)
    } else {
      add(hip * 0.8, -0.06, 0.34, hip * 0.4, 0.2, shorts)
      add(hip * 0.3, -0.06, 0.32, hip * 0.6, 0.17, socks)
    }
  }
  for (const team of [0, 1]) {
    const home = team === 0
    const kit = glow ? (home ? FLUO_KITS.home : FLUO_KITS.away) : teamKit(home)
    const staff = { shirt: staffColour(home), shorts: DARK, socks: DARK }
    // The same places as the detailed people (addSideline).
    if (MODE.indoor) {
      const bx = BENCH_XS[team]
      const inner = -Math.sign(bx)
      const z = -(PITCH.halfW + BENCH_OUT)
      for (let slot = 0; slot < BENCH_SEATS.length - 1; slot++) person(team, bx + inner * BENCH_SEATS[BENCH_SEATS.length - 1 - slot], z, slot, true, kit)
      person(team, bx + inner * BENCH_SEATS[0], z, -1, true, staff)
      for (const end of [2.6, -2.6]) person(team, bx + inner * end, z, -1, false, staff)
    } else {
      const dx = DUGOUT_XS[team]
      const inner = -Math.sign(dx)
      const dz = dugoutZ(PITCH.halfW)
      const seats = dugoutSeats(DUGOUT_WIDTH)
      const seatX = (i: number) => dx - seats[i]
      ;[3, 5, 4, 6].forEach((seat, slot) => person(team, seatX(home ? seat : seats.length - 1 - seat), dz + 0.22, slot, true, kit))
      person(team, dx - inner * (DUGOUT_WIDTH / 2 + 0.9), dz - 0.4, 4, false, { ...kit, shirt: BIB[team] })
      person(team, seatX(home ? 8 : 1), dz + 0.22, -1, true, staff)
      person(team, dx + inner * 0.6, dz - 1.25, -1, false, staff)
      person(team, dx + inner * (DUGOUT_WIDTH / 2 + 0.5), dz - 0.9, -1, false, staff)
    }
  }
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), std(0xffffff, 0.88), boxes.length)
  const color = new THREE.Color()
  const matrix = new THREE.Matrix4()
  boxes.forEach((b, i) => mesh.setColorAt(i, color.setHex(b.color)))
  /** As many substitutes as each team has waiting. */
  const seat = (sizes: number[]) => {
    boxes.forEach((b, i) => {
      if (b.slot < sizes[b.team]) matrix.makeScale(b.size[0], b.size[1], b.size[2]).setPosition(b.at[0], b.at[1], b.at[2])
      else matrix.makeScale(0, 0, 0)
      mesh.setMatrixAt(i, matrix)
    })
    mesh.instanceMatrix.needsUpdate = true
  }
  let seated = [9, 9]
  seat(seated)
  mesh.computeBoundingSphere()
  root.add(mesh)
  return {
    update(_dt, match) {
      if (match.bench.length === seated[0] && match.benchOpp.length === seated[1]) return
      seat((seated = [match.bench.length, match.benchOpp.length]))
    },
  }
}

/**
 * The jury table: a white top on trestles with a dark skirt to the pitch ("JURY"), two folding
 * chairs and a laptop. Static: merged with the rest of the stadium.
 */
function juryTable(z: number): THREE.Group {
  const g = new THREE.Group()
  const top = std(0xeeeeea, 0.6)
  const frame = std(0x2a2d32, 0.5, 0.5)
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, zz: number) => {
    const m = new THREE.Mesh(geo, mat)
    m.position.set(x, y, zz)
    g.add(m)
    return m
  }
  add(new THREE.BoxGeometry(1.9, 0.04, 0.75), top, 0, 0.74, 0)
  for (const sx of [-0.85, 0.85]) add(new THREE.BoxGeometry(0.04, 0.72, 0.6), frame, sx, 0.36, 0.05)
  // The skirt on the pitch side, with the word on it.
  const [c, ctx] = canvas2d(512, 128)
  ctx.fillStyle = '#16233f'
  ctx.fillRect(0, 0, 512, 128)
  ctx.fillStyle = '#ffffff'
  ctx.font = '800 70px "Bahnschrift", "Segoe UI", Arial, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('JURY', 256, 68)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  const skirt = add(new THREE.PlaneGeometry(1.9, 0.62), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 }), 0, 0.41, -0.38)
  skirt.rotation.y = Math.PI
  // A laptop (open) and a stopwatch-sized box per official.
  const lid = add(new THREE.BoxGeometry(0.34, 0.23, 0.015), frame, -0.42, 0.87, 0.18)
  lid.rotation.x = -0.25
  add(new THREE.BoxGeometry(0.34, 0.02, 0.24), frame, -0.42, 0.77, 0.06)
  add(new THREE.BoxGeometry(0.22, 0.015, 0.3), std(0xf5f5f0, 0.9), 0.42, 0.765, 0.02)
  // Folding chairs behind the table.
  for (const x of [-0.425, 0.425]) {
    add(new THREE.BoxGeometry(0.42, 0.03, 0.4), frame, x, 0.45, 0.72)
    add(new THREE.BoxGeometry(0.42, 0.36, 0.03), frame, x, 0.66, 0.94)
    for (const sx of [-0.19, 0.19]) for (const sz of [0.54, 0.92]) add(new THREE.BoxGeometry(0.025, 0.45, 0.025), frame, x + sx, 0.225, sz)
  }
  g.rotation.y = Math.PI
  g.position.set(0, 0, z)
  // The table was built facing -z (the skirt at -z); turned, the skirt faces the pitch.
  return g
}

/** The club shirt's stripes, as on the crowd (stands.ts). */
const STRIPES = 9
const SHOE_DARK = new THREE.Color(0x222226)
const SHOE_WHITE = new THREE.Color(0xe6e6e2)

/**
 * The side-line people's material, after the crowd's: each part in the person's own colour,
 * darkened in the folds. Parts (aPart.x * 8): skin, shirt, forearm, shorts or trousers, shoes,
 * hair, knee, socks. aRole decides when a person is there at all (see Role); collapsed to a point
 * otherwise, which draws nothing.
 */
function sidelineMaterial(u: SideUniforms, T: any): THREE.Material { // eslint-disable-line @typescript-eslint/no-explicit-any
  // In the hall they sit right before the stand: in the same light as the spectators.
  const bounce = MODE.indoor ? crowdBounce() : null
  if (T && GFX.gpu) {
    const m = new GFX.gpu.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0 })
    const part = T.attribute('aPart', 'vec4')
    const code = part.x.mul(8)
    const misc = T.attribute('aMisc', 'vec4')
    const role = T.attribute('aRole', 'vec4')
    const skin = T.attribute('aSkin', 'vec3')
    const pants = T.attribute('aPants', 'vec3')
    const shirt = T.attribute('aShirt', 'vec3')
    const shoes = T.mix(T.vec3(SHOE_DARK.r, SHOE_DARK.g, SHOE_DARK.b), T.vec3(SHOE_WHITE.r, SHOE_WHITE.g, SHOE_WHITE.b), T.mod(role.z, 2))
    const sleeve = T.mix(skin, shirt, T.step(1.5, role.z))
    const knee = T.mix(skin, pants, misc.w)
    const socks = T.mix(T.attribute('aSocks', 'vec3'), pants, misc.w)
    const c = T.select(code.lessThan(1), skin, T.select(code.lessThan(2), shirt, T.select(code.lessThan(3), sleeve, T.select(code.lessThan(4), pants, T.select(code.lessThan(5), shoes, T.select(code.lessThan(6), T.attribute('aHair', 'vec3'), T.select(code.lessThan(7), knee, socks)))))))
    // Per vertex (a varying), as for the crowd: per pixel the part number would blend.
    const base = T.varying(c.mul(part.y))
    const isShirt = code.greaterThanEqual(1).and(code.lessThan(2))
    const striped = T.varying(T.select(isShirt, misc.z, 0))
    const ao = T.varying(part.y)
    const k = T.varying(T.positionGeometry.x).mul(STRIPES)
    const fw = T.fwidth(k)
    const tri = T.abs(T.fract(k).sub(0.5)).mul(2)
    const band = T.mix(T.smoothstep(T.float(0.5).sub(fw), T.float(0.5).add(fw), tri), 0.5, T.clamp(fw.mul(2).sub(0.5), 0, 1))
    const colour = withFace(T, T.mix(base, T.vec3(0.95, 0.95, 0.94).mul(ao), striped.mul(band)), base, part, code).toVar()
    m.colorNode = colour
    if (bounce) m.emissiveNode = colour.mul(T.vec3(bounce.r, bounce.g, bounce.b))
    // When they are there.
    const cheering = T.step(T.abs(misc.y.sub(u.uCheer)), 0.5).mul(T.step(0.15, u.uExcite))
    const bench = T.mix(T.float(u.uBench0), T.float(u.uBench1), T.clamp(misc.y, 0, 1))
    const inBench = T.step(role.y.add(0.5), bench)
    const show = T.select(role.x.lessThan(0.5), 1, T.select(role.x.lessThan(1.5), inBench.mul(T.float(1).sub(cheering)), T.select(role.x.lessThan(2.5), inBench.mul(cheering), inBench)))
    // Moving: a slow breath and sway, and when their team scores the arms up and a jump.
    const phase = misc.x
    const time = T.float(u.uTime)
    const wave = T.max(0, T.sin(time.mul(T.mix(T.float(1.4), T.float(9), cheering)).add(phase)))
    const lift = cheering.mul(u.uExcite).mul(T.float(0.8).add(wave.mul(0.2)))
    const bob = wave.mul(T.mix(T.float(0.008), T.float(0.24).mul(u.uExcite).mul(role.w), cheering))
    const sway = T.sin(time.mul(0.55).add(phase.mul(1.7))).mul(0.012).mul(T.positionLocal.y)
    const moved = T.positionLocal.add(T.attribute('aCheer', 'vec3').mul(lift)).add(T.vec3(sway, bob, 0))
    m.positionNode = moved.mul(show)
    return m
  }
  const m = std(0xffffff, 0.88)
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u, { uShoeDark: { value: SHOE_DARK }, uShoeWhite: { value: SHOE_WHITE }, uBounce: { value: bounce ?? new THREE.Color(0, 0, 0) } })
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aPart; attribute vec3 aCheer; attribute vec4 aMisc; attribute vec4 aRole;
        attribute vec3 aShirt; attribute vec3 aPants; attribute vec3 aSkin; attribute vec3 aHair; attribute vec3 aSocks;
        uniform float uTime; uniform float uExcite; uniform float uCheer; uniform float uBench0; uniform float uBench1;
        uniform vec3 uShoeDark; uniform vec3 uShoeWhite;
        varying vec3 vSide; varying vec3 vStripe; ${FACE_VARYINGS}`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          float code = aPart.x * 8.0;
          vec3 shoes = mix(uShoeDark, uShoeWhite, mod(aRole.z, 2.0));
          vec3 sleeve = mix(aSkin, aShirt, step(1.5, aRole.z));
          vec3 knee = mix(aSkin, aPants, aMisc.w);
          vec3 socks = mix(aSocks, aPants, aMisc.w);
          vec3 c = code < 1.0 ? aSkin : code < 2.0 ? aShirt : code < 3.0 ? sleeve : code < 4.0 ? aPants : code < 5.0 ? shoes : code < 6.0 ? aHair : code < 7.0 ? knee : socks;
          vSide = c * aPart.y;
          ${FACE_VERTEX}
          vStripe = vec3(code >= 1.0 && code < 2.0 ? aMisc.z : 0.0, aPart.y, position.x * ${STRIPES.toFixed(1)});
          float cheering = step(abs(aMisc.y - uCheer), 0.5) * step(0.15, uExcite);
          float bench = mix(uBench0, uBench1, clamp(aMisc.y, 0.0, 1.0));
          float inBench = step(aRole.y + 0.5, bench);
          float show = aRole.x < 0.5 ? 1.0 : aRole.x < 1.5 ? inBench * (1.0 - cheering) : aRole.x < 2.5 ? inBench * cheering : inBench;
          float wave = max(0.0, sin(uTime * mix(1.4, 9.0, cheering) + aMisc.x));
          float lift = cheering * uExcite * (0.8 + 0.2 * wave);
          transformed += aCheer * lift;
          transformed.y += wave * mix(0.008, 0.24 * uExcite * aRole.w, cheering);
          transformed.x += sin(uTime * 0.55 + aMisc.x * 1.7) * 0.012 * position.y;
          transformed *= show;
        }`,
      )
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSide; varying vec3 vStripe; uniform vec3 uBounce;
        ${FACE_VARYINGS}
        ${FACE_FRAGMENT}`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * uBounce;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float fw = fwidth(vStripe.z);
          float tri = abs(fract(vStripe.z) - 0.5) * 2.0;
          float band = mix(smoothstep(0.5 - fw, 0.5 + fw, tri), 0.5, clamp(fw * 2.0 - 0.5, 0.0, 1.0));
          diffuseColor.rgb *= withFace(mix(vSide, vec3(0.95, 0.95, 0.94) * vStripe.y, vStripe.x * band), vSide);
        }`,
      )
  }
  m.customProgramCacheKey = () => 'sideline-v3'
  return m
}
