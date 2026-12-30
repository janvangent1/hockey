import { esc } from '../ui/escape'
import type { Match } from '../sim/match'
import { SHOT_FROM } from '../sim/control'
import { MODE, PITCH } from '../sim/pitch'
import type { Device, Role } from '../sim/types'
import { specialityOf } from '../sim/skills'
import { DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyId } from '../sim/difficulty'
import { css, OPPONENTS, OPPONENT_ORDER, type OpponentId } from '../sim/teams'
import type { GameMode } from '../sim/pitch'
import { SOURCE_HELP, SOURCE_LABEL, sourceChoices, type LocalMode } from '../game/local-play'
import { isTouchDevice } from '../input/touch'
import type { InputSource } from '../input/controls'
import { AGE_ORDER, CATEGORIES, categoryOf, rules, type AgeId, type CategoryId } from '../sim/category'
import type { GpuAdvice } from './gpu'
import { FORMATION_ORDER, FORMATIONS, STYLE_ORDER, STYLES, type Tactic } from '../sim/tactics'
import { WEATHER_LABEL, WEATHER_ORDER, type WeatherId } from '../sim/weather'
import { DRILLS } from '../sim/drills'
import { bindingLabel, DEFAULT_BINDINGS, type Bindings, type KeyAction } from '../input/keymap'
import { teamShape } from '../sim/player'
import type { TipId } from '../game/tips'
import { POSITION_NAME } from '../sim/position-coach'
import { GLOW_EVENT } from './glow'
import { LANGS, language, t as tr, tm, type Lang } from '../i18n/i18n'

/**
 * Key labels by physical key (event.code). The game is played mostly in Belgium, so the
 * default labels are AZERTY; where the browser can read the real layout (Chrome/Edge),
 * the labels follow the keyboard that is actually connected. Other browsers (Firefox,
 * Safari) learn it from the letters typed: see `learnKeyLabel`.
 */
const KEY_LABEL: Record<string, string> = { KeyW: 'Z', KeyA: 'Q', KeyS: 'S', KeyD: 'D', KeyQ: 'A', KeyK: 'K', KeyJ: 'J', KeyL: 'L', KeyC: 'C', KeyT: 'T', KeyF: 'F' }
/** The keys whose letter differs between AZERTY and QWERTY. */
const LAYOUT_KEYS = ['KeyW', 'KeyA', 'KeyQ']

/** The club's badge (public/gantoise-logo.png): in the menu's title and as the home crest. */
const LOGO = `${import.meta.env.BASE_URL}gantoise-logo.png`

/** One line in the age menu: youth names the penalty corner, senioren the match shape. */
function ageOption(age: AgeId): string {
  if (age === 'senior') return tr('Senioren · Heren 1 en Dames 1 van Gantoise')
  return tr('{age} · strafcorner met {n} verdedigers', { age: age.toUpperCase(), n: CATEGORIES[age].outdoor.cornerDefenders })
}

/** The two buttons next to the age: boys and girls, or (senioren) men and women. */
function genderLabels(age: AgeId): [string, string] {
  return age === 'senior' ? [tr('Heren'), tr('Dames')] : [tr('Jongens'), tr('Meisjes')]
}

/**
 * A key press shows which letter sits on that physical key. On QWERTY the key at KeyQ types
 * "q" (AZERTY: "a"); one such press tells the layout of all three keys that differ, so a
 * player who tries Q or A sees the right letters for walking and switching from then on.
 * Returns true when a label changed.
 */
function learnKeyLabel(code: string, key: string): boolean {
  if (!(code in KEY_LABEL) || !/^[a-z]$/i.test(key)) return false
  const letter = key.toUpperCase()
  if (KEY_LABEL[code] === letter) return false
  KEY_LABEL[code] = letter
  if (LAYOUT_KEYS.includes(code) && code === `Key${letter}`) {
    for (const c of LAYOUT_KEYS) KEY_LABEL[c] = c.slice(3)
  }
  return true
}

/** The letter on a physical key for the keyboard in use (AZERTY or QWERTY). */
export function keyLetter(code: string): string | undefined {
  return KEY_LABEL[code]
}

/** "Spatie of K": the keys of an action, as written on them. */
export function keysOf(b: Bindings, action: KeyAction): string {
  const labels = [...new Set(b[action].map((c) => bindingLabel(c, keyLetter)))]
  // "Shift" covers "Shift rechts" as well.
  return labels.filter((l) => !labels.some((o) => o !== l && l.startsWith(`${o} `))).reduce((a, b) => tr('{a} of {b}', { a, b }))
}

/** A tip (tips.ts) in words, with the keys or buttons of the device in use. */
function tipText(id: TipId, device: Device, b: Bindings): string {
  const k = (a: KeyAction) => `<b>${keysOf(b, a)}</b>`
  const pad = device === 'gamepad'
  const touch = device === 'touch'
  const btn = (keys: string, padBtn: string, touchBtn: string) => `<b>${pad ? padBtn : touch ? touchBtn : keys}</b>`
  const moveKeys = `${bindingLabel(b.up[0], keyLetter)} ${bindingLabel(b.left[0], keyLetter)} ${bindingLabel(b.down[0], keyLetter)} ${bindingLabel(b.right[0], keyLetter)}`
  const pass = btn(keysOf(b, 'pass'), 'A', tr('GROND'))
  switch (id) {
    case 'move':
      return pad || touch ? tr('<b>{keys}</b>: lopen', { keys: pad ? tr('linkerstick') : 'joystick' }) : tr('<b>{keys}</b> of de <b>pijltjes</b>: lopen', { keys: moveKeys })
    case 'pass':
      return tr('Tik {pass}: pass naar een ploegmaat', { pass })
    case 'shoot':
      return tr('In de cirkel! <b>Hou</b> {pass} <b>in</b> en laat los: schieten', { pass })
    case 'lift':
      return tr('Iemand voor je? Tik {lift}: de bal door de lucht', { lift: btn(keysOf(b, 'lift'), 'B', tr('LUCHT')) })
    case 'tackle':
      return tr('{key}: tackelen, pak de bal af!', { key: pad || touch ? btn('', 'X', tr('TACKLE')) : k('tackle') })
    case 'switch':
      return tr('{key}: wissel naar een speler dichter bij de bal', { key: pad || touch ? btn('', 'LB', tr('WISSEL')) : k('switch') })
    case 'sprint':
      return tr('Hou {key} in: sprinten (niet te lang!)', { key: pad || touch ? btn('', 'RT', tr('SPRINT')) : k('sprint') })
    case 'call':
      return tr('Tik {pass}: vraag de bal aan je ploegmaat', { pass })
    case 'setpiece':
      return tr('Jij neemt de bal: tik {pass} om hem in te spelen', { pass })
  }
}

export type MenuMode = 'start' | 'pause'

/** The sheets of the menu. */
export type MenuTab = 'match' | 'training' | 'tournament' | 'multi' | 'online' | 'tennis' | 'padel'
/** The sport chosen at the top of the menu. */
export type MenuSport = 'hockey' | 'tennis' | 'padel'

