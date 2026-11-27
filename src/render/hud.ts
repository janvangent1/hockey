import type { Match } from '../sim/match'
import { PITCH } from '../sim/pitch'
import type { Device } from '../sim/types'
import { DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyId } from '../sim/difficulty'
import { VENUES, VENUE_ORDER, type VenueId } from './world'
import { css, OPPONENTS, OPPONENT_ORDER, type OpponentId } from '../sim/teams'
import { QUALITY_LABEL, type Quality } from './post'

const KEYBOARD = [
  'WASD lopen',
  'Shift sprinten (beperkt!)',
  'Pijltjes richten',
  'K passen — tik zacht, houd in voor hard',
  'J schieten — houd in voor kracht',
  'Spatie (inhouden) bal optillen',
  'L tackelen',
  'Q / Tab andere speler',
  'C camera (3 standpunten)',
  'Esc menu',
]
const PAD = [
  'Linkerstick lopen',
  'RT sprinten (beperkt!)',
  'Rechterstick richten',
  'A passen — tik zacht, houd in voor hard',
  'X schieten — houd in voor kracht',
  'LT bal optillen',
  'B tackelen',
  'LB andere speler',
  'RB camera',
  'Start menu',
]

export type MenuMode = 'start' | 'pause'

export interface MenuHandlers {
  onSelect(id: DifficultyId): void
  onVenue(id: VenueId): void
  onOpponent(id: OpponentId): void
  onQuality(q: Quality): void
  onPause(): void
  onStart(): void
  onResume(): void
}

export class Hud {
  private readonly root: HTMLElement
  private readonly clock: HTMLElement
  private readonly quarter: HTMLElement
  private readonly home: HTMLElement
  private readonly away: HTMLElement
  private readonly level: HTMLElement
  private readonly status: HTMLElement
  private readonly num: HTMLElement
  private readonly name: HTMLElement
  private readonly role: HTMLElement
  private readonly hints: HTMLElement
  private readonly banner: HTMLElement
  private readonly bannerText: HTMLElement
  private readonly power: HTMLElement
  private readonly powerLabel: HTMLElement
  private readonly fill: HTMLElement
  private readonly liftFill: HTMLElement
  private readonly liftHint: HTMLElement
  private readonly map: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private readonly menu: HTMLElement
  private readonly options: HTMLElement[]
  private readonly venues: HTMLElement[]
  private readonly opps: HTMLElement[]
  private readonly quals: HTMLElement[]
  private readonly awayName: HTMLElement
  private readonly oppName: HTMLElement
  private readonly scorer: HTMLElement
  private readonly resume: HTMLElement
  private readonly startBtn: HTMLElement
  private lastBanner = ''
  private readonly bench: HTMLElement
  private readonly subToast: HTMLElement
  private readonly subText: HTMLElement
  private lastBench = ''
  private readonly stamina: HTMLElement
  private readonly staminaFill: HTMLElement

