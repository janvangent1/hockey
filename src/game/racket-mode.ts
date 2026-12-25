import type { Object3D } from 'three'
import { muteEdges } from '../input/controls'
import { MODE, setGameMode } from '../sim/pitch'
import { OPPONENTS } from '../sim/teams'
import type { DifficultyId } from '../sim/difficulty'
import { emptyActions, type InputActions } from '../sim/types'
import { RACKET_LEVELS, RacketGame, type RacketEvent, type RacketSnapshot, type Sport } from '../racket/sim'
import { RacketView } from '../racket/view'
import { RacketHud } from '../racket/hud'
import { RacketSound } from '../racket/sound'
import { againstComputer, reportEvent, type RoomView } from '../net/net'
import { teamName } from '../net/lobby'
import type { Game } from './context'
import type { Online } from './online'

const STEP = 1 / 60

interface Current {
  sport: Sport
  game: RacketGame
  view: RacketView
  /** What it hid of the hockey match, to show again afterwards. */
  hidden: { o: Object3D; visible: boolean }[]
  /** Online: this screen's role, and which player each member of the room steers. */
  online: { role: 'host' | 'guest'; players: Map<string, number> } | null
}

/**
 * Tennis and padel on the ground's real courts, alone against the computer or online. While one
 * is on, the hockey match stands still and is hidden.
 */
export class RacketMode {
  private readonly hud: RacketHud
  private sound: RacketSound | null = null
  current: Current | null = null
  /** Online maker: each guest's latest controls, by player (presses kept until used). */
  private readonly remotes = new Map<number, InputActions>()
  /** Maker: events since the last picture sent. */
  private readonly out: RacketEvent[] = []
  /** Guest: the newest picture not yet shown. */
  incoming: RacketSnapshot | null = null
  private sendClock = 0
  /** Guest: presses since the last controls sent (a short tap must not get lost between sends). */
  private tapPass = false
  private tapShoot = false
  /** Set when tennis/padel switched the world from the hall to the outdoor ground. */
  private leftHall = false
  private acc = 0
  /** Online play (set once both exist). */
  online!: Online

  constructor(private readonly g: Game) {
    this.hud = new RacketHud(g.app, () => {
      if (this.current && g.menuMode === null) g.openPause()
    })
  }

  get active(): boolean {
    return this.current !== null
  }

  /** Start tennis or padel on one of the ground's real courts. */
  start(sport: Sport, online: { role: 'host' | 'guest'; players: Map<string, number>; level: DifficultyId; games: number } | null = null): void {
    const g = this.g
    if (this.online.playing && !online) return
    this.end()
    // The courts lie round the outdoor ground: leave the hall for it if needed.
    if (MODE.indoor) {
      setGameMode('outdoor')
      g.rebuildWorld(OPPONENTS[g.settings.opponent])
      this.leftHall = true
    }
    const spots = g.world().courts[sport]
    // Tennis: the left court of the row behind the second pitch; padel: the middle court.
    const spot = sport === 'tennis' ? (spots[4] ?? spots[0]) : (spots[1] ?? spots[0])
    if (!spot) return
    const game = new RacketGame(sport, RACKET_LEVELS[online?.level ?? g.settings.difficulty], online?.games ?? g.settings.racketGames)
    if (online) {
      // People steer their own players; the computer plays the rest (partners, or the other side).
      game.setHumans([...online.players.values()])
      game.meIndex = online.players.get(this.online.id) ?? 0
    }
    // Running by itself (the default) or steered, as chosen in the menu.
    game.setAutoRun(game.meIndex, g.settings.racketAuto)
    const view = new RacketView(g.scene, game, spot, g.bodyTemplate(), OPPONENTS[g.settings.opponent])
    // The hockey players, umpires and ball stand still meanwhile: hide them.
    const root = g.world().root
    const hidden = g.scene.children.filter((o) => o !== root && o !== view.root).map((o) => ({ o, visible: o.visible }))
    for (const h of hidden) h.o.visible = false
    this.current = { sport, game, view, hidden, online: online ? { role: online.role, players: online.players } : null }
    this.acc = 0
    this.remotes.clear()
    this.out.length = 0
    this.incoming = null
    g.app.classList.add('racket')
    g.touch.setRacket(true)
    this.hud.show(game, OPPONENTS[g.settings.opponent])
    g.warmUp()
    g.closeMenu()
    g.fullscreen.again()
    if (!online) reportEvent({ type: `${sport}_start`, difficulty: g.settings.difficulty })
  }

