/**
 * The match as on real footage of the club's matches (a broadcast from nearly the same camera):
 * calmer colours, the players' shadows sharp and dark, and no patches of sheen on dry turf. It
 * costs no drawing time. Outdoors only: the hall's white walls would turn yellow-green, and fluo
 * colours are meant to be bright. ?look=fel in the address draws the brighter look from before it.
 */
export const TV_LOOK = typeof location === 'undefined' || new URLSearchParams(location.search).get('look') !== 'fel'