export interface MenuHandlers {
  onSelect(id: DifficultyId): void
  onOpponent(id: OpponentId): void
  /** Field, hall, or the hall in fluo (glow-in-the-dark, when the admin switched it on). */
  onMode(mode: GameMode | 'glow'): void
  onCategory(id: CategoryId): void
  onTraining(): void
  onPause(): void
  onStart(): void
  onResume(): void
  onMultiplayer(): void
  onLeaveMultiplayer(): void
  onMic(): void
  onChat(text: string): void
  /** Tennis or padel: start a match (also "again" from the pause menu). */
  onRacket(sport: 'tennis' | 'padel'): void
  /** Tennis or padel: how many games win the match. */
  onRacketLength(games: number): void
  /** Tennis or padel: the player runs to the ball by itself (true) or is steered (false). */
  onRacketAuto(on: boolean): void
  /** Tennis or padel paused: carry on, or go back to the start menu. */
  onRacketResume(): void
  onRacketQuit(): void
  /** Gantoise's formation and playing style. */
  onTactic(t: Tactic): void
  onWeather(id: WeatherId): void
  /** A draw at full time: leave it, or a shoot-out. */
  onShootout(on: boolean): void
  /** The tournament sheet opened (it fills itself in). */
  onTournamentTab(): void
  /** The training sheet opened. */
  onTrainingTab(): void
  /** Open the key settings. */
  onKeys(): void
  /** Open the sticker album. */
  onAlbum(): void
  /** Another language: the page loads again in it. */
  onLanguage(lang: Lang): void
  /** Start "Leer spelen". */
  onLearn(): void
  /** "Mijn speler": the position to play (null = the whole team). */
  onMyRole(role: Role | null): void
  /** From the pause menu back to the start menu (to pick another sport, training, ...). */
  onMainMenu(): void
  /** Alone, two together, or two against each other on this computer. */
  onLocal(mode: LocalMode): void
  /** Two players on this computer: where player `seat` (0 or 1) plays from. */
  onLocalSource(seat: number, source: InputSource): void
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
  private readonly powerKind: HTMLElement
  private readonly map: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private readonly menu: HTMLElement
  private readonly options: HTMLElement[]
  private readonly opps: HTMLElement[]
  private readonly modes: HTMLElement[]
  private readonly catSelect: HTMLSelectElement
  /** Boys/men and girls/women, next to the age. */
  private readonly genders: HTMLButtonElement[]
  /** Alone, together or against each other on this computer, and each player's input. */
  private readonly locals: HTMLButtonElement[]
  private readonly localSelects: HTMLSelectElement[]
  private localMode: LocalMode = 'coop'
  private readonly card: HTMLElement
  /** What the menu's choices are now, for the summary under the two crests. */
  private readonly chosen = { level: '', mode: 'outdoor' as GameMode, glow: false, cat: 'senior' as CategoryId, games: 4 }
  private readonly awayName: HTMLElement
  private readonly homeName: HTMLElement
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
  private readonly staminaText: HTMLElement

