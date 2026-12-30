import { reportEvent } from '../net/net'
import type { Announcer } from '../render/announcer'
import { GLOW, loadGlowFlag } from '../render/glow'
import type { Hud, MenuTab } from '../render/hud'
import type { Replay } from '../render/replay'
import { category, setCategory, type CategoryId } from '../sim/category'
import { DIFFICULTIES, DIFFICULTY_ORDER, VERSUS, type DifficultyId } from '../sim/difficulty'
import type { Match } from '../sim/match'
import { MODE, setGameMode, type GameMode } from '../sim/pitch'
import { HOME_NAME, HOME_SHORT, teamShape } from '../sim/player'
import { parkedRoles } from '../sim/squad'
import type { Tactic } from '../sim/tactics'
import { OPPONENTS, OPPONENT_ORDER, type OpponentId } from '../sim/teams'
import type { InputActions } from '../sim/types'
import { setWeather, WEATHER, type WeatherId } from '../sim/weather'
import type { AlbumView } from '../ui/album-view'
import type { KeysView } from '../ui/keys-view'
import type { Game } from './context'
import type { Cup } from './cup'
import type { Learn } from './learn'
import type { LocalPlay } from './local-play'
import type { MatchEnd } from './match-end'
import type { Online } from './online'
import type { RacketMode } from './racket-mode'
import type { Settings } from './settings'
import type { Startup } from './startup'
import type { Training } from './training'
import { t as tr } from '../i18n/i18n'

/*
 * The menu: what each choice changes, starting a match or training, the pause sheet, and the keys
 * and controller buttons that work it. How the menu looks is in render/hud.ts.
 */

export interface MenuParts {
  online: Online
  racket: RacketMode
  training: Training
  cup: Cup
  local: LocalPlay
  learn: Learn
  replay: Replay
  announcer: Announcer
  keysView: KeysView
  albumView: AlbumView
  end: MatchEnd
  startup: Startup
  /** Something else was chosen: "Leer spelen" is over. */
  leaveLesson(): void
}

export class Menu {
  /** Ignore pass/shoot until the buttons used to leave the menu are let go. */
  swallow = false
  private readonly match: Match
  private readonly hud: Hud
  private readonly settings: Settings

  constructor(
    private readonly g: Game,
    private readonly p: MenuParts,
  ) {
    this.match = g.match
    this.hud = g.hud
    this.settings = g.settings
    window.addEventListener('keydown', (event) => this.onKey(event))
    // The glow-in-the-dark edition: on when the admin switched it on (asked once at start). Then
    // "Fluo" shows in the menu next to field and hall; the game still opens on the field.
    void loadGlowFlag().then((on) => {
      if (!on) return
      GLOW.available = true
      g.hud.setGlowAvailable(true)
    })
  }

  /* ---------------------------------------------------------------- choices */

  select(id: DifficultyId): void {
    if (this.p.online.playing) return
    this.settings.difficulty = id
    this.settings.save()
    this.hud.select(id)
    // Changing difficulty from the pause menu takes effect straight away.
    this.match.difficulty = DIFFICULTIES[id]
    if (this.hud.tab === 'tournament') this.p.cup.render()
  }

  selectOpponent(id: OpponentId): void {
    if (this.p.online.playing) return
    if (id === this.settings.opponent && this.match.opponent.id === id) return
    this.settings.opponent = id
    this.settings.save()
    this.hud.selectOpponent(id)
    this.match.setOpponent(OPPONENTS[id])
    // Boards and crowd show the opponent's colours.
    this.g.rebuildWorld(OPPONENTS[id])
  }

  /** Field, hall, or the hall in fluo ("glow": only while the admin has that edition on). */
  selectMode(choice: GameMode | 'glow'): void {
    if (this.p.online.playing) return
    const glow = choice === 'glow' && GLOW.available
    const mode: GameMode = choice === 'glow' ? 'indoor' : choice
    this.hud.selectMode(mode, glow)
    if (mode === this.settings.mode && MODE.indoor === (mode === 'indoor') && GLOW.chosen === glow) return
    this.settings.mode = mode
    this.settings.glow = glow
    this.settings.save()
    GLOW.chosen = glow
    setGameMode(mode)
    // The hall dark or lit; the players are dressed again by themselves (actors.ts).
    this.g.rebuildWorld(OPPONENTS[this.settings.opponent])
    this.match.startMatch()
    this.refreshSheets()
  }

