/**
 * A look on trial: ?look=tv in the address draws the match closer to real footage of the club's
 * matches (a broadcast from nearly the same camera): calmer colours, the players' shadows sharp and
 * dark, and no patches of sheen on dry turf. It costs no drawing time. Without it nothing changes.
 */
export const TV_LOOK = typeof location !== 'undefined' && new URLSearchParams(location.search).get('look') === 'tv'
