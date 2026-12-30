/**
 * Tennis and padel on screen: the scoreboard (games and points, a dot for who serves), big
 * messages ("UIT", "GAME GANTOISE", ...), the controls, and what to press at the end.
 */
import type { Device } from '../sim/types'
import type { OpponentTeam } from '../sim/teams'
import { FULL_CHARGE, type RacketGame } from './sim'
import { t as tr, tm } from '../i18n/i18n'

export class RacketHud {
  private readonly root: HTMLElement
  private readonly rows: { serve: HTMLElement; games: HTMLElement; pts: HTMLElement }[] = []
  private readonly msg: HTMLElement
  private readonly hint: HTMLElement
  private readonly end: HTMLElement
  private lastMsg = ''
  private readonly power: HTMLElement
  private readonly fill: HTMLElement
  /** "SLAAN!": the moment to press, while the ball comes and nothing is pressed yet. */
  private readonly cue: HTMLElement
  /** A word about the last shot ("KNAL!", "RALLY 10!"), and the rally counter. */
  private readonly shout: HTMLElement
  private readonly rally: HTMLElement
  private lastShout: unknown = null

  /** `onPause`: the pause button (tablets and the mouse). */
  constructor(parent: HTMLElement, onPause: () => void) {
    this.root = document.createElement('div')
    this.root.className = 'rhud'
    this.root.innerHTML = `
      <div class="rscore">
        <div class="rtitle" data-rtitle></div>
        ${[0, 1].map((t) => `<div class="rrow t${t}"><span class="rserve"></span><span class="rname" data-rname${t}></span><span class="rgames"></span><span class="rpts"></span></div>`).join('')}
      </div>
      <div class="rmsg"></div>
      <div class="rshout"></div>
      <div class="rcue"></div>
      <div class="rrally"></div>
      <div class="rpower"><span>${tr('KRACHT')}</span><div class="rtrack"><div class="rfill"></div></div></div>
      <div class="rend"></div>
      <div class="rhint"></div>
      <button class="rpause" title="${tr('Pauze (Esc)')}"><span></span><span></span></button>`
    parent.appendChild(this.root)
    for (const t of [0, 1]) {
      const row = this.root.querySelector(`.rrow.t${t}`) as HTMLElement
      this.rows.push({
        serve: row.querySelector('.rserve') as HTMLElement,
        games: row.querySelector('.rgames') as HTMLElement,
        pts: row.querySelector('.rpts') as HTMLElement,
      })
    }
    this.msg = this.root.querySelector('.rmsg') as HTMLElement
    this.hint = this.root.querySelector('.rhint') as HTMLElement
    this.end = this.root.querySelector('.rend') as HTMLElement
    this.power = this.root.querySelector('.rpower') as HTMLElement
    this.fill = this.root.querySelector('.rfill') as HTMLElement
    this.cue = this.root.querySelector('.rcue') as HTMLElement
    this.shout = this.root.querySelector('.rshout') as HTMLElement
    this.rally = this.root.querySelector('.rrally') as HTMLElement
    const pause = this.root.querySelector('.rpause') as HTMLElement
    // Not a swing: the press must not reach the game.
    pause.addEventListener('pointerdown', (e) => e.stopPropagation())
    pause.addEventListener('click', () => onPause())
  }

  show(game: RacketGame, opponent: OpponentTeam): void {
    this.root.classList.add('on')
    ;(this.root.querySelector('[data-rtitle]') as HTMLElement).textContent = tr(game.sport === 'tennis' ? 'TENNIS · eerste tot {n} games' : 'PADEL · eerste tot {n} games', { n: game.target })
    ;(this.root.querySelector('[data-rname0]') as HTMLElement).textContent = game.doubles ? tr('GANTOISE (jij + partner)') : tr('GANTOISE (jij)')
    ;(this.root.querySelector('[data-rname1]') as HTMLElement).textContent = opponent.name.toUpperCase()
    this.lastMsg = ''
  }

  /** Online: the teams named after their players. */
  setNames(home: string, away: string): void {
    ;(this.root.querySelector('[data-rname0]') as HTMLElement).textContent = home.toUpperCase()
    ;(this.root.querySelector('[data-rname1]') as HTMLElement).textContent = away.toUpperCase()
  }

  hide(): void {
    this.root.classList.remove('on')
  }