  /** Another age category: its rules and its squad; a new match starts with the new line-up. */
  selectCategory(id: CategoryId): void {
    if (this.p.online.playing) return
    this.hud.selectCategory(id)
    if (id === this.settings.category) return
    this.settings.category = id
    this.settings.save()
    setCategory(id)
    this.match.startMatch()
    this.g.actors.fit(this.match)
    this.p.startup.loadFemale()
    this.p.startup.loadYoung()
    this.g.warmUp()
    // Formations are named after the team size (3-3-1 or 4-3-3).
    this.hud.selectTactic(this.settings.tactic)
    this.refreshSheets()
    // The substitutes on the bench are of the category (girls or boys, children or adults).
    this.g.rebuildWorld(this.match.opponent)
  }

  selectTactic(t: Tactic): void {
    this.settings.tactic = t
    this.settings.save()
    this.match.setTactic(0, t)
  }

  /** Rain or dry, day or evening: the ground is built again in that light. */
  selectWeather(id: WeatherId): void {
    if (this.p.online.playing) return
    this.settings.weather = id
    this.settings.save()
    this.hud.selectWeather(id)
    if (WEATHER.id === id) return
    setWeather(id)
    if (!MODE.indoor) this.g.rebuildWorld(this.match.opponent)
  }

  /** The training and tournament sheets show the field and age: draw them again after a change. */
  private refreshSheets(): void {
    if (this.hud.tab === 'training') this.p.training.render()
    if (this.hud.tab === 'tournament') this.p.cup.render()
    this.refreshMyPlayer()
  }

  /** "Mijn speler": the choices for this age (its squad) and game form (the positions on the field). */
  refreshMyPlayer(): void {
    const out = parkedRoles()
    const roles = teamShape().filter((s) => !out.includes(s.role))
    this.hud.selectMyRole(roles, this.settings.myRole)
  }

  private cycleOpponent(): void {
    this.selectOpponent(OPPONENT_ORDER[(OPPONENT_ORDER.indexOf(this.settings.opponent) + 1) % OPPONENT_ORDER.length])
  }

  private cycle(dir: number): void {
    const i = DIFFICULTY_ORDER.indexOf(this.settings.difficulty)
    this.select(DIFFICULTY_ORDER[(i + dir + DIFFICULTY_ORDER.length) % DIFFICULTY_ORDER.length])
  }

  /**
   * Online: field, age category, opponent, difficulty and weather of the room (the world is rebuilt
   * when they differ). `difficulty` null: the computer players of both teams at 'normal' (people
   * against each other).
   */
  useSettings(game: GameMode, difficulty: DifficultyId | null, opponent: OpponentId, cat: CategoryId, weather: WeatherId): void {
    // Online everyone plays the whole team.
    this.match.myRole = null
    const rebuild = MODE.indoor !== (game === 'indoor') || this.match.opponent.id !== opponent || WEATHER.id !== weather || category().id !== cat
    setGameMode(game)
    this.hud.selectMode(game, GLOW.chosen && GLOW.available)
    setCategory(cat)
    this.hud.selectCategory(cat)
    this.p.startup.loadFemale()
    this.p.startup.loadYoung()
    setWeather(weather)
    this.hud.selectWeather(weather)
    this.match.difficulty = difficulty ? DIFFICULTIES[difficulty] : VERSUS
    if (difficulty) this.hud.select(difficulty)
    this.match.setOpponent(OPPONENTS[opponent])
    this.hud.selectOpponent(opponent)
    this.hud.selectTactic(this.settings.tactic)
    if (rebuild) this.g.rebuildWorld(OPPONENTS[opponent])
  }

  /** After online play: the player's own choices again, and a fresh match behind the menu. */
  restoreOwn(): void {
    this.match.homeName = HOME_NAME
    this.hud.setHomeName(HOME_SHORT)
    this.useSettings(this.settings.mode, this.settings.difficulty, this.settings.opponent, this.settings.category, this.settings.weather)
    this.g.rebuildWorld(OPPONENTS[this.settings.opponent])
    this.match.shootoutOnDraw = this.settings.shootout
    this.match.restartOnPress = true
    this.match.startMatch()
    // New line-ups, and a different number of players when the age category changed.
    this.g.actors.fit(this.match)
  }

