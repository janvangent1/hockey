import { store } from '../game/storage'
import { esc } from './escape'
import type { Match } from '../sim/match'
import { MODE, PITCH } from '../sim/pitch'
import { attacksPositive } from '../sim/player'
import { POSITION_NAME, teamZones, type ShapeZone } from '../sim/position-coach'
import type { Device } from '../sim/types'
import { t as tr } from '../i18n/i18n'

/**
 * "Mijn speler" on a fixed position: before the match, where the position plays. Two small fields,
 * "Wij hebben de bal" (ball on the other team's half) and "Zij hebben de bal" (ball on the own
 * half), with the user's zone in gold and the team-mates' zones faint around it: the same zones the
 * turf shows darker during the match and the positional play is judged on. The match waits until
 * the panel is closed; "Niet meer tonen" keeps it away on this device.
 */

const KEY = 'fieldhockey.zoneIntroOff'


/** One field, attacking to the right: the team's zones, the user's in gold, and the ball. */
function fieldSvg(zones: ShapeZone[], mine: number, ball: { f: number; s: number }, toOwn: (x: number, z: number) => { f: number; s: number }): string {
  const L = PITCH.halfL
  const W = PITCH.halfW
  const sc = 300 / (2 * L)
  const w = 2 * L * sc
  const h = 2 * W * sc
  const pad = 6
  const X = (f: number) => pad + (f + L) * sc
  // Left of the attack direction is up.
  const Y = (s: number) => pad + (W - s) * sc
  const line = 'stroke="rgba(255,255,255,0.75)" stroke-width="1.2" fill="none"'
  const r = PITCH.circleR * sc
  const post = PITCH.post * sc
  // The shooting circle: quarter circles round the posts joined by a straight line.
  const circle = (end: number, dir: 1 | -1) => {
    const x0 = X(end)
    const sweep = dir === 1 ? 1 : 0
    return `<path d="M ${x0} ${Y(0) - post - r} A ${r} ${r} 0 0 ${sweep} ${x0 + dir * r} ${Y(0) - post} L ${x0 + dir * r} ${Y(0) + post} A ${r} ${r} 0 0 ${sweep} ${x0} ${Y(0) + post + r}" ${line}/>`
  }
  let out = `<svg viewBox="0 0 ${w + 2 * pad} ${h + 2 * pad}" xmlns="http://www.w3.org/2000/svg" role="img">`
  out += `<rect x="${pad}" y="${pad}" width="${w}" height="${h}" rx="3" fill="#1f5fd1" stroke="#fff" stroke-width="1.5"/>`
  out += `<line x1="${X(0)}" y1="${pad}" x2="${X(0)}" y2="${pad + h}" ${line}/>`
  if (!MODE.indoor) for (const f of [-L + 22.9, L - 22.9]) out += `<line x1="${X(f)}" y1="${pad}" x2="${X(f)}" y2="${pad + h}" ${line}/>`
  out += circle(-L, 1) + circle(L, -1)
  const keeper = zones.find((z) => z.index === mine)?.role === 'GK'
  // The keeper: the line from the ball to the middle of the goal.
  if (keeper) out += `<line x1="${X(ball.f)}" y1="${Y(ball.s)}" x2="${X(-L)}" y2="${Y(0)}" stroke="#ffd166" stroke-width="1.4" stroke-dasharray="4 3"/>`
  // Team-mates first (faint), the user's zone on top.
  const sorted = [...zones].sort((a, b) => (a.index === mine ? 1 : 0) - (b.index === mine ? 1 : 0))
  for (const z of sorted) {
    const c = toOwn(z.zone.x, z.zone.z)
    const me = z.index === mine
    // The keeper's zone is small: drawn a bit larger so it shows round the marker.
    const grow = me && keeper ? 2 : 1
    out += me
      ? `<ellipse cx="${X(c.f)}" cy="${Y(c.s)}" rx="${z.zone.rx * sc * grow}" ry="${z.zone.rz * sc * grow}" fill="#ffd166" fill-opacity="0.85" stroke="#fff1c2" stroke-width="2"/>`
      : `<ellipse cx="${X(c.f)}" cy="${Y(c.s)}" rx="${z.zone.rx * sc}" ry="${z.zone.rz * sc}" fill="#ffffff" fill-opacity="0.06" stroke="rgba(255,255,255,0.35)" stroke-width="1" stroke-dasharray="3 3"/>`
  }
  for (const z of sorted) {
    const c = toOwn(z.zone.x, z.zone.z)
    const me = z.index === mine
    out += `<circle cx="${X(c.f)}" cy="${Y(c.s)}" r="${me ? (keeper ? 6.5 : 9) : 7.5}" fill="${me ? '#ffd166' : '#7fd0ff'}" stroke="#0b1a33" stroke-width="1"/>`
    out += `<text x="${X(c.f)}" y="${Y(c.s) + (me ? 3.3 : 2.8)}" font-size="${me ? (keeper ? 7 : 8.5) : 7}" font-weight="800" text-anchor="middle" fill="#0b1a33">${esc(tr(z.label))}</text>`
  }
  out += `<circle cx="${X(ball.f)}" cy="${Y(ball.s)}" r="3.6" fill="#fff" stroke="#000" stroke-width="0.8"/>`
  out += `</svg>`
  return out
}