  constructor(parent: HTMLElement, handlers: MenuHandlers) {
    const cards = DIFFICULTY_ORDER.map((id) => {
      const d = DIFFICULTIES[id]
      return `<button class="diff" data-diff="${id}"><span class="dname">${d.label}</span><span class="dblurb">${d.blurb}</span></button>`
    }).join('')
    const venues = VENUE_ORDER.map((id) => {
      const v = VENUES[id]
      return `<button class="diff venue" data-venue="${id}"><span class="dname">${v.label}</span><span class="dblurb">${v.blurb}</span></button>`
    }).join('')
    const opponents = OPPONENT_ORDER.map((id) => {
      const o = OPPONENTS[id]
      return `<button class="diff opp" data-opp="${id}"><span class="kit" style="background:${css(o.shirt)};border-color:${css(o.trim)}"></span><span class="dname">${o.name}</span></button>`
    }).join('')
    const qualities = (['mooi', 'snel'] as Quality[]).map((q) => {
      const l = QUALITY_LABEL[q]
      return `<button class="diff qual" data-qual="${q}"><span class="dname">${l.label}</span><span class="dblurb">${l.blurb}</span></button>`
    }).join('')
    parent.innerHTML = `
      <canvas class="view"></canvas>
      <div id="hud">
        <div class="scoreboard">
          <div class="sb-team home"><span class="bar"></span><span class="abbr">GAN</span><span class="score" data-home>0</span></div>
          <div class="sb-team away"><span class="score" data-away>0</span><span class="abbr" data-awayname>LEE</span><span class="bar"></span></div>
          <div class="sb-clock"><span data-q></span><span data-clock></span></div>
        </div>
        <div class="level" data-level></div>
        <div class="bench" data-bench></div>
        <div class="subtoast" data-subtoast><b>WISSEL</b><span data-subtext></span></div>
        <div class="status" data-status></div>
        <div class="playercard">
          <span class="num" data-num>7</span>
          <span class="name" data-name></span>
          <span class="role" data-role></span>
          <div class="stamina" data-stamina><div class="sfill"></div><span>UITGEPUT</span></div>
        </div>
        <button class="pausebtn" data-pause title="Pauze (Esc)"><span></span><span></span></button>
        <canvas class="minimap" width="240" height="144"></canvas>
        <div class="power">
          <div class="prow"><span class="plabel" data-plabel>SCHOT</span><div class="track"><div class="fill"></div></div></div>
          <div class="prow lift"><span class="plabel">HOOGTE</span><div class="track"><div class="lfill"></div></div><span class="lhint" data-lhint>houd Spatie in</span></div>
        </div>
        <div class="hints" data-hints></div>
        <div class="banner" data-banner><div class="stripe"></div><span data-banner-text></span><em data-scorer></em></div>
      </div>
      <div id="menu">
        <div class="card">
          <div class="kicker">GANTOISE <span>tegen</span> <b data-oppname>RODE LEEUWEN</b> · 8 tegen 8</div>
          <h1>VELDHOCKEY</h1>
          <div class="pick">Kies de moeilijkheid</div>
          <div class="diffs">${cards}</div>
          <div class="pick">Tegenstander</div>
          <div class="diffs four">${opponents}</div>
          <div class="pick">Terrein</div>
          <div class="diffs two">${venues}</div>
          <div class="pick">Beeldkwaliteit</div>
          <div class="diffs two">${qualities}</div>
          <div class="actions">
            <button class="primary" data-start>Start wedstrijd</button>
            <button class="secondary" data-resume>Verder spelen</button>
          </div>
          <p class="help">← → of 1 / 2 / 3 moeilijkheid · T tegenstander · V terrein · G beeldkwaliteit · Enter om te starten · Controller: stick, LB/RB terrein, A</p>
          <p class="help">Passen: <b>tik</b> K / A voor een zachte pass, <b>houd in</b> voor een harde, lange pass. Houd <b>Spatie</b> / <b>LT</b> in tijdens het opladen om de bal op te tillen.</p>
          <p class="help">Andere speler: <b>Q</b> / <b>Tab</b> / <b>LB</b> — nog eens drukken voor de volgende ploegmaat.</p>
          <p class="help">Wissels gebeuren vanzelf bij een onderbreking (na een goal, bal uit, …).</p>
        </div>
      </div>`
    this.root = parent
    const q = (s: string) => parent.querySelector(s) as HTMLElement
    this.clock = q('[data-clock]')
    this.quarter = q('[data-q]')
    this.home = q('[data-home]')
    this.away = q('[data-away]')
    this.level = q('[data-level]')
    this.bench = q('[data-bench]')
    this.stamina = q('[data-stamina]')
    this.staminaFill = q('.sfill')
    this.subToast = q('[data-subtoast]')
    this.subText = q('[data-subtext]')
    this.status = q('[data-status]')
    this.num = q('[data-num]')
    this.name = q('[data-name]')
    this.role = q('[data-role]')
    this.hints = q('[data-hints]')
    this.banner = q('[data-banner]')
    this.bannerText = q('[data-banner-text]')
    this.power = q('.power')
    this.powerLabel = q('[data-plabel]')
    this.fill = q('.fill')
    this.liftFill = q('.lfill')
    this.liftHint = q('[data-lhint]')
    this.map = q('.minimap') as HTMLCanvasElement
    const ctx = this.map.getContext('2d')
    if (!ctx) throw new Error('minimap')
    this.ctx = ctx
    this.menu = q('#menu')
    this.resume = q('[data-resume]')
    this.startBtn = q('[data-start]')
    this.options = Array.from(parent.querySelectorAll('[data-diff]')) as HTMLElement[]
    for (const el of this.options) {
      el.addEventListener('click', () => handlers.onSelect(el.dataset.diff as DifficultyId))
      el.addEventListener('dblclick', () => handlers.onStart())
    }
    this.quals = Array.from(parent.querySelectorAll('[data-qual]')) as HTMLElement[]
    for (const el of this.quals) el.addEventListener('click', () => handlers.onQuality(el.dataset.qual as Quality))
    this.opps = Array.from(parent.querySelectorAll('[data-opp]')) as HTMLElement[]
    for (const el of this.opps) el.addEventListener('click', () => handlers.onOpponent(el.dataset.opp as OpponentId))
    this.awayName = q('[data-awayname]')
    this.oppName = q('[data-oppname]')
    this.scorer = q('[data-scorer]')
    this.venues = Array.from(parent.querySelectorAll('[data-venue]')) as HTMLElement[]
    for (const el of this.venues) el.addEventListener('click', () => handlers.onVenue(el.dataset.venue as VenueId))
    const pause = q('[data-pause]')
    pause.addEventListener('mousedown', (e) => e.stopPropagation())
    pause.addEventListener('click', () => handlers.onPause())
    this.startBtn.addEventListener('click', () => handlers.onStart())
    this.resume.addEventListener('click', () => handlers.onResume())
  }