  /* ------------------------------------------------------------------ starting and the menu */

  close(): void {
    this.g.menuMode = null
    this.hud.hideMenu()
    this.swallow = true
  }

  /** `tournament`: one of the tournament's matches (a level final goes to a shoot-out). */
  startMatch(tournament = false, final = false): void {
    if (this.p.online.playing) return
    this.p.leaveLesson()
    this.p.racket.end()
    this.p.cup.playing = tournament
    this.p.end.reset()
    // Two players on this computer: player 2 joins Gantoise or plays the opponent (not in the
    // tournament or the lesson). Then nobody has a fixed position, the camera stays on the side, and
    // against each other the computer players on both sides play at the same level.
    this.p.local.setup(this.match, this.hud.tab === 'multi' && !tournament && !this.p.learn.active)
    const two = this.p.local.playing(this.match)
    this.match.myRole = this.p.learn.active || two ? null : this.settings.myRole
    this.match.difficulty = two && this.p.local.versus ? VERSUS : DIFFICULTIES[this.settings.difficulty]
    this.hud.levelText = two && this.p.local.versus ? tr('TEGEN ELKAAR') : null
    if (two) this.match.cameraMode = 'side'
    this.match.shootoutOnDraw = tournament ? final : this.settings.shootout
    this.match.restartOnPress = !tournament
    // The teams walk out first; a press skips it.
    this.match.startMatch(true)
    this.p.replay.reset()
    this.p.end.fullTime.hide()
    this.close()
    // A fixed position: first where it plays (the match and the walk-out wait).
    if (this.match.locked && !this.p.end.zoneIntro.off) this.p.end.zoneIntro.show(this.match, this.g.controls.lastDevice)
    this.g.fullscreen.again()
    reportEvent({ type: 'match_start', mode: this.settings.mode, category: this.settings.category, difficulty: this.settings.difficulty, opponent: this.settings.opponent })
  }

  startTraining(): void {
    if (this.p.online.playing) return
    this.p.leaveLesson()
    this.p.local.setup(this.match, false)
    this.hud.levelText = null
    this.match.myRole = null
    this.p.end.hidePanels()
    this.p.racket.end()
    this.p.cup.playing = false
    this.match.difficulty = DIFFICULTIES[this.settings.difficulty]
    if (this.settings.drill === 'gates') {
      this.match.startTraining()
      this.match.bestLap = this.p.training.best('gates')
    } else this.match.startDrill(this.settings.drill)
    this.p.replay.reset()
    this.p.end.fullTime.hide()
    this.close()
    this.g.fullscreen.again()
    reportEvent({ type: 'training_start', mode: this.settings.mode, category: this.settings.category, difficulty: this.settings.difficulty, drill: this.settings.drill })
  }

  /** "Opnieuw beginnen" in the pause menu (and R): the same thing again. */
  restart(): void {
    // "Leer spelen" is never required: only "Opnieuw beginnen" in the pause menu repeats its step;
    // "Start wedstrijd" always starts a match.
    if (this.p.learn.active && this.g.menuMode === 'pause') this.p.learn.again(this.match)
    else if (this.p.racket.current) this.p.racket.start(this.p.racket.current.sport)
    else if (this.match.training) this.startTraining()
    else if (this.p.cup.playing) this.p.cup.play()
    else this.startMatch()
  }

  resume(): void {
    if (this.g.menuMode === 'pause') {
      this.close()
      this.g.fullscreen.again()
    }
  }

  openPause(): void {
    this.g.menuMode = 'pause'
    this.p.announcer.stop()
    this.p.end.fullTime.hide()
    this.p.keysView.close()
    this.p.albumView.close()
    // Tennis or padel: its own pause sheet (carry on, start again, back to the menu), also when
    // the game pauses by itself because the window lost focus.
    if (this.p.racket.current) this.hud.showRacketPause(this.p.racket.current.sport, this.settings.difficulty, this.p.racket.current.online !== null)
    else this.hud.showMenu('pause', this.settings.difficulty)
  }