  /** `canRestart`: false on an online guest's screen (the maker starts the next match). */
  update(game: RacketGame, device: Device, canRestart = true): void {
    const local = game.me.team
    for (const t of [0, 1] as const) {
      const r = this.rows[t]
      r.serve.classList.toggle('on', game.serveTeam === t)
      r.games.textContent = String(game.games[t])
      r.pts.textContent = game.pointText(t)
    }
    const shown = game.messageFor(local)
    const text = tm(shown?.text ?? '')
    if (text !== this.lastMsg) {
      this.lastMsg = text
      this.msg.textContent = text
      this.msg.classList.toggle('good', !!shown?.good)
      this.msg.classList.remove('pop')
      if (text) {
        void this.msg.offsetWidth
        this.msg.classList.add('pop')
      }
    }
    // Power meter: while a shot is prepared, or during the toss (how hard the serve would be now).
    const ch = game.charge
    const tossing = game.phase === 'serve' && game.me.toss !== null
    this.power.classList.toggle('on', ch !== null)
    if (ch) this.fill.style.width = `${Math.round((tossing ? game.servePower(game.me.toss as number) : Math.min(1, ch.t / FULL_CHARGE)) * 100)}%`
    const done = game.phase === 'done'
    this.end.classList.toggle('on', done)
    if (done) {
      const again = device === 'gamepad' ? 'A' : device === 'touch' ? tr('tik op de groene knop') : tr('Enter of spatie')
      const menu = device === 'gamepad' ? 'Start' : device === 'touch' ? tr('de pauzeknop') : 'Esc'
      const next = canRestart ? tr('{again}: nog een wedstrijd · {menu}: menu', { again, menu }) : tr('Wachten tot de maker van de kamer een nieuwe wedstrijd start')
      this.end.innerHTML = `<b>${game.winner === local ? tr('Gewonnen!') : tr('Verloren')}</b> ${game.games[0]} – ${game.games[1]}<small>${next}</small>`
    }
    const me = game.me
    const myServe = game.phase === 'serve' && game.server === me
    // Easy: the moment to let go (and the top of the toss), as a big word low in the middle.
    const key = device === 'gamepad' ? 'A' : device === 'touch' ? tr('SLAAN') : tr('SPATIE')
    const tossTop = myServe && me.toss !== null && Math.abs(me.toss - 0.56) < 0.14 && game.helpCues
    const cue = game.pressNow ? tr('NU!') : tossTop ? tr('NU {key}!', { key }) : ''
    if (this.cue.textContent !== cue) this.cue.textContent = cue
    this.cue.classList.toggle('on', cue !== '')
    // A word about the last shot or the rally, for a moment.
    const sh = game.shout
    if (sh && sh !== this.lastShout && game.time - sh.at < 0.5) {
      this.lastShout = sh
      this.shout.textContent = tm(sh.text)
      this.shout.classList.remove('pop')
      void this.shout.offsetWidth
      this.shout.classList.add('pop')
    }
    const rally = game.phase === 'rally' && game.rally >= 3 ? tr('RALLY {n}', { n: game.rally }) : ''
    if (this.rally.textContent !== rally) this.rally.textContent = rally
    this.rally.classList.toggle('on', rally !== '')
    // Run to the ball (the blue ring shows where, on easy and normal), hold the button to take the
    // racket back, let go when the ball is there. The stick aims while the racket is back.
    const ring = game.showsGuide && !me.auto
    const run = me.auto ? tr('Je loopt vanzelf') : device === 'touch' ? tr(ring ? 'Joystick: lopen naar de blauwe ring' : 'Joystick: lopen') : device === 'gamepad' ? tr(ring ? 'Stick: lopen naar de blauwe ring' : 'Stick: lopen') : tr(ring ? 'Pijltjes of ZQSD: lopen naar de blauwe ring' : 'Pijltjes of ZQSD: lopen')
    if (device === 'gamepad') this.hint.innerHTML = myServe ? tr('<b>A</b>: bal opgooien · nog eens <b>A</b> als hij bovenaan is · stick: richten') : `${run} · ${tr('hou <b>A</b> in om uit te halen, <b>laat los</b> als de bal er is (<b>B</b> = lob) · stick richt')}`
    else if (device === 'touch') this.hint.innerHTML = myServe ? tr('SLAAN: bal opgooien · nog eens SLAAN als hij bovenaan is') : `${run} · ${tr('hou SLAAN (of LOB) in om uit te halen, laat los als de bal er is')}`
    else this.hint.innerHTML = myServe ? tr('<b>Spatie</b>: bal opgooien · nog eens <b>Spatie</b> als hij bovenaan is · pijltjes: richten') : `${run} · ${tr('hou <b>Spatie</b> in om uit te halen, <b>laat los</b> als de bal er is (<b>J</b> = lob) · pijltjes richten')}`
  }

  dispose(): void {
    this.root.remove()
  }
}
