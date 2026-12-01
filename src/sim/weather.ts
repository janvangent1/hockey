import { MODE } from './pitch'

/**
 * Weather and time of day for matches on the field (the hall is always dry and lit).
 *  - rain: a wet pitch. The ball skids on: it slows down less, as on a watered turf in the rain.
 *  - evening: dark sky, the floodlights on. Only the picture changes.
 * Online the room's maker chooses, so everyone plays in the same weather.
 */
export type WeatherId = 'sun' | 'rain' | 'night' | 'nightrain'

export const WEATHER_ORDER: WeatherId[] = ['sun', 'rain', 'night', 'nightrain']

export const WEATHER_LABEL: Record<WeatherId, string> = {
  sun: 'Zonnig',
  rain: 'Regen',
  night: 'Avond (lichten aan)',
  nightrain: 'Avond met regen',
}

export const WEATHER = { id: 'sun' as WeatherId, rain: false, night: false }

export function setWeather(id: WeatherId): void {
  WEATHER.id = id in WEATHER_LABEL ? id : 'sun'
  WEATHER.rain = WEATHER.id === 'rain' || WEATHER.id === 'nightrain'
  WEATHER.night = WEATHER.id === 'night' || WEATHER.id === 'nightrain'
}

/** Is it raining on the pitch being played (never in the hall)? */
export function wetPitch(): boolean {
  return WEATHER.rain && !MODE.indoor
}

/** How fast a rolling ball slows down (per second, exponential): turf, wet turf, or the hall's floor. */
export function turfDrag(): number {
  if (MODE.indoor) return 0.55
  return WEATHER.rain ? 1.0 : 1.35
}