  /**
   * Online tennis or padel starts: each member gets a player. Gantoise's members take the near
   * side's players in join order, the others the far side's. Tennis: one each side. Padel: two each
   * side; whoever is alone on a side gets a computer partner.
   */
  beginOnline(room: RoomView, role: 'host' | 'guest'): void {
    const sport: Sport = room.game === 'padel' ? 'padel' : 'tennis'
    const players = new Map<string, number>()
    for (const team of [0, 1] as const) {
      room.members.filter((m) => m.team === team).forEach((m, k) => {
        if (sport === 'tennis' && k > 0) return
        players.set(m.id, sport === 'tennis' ? team : team * 2 + Math.min(k, 1))
      })
    }
    // Together against the computer (also a teams room where everyone picked Gantoise): its level;
    // otherwise the computer partners play at 'normal'.
    const computer = againstComputer(room)
    const level: DifficultyId = computer ? room.difficulty : 'normal'
    this.start(sport, { role, players, level, games: 4 })
    if (this.current) {
      const names = (team: 0 | 1) => (computer && team === 1 ? (OPPONENTS[room.opponent]?.name ?? 'Computer') : teamName(room.members, team))
      this.hud.setNames(names(0), names(1))
    }
  }

  /** Maker: a guest's controls arrived (for their player). */
  input(from: string, data: Record<string, unknown>): void {
    const idx = this.current?.online?.players.get(from)
    if (idx === undefined) return
    const before = this.remotes.get(idx)
    const a = emptyActions()
    a.moveX = Number(data.mx) || 0
    a.moveY = Number(data.my) || 0
    a.passHeld = data.ph === 1
    a.shootHeld = data.sh === 1
    // A press stays until a step has used it.
    a.pass = data.p === 1 || (before?.pass ?? false)
    a.shoot = data.s === 1 || (before?.shoot ?? false)
    a.menu = false
    this.remotes.set(idx, a)
    // Each person chose for themselves whether their player runs by itself.
    this.current?.game.setAutoRun(idx, data.au !== 0)
  }

  /** Someone left an online match: the computer takes over their player (maker only). */
  dropPlayer(id: string): void {
    const idx = this.current?.online?.players.get(id)
    if (idx === undefined || this.current?.online?.role !== 'host') return
    this.current.game.players[idx].human = false
    this.remotes.delete(idx)
  }

  /** Stop tennis/padel and bring the hockey match back (and the hall, if it was left for the courts). */
  end(): void {
    const r = this.current
    if (!r) return
    const g = this.g
    this.sound?.stop()
    r.view.dispose()
    for (const h of r.hidden) h.o.visible = h.visible
    this.current = null
    g.app.classList.remove('racket')
    g.touch.setRacket(false)
    this.hud.hide()
    if (this.leftHall && g.settings.mode === 'indoor') {
      setGameMode('indoor')
      g.rebuildWorld(OPPONENTS[g.settings.opponent])
    }
    this.leftHall = false
  }

  /** From the tennis/padel pause menu (or the end of a match) back to the start menu. */
  quit(): void {
    const sport = this.current?.sport
    this.end()
    this.g.showStart(sport)
  }