export class ZoneIntro {
  private shown = false

  constructor(
    private readonly el: HTMLElement,
    private readonly onClose: () => void,
  ) {
    el.addEventListener('click', (e) => {
      const t = e.target as HTMLElement
      if (t.closest('[data-zioff]')) {
        try {
          store.setItem(KEY, '1')
        } catch {
          // Not kept: it shows again next time.
        }
        this.onClose()
      } else if (t.closest('[data-ziclose]')) this.onClose()
    })
    // Clicking the panel must not also pass or shoot.
    el.addEventListener('mousedown', (e) => e.stopPropagation())
  }

  get visible(): boolean {
    return this.shown
  }

  /** The user asked not to see it again. */
  get off(): boolean {
    try {
      return store.getItem(KEY) === '1'
    } catch {
      return false
    }
  }

  show(m: Match, device: Device): void {
    const me = m.players[m.mySlot]
    if (!me) return
    const fwd = attacksPositive(me.team, m.team0AttacksPositive) ? 1 : -1
    const toOwn = (x: number, z: number) => ({ f: x * fwd, s: -z * fwd })
    const keeper = me.role === 'GK'
    // Own coordinates to the world: f metres up the field, s metres to the left.
    const world = (f: number, side: number) => ({ x: f * fwd, z: -side * fwd })
    // Field players: with the ball on the other team's half, without it on the own half (a little
    // to the right, so the ball does not hide a player). The keeper: the ball far away, and the
    // ball at the edge of the circle, off to one side.
    const spot = PITCH.halfL * 0.3
    const near = { f: -PITCH.halfL + PITCH.circleR * 0.85, s: PITCH.circleR * 0.5 }
    const balls = keeper ? [{ f: spot, s: -3 }, near] : [{ f: spot, s: -3 }, { f: -spot, s: -3 }]
    const owned = keeper ? [false, false] : [true, false]
    const [a, b] = balls.map((ball, i) => {
      const w = world(ball.f, ball.s)
      return fieldSvg(teamZones(m, me.team, owned[i], w.x, w.z), me.index, ball, toOwn)
    })
    const caption = keeper
      ? [tr('<b>Bal ver weg</b> · een stap voor je doel'), tr('<b>Bal bij je cirkel</b> · stap mee')]
      : [tr('<b>Wij hebben de bal</b> · schuif mee op'), tr('<b>Zij hebben de bal</b> · zak terug')]
    const explain = keeper
      ? tr('Het <b>goud</b> is jouw plek: een stap voor je doel, op de lijn tussen de bal en het midden van je doel (de stippellijn). Zo is je doel voor de schutter het kleinst. Tijdens de wedstrijd is die plek op het veld <b>een tintje donkerder</b> en schuift ze mee met de bal. Blijf in je cirkel.')
      : tr('Het <b>goud</b> is waar jij ongeveer hoort te staan. Tijdens de wedstrijd is die zone op het veld <b>een tintje donkerder</b>: ze schuift mee met de bal, verder op als je ploeg de bal heeft en terug als de bal verloren is. Blijf in je zone, dan staat de ploeg goed verdeeld.')
    const name = POSITION_NAME[me.label] ?? me.label
    const touch = device === 'touch' || (device !== 'gamepad' && document.body.classList.contains('touch'))
    const hint = touch ? '' : device === 'gamepad' ? tr('A: spelen') : tr('Enter: spelen')
    this.el.innerHTML = `
      <h2>${tr('Positiespel')}</h2>
      <div class="zihead"><b>${esc(name)}</b><span>#${me.number} ${esc(me.name)}</span></div>
      <div class="zifields">
        <figure><figcaption>${caption[0]}</figcaption>${a}</figure>
        <figure><figcaption>${caption[1]}</figcaption>${b}</figure>
      </div>
      <div class="zilegend"><span><i class="mine"></i>${tr('Jouw zone')}</span><span><i class="mate"></i>${tr('Ploegmaats')}</span><span><i class="ball"></i>${tr('Bal')}</span><span>${tr('Aanval →')}</span></div>
      <p>${explain}</p>
      <div class="actions"><button class="primary" data-ziclose>${tr('Spelen')}</button><button class="secondary" data-zioff>${tr('Niet meer tonen')}</button></div>
      ${hint ? `<div class="fthint">${hint}</div>` : ''}`
    this.el.classList.add('show')
    this.shown = true
  }

  hide(): void {
    if (!this.shown) return
    this.el.classList.remove('show')
    this.shown = false
  }
}
