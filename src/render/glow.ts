import * as THREE from 'three'
import { MODE } from '../sim/pitch'
import type { Kit } from './rig'

/*
 * The glow-in-the-dark edition. Once a year Gantoise holds an indoor tournament in a dark hall:
 * blacklights (UV tubes) make everything fluo light up: the shirts, the ball, the stickers on the
 * sticks and the tape on the boards; skin and dark things stay almost black.
 *
 * The admin switches it on for everyone (deploy/serve.py, /api/flags). Then the menu offers
 * "Fluo" next to field and hall, and the start page shows the news with the tournament. In the
 * picture it is the hall with the lights out: a dim violet light (the blacklights) and fluo
 * materials that give their own light (emissive), so they shine without any extra pass.
 */

export const GLOW = {
  /** Switched on by the admin (or `?fluo` in the address, for trying it out). */
  available: false,
  /** The player picked "Fluo" in the menu (remembered in the settings). */
  chosen: false,
}

/** Is the hall dark with everything in fluo right now? Only indoors. */
export function glowing(): boolean {
  return GLOW.available && GLOW.chosen && MODE.indoor
}

/** Fluo colours as they look under a blacklight. */
export const FLUO = {
  green: 0x5cff2b,
  yellow: 0xeeff2e,
  orange: 0xff6d12,
  pink: 0xff2ea6,
  cyan: 0x2df4ff,
  /** White cloth glows a pale violet under UV. */
  white: 0xd9ccff,
} as const

/**
 * The real tournament, for the news on the start page (with its poster in public/glow/). Change
 * this, and the poster, for next year's edition.
 */
export const GLOW_EVENT = {
  place: 'Indoor Dome',
  address: 'Noorderlaan 10, 9000 Gent',
  days: [
    { day: 'Vrijdag 29/01/27', teams: 'U11B · U12 · U14' },
    { day: 'Zaterdag 30/01/27', teams: 'U7 · U8 · U10 · U11G' },
  ],
  doors: '17u',
  start: '17u30',
  poster: 'glow/poster.jpg',
}

/** How strongly fluo gives its own light (emissive = colour × this). */
export const FLUO_GLOW = 0.9

/**
 * The kits in fluo: Gantoise in fluo green with yellow stripes and pink socks, the visitors in fluo
 * orange (as on the tournament's poster), the keepers in pink and cyan. Shorts are white: they
 * glow violet.
 */
export const FLUO_KITS = {
  home: { shirt: FLUO.green, stripe: FLUO.yellow, trim: FLUO.yellow, shorts: FLUO.white, socks: FLUO.pink, number: '#10241a', stick: FLUO.green },
  homeGk: { shirt: FLUO.pink, trim: FLUO.yellow, shorts: 0x2a2a2a, socks: FLUO.pink, number: '#ffffff', stick: FLUO.pink },
  away: { shirt: FLUO.orange, trim: FLUO.yellow, shorts: FLUO.white, socks: FLUO.yellow, number: '#1a1205', stick: FLUO.orange },
  awayGk: { shirt: FLUO.cyan, trim: FLUO.yellow, shorts: 0x2a2a2a, socks: FLUO.cyan, number: '#10202a', stick: FLUO.cyan },
} satisfies Record<string, Kit>

/** Keeper pads in fluo: Gantoise's yellow, the visitors' in their keeper colour. */
export const FLUO_GEAR = { home: FLUO.yellow, away: FLUO.cyan }

/** Stickers on the sticks: every player has their own colour. */
export const STICKERS = [FLUO.pink, FLUO.yellow, FLUO.green, FLUO.cyan, FLUO.orange] as const

const fluoCache = new Map<string, THREE.MeshStandardMaterial>()
/** A fluo material: its colour, and the same colour as its own light. */
export function fluoMat(color: number, strength = FLUO_GLOW, roughness = 0.5): THREE.MeshStandardMaterial {
  const key = `${color}-${strength}-${roughness}`
  let m = fluoCache.get(key)
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness, emissive: color, emissiveIntensity: strength })
    fluoCache.set(key, m)
  }
  return m
}

/**
 * Ask the server whether the edition is on. `?fluo` in the address switches it on for trying it
 * out (also without the server, e.g. while developing). Without an answer it stays off.
 */
export async function loadGlowFlag(): Promise<boolean> {
  if (new URLSearchParams(location.search).has('fluo')) return true
  try {
    const r = await fetch('/api/flags', { cache: 'no-store' })
    if (!r.ok) return false
    const flags = (await r.json()) as { glow?: unknown }
    return flags.glow === true
  } catch {
    return false
  }
}