  frame(dt: number, actions: InputActions): void {
    const r = this.current
    if (!r) return
    const g = this.g
    const game = r.game
    g.touch.setVisible(g.menuMode === null)
    if (r.online?.role === 'guest') return this.guestFrame(dt, actions)
    const online = r.online?.role === 'host'
    if (g.menuMode !== null && !online) g.menuInput(actions)
    else if (game.phase === 'done') {
      if (g.menuMode !== null) g.menuInput(actions)
      // Match over: again, or back to the menu.
      else if (actions.menu) return online ? g.openPause() : this.quit()
      // Again (online: the maker starts the next match for everyone).
      else if (actions.pass) return online && this.online.mp ? this.beginOnline(this.online.mp.room, 'host') : this.start(r.sport)
    } else {
      if (g.menuMode !== null) g.menuInput(actions)
      else if (actions.menu) g.openPause()
      // Online the match goes on while the menu is open: the others keep playing.
      let input = g.menuMode !== null ? emptyActions() : g.swallowButtons(actions)
      this.acc += dt
      let guard = 0
      while (this.acc >= STEP && guard < 5) {
        game.step(STEP, input, online ? this.remotes : undefined)
        input = muteEdges(input)
        if (online) {
          for (const e of game.events) this.out.push(e)
          // The guests' presses have been used.
          for (const a of this.remotes.values()) a.pass = a.shoot = false
        }
        this.acc -= STEP
        guard++
        const dev = g.controls.lastDevice
        this.sound ??= new RacketSound(g.sound)
        this.sound.onEvents(game.events, game)
        const local = game.me.team
        for (const e of game.events) {
          if (e.kind === 'hit' && e.team === local) g.haptics.buzz(dev, [[60, 0.35]])
          else if (e.kind === 'match' && e.team === local) {
            g.haptics.buzz(dev, [[150, 1], [150, 1], [220, 1]])
            // Alone against the computer: a sticker for the album.
            if (!r.online) g.earn([`${r.sport}-win`])
          }
          else if (e.kind === 'point' && e.team !== local) g.haptics.buzz(dev, [[140, 0.8]])
        }
      }
    }
    const mp = this.online.mp
    if (online && mp) {
      // About 20 pictures a second to the others.
      this.sendClock += dt
      if (this.sendClock >= 0.05) {
        this.sendClock = 0
        const snap = game.makeSnapshot(this.out.splice(0))
        for (const id of mp.seats.slice(1)) if (!mp.left.has(id)) this.online.sendTo(id, { rs: snap })
      }
    }
    this.draw(dt)
  }

  /** Online guest: send the controls, show the maker's pictures, and let the ball fly on in between. */
  private guestFrame(dt: number, actions: InputActions): void {
    const r = this.current
    const mp = this.online.mp
    if (!r || !mp) return
    const g = this.g
    if (g.menuMode !== null) g.menuInput(actions)
    else if (actions.menu) g.openPause()
    const a = g.menuMode !== null ? emptyActions() : g.swallowButtons(actions)
    this.tapPass ||= a.pass
    this.tapShoot ||= a.shoot
    this.sendClock += dt
    if (this.sendClock >= 1 / 30) {
      this.sendClock = 0
      this.online.sendTo(mp.seats[0], { ri: { mx: a.moveX, my: a.moveY, p: this.tapPass ? 1 : 0, s: this.tapShoot ? 1 : 0, ph: a.passHeld ? 1 : 0, sh: a.shootHeld ? 1 : 0, au: g.settings.racketAuto ? 1 : 0 } })
      this.tapPass = this.tapShoot = false
    }
    if (this.incoming) {
      r.game.applySnapshot(this.incoming)
      this.incoming = null
    } else r.game.coast(dt)
    this.draw(dt)
  }

  /** Sounds, vibration, players, camera and scoreboard for the tennis/padel match on screen. */
  private draw(dt: number): void {
    const r = this.current
    if (!r) return
    const g = this.g
    // (Alone and as maker the sounds follow each step; a guest hears the events of the pictures.)
    if (r.online?.role === 'guest') {
      this.sound ??= new RacketSound(g.sound)
      this.sound.onEvents(r.game.events, r.game)
    }
    g.haptics.watch(g.controls.lastDevice)
    r.view.update(dt)
    r.view.updateCamera(g.camera.camera, dt)
    g.world().update(dt, g.match, g.camera.camera)
    this.hud.update(r.game, g.controls.lastDevice, r.online?.role !== 'guest')
  }
}