  canvas(): HTMLCanvasElement {
    return this.root.querySelector('canvas.view') as HTMLCanvasElement
  }

  selectQuality(q: Quality): void {
    for (const el of this.quals) el.classList.toggle('on', el.dataset.qual === q)
  }

  selectOpponent(id: OpponentId): void {
    const o = OPPONENTS[id]
    for (const el of this.opps) el.classList.toggle('on', el.dataset.opp === id)
    this.awayName.textContent = o.short
    this.oppName.textContent = o.name.toUpperCase()
    // Team colour used by the scoreboard bar and the away goal banner.
    document.documentElement.style.setProperty('--harbour', css(o.shirt))
    document.documentElement.style.setProperty('--harbour-text', o.number)
  }

  selectVenue(id: VenueId): void {
    for (const el of this.venues) el.classList.toggle('on', el.dataset.venue === id)
  }

  showMenu(mode: MenuMode, selected: DifficultyId): void {
    this.menu.style.display = 'flex'
    this.resume.style.display = mode === 'pause' ? 'inline-block' : 'none'
    this.startBtn.textContent = mode === 'pause' ? 'Opnieuw beginnen' : 'Start wedstrijd'
    this.select(selected)
  }

  hideMenu(): void {
    this.menu.style.display = 'none'
  }

  select(id: DifficultyId): void {
    for (const el of this.options) el.classList.toggle('on', el.dataset.diff === id)
  }