  /** The start menu, on a sheet (default: the one that was open). */
  showStart(tab?: MenuTab): void {
    // Back to the start menu: the lesson is over (it can be started again from the menu).
    this.p.leaveLesson()
    this.g.menuMode = 'start'
    this.p.end.fullTime.hide()
    this.p.end.hidePanels()
    this.hud.showMenu('start', this.settings.difficulty)
    if (tab) this.hud.setTab(tab)
  }

  /** The menu's keys, and Enter on the panels over the match. */
  private onKey(event: KeyboardEvent): void {
    // Multiplayer: Enter opens the chat line during the match.
    if (this.g.menuMode === null && this.p.online.playing && event.code === 'Enter' && !this.hud.chatting) {
      event.preventDefault()
      this.hud.openChat()
      return
    }
    // After a quarter with "Mijn speler": Enter plays on.
    if (this.g.menuMode === null && this.p.end.panelOpen && (event.code === 'Enter' || event.code === 'NumpadEnter')) {
      event.preventDefault()
      this.p.end.closePanel()
      return
    }
    // Full time (alone): Enter plays again, or goes on in the tournament.
    if (this.g.menuMode === null && this.p.end.fullTime.visible && !this.p.online.playing && (event.code === 'Enter' || event.code === 'NumpadEnter')) {
      event.preventDefault()
      if (this.p.cup.playing || this.p.end.cupNews) this.showStart('tournament')
      else this.restart()
      return
    }
    if (this.g.menuMode === null || this.p.online.lobby.visible || this.p.keysView.open || this.p.albumView.open) return
    if (event.repeat) return
    if (this.p.online.playing) {
      // Only resuming: the match settings belong to the room.
      if (event.code === 'Enter' || event.code === 'Space') {
        event.preventDefault()
        // Space is also the pass key: this press only closes the menu.
        this.g.controls.swallow(event.code)
        this.resume()
      }
      return
    }
    if (event.code === 'ArrowLeft' || event.code === 'KeyA') this.cycle(-1)
    else if (event.code === 'ArrowRight' || event.code === 'KeyD') this.cycle(1)
    else if (event.code === 'Digit1' || event.code === 'Numpad1') this.select('easy')
    else if (event.code === 'Digit2' || event.code === 'Numpad2') this.select('normal')
    else if (event.code === 'Digit3' || event.code === 'Numpad3') this.select('hard')
    else if (event.code === 'KeyT') this.cycleOpponent()
    else if (event.code === 'Enter' || event.code === 'Space') {
      event.preventDefault()
      // Space is also the pass key: this press only starts or resumes.
      this.g.controls.swallow(event.code)
      if (this.g.menuMode === 'pause') this.resume()
      else if (!this.hud.loading) this.startChosen()
    } else if (event.code === 'KeyR' && this.g.menuMode === 'pause') this.restart()
    // Escape is handled in the frame loop through the 'menu' action.
  }

  private padStickLatch = 0
  input(actions: InputActions): void {
    if (this.p.online.lobby.visible) return
    if (actions.menu) {
      if (this.p.keysView.open) this.p.keysView.close()
      else if (this.p.albumView.open) this.p.albumView.close()
      else this.resume()
      return
    }
    if (actions.device !== 'gamepad') return
    const x = actions.moveX
    if (Math.abs(x) > 0.6 && this.padStickLatch === 0) {
      this.padStickLatch = Math.sign(x)
      this.cycle(this.padStickLatch)
    } else if (Math.abs(x) < 0.3) this.padStickLatch = 0
    if (actions.pass) {
      if (this.g.menuMode === 'pause') this.resume()
      else this.startChosen()
    }
  }

  /** Enter or the controller's A in the menu: what the open sheet is for. */
  startChosen(): void {
    if (this.hud.tab === 'training') this.startTraining()
    else if (this.hud.tab === 'online') this.p.online.open()
    else if (this.hud.tab === 'tournament') this.p.cup.play()
    else if (this.hud.tab === 'tennis' || this.hud.tab === 'padel') this.p.racket.start(this.hud.tab)
    else this.startMatch()
  }

  swallowButtons(actions: InputActions): InputActions {
    if (!this.swallow) return actions
    if (!actions.passHeld && !actions.shootHeld) this.swallow = false
    return {
      ...actions,
      pass: false,
      passHeld: false,
      passReleased: false,
      shoot: false,
      shootHeld: false,
      shootReleased: false,
    }
  }
}