  constructor(parent: HTMLElement, handlers: MenuHandlers) {
    const cards = DIFFICULTY_ORDER.map((id) => {
      const d = DIFFICULTIES[id]
      return `<button class="mopt" data-diff="${id}" title="${d.blurb}">${d.label}</button>`
    }).join('')
    const opponents = OPPONENT_ORDER.map((id) => {
      const o = OPPONENTS[id]
      return `<button class="mopt" data-opp="${id}"><span class="kit" style="background:${css(o.shirt)};border-color:${css(o.trim)}"></span>${o.name}</button>`
    }).join('')
    parent.innerHTML = `
      <canvas class="view"></canvas>
      <div id="hud">
        <div class="scoreboard">
          <div class="sb-team home"><span class="bar"></span><span class="abbr" data-homename>GAN</span><span class="score" data-home>0</span></div>
          <div class="sb-team away"><span class="score" data-away>0</span><span class="abbr" data-awayname>LEE</span><span class="bar"></span></div>
          <div class="sb-clock"><span data-q></span><span data-clock></span></div>
        </div>
        <div class="level" data-level></div>
        <div class="bench" data-bench></div>
        <div class="subtoast" data-subtoast><b>${tr('WISSEL##sub')}</b><span data-subtext></span></div>
        <div class="status" data-status></div>
        <div class="playercard">
          <span class="num" data-num>7</span>
          <span class="name" data-name></span>
          <span class="role" data-role></span>
        </div>
        <button class="pausebtn" data-pause title="${tr('Pauze (Esc)')}"><span></span><span></span></button>
        <button class="mic gamemic" data-gmic title="${tr('Spraak: microfoon aan of uit')}"><span class="micdot"></span><span data-gmiclabel>${tr('Micro uit')}</span></button>
        <div class="gamechat" data-gchat><div class="gmsgs" data-gmsgs></div><form data-gsay><input data-gtext maxlength="200" placeholder="${tr('Bericht… (Enter = sturen, Esc = terug)')}" autocomplete="off"></form></div>
        <canvas class="minimap" width="240" height="144"></canvas>
        <div class="power">
          <div class="prow"><span class="pkind" data-pkind>${tr('GROND')}</span><span class="plabel" data-plabel>${tr('PASS')}</span><div class="track"><div class="fill"></div><i class="shotmark"></i></div></div>
        </div>
        <div class="staminabar" data-stamina>
          <span class="slabel">${tr('CONDITIE')}</span>
          <div class="strack"><div class="sfill"></div></div>
          <span class="stext" data-stext></span>
        </div>
        <div class="hints" data-hints></div>
        <div class="trainhelp" data-trainhelp>
          <b data-traintitle>${tr('TRAINING')}</b>
          <span data-traintext></span>
        </div>
        <div class="fulltime" data-slot="fulltime"></div>
        <div class="fulltime periodrep" data-slot="period"></div>
        <div class="fulltime periodrep zoneintro" data-slot="zoneintro"></div>
        <div class="tiptoast" data-slot="tip"></div>
        <div class="ctip" data-ctip></div>
        <div class="learnpill" data-learn></div>
        <div class="stoast" data-slot="stickers"></div>
        <div class="banner" data-banner><div class="stripe"></div><span data-banner-text></span><em data-scorer></em></div>
      </div>
      <div id="menu">
        <div class="card menuA" data-tab="match">
          <header class="mhead">
            <h1><img class="mlogo" src="${LOGO}" alt="" />GANTOISE</h1>
            <div class="msports">
              <button data-sport="hockey">Hockey</button>
              <button data-sport="tennis">${tr('Tennis')}</button>
              <button data-sport="padel">${tr('Padel')}</button>
            </div>
            <div class="mbtns">
              <select class="mlang" data-lang title="Taal · Language · Langue">${(Object.keys(LANGS) as Lang[]).map((l) => `<option value="${l}" title="${LANGS[l]}"${l === language() ? ' selected' : ''}>${l.toUpperCase()}</option>`).join('')}</select>
              <button class="malb" data-albumbtn title="${tr('Stickeralbum')}">Album</button>
              <button class="mq" data-helpbtn title="${tr('Besturing &amp; regels')}">?</button>
            </div>
            <div class="mtabs">
              <button data-tabbtn="match">${tr('Wedstrijd')}<small data-matchsmall>${tr('tegen de computer')}</small></button>
              <button data-tabbtn="training">${tr('Training')}<small>${tr('5 oefeningen')}</small></button>
              <button data-tabbtn="tournament">${tr('Toernooi')}<small>${tr('4 ploegen, 1 beker')}</small></button>
              <button data-tabbtn="multi">${tr('Multiplayer')}<small data-onlinesmall>${tr('op deze computer of online')}</small></button>
            </div>
          </header>
          <div class="mbody">
            <div class="mhero">
              <div class="mtab mtab-match">
                <div class="versus">
                  <div><div class="crest home logo" data-cresthome><img src="${LOGO}" alt="Gantoise" /></div><div class="team" data-teamhome>Gantoise</div></div>
                  <i>${tr('tegen')}</i>
                  <div><div class="crest away" data-crestaway></div><div class="team" data-teamaway></div></div>
                </div>
                <div class="mchips" data-chips></div>
                <div class="loading" data-loading><div class="lbar"><div class="lfill2"></div></div><span data-loadtext>${tr('Spelers laden… {n}%', { n: 0 })}</span></div>
                <div class="actions">
                  <button class="primary" data-resume>${tr('Verder spelen')}</button>
                  <button class="primary" data-start>${tr('Start wedstrijd')}</button>
                  <button class="secondary" data-learnbtn title="${tr('Nieuw? Leer de knoppen in drie korte stappen: dribbelen, passen en een makkelijke wedstrijd')}">${tr('Leer spelen')}</button>
                  <button class="secondary" data-tomenu>${tr('Naar het menu')}</button>
                  <button class="secondary" data-mpleave>${tr('Multiplayer verlaten')}</button>
                </div>
              </div>
              <div class="mtab mtab-racket">
                <div class="versus">
                  <div><div class="crest home logo"><img src="${LOGO}" alt="Gantoise" /></div><div class="team">Gantoise</div></div>
                  <i>${tr('tegen')}</i>
                  <div><div class="crest away" data-rcrestaway></div><div class="team" data-rteamaway></div></div>
                </div>
                <div class="mchips" data-rchips></div>
                <div class="actions">
                  <button class="primary" data-rresume>${tr('Verder spelen')}</button>
                  <button class="primary" data-racketstart>${tr('Start wedstrijd')}</button>
                  <button class="secondary" data-rquit>${tr('Naar het menu')}</button>
                </div>
              </div>
              <div class="mtab mtab-training" data-slot="training"></div>
              <div class="mtab mtab-tournament" data-slot="tournament"></div>
            </div>
            <div class="mset">
              <div class="mrow" data-show="tennis padel"><span class="pick">${tr('Lengte')}</span>
                <div class="mopts">
                  <button class="mopt" data-rlen="2" title="${tr('Eerste tot 2 games')}">${tr('Kort')}</button>
                  <button class="mopt" data-rlen="4" title="${tr('Eerste tot 4 games')}">${tr('Normaal')}</button>
                  <button class="mopt" data-rlen="6" title="${tr('Eerste tot 6 games')}">${tr('Lang')}</button>
                </div>
              </div>
              <div class="mrow" data-show="tennis padel"><span class="pick">${tr('Lopen')}</span>
                <div class="mopts">
                  <button class="mopt" data-rauto="0" title="${tr('Je loopt zelf naar de bal met de pijltjes of de stick')}">${tr('Zelf')}</button>
                  <button class="mopt" data-rauto="1" title="${tr('Makkelijker, voor de jongsten: je speler loopt vanzelf naar de bal, jij slaat')}">${tr('Vanzelf')}</button>
                </div>
              </div>
              <div class="mrow" data-show="multi"><span class="pick">${tr('Spelen')}</span>
                <div class="mopts">
                  <button class="mopt" data-local="coop" title="${tr('Met twee op deze computer, samen in Gantoise tegen de computer')}">${tr('Samen')}</button>
                  <button class="mopt" data-local="versus" title="${tr('Met twee op deze computer: speler 1 met Gantoise, speler 2 met de tegenstander')}">${tr('Tegen elkaar')}</button>
                  <button class="mopt" data-onlinebtn title="${tr('Via internet, elk op een eigen toestel: met 2 tot en met 4 spelers')}">${tr('Online ›')}</button>
                </div>
              </div>
              <div class="mrow" data-show="multi"><span class="pick">${tr('Bediening')}</span>
                <div class="mlocal">
                  ${[0, 1].map((seat) => `<label><span>${tr('Speler {n}', { n: seat + 1 })}</span><select data-localsrc="${seat}">${sourceChoices(isTouchDevice()).map((s) => `<option value="${s}">${SOURCE_LABEL[s]}</option>`).join('')}</select></label>`).join('')}
                  <small data-localhelp></small>
                </div>
              </div>
              <label class="mrow" data-show="match multi training tournament"><span class="pick">${tr('Leeftijd')}</span>
                <select data-catsel>${AGE_ORDER.map((age) => `<option value="${age}">${ageOption(age)}</option>`).join('')}</select>
              </label>
              <div class="mrow" data-show="match multi training tournament"><span class="pick">${tr('Ploeg')}</span>
                <div class="mopts two">
                  <button class="mopt" data-girls="0">${tr('Heren')}</button>
                  <button class="mopt" data-girls="1">${tr('Dames')}</button>
                </div>
              </div>
              <div class="mrow" data-show="match multi training tournament"><span class="pick">${tr('Spelvorm')}</span>
                <div class="mopts">
                  <button class="mopt" data-mode="outdoor" title="${tr('Buiten in het Gantoise-stadion')}">${tr('Veld')}</button>
                  <button class="mopt" data-mode="indoor" title="${tr('In de blaashal — boarding, snelle bal')}">${tr('Zaal')}</button>
                  <button class="mopt mfluo" data-mode="glow" hidden title="${tr('Glow-in-the-dark: de zaal in het donker onder blacklights, alles in fluo')}">${tr('Fluo')}</button>
                </div>
              </div>
              <div class="mrow" data-levelrow data-show="match multi training tournament tennis padel"><span class="pick">${tr('Niveau')}</span><div class="mopts">${cards}</div></div>
              <div class="mrow" data-show="match multi training tennis padel"><span class="pick">${tr('Tegenstander')}</span><div class="mopts two">${opponents}</div></div>
              <button type="button" class="mmore" data-morebtn data-show="match multi training tournament" title="${tr('Tactiek, mijn speler, weer en shoot-out')}"><span>${tr('Meer keuzes')}</span><small data-moresum></small><i>▾</i></button>
              <div class="mrow" data-extra data-show="match multi tournament"><span class="pick">${tr('Tactiek')}</span>
                <div class="mpair">
                  <select data-formation title="${tr('Opstelling van Gantoise')}"></select>
                  <select data-style title="${tr('Speelstijl van Gantoise')}">${STYLE_ORDER.map((id) => `<option value="${id}" title="${STYLES[id].blurb}">${STYLES[id].label}</option>`).join('')}</select>
                </div>
              </div>
              <div class="mrow" data-extra data-show="match tournament"><span class="pick">${tr('Speler')}</span>
                <div class="mpair one">
                  <select data-myrole title="${tr('Mijn speler: speel de hele wedstrijd één positie, met één speler (niet wisselen)')}"></select>
                </div>
              </div>
              <div class="mrow" data-extra data-show="match multi training tournament"><span class="pick">${tr('Weer')}</span>
                <div class="mpair">
                  <select data-weather title="${tr('Weer en tijdstip (in de zaal is het altijd droog)')}">${WEATHER_ORDER.map((id) => `<option value="${id}">${WEATHER_LABEL[id]}</option>`).join('')}</select>
                  <select data-shootout data-show="match multi" title="${tr('Wat er gebeurt bij een gelijkspel')}">
                    <option value="0">${tr('Gelijkspel blijft gelijk')}</option>
                    <option value="1">${tr('Gelijkspel: shoot-out')}</option>
                  </select>
                </div>
              </div>
            </div>
          </div>
          <div class="mgpu" data-gpunote><span data-gpuopen></span><button type="button" class="gclose" data-gpuclose title="${tr('Niet meer tonen')}">×</button></div>
          <div class="mscrim" data-helpclose></div>
          <div class="mhelp">
            <h2>${tr('Besturing &amp; regels')} <span><button class="secondary" data-keysbtn>${tr('Toetsen aanpassen')}</button> <button class="secondary" data-helpclose>${tr('Sluiten')}</button></span></h2>
          <div class="mgpusteps" data-gpusteps></div>
          <p class="help">${tr('← → of 1 / 2 / 3 moeilijkheid · <span data-key="KeyT">T</span> tegenstander · Enter om te starten · Controller: stick + A')}</p>
          <p class="help">${tr('Lopen: <b><span data-key="KeyW">Z</span> <span data-key="KeyA">Q</span> <span data-key="KeyS">S</span> <span data-key="KeyD">D</span></b> of de <b>pijltjestoetsen</b>, sprinten met <b>Shift</b>.')}</p>
          <p class="help">${tr('<b>Spatie</b> (of <b><span data-key="KeyK">K</span></b>) / <b>A</b> speelt de bal <b>over de grond</b>, <b><span data-key="KeyJ">J</span></b> / <b>B</b> <b>door de lucht</b>. Tik voor een zachte pass, houd langer in voor een harde pass; helemaal opladen (voorbij het streepje) is een <b>schot</b>. Tackelen: <b><span data-key="KeyL">L</span></b> / <b>X</b>.')}</p>
          <p class="help">${tr('<b>Muis</b>: wijs een plek aan en hou de <b>linkermuisknop</b> in (rechts = door de lucht): de stick en de pijl draaien mee, de bal gaat naar de muis.')}</p>
          <p class="help">${tr('Andere speler: <b><span data-key="KeyQ">A</span></b> / <b>Tab</b> / <b>LB</b> — nog eens drukken voor de volgende ploegmaat.')}</p>
          <p class="help">${tr('Wissels gebeuren vanzelf bij een onderbreking (na een goal, bal uit, …).')}</p>
          <p class="help" data-rulehelp></p>
          <p class="help">${tr('<b>Tennis en padel</b>: loop naar de bal (op makkelijk en normaal toont een <b>blauwe ring</b> waar). <b>Hou</b> slaan (Spatie / A / SLAAN) <b>in</b> om uit te halen: hoe langer, hoe harder. <b>Laat los</b> als de bal bij je is: te vroeg of te laat en je mist hem, of hij gaat naast of in het net; precies goed is <b>PERFECT</b>. Tijdens het uithalen richt je met de pijltjes of de stick (vooruit = dieper). Wie het makkelijker wil, kiest bij <i>Lopen</i> voor <i>Vanzelf</i>. Lob: J / B / LOB. Opslag: één keer drukken gooit de bal op, nog eens drukken als hij bovenaan is. Tennis speel je op het gravel achter het tweede hockeyveld, padel met een computerpartner naast het clubhuis: de bal mag na de stuit tegen het glas.')}</p>
          <a class="adminlink" href="/admin" target="_blank" rel="noopener">${tr('Beheer (statistieken)')}</a>
          </div>
          <div class="mkeys" data-slot="keys"></div>
          <div class="malbum" data-slot="album"></div>
          <div class="mglow" data-glownews>
            <div>
              <img src="${import.meta.env.BASE_URL}${GLOW_EVENT.poster}" alt="${tr('Affiche van het glow-in-the-dark indoor hockeytoernooi van Gantoise')}" />
              <div class="gtext">
                <small>${tr('Nieuw')}</small>
                <h2>Glow-in-the-dark</h2>
                <p>${tr('Je speelt nu <b>indoor hockey in fluo</b>: de zaal is donker en blacklights doen alles oplichten wat fluo is: de shirts, de bal en de stickers op de sticks.')}</p>
                <h3>${tr('Kom naar het echte toernooi')}</h3>
                <p>${tr('Gantoise houdt een glow-in-the-dark indoor hockeytoernooi in de <b>{place}</b>, {address}.', { place: GLOW_EVENT.place, address: GLOW_EVENT.address })}</p>
                <ul>${GLOW_EVENT.days.map((d) => `<li><b>${tm(d.day)}:</b> ${d.teams}</li>`).join('')}<li>${tr('Deuren {doors} · start toernooi {start}', { doors: GLOW_EVENT.doors, start: GLOW_EVENT.start })}</li></ul>
                <div class="actions"><button class="primary" data-glowclose>${tr('Speel in fluo')}</button></div>
              </div>
            </div>
          </div>
          <div class="mpop" data-mpop>
            <div>
              <h2>${tr('Positiespel')}</h2>
              <h3>${tr('Mijn speler: {name}', { name: '' })}<span data-mpopwhat></span></h3>
              <p>${tr('Hiermee train je <b>positiespel</b>. Je speelt de hele wedstrijd één speler, op die positie. Wisselen naar een ploegmaat kan niet.')}</p>
              <p>${tr('Het is belangrijk dat je <b>je positie aanhoudt</b>: blijf zoveel mogelijk op je plek, ook als de bal ver weg is. Zo staat de ploeg goed verdeeld en vinden je ploegmaats je. Heeft een ploegmaat de bal, tik dan op pass om de bal te vragen.')}</p>
              <p>${tr('Het <b>donkere vlak</b> op het veld toont waar je ongeveer hoort te staan. Het schuift mee op als je ploeg de bal heeft, en zakt terug als de bal verloren is.')}</p>
              <div class="actions"><button class="primary" data-mpopok>${tr('Begrepen')}</button><button class="secondary" data-mpopteam>${tr('Toch de hele ploeg')}</button></div>
            </div>
          </div>
        </div>
      </div>`
    this.root = parent
    this.applyKeyLabels()
    const kb = (navigator as Navigator & { keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> } }).keyboard
    kb?.getLayoutMap?.()
      .then((map) => {
        for (const code of Object.keys(KEY_LABEL)) {
          const key = map.get(code)
          if (key) KEY_LABEL[code] = key.toUpperCase()
        }
        this.applyKeyLabels()
      })
      .catch(() => {})
    window.addEventListener('keydown', (e) => {
      if (learnKeyLabel(e.code, e.key)) this.applyKeyLabels()
    })
    const q = (s: string) => parent.querySelector(s) as HTMLElement
    this.clock = q('[data-clock]')
    this.quarter = q('[data-q]')
    this.home = q('[data-home]')
    this.away = q('[data-away]')
    this.level = q('[data-level]')
    this.bench = q('[data-bench]')
    this.stamina = q('[data-stamina]')
    this.staminaFill = q('.sfill')
    this.staminaText = q('[data-stext]')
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
    this.powerKind = q('[data-pkind]')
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
    this.modes = Array.from(parent.querySelectorAll('[data-mode]')) as HTMLElement[]
    for (const el of this.modes) el.addEventListener('click', () => handlers.onMode(el.dataset.mode as GameMode | 'glow'))
    q('[data-glowclose]').addEventListener('click', () => this.card.classList.remove('glowopen'))
    this.catSelect = q('[data-catsel]') as HTMLSelectElement
    this.catSelect.addEventListener('change', () => handlers.onCategory(categoryOf(this.catSelect.value as AgeId, CATEGORIES[this.chosen.cat].girls)))
    this.locals = Array.from(parent.querySelectorAll('[data-local]')) as HTMLButtonElement[]
    for (const el of this.locals) el.addEventListener('click', () => handlers.onLocal(el.dataset.local as LocalMode))
    q('[data-onlinebtn]').addEventListener('click', () => handlers.onMultiplayer())
    this.localSelects = Array.from(parent.querySelectorAll('[data-localsrc]')) as HTMLSelectElement[]
    for (const el of this.localSelects) {
      el.addEventListener('change', () => handlers.onLocalSource(Number(el.dataset.localsrc), el.value as InputSource))
      el.addEventListener('keydown', (e) => e.stopPropagation())
    }
    this.genders = Array.from(parent.querySelectorAll('[data-girls]')) as HTMLButtonElement[]
    for (const el of this.genders) el.addEventListener('click', () => handlers.onCategory(categoryOf(CATEGORIES[this.chosen.cat].age, el.dataset.girls === '1')))
    // Arrow keys in the list pick an age; they must not also change the level behind it.
    this.catSelect.addEventListener('keydown', (e) => e.stopPropagation())
    this.card = q('.menuA')
    for (const el of Array.from(parent.querySelectorAll('[data-tabbtn]')) as HTMLElement[]) el.addEventListener('click', () => {
      // Multiplayer: hockey has a sheet (two on this computer, or online); tennis and padel only
      // play online, so there the button goes straight to the lobby.
      if (el.dataset.tabbtn === 'multi' && this.sport !== 'hockey') handlers.onMultiplayer()
      // "Wedstrijd" is the chosen sport's match sheet.
      else if (el.dataset.tabbtn === 'match' && this.sport !== 'hockey') this.setTab(this.sport)
      else this.setTab(el.dataset.tabbtn as MenuTab)
    })
    for (const el of Array.from(parent.querySelectorAll('[data-sport]')) as HTMLElement[]) {
      el.addEventListener('click', () => this.setSport(el.dataset.sport as MenuSport))
    }
    q('[data-helpbtn]').addEventListener('click', () => this.card.classList.toggle('help'))
    q('[data-keysbtn]').addEventListener('click', () => handlers.onKeys())
    q('[data-albumbtn]').addEventListener('click', () => handlers.onAlbum())
    const lang = q('[data-lang]') as HTMLSelectElement
    lang.addEventListener('change', () => handlers.onLanguage(lang.value as Lang))
    q('[data-learnbtn]').addEventListener('click', () => handlers.onLearn())
    this.formation = q('[data-formation]') as HTMLSelectElement
    this.style = q('[data-style]') as HTMLSelectElement
    const tactic = () => handlers.onTactic({ formation: this.formation.value as Tactic['formation'], style: this.style.value as Tactic['style'] })
    this.formation.addEventListener('change', tactic)
    this.style.addEventListener('change', tactic)
    this.weather = q('[data-weather]') as HTMLSelectElement
    this.weather.addEventListener('change', () => handlers.onWeather(this.weather.value as WeatherId))
    this.myRole = q('[data-myrole]') as HTMLSelectElement
    this.myRole.addEventListener('change', () => {
      const role = (this.myRole.value || null) as Role | null
      handlers.onMyRole(role)
      if (role) this.explainPosition()
    })
    this.root.querySelector('[data-mpop]')?.addEventListener('click', (e) => {
      const t = e.target as HTMLElement
      if (t.closest('[data-mpopok]')) this.card.classList.remove('mpopopen')
      else if (t.closest('[data-mpopteam]')) {
        this.card.classList.remove('mpopopen')
        this.myRole.value = ''
        handlers.onMyRole(null)
        this.moreSummary()
      }
    })
    this.shootout = q('[data-shootout]') as HTMLSelectElement
    this.shootout.addEventListener('change', () => handlers.onShootout(this.shootout.value === '1'))
    // Arrow keys in these lists change the choice; they must not also change the level behind it.
    for (const el of [this.formation, this.style, this.weather, this.shootout, this.myRole]) {
      el.addEventListener('keydown', (e) => e.stopPropagation())
      el.addEventListener('change', () => this.moreSummary())
    }
    // The optional choices fold away behind "Meer keuzes" (the button shows what is chosen).
    const more = q('[data-morebtn]')
    more.addEventListener('click', () => {
      const set = more.closest('.mset') as HTMLElement
      set.classList.toggle('more')
      const open = set.classList.contains('more')
      more.classList.toggle('open', open)
      if (open) set.scrollTo({ top: more.offsetTop - set.offsetTop - 8, behavior: 'smooth' })
    })
    this.onTab = (tab) => {
      if (tab === 'tournament') handlers.onTournamentTab()
      if (tab === 'training') handlers.onTrainingTab()
    }
    for (const el of Array.from(parent.querySelectorAll('[data-helpclose]')) as HTMLElement[]) el.addEventListener('click', () => this.card.classList.remove('help'))
    this.setTab('match')
    this.opps = Array.from(parent.querySelectorAll('[data-opp]')) as HTMLElement[]
    for (const el of this.opps) el.addEventListener('click', () => handlers.onOpponent(el.dataset.opp as OpponentId))
    this.awayName = q('[data-awayname]')
    this.homeName = q('[data-homename]')
    this.scorer = q('[data-scorer]')
    const pause = q('[data-pause]')
    pause.addEventListener('mousedown', (e) => e.stopPropagation())
    pause.addEventListener('click', () => handlers.onPause())
    this.startBtn.addEventListener('click', () => handlers.onStart())
    q('[data-racketstart]').addEventListener('click', () => handlers.onRacket(this.tab === 'padel' ? 'padel' : 'tennis'))
    q('[data-rresume]').addEventListener('click', () => handlers.onRacketResume())
    q('[data-rquit]').addEventListener('click', () => handlers.onRacketQuit())
    for (const el of Array.from(parent.querySelectorAll('[data-rlen]')) as HTMLElement[]) {
      el.addEventListener('click', () => handlers.onRacketLength(Number(el.dataset.rlen)))
    }
    for (const el of Array.from(parent.querySelectorAll('[data-rauto]')) as HTMLElement[]) {
      el.addEventListener('click', () => handlers.onRacketAuto(el.dataset.rauto === '1'))
    }
    this.resume.addEventListener('click', () => handlers.onResume())
    q('[data-mpleave]').addEventListener('click', () => handlers.onLeaveMultiplayer())
    q('[data-tomenu]').addEventListener('click', () => handlers.onMainMenu())
    const mic = q('[data-gmic]')
    mic.addEventListener('mousedown', (e) => e.stopPropagation())
    mic.addEventListener('click', () => handlers.onMic())
    this.chatInput = q('[data-gtext]') as HTMLInputElement
    this.chatMsgs = q('[data-gmsgs]')
    q('[data-gsay]').addEventListener('submit', (e) => {
      e.preventDefault()
      const text = this.chatInput.value.trim()
      if (text) handlers.onChat(text)
      this.closeChat()
    })
    this.chatInput.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Escape') this.closeChat()
    })
    this.chatInput.addEventListener('keyup', (e) => e.stopPropagation())
    this.setMultiplayer(false)
  }

  private readonly chatInput: HTMLInputElement
  private readonly chatMsgs: HTMLElement
  private multiplayer = false
  private readonly formation: HTMLSelectElement
  private readonly style: HTMLSelectElement
  private readonly weather: HTMLSelectElement
  private readonly shootout: HTMLSelectElement
  private onTab: (tab: MenuTab) => void = () => {}
  /** Which keys do what, for the key list on screen. */
  bindings: Bindings = DEFAULT_BINDINGS

  /** A container the game fills itself (training, tournament, full time, keys, tip). */
  slot(name: string): HTMLElement {
    return this.root.querySelector(`[data-slot="${name}"]`) as HTMLElement
  }

  /** Gantoise's tactic in the menu. The formations are named for the team size being played. */
  selectTactic(t: Tactic): void {
    const size = teamShape().length > 8 ? 11 : 8
    this.formation.innerHTML = FORMATION_ORDER.map((id) => `<option value="${id}" title="${FORMATIONS[id].blurb}">${FORMATIONS[id].label[size]} · ${FORMATIONS[id].blurb.split(':')[0]}</option>`).join('')
    this.formation.value = t.formation
    this.style.value = t.style
    this.moreSummary()
  }

  selectWeather(id: WeatherId): void {
    this.weather.value = id
    this.moreSummary()
  }

  selectShootout(on: boolean): void {
    this.shootout.value = on ? '1' : '0'
    this.moreSummary()
  }

  /** A fixed position was chosen: what it is for, before playing. */
  private explainPosition(): void {
    const name = (this.myRole.selectedOptions[0]?.textContent ?? '').replace(tr('Mijn speler: {name}', { name: '' }), '')
    const what = this.root.querySelector('[data-mpopwhat]')
    if (what) what.textContent = name
    this.card.classList.add('mpopopen')
  }

  /** What is chosen under "Meer keuzes", in short, on the button. */
  private moreSummary(): void {
    const text = (s: HTMLSelectElement | undefined) => s?.selectedOptions[0]?.textContent ?? ''
    // Multiplayer has no fixed position (the row is hidden there).
    const role = this.card?.dataset.tab === 'multi' ? '' : text(this.myRole).replace(tr('Mijn speler: {name}', { name: '' }), '')
    const parts = [text(this.formation).split(' · ')[0], role, text(this.weather)]
    const el = this.root.querySelector('[data-moresum]')
    if (el) el.textContent = parts.filter(Boolean).join(' · ')
  }

  /** The menu's settings can't be changed (online: the room decides). */
  lockSettings(locked: boolean): void {
    for (const el of [this.formation, this.style, this.weather, this.shootout, this.catSelect, ...this.genders, ...this.locals]) el.disabled = locked
  }

  /** Multiplayer on/off: other menu buttons, the in-game mic button and chat. */
  setMultiplayer(on: boolean): void {
    this.multiplayer = on
    const show = (sel: string, visible: boolean) => ((this.root.querySelector(sel) as HTMLElement).style.display = visible ? '' : 'none')
    show('[data-mpleave]', on)
    show('[data-start]', !on)
    show('[data-gmic]', on)
    show('[data-gchat]', on)
    document.body.classList.toggle('mp', on)
    // Online the room decides: no sheets to switch, only carrying on or leaving.
    this.card.classList.toggle('mp', on)
    if (on) this.setTab('match')
    if (!on) this.chatMsgs.innerHTML = ''
  }

  setMic(on: boolean, available = true): void {
    const mic = this.root.querySelector('[data-gmic]') as HTMLElement
    mic.classList.toggle('on', on)
    ;(this.root.querySelector('[data-gmiclabel]') as HTMLElement).textContent = !available ? tr('Geen micro') : on ? tr('Micro aan') : tr('Micro uit')
  }

  /** A chat line over the game; it fades after a few seconds. */
  chat(from: string, text: string): void {
    const line = document.createElement('div')
    const b = document.createElement('b')
    b.textContent = from
    line.append(b, ' ', text)
    this.chatMsgs.appendChild(line)
    while (this.chatMsgs.childElementCount > 5) this.chatMsgs.firstElementChild?.remove()
    window.setTimeout(() => line.classList.add('old'), 7000)
  }

  get chatting(): boolean {
    return document.activeElement === this.chatInput
  }

  openChat(): void {
    if (!this.multiplayer) return
    this.chatInput.parentElement?.classList.add('open')
    this.chatInput.focus()
  }

  closeChat(): void {
    this.chatInput.value = ''
    this.chatInput.blur()
    this.chatInput.parentElement?.classList.remove('open')
  }

  /** Put the right letters (AZERTY/QWERTY) into the menu's help text. */
  private applyKeyLabels(): void {
    for (const el of Array.from(this.root.querySelectorAll('[data-key]')) as HTMLElement[]) {
      el.textContent = KEY_LABEL[el.dataset.key ?? ''] ?? el.textContent
    }
  }

  /** True while the player model is still loading (starting waits for it). */
  get loading(): boolean {
    return (this.root.querySelector('[data-start]') as HTMLButtonElement).disabled
  }

  /** Loading screen: progress of the player model; the start buttons wait until it's done. */
  setLoading(fraction: number | null, text?: string): void {
    const box = this.root.querySelector('[data-loading]') as HTMLElement
    const fill = this.root.querySelector('.lfill2') as HTMLElement
    const label = this.root.querySelector('[data-loadtext]') as HTMLElement
    const buttons = Array.from(this.root.querySelectorAll('[data-start], [data-racketstart], [data-waitload]')) as HTMLButtonElement[]
    if (fraction === null) {
      box.style.display = 'none'
      for (const b of buttons) b.disabled = false
      return
    }
    box.style.display = 'flex'
    fill.style.transform = `scaleX(${fraction.toFixed(3)})`
    label.textContent = text ?? tr('Spelers laden… {n}%', { n: Math.round(fraction * 100) })
    for (const b of buttons) b.disabled = true
  }

  canvas(): HTMLCanvasElement {
    return this.root.querySelector('canvas.view') as HTMLCanvasElement
  }

  /** Field or hall; `glow`: the hall in fluo (glow-in-the-dark). */
  selectMode(mode: GameMode, glow = false): void {
    const on = glow && mode === 'indoor' ? 'glow' : mode
    for (const el of this.modes) el.classList.toggle('on', el.dataset.mode === on)
    this.chosen.mode = mode
    this.chosen.glow = on === 'glow'
    this.summarise()
  }

  /** The admin switched the fluo edition on: "Fluo" shows next to field and hall. */
  setGlowAvailable(on: boolean): void {
    for (const el of this.modes) if (el.dataset.mode === 'glow') el.hidden = !on
  }

  /** The news about the fluo edition, with the real tournament (glow.ts): shown when Fluo is chosen. */
  showGlowNews(): void {
    this.card.classList.add('glowopen')
  }

  /**
   * The weak graphics card is drawing the game: a line at the bottom of the menu, and the steps to
   * switch at the top of the help panel (which the line opens). On Windows the steps include the
   * PowerShell command that sets the same choice. × hides the line for good on this computer.
   * Null: nothing to say.
   */
  setGpuAdvice(advice: GpuAdvice | null, onDismiss?: () => void): void {
    const open = this.root.querySelector('[data-gpuopen]') as HTMLElement
    const steps = this.root.querySelector('[data-gpusteps]') as HTMLElement
    this.card.classList.toggle('gpu', advice !== null)
    open.textContent = advice ? `⚠ ${advice.line} ${tr('Hoe los ik dat op?')}` : ''
    steps.replaceChildren()
    if (!advice) return
    const title = document.createElement('b')
    title.textContent = tr('Sterke grafische kaart gebruiken')
    const list = document.createElement('ol')
    for (const s of advice.steps) list.appendChild(Object.assign(document.createElement('li'), { textContent: s }))
    steps.append(title, list)
    if (advice.command) {
      const note = document.createElement('p')
      note.textContent = tr('Of sneller: open PowerShell (Start → typ PowerShell), plak dit commando, druk op Enter en herstart de browser. Het zet dezelfde Windows-instelling, alleen voor deze browser; beheerdersrechten zijn niet nodig.')
      const row = document.createElement('div')
      row.className = 'gcode'
      const code = document.createElement('code')
      code.textContent = advice.command
      const copy = document.createElement('button')
      copy.type = 'button'
      copy.className = 'link'
      copy.textContent = tr('Kopieer')
      const command = advice.command
      copy.onclick = () => {
        void navigator.clipboard?.writeText(command).then(() => {
          copy.textContent = tr('Gekopieerd')
          window.setTimeout(() => (copy.textContent = tr('Kopieer')), 2000)
        })
      }
      row.append(code, copy)
      steps.append(note, row)
    }
    open.onclick = () => this.card.classList.add('help')
    ;(this.root.querySelector('[data-gpuclose]') as HTMLElement).onclick = (event) => {
      event.stopPropagation()
      this.setGpuAdvice(null)
      onDismiss?.()
    }
  }

  /** The menu's three sheets: a match against the computer, the training, playing online. */
  get tab(): MenuTab {
    return (this.card.dataset.tab as MenuTab) ?? 'match'
  }

  /** The sport chosen at the top: hockey, tennis or padel. */
  get sport(): MenuSport {
    return (this.card.dataset.sport as MenuSport) ?? 'hockey'
  }

  /** Pick a sport: its match sheet opens; training only exists for hockey. */
  setSport(sport: MenuSport): void {
    this.card.dataset.sport = sport
    for (const el of Array.from(this.card.querySelectorAll('[data-sport]')) as HTMLElement[]) el.classList.toggle('on', el.dataset.sport === sport)
    const q = (s: string) => this.root.querySelector(s) as HTMLElement
    q('[data-matchsmall]').textContent = sport === 'hockey' ? tr('tegen de computer') : sport === 'tennis' ? tr('één tegen één') : tr('dubbel, met glas')
    q('[data-onlinesmall]').textContent = sport === 'hockey' ? tr('op deze computer of online') : sport === 'tennis' ? tr('online, met z\'n tweeën') : tr('online, 2 tot en met 4')
    this.setTab(sport === 'hockey' ? 'match' : sport)
  }

  setTab(tab: MenuTab): void {
    this.card.dataset.tab = tab
    const sport: MenuSport = tab === 'tennis' || tab === 'padel' ? tab : tab === 'online' ? this.sport : 'hockey'
    if (this.card.dataset.sport !== sport) {
      this.card.dataset.sport = sport
      for (const el of Array.from(this.card.querySelectorAll('[data-sport]')) as HTMLElement[]) el.classList.toggle('on', el.dataset.sport === sport)
    }
    // The second row: "Wedstrijd" stands for the sport's match sheet.
    const shown = tab === 'tennis' || tab === 'padel' ? 'match' : tab
    for (const el of Array.from(this.card.querySelectorAll('[data-tabbtn]')) as HTMLElement[]) el.classList.toggle('on', el.dataset.tabbtn === shown)
    if (tab === 'tennis' || tab === 'padel') {
      if (!this.card.classList.contains('paused')) this.setRacketPaused(false)
    }
    this.summarise()
    if (this.formation) this.moreSummary()
    this.onTab(tab)
  }

  /** The line under the crests ("U10 · 8 tegen 8 op het veld · Normaal"). */
  private summarise(): void {
    const set = this.chosen.mode === 'indoor' ? CATEGORIES[this.chosen.cat]?.indoor : CATEGORIES[this.chosen.cat]?.outdoor
    const n = set?.onField ?? (this.chosen.mode === 'indoor' ? 6 : 8)
    const venue = tr(this.chosen.mode !== 'indoor' ? '{n} tegen {m} op het veld' : this.chosen.glow ? '{n} tegen {m} in fluo' : '{n} tegen {m} in de zaal', { n, m: n })
    const cat = CATEGORIES[this.chosen.cat]?.label ?? ''
    // Multiplayer on this computer: together (at the chosen level) or against each other.
    const multi = this.card?.dataset.tab === 'multi'
    const two = !multi ? [this.chosen.level] : this.localMode === 'versus' ? [tr('speler 1 tegen speler 2')] : [tr('met 2 samen'), this.chosen.level]
    const chips = [cat, venue, ...two].filter(Boolean)
    ;(this.root.querySelector('[data-chips]') as HTMLElement).innerHTML = chips.map((c) => `<span>${c}</span>`).join('')
    // Tennis and padel: the same line under the crests.
    const sport = this.card?.dataset.sport
    const racket = sport === 'padel' ? [tr('Padel'), tr('2 tegen 2')] : [tr('Tennis'), tr('1 tegen 1'), tr('op gravel')]
    const rchips = [...racket, this.chosen.level, tr('tot {n} games', { n: this.chosen.games })].filter(Boolean)
    ;(this.root.querySelector('[data-rchips]') as HTMLElement).innerHTML = rchips.map((c) => `<span>${c}</span>`).join('')
  }

  /**
   * Alone or with two on this computer: the buttons, and (with two) each player's input and how it
   * is played. `pads`: controllers connected now (a chosen one that is missing gets a warning).
   */
  selectLocal(mode: LocalMode, sources: readonly InputSource[], pads: number): void {
    this.localMode = mode
    for (const el of this.locals) el.classList.toggle('on', el.dataset.local === mode)
    // Against each other both sides' computer players play at the same level: no level to pick.
    this.card.dataset.localmode = mode
    this.localSelects.forEach((el, seat) => (el.value = sources[seat]))
    const missing = sources.filter((s) => (s === 'pad1' && pads < 1) || (s === 'pad2' && pads < 2))
    const lines = sources.map((s, seat) => `<b>${tr('Speler {n}', { n: seat + 1 })}</b> ${SOURCE_HELP[s]}.`)
    if (missing.length) lines.push(`<em>${tr('{what} niet gevonden: sluit hem aan en druk op een knop.', { what: missing.map((s) => SOURCE_LABEL[s]).join(' + ') })}</em>`)
    ;(this.root.querySelector('[data-localhelp]') as HTMLElement).innerHTML = lines.join('<br>')
    this.summarise()
  }

  /** Highlight the age category, and put its rules in the menu's help text. */
  selectCategory(id: CategoryId): void {
    const c = CATEGORIES[id]
    this.catSelect.value = c.age
    const labels = genderLabels(c.age)
    for (const el of this.genders) {
      const girls = el.dataset.girls === '1'
      el.textContent = labels[girls ? 1 : 0]
      el.classList.toggle('on', girls === c.girls)
    }
    this.chosen.cat = id
    this.summarise()
    const help = this.root.querySelector('[data-rulehelp]') as HTMLElement
    help.textContent =
      c.age === 'senior'
        ? tr('Senioren (FIH): {n} tegen {n}, {q} kwarten. Strafcorner met {d} verdedigers + keeper, de rest voorbij de middellijn. Hoge bal mag, behalve gevaarlijk bij een tegenstander. Zaal: {i} tegen {i}, geen slaan, wel een strafbal.', { n: c.outdoor.onField, q: c.outdoor.periods, d: c.outdoor.cornerDefenders, i: c.indoor.onField })
        : tr('{cat}-regels (KBHB): vrije slag op 5 m (zaal 3 m), hoge bal enkel op doel, strafcorner met {n} verdedigers + keeper.', { cat: c.label, n: c.outdoor.cornerDefenders })
  }

  private helpFor = ''
  private helpSince = 0

  /** Shown instead of the difficulty (multiplayer against each other: "TEGEN ELKAAR"). */
  levelText: string | null = null

  /** The away team's short name on the scoreboard (multiplayer: the other player's team). */
  setAwayName(short: string): void {
    this.awayName.textContent = short
  }

  /** The home team's short name on the scoreboard (GAN, or the first player's name). */
  setHomeName(short: string): void {
    this.homeName.textContent = short
  }

  selectOpponent(id: OpponentId): void {
    const o = OPPONENTS[id]
    for (const el of this.opps) el.classList.toggle('on', el.dataset.opp === id)
    this.awayName.textContent = o.short
    ;(this.root.querySelector('[data-crestaway]') as HTMLElement).textContent = o.short
    ;(this.root.querySelector('[data-teamaway]') as HTMLElement).textContent = o.name
    ;(this.root.querySelector('[data-rcrestaway]') as HTMLElement).textContent = o.short
    ;(this.root.querySelector('[data-rteamaway]') as HTMLElement).textContent = o.name
    // Team colour used by the scoreboard bar and the away goal banner.
    document.documentElement.style.setProperty('--harbour', css(o.shirt))
    document.documentElement.style.setProperty('--harbour-text', o.number)
  }

  showMenu(mode: MenuMode, selected: DifficultyId): void {
    this.menu.style.display = 'flex'
    // The match info behind the menu (hints, bench, minimap, ...) would only clutter it.
    this.root.classList.add('menu-open')
    this.card.classList.remove('help')
    this.card.classList.toggle('paused', mode === 'pause')
    if (mode === 'pause') this.setTab('match')
    this.resume.style.display = mode === 'pause' ? 'inline-block' : 'none'
    this.startBtn.textContent = mode === 'pause' ? tr('Opnieuw beginnen') : tr('Start wedstrijd')
    // Paused: carrying on is the main button, starting over the quiet one.
    this.startBtn.className = mode === 'pause' ? 'secondary' : 'primary'
    this.startBtn.style.display = this.multiplayer ? 'none' : ''
    // Paused alone: also back to the start menu (online: "Multiplayer verlaten" does that).
    ;(this.root.querySelector('[data-tomenu]') as HTMLElement).style.display = mode === 'pause' && !this.multiplayer ? '' : 'none'
    ;(this.root.querySelector('[data-learnbtn]') as HTMLElement).style.display = mode === 'start' && !this.multiplayer ? '' : 'none'
    this.select(selected)
  }

  /** Tennis or padel paused: the sport's sheet, with carry on / start again / back to the menu. */
  showRacketPause(sport: 'tennis' | 'padel', selected: DifficultyId, online = false): void {
    this.showMenu('start', selected)
    this.card.classList.add('paused')
    this.setTab(sport)
    this.setRacketPaused(true)
    // Online: carry on or leave; a new match is started by the room's maker at the end.
    const q = (s: string) => this.root.querySelector(s) as HTMLElement
    q('[data-racketstart]').style.display = online ? 'none' : ''
    q('[data-rquit]').textContent = online ? tr('Multiplayer verlaten') : tr('Naar het menu')
  }

  /** Show the pause buttons on the tennis/padel sheet (or the plain start button). */
  setRacketPaused(paused: boolean): void {
    const q = (s: string) => this.root.querySelector(s) as HTMLElement
    q('[data-rresume]').style.display = paused ? '' : 'none'
    q('[data-rquit]').style.display = paused ? '' : 'none'
    if (!paused) q('[data-racketstart]').style.display = ''
    const start = q('[data-racketstart]')
    start.textContent = paused ? tr('Opnieuw beginnen') : tr('Start wedstrijd')
    start.className = paused ? 'secondary' : 'primary'
  }

  /** Tennis/padel: running by itself or steered. */
  selectRacketAuto(on: boolean): void {
    for (const el of Array.from(this.root.querySelectorAll('[data-rauto]')) as HTMLElement[]) el.classList.toggle('on', (el.dataset.rauto === '1') === on)
  }

  /** The chosen length of a tennis/padel match. */
  selectRacketLength(games: number): void {
    this.chosen.games = games
    this.summarise()
    for (const el of Array.from(this.root.querySelectorAll('[data-rlen]')) as HTMLElement[]) el.classList.toggle('on', Number(el.dataset.rlen) === games)
  }

  hideMenu(): void {
    this.menu.style.display = 'none'
    this.root.classList.remove('menu-open')
  }

  select(id: DifficultyId): void {
    for (const el of this.options) el.classList.toggle('on', el.dataset.diff === id)
    this.chosen.level = DIFFICULTIES[id].label
    this.summarise()
  }

  private tipShown = ''
  private myRole!: HTMLSelectElement

  /** "Mijn speler": the positions on the field in this game form, and the choice. */
  selectMyRole(roles: readonly { role: Role; label: string }[], role: Role | null): void {
    this.myRole.innerHTML = `<option value="">${tr('Hele ploeg (wisselen)')}</option>${roles.map((r) => `<option value="${r.role}">${tr('Mijn speler: {name}', { name: POSITION_NAME[r.label] ?? r.label })}</option>`).join('')}`
    // A position that sits out here (the hall): the game puts the user in another one.
    this.myRole.value = role && roles.some((r) => r.role === role) ? role : role ? (roles.find((r) => r.role === 'ST') ?? roles[roles.length - 1]).role : ''
    this.moreSummary()
  }
  private learnShown = ''

  /** The "Leer spelen" step under way ('' for none). */
  showLearn(text: string): void {
    if (text === this.learnShown) return
    this.learnShown = text
    const el = this.root.querySelector('[data-learn]') as HTMLElement
    el.textContent = text
    el.classList.toggle('show', !!text)
  }

  /** The tip of the moment (null: none). */
  showTip(id: TipId | null, device: Device): void {
    // A tablet or phone shows its buttons on screen: name those, also before the first tap on them.
    const shown: Device = device !== 'gamepad' && document.body.classList.contains('touch') ? 'touch' : device
    const html = id ? tipText(id, shown, this.bindings) : ''
    if (html === this.tipShown) return
    this.tipShown = html
    const el = this.root.querySelector('[data-ctip]') as HTMLElement
    if (html) el.innerHTML = `<span>${tr('Tip')}</span><div>${html}</div>`
    el.classList.toggle('show', !!html)
  }

  update(match: Match, device: Device, padConnected: boolean): void {
    // First, while the page's layout is still clean: the map asks whether it is shown.
    this.drawMap(match)
    // Every write below only when the value changed: each write to the page makes the browser
    // work out styles and layout again.
    const secs = Math.ceil(match.clock)
    const m = Math.floor(secs / 60)
    const s = secs % 60
    // U10: two halves outdoors, four quarters in the hall.
    setText(this.quarter, PITCH.periods === 2 ? `H${match.quarter}` : `Q${match.quarter}`)
    setText(this.clock, `${m}:${s.toString().padStart(2, '0')}`)
    setText(this.home, String(match.score[0]))
    setText(this.away, String(match.score[1]))
    setText(this.level, this.levelText ?? match.difficulty.label.toUpperCase())
    const bench = match.bench.map((b) => `<span><i>${esc(b.number)}</i>${esc(b.name)}</span>`).join('')
    if (bench !== this.lastBench) {
      this.lastBench = bench
      this.bench.innerHTML = bench ? `<b>${tr('BANK')}</b>${bench}` : ''
    }
    const showSub = match.subNotice !== '' && match.time - match.subNoticeAt < 4
    this.subToast.classList.toggle('show', showSub)
    if (showSub) setText(this.subText, tm(match.subNotice))
    // Training: one line with goals and lap times instead of the match information.
    document.body.classList.toggle('training', match.training)
    const fmt = (t: number | null) => (t === null ? '–' : `${t.toFixed(1)} s`)
    // During a stoppage the big banner tells the story; the small status line stays quiet.
    const status = match.session
      ? tm(match.session.status(match))
      : match.training
      ? tr('TRAINING · tijd {time} · poortjes {gates} · laatste {last} · beste {best} · goals {n}', { time: fmt(match.lapTime()), gates: `${match.cones.filter((c) => c.state === 'done').length}/${match.cones.length}`, last: fmt(match.lastLap), best: fmt(match.bestLap), n: match.trainingGoals })
      : match.stopped
        ? ''
        : tm(match.hudStatus())
    setStyle(this.status, 'display', status ? 'block' : 'none')
    setText(this.status, status)
    const player = match.players[match.controlled]
    setText(this.num, String(player.number))
    setText(this.name, player.name.toUpperCase())
    // The position and what this player is good at, e.g. "CM · Spelverdeler".
    setText(this.role, player.role === 'GK' ? tr(player.label) : `${tr(player.label)} · ${specialityOf(player)}`)
    setStyle(this.staminaFill, 'width', `${Math.round(player.stamina * 100)}%`)
    this.stamina.classList.toggle('low', player.stamina < 0.3)
    this.stamina.classList.toggle('tired', player.exhausted > 0)
    setText(this.staminaText, player.exhausted > 0 ? tr('UITGEPUT — je loopt trager') : player.stamina < 0.3 ? tr('bijna op') : '')
    // On a tablet the buttons are on screen, so the key list is hidden.
    setStyle(this.hints, 'display', device === 'touch' || document.body.classList.contains('touch') ? 'none' : '')
    // The keys come as tips when they are useful (tips.ts); all of them are under "?" in the menu.
    const lines = [...(this.multiplayer && device !== 'gamepad' ? [tr('Enter chatten')] : []), device === 'gamepad' ? tr('Start menu') : tr('Esc menu')]
    const extra = padConnected && device === 'keyboard' ? tr('Controller verbonden') : ''
    const hints = [extra, ...lines].filter(Boolean).map((l) => `<div>${l}</div>`).join('')
    if (hints !== this.lastHints) {
      this.lastHints = hints
      this.hints.innerHTML = hints
    }

    // Training: instructions until the first attempt starts (or for the first seconds of a drill),
    // then the result of each attempt. The shoot-out after a match shows its results the same way.
    const result = match.session ? match.session.result : match.training ? match.trainingResult : null
    const help = this.root.querySelector('[data-trainhelp]') as HTMLElement
    const drillKey = match.training ? match.drill : ''
    if (drillKey !== this.helpFor) {
      this.helpFor = drillKey
      this.helpSince = match.time
      if (match.training) {
        ;(this.root.querySelector('[data-traintitle]') as HTMLElement).textContent = `${tr('TRAINING')} · ${DRILLS[match.drill].label.toUpperCase()}`
        ;(this.root.querySelector('[data-traintext]') as HTMLElement).innerHTML = DRILLS[match.drill].help
      }
    }
    const fresh = match.session ? match.time - this.helpSince < 7 : match.lapTime() === null
    help.classList.toggle('show', match.training && !(result && !match.session) && fresh)
    const banner = match.session || match.training ? (result?.title ?? '') : match.banner()
    if (banner !== this.lastBanner) {
      this.lastBanner = banner
      this.banner.classList.remove('show', 'home', 'away')
      if (banner) {
        void this.banner.offsetWidth // restart the CSS animation
        this.banner.classList.add('show')
        if (match.phase === 'goal') this.banner.classList.add(match.goalTeam === 0 ? 'home' : 'away')
        if (result?.good) this.banner.classList.add('home')
      }
      this.bannerText.textContent = result ? tm(result.title) : match.phase === 'goal' && !match.stopped ? tr('GOAL!') : tm(banner).toUpperCase()
      this.scorer.textContent = result
        ? tm(result.detail)
        : match.stopped
        ? tm(match.stopDetail)
        : match.phase === 'goal' && match.scorer
          ? tr('{name} scoort voor {team}!', { name: match.scorer, team: match.teamName(match.goalTeam) })
          : ''
    }

    const charging = match.charging || match.passCharging
    this.power.classList.toggle('show', charging)
    const value = match.charging ? match.shotPower : match.passPower
    const shot = value >= SHOT_FROM
    this.power.classList.toggle('pass', !shot)
    this.power.classList.toggle('air', match.charging)
    setText(this.powerKind, match.charging ? tr('LUCHT') : tr('GROND'))
    // Without hitting (the hall) a full charge is a hard push.
    setText(this.powerLabel, shot ? (rules().hitting ? tr('SCHOT') : tr('HARDE PUSH')) : tr('PASS'))
    setStyle(this.fill, 'width', `${Math.round(value * 100)}%`)
  }

  private lastHints = ''
  /** When the map was last drawn (ms), and the field drawn once for it (with what it was drawn for). */
  private mapAt = -Infinity
  private mapField: HTMLCanvasElement | null = null
  private mapFieldKey = ''

  private drawMap(match: Match): void {
    // The dots move smoothly enough at 30 drawings a second (the game may draw 60 to 144).
    const now = performance.now()
    if (now - this.mapAt < MAP_INTERVAL) return
    this.mapAt = now
    // Hidden on small screens: skip the drawing work too.
    if (this.map.offsetParent === null) return
    const ctx = this.ctx
    const w = this.map.width
    const h = this.map.height
    const pad = 10
    const xOf = (x: number) => ((x + PITCH.halfL) / PITCH.length) * (w - pad * 2) + pad
    const yOf = (z: number) => ((PITCH.halfW - z) / PITCH.width) * (h - pad * 2) + pad
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(this.fieldImage(w, h, xOf, yOf), 0, 0)
    for (const p of match.players) {
      if (match.isParked(p.index)) continue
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

  /** The map's field and lines, drawn once per size and pitch (outdoor or the hall). */
  private fieldImage(w: number, h: number, xOf: (x: number) => number, yOf: (z: number) => number): HTMLCanvasElement {
    const key = `${w}x${h} ${PITCH.length} ${PITCH.width} ${PITCH.area23} ${PITCH.circleR} ${MODE.indoor}`
    if (this.mapField && key === this.mapFieldKey) return this.mapField
    this.mapFieldKey = key
    const canvas = this.mapField ?? document.createElement('canvas')
    this.mapField = canvas
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
    const pad = 10
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = 'rgba(31, 98, 184, 0.75)'
    ctx.fillRect(xOf(-PITCH.halfL), yOf(PITCH.halfW), xOf(PITCH.halfL) - xOf(-PITCH.halfL), yOf(-PITCH.halfW) - yOf(PITCH.halfW))
    ctx.strokeStyle = 'rgba(255,255,255,0.8)'
    ctx.lineWidth = 1
    ctx.strokeRect(xOf(-PITCH.halfL), yOf(PITCH.halfW), xOf(PITCH.halfL) - xOf(-PITCH.halfL), yOf(-PITCH.halfW) - yOf(PITCH.halfW))
    ctx.beginPath()
    // The indoor hall has only a centre line, no 23 m lines.
    const lines = MODE.indoor ? [0] : [0, PITCH.halfL - PITCH.area23, -PITCH.halfL + PITCH.area23]
    for (const x of lines) {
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
    return canvas
  }
}

/** The minimap is drawn at most this often (ms). */
const MAP_INTERVAL = 1000 / 30

/** Write an element's text only when it changed. */
function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text
}

/** Write one inline style only when it changed. */
function setStyle(el: HTMLElement, prop: 'display' | 'width', value: string): void {
  if (el.style[prop] !== value) el.style[prop] = value
}