  update(match: Match, device: Device, padConnected: boolean): void {
    const secs = Math.ceil(match.clock)
    const m = Math.floor(secs / 60)
    const s = secs % 60
    this.quarter.textContent = `Q${match.quarter}`
    this.clock.textContent = `${m}:${s.toString().padStart(2, '0')}`
    this.home.textContent = String(match.score[0])
    this.away.textContent = String(match.score[1])
    this.level.textContent = match.difficulty.label.toUpperCase()
    const bench = match.bench.map((b) => `<span><i>${b.number}</i>${b.name}</span>`).join('')
    if (bench !== this.lastBench) {
      this.lastBench = bench
      this.bench.innerHTML = bench ? `<b>BANK</b>${bench}` : ''
    }
    const showSub = match.subNotice !== '' && match.time - match.subNoticeAt < 4
    this.subToast.classList.toggle('show', showSub)
    if (showSub) this.subText.textContent = match.subNotice
    const status = match.hudStatus()
    this.status.style.display = status ? 'block' : 'none'
    this.status.textContent = status
    const player = match.players[match.controlled]
    this.num.textContent = String(player.number)
    this.name.textContent = player.name.toUpperCase()
    this.role.textContent = player.label
    this.staminaFill.style.width = `${Math.round(player.stamina * 100)}%`
    this.stamina.classList.toggle('low', player.stamina < 0.3)
    this.stamina.classList.toggle('tired', player.exhausted > 0)
    const lines = device === 'gamepad' ? PAD : KEYBOARD
    const extra = padConnected && device === 'keyboard' ? 'Controller verbonden' : ''
    this.hints.innerHTML = [extra, ...lines].filter(Boolean).map((l) => `<div>${l}</div>`).join('')

    const banner = match.banner()
    if (banner !== this.lastBanner) {
      this.lastBanner = banner
      this.banner.classList.remove('show', 'home', 'away')
      if (banner) {
        void this.banner.offsetWidth // restart the CSS animation
        this.banner.classList.add('show')
        if (match.phase === 'goal') this.banner.classList.add(match.goalTeam === 0 ? 'home' : 'away')
      }
      this.bannerText.textContent = match.phase === 'goal' ? 'GOAL!' : banner.toUpperCase()
      this.scorer.textContent = match.phase === 'goal' && match.scorer ? `${match.scorer} scoort voor ${match.teamName(match.goalTeam)}!` : ''
    }

    const charging = match.charging || match.passCharging
    this.power.classList.toggle('show', charging)
    this.power.classList.toggle('pass', match.passCharging)
    this.powerLabel.textContent = match.passCharging ? 'PASS' : 'SCHOT'
    const value = match.charging ? match.shotPower : match.passPower
    this.fill.style.width = `${Math.round(value * 100)}%`
    this.liftFill.style.width = `${Math.round(match.lift * 100)}%`
    this.liftHint.textContent = match.lift > 0.02 ? (match.lift > 0.6 ? 'hoog' : 'opgetild') : device === 'gamepad' ? 'LT' : 'houd Spatie in'
    this.drawMap(match)
  }

  private drawMap(match: Match): void {
    const ctx = this.ctx
    const w = this.map.width
    const h = this.map.height
    ctx.clearRect(0, 0, w, h)
    const pad = 10
    const xOf = (x: number) => ((x + PITCH.halfL) / PITCH.length) * (w - pad * 2) + pad
    const yOf = (z: number) => ((PITCH.halfW - z) / PITCH.width) * (h - pad * 2) + pad
    ctx.fillStyle = 'rgba(31, 98, 184, 0.75)'
    ctx.fillRect(xOf(-PITCH.halfL), yOf(PITCH.halfW), xOf(PITCH.halfL) - xOf(-PITCH.halfL), yOf(-PITCH.halfW) - yOf(PITCH.halfW))
    ctx.strokeStyle = 'rgba(255,255,255,0.8)'
    ctx.lineWidth = 1
    ctx.strokeRect(xOf(-PITCH.halfL), yOf(PITCH.halfW), xOf(PITCH.halfL) - xOf(-PITCH.halfL), yOf(-PITCH.halfW) - yOf(PITCH.halfW))
    ctx.beginPath()
    for (const x of [0, PITCH.halfL - 23, -PITCH.halfL + 23]) {
      ctx.moveTo(xOf(x), yOf(-PITCH.halfW))
      ctx.lineTo(xOf(x), yOf(PITCH.halfW))
    }
    ctx.stroke()
    for (const goalPositive of [true, false]) {
      ctx.beginPath()
      const goalX = goalPositive ? PITCH.halfL : -PITCH.halfL
      ctx.arc(xOf(goalX), yOf(0), (PITCH.circleR / PITCH.length) * (w - pad * 2), goalPositive ? Math.PI / 2 : -Math.PI / 2, goalPositive ? -Math.PI / 2 : Math.PI / 2, true)
      ctx.stroke()
    }
    for (const p of match.players) {
      const me = p.index === match.controlled
      ctx.fillStyle = p.team === 0 ? '#6cc0f0' : css(match.opponent.shirt)
      ctx.strokeStyle = me ? '#ffffff' : 'rgba(0,0,0,0.5)'
      ctx.lineWidth = me ? 2 : 1
      ctx.beginPath()
      ctx.arc(xOf(p.x), yOf(p.z), me ? 4 : 3, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    }
    ctx.fillStyle = '#ffffff'
    ctx.strokeStyle = '#000'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.arc(xOf(match.ball.x), yOf(match.ball.z), 2.6, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
  }
}
