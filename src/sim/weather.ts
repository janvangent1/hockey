import { MODE } from './pitch'
import { t } from '../i18n/i18n'

/**
 * Weather and time of day for matches on the field (the hall is always dry and lit).
 *  - rain: a wet pitch. The ball skids on: it slows down less, as on a watered turf in the rain.
 *  - late afternoon: a low, warm sun with long shadows and an orange sky. Only the picture changes.
 *  - overcast: a flat grey sky, dry. Only the picture changes (the ball runs as in the sun).
 *  - evening: dark sky, the floodlights on. Only the picture changes.
 * Online the room's maker chooses, so everyone plays in the same weather. An older game that
 * doesn't know a newer choice plays it in the sun (`setWeather`): the same ball, another picture.
 */
export type WeatherId = 'sun' | 'cloudy' | 'dusk' | 'rain' | 'night' | 'nightrain'

export const WEATHER_ORDER: WeatherId[] = ['sun', 'cloudy', 'dusk', 'rain', 'night', 'nightrain']

export const WEATHER_LABEL: Record<WeatherId, string> = {
  sun: t('Zonnig'),
  cloudy: t('Bewolkt'),
  dusk: t('Late namiddag (lage zon)'),
  rain: t('Regen'),
  night: t('Avond (lichten aan)'),
  nightrain: t('Avond met regen'),
}

export const WEATHER = { id: 'sun' as WeatherId, rain: false, night: false, dusk: false, cloudy: false }

export function setWeather(id: WeatherId): void {
  WEATHER.id = id in WEATHER_LABEL ? id : 'sun'
  WEATHER.rain = WEATHER.id === 'rain' || WEATHER.id === 'nightrain'
  WEATHER.night = WEATHER.id === 'night' || WEATHER.id === 'nightrain'
  WEATHER.dusk = WEATHER.id === 'dusk'
  WEATHER.cloudy = WEATHER.id === 'cloudy'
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
