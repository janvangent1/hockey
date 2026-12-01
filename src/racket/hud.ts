/**
 * Tennis and padel on screen: the scoreboard (games and points, a dot for who serves), big
 * messages ("UIT", "GAME GANTOISE", ...), the controls, and what to press at the end.
 */
import type { Device } from '../sim/types'
import type { OpponentTeam } from '../sim/teams'
import { FULL_CHARGE, type RacketGame } from './sim'

export class RacketHud {
  private readonly root: HTMLElement
  private readonly rows: { serve: HTMLElement; games: HTMLElement; pts: HTMLElement }[] = []
  private readonly msg: HTMLElement
  private readonly hint: HTMLElement
  private readonly end: HTMLElement
  private lastMsg = ''
  private readonly power: HTMLElement
  private readonly fill: HTMLElement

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
      <div class="rpower"><span>KRACHT</span><div class="rtrack"><div class="rfill"></div></div></div>
      <div class="rend"></div>
      <div class="rhint"></div>
      <button class="rpause" title="Pauze (Esc)"><span></span><span></span></button>`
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
    const pause = this.root.querySelector('.rpause') as HTMLElement
    // Not a swing: the press must not reach the game.
    pause.addEventListener('pointerdown', (e) => e.stopPropagation())
    pause.addEventListener('click', () => onPause())
  }

  show(game: RacketGame, opponent: OpponentTeam): void {
    this.root.classList.add('on')
    ;(this.root.querySelector('[data-rtitle]') as HTMLElement).textContent = `${game.sport === 'tennis' ? 'TENNIS' : 'PADEL'} · eerste tot ${game.target} games`
    ;(this.root.querySelector('[data-rname0]') as HTMLElement).textContent = game.doubles ? 'GANTOISE (jij + partner)' : 'GANTOISE (jij)'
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
    const text = shown?.text ?? ''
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
      const again = device === 'gamepad' ? 'A' : device === 'touch' ? 'tik op de groene knop' : 'Enter of spatie'
      const menu = device === 'gamepad' ? 'Start' : device === 'touch' ? 'de pauzeknop' : 'Esc'
      const next = canRestart ? `${again}: nog een wedstrijd · ${menu}: menu` : 'Wachten tot de maker van de kamer een nieuwe wedstrijd start'
      this.end.innerHTML = `<b>${game.winner === local ? 'Gewonnen!' : 'Verloren'}</b> ${game.games[0]} – ${game.games[1]}<small>${next}</small>`
    }
    const myServe = game.phase === 'serve' && game.server === game.me
    // As in Mario Tennis: press early, hold for power, the stick runs and aims; the hit comes by itself.
    if (device === 'gamepad') this.hint.innerHTML = myServe ? '<b>A</b>: bal opgooien · nog eens <b>A</b> als hij bovenaan is · stick: richten' : 'Stick: lopen en richten · druk vroeg op <b>A</b> (<b>B</b> = lob), hou in voor meer kracht · de slag gaat vanzelf'
    else if (device === 'touch') this.hint.innerHTML = myServe ? 'SLAAN: bal opgooien · nog eens SLAAN als hij bovenaan is' : 'Joystick: lopen en richten · druk vroeg op SLAAN of LOB, hou in voor meer kracht'
    else this.hint.innerHTML = myServe ? '<b>Spatie</b>: bal opgooien · nog eens <b>Spatie</b> als hij bovenaan is · pijltjes: richten' : 'Pijltjes of ZQSD: lopen en richten · druk vroeg op <b>Spatie</b> (<b>J</b> = lob), hou in voor meer kracht · de slag gaat vanzelf'
  }

  dispose(): void {
    this.root.remove()
  }
}
