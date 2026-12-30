import type { Match } from '../sim/match'
import type { SimEvent } from '../sim/events'
import { MODE } from '../sim/pitch'
import { fullName } from '../sim/category'
import { language, t as tr, type Lang } from '../i18n/i18n'

/**
 * The stadium announcer, spoken by the browser's own voice
 * (Web Speech API: no sound files). Only with a voice in the language of the game: for Dutch
 * preferably Flemish (nl-BE), else one from the Netherlands. Without one the game stays silent
 * rather than read Dutch with an English accent.
 *
 * The announcer: the welcome at the walk-out (not the line-up: reading all the names takes
 * longer than the walk-out, the card shows them), goals (scorer, number and
 * score), substitutions, penalty corners and strokes, half-time and full time: only when play
 * has stopped, never during play. A parent shouts "Jaaa!" for a Gantoise goal, just before the
 * announcer.
 *
 * The lines wait in our own queue and go to the browser one at a time, because of two quirks of
 * Chrome and Edge: a line spoken right after `cancel()` is often dropped without a word (so after
 * an interruption, such as a goal, the next line waits a moment), and now and then an utterance
 * never reports its end (so one that takes far too long is let go). A voice that
 * fails (an online voice without internet) is swapped for the next best one; F shows the voice
 * and the last problem.
 *
 * Two announcers take turns, a man and a woman (Edge: Arnaud and Dena from Flanders), one per
 * announcement, so the lines of one goal are said by the same voice. With only one voice
 * (Chrome: Google Nederlands) the second announcer is that voice a little lower.
 */

interface Line {
  text: string
  /** Shouts from the side-line: higher and quicker, a little softer. */
  shout?: boolean
  /** Which announcer says it (0 or 1, see `voices`). */
  speaker?: number
}

const SHOUTS_GOAL = [tr('Jaaaa!'), tr('Goal!'), tr('Ja! Ja! Ja!')]

const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]

/** Spoken score, e.g. "Gantoise 2, Rode Leeuwen 1." */
function scoreLine(match: Match): string {
  return `${match.teamName(0)} ${match.score[0]}, ${match.teamName(1)} ${match.score[1]}.`
}

export class Announcer {
  /** The announcers: two voices (a man and a woman when the browser has both), one, or none. */
  private voices: SpeechSynthesisVoice[] = []
  /** Whose turn the next announcement is. */
  private turn = 0
  /** Other Dutch voices for the parents (the announcer's own when there is only one). */
  private parents: SpeechSynthesisVoice[] = []
  private readonly synth: SpeechSynthesis | null = typeof speechSynthesis !== 'undefined' ? speechSynthesis : null
  /** The walk-out's welcome has been spoken. */
  private welcomed = false
  private wasIntro = false
  private hadSession = false
  /** Lines waiting their turn (see `pump`). */
  private queue: Line[] = []
  /** The line being spoken (kept referenced, or Chrome may drop its events), and since when (ms). */
  private current: SpeechSynthesisUtterance | null = null
  private currentSince = 0
  /** No new line before this time (ms): right after cancel() the next line is often dropped. */
  private holdUntil = 0
  /** Voices that failed this visit, and the last problem (for the F overlay). */
  private readonly failed = new Set<string>()
  /** Called when the announcer (not a shout) starts a line: the crowd quietens down. */
  onSpeak: (() => void) | null = null
  private lastProblem = ''

  constructor() {
    if (!this.synth) return
    this.choose()
    // Chrome and Edge load their voices a moment later.
    this.synth.addEventListener?.('voiceschanged', () => this.choose())
  }

  /** Pick the voices, leaving out the ones that failed. */
  private choose(): void {
    const voices = (this.synth?.getVoices() ?? []).filter((v) => !this.failed.has(v.name))
    this.voices = pickAnnouncers(voices)
    this.parents = voices.filter((v) => v.lang.toLowerCase().startsWith(language()) && !this.voices.includes(v))
  }

  private get voice(): SpeechSynthesisVoice | null {
    return this.voices[0] ?? null
  }

  /** For the F overlay: which voice speaks, and the last problem. */
  statusLine(): string {
    const name = (v: SpeechSynthesisVoice) => `${v.name} (${v.lang}${v.localService ? '' : ', online'})`
    const voice = this.voices.length ? this.voices.map(name).join(' en ') : `geen stem voor ${language()} in deze browser`
    return `\nomroeper: ${voice}${this.lastProblem ? ` · laatste fout: ${this.lastProblem}` : ''}`
  }

  /** Is there a voice to speak with, in the language of the game? */
  get available(): boolean {
    return this.voice !== null
  }

  /** Stop talking (menu opened, match left, sound off). */
  stop(): void {
    if (!this.synth) return
    if (this.current || this.queue.length || this.synth.speaking || this.synth.pending) {
      this.synth.cancel()
      this.holdUntil = performance.now() + 250
    }
    this.queue = []
    this.current = null
  }

  /** Stop what is being said and say these lines instead (after the pause cancel() needs). */
  private interrupt(lines: Line[]): void {
    this.stop()
    this.holdUntil = performance.now() + 250
    this.queue.push(...this.nextSpeaker(lines))
  }

  /** The next announcer takes these lines (one announcement: the same voice throughout). */
  private nextSpeaker(lines: Line[]): Line[] {
    const speaker = this.turn++ % 2
    return lines.map((l) => (l.shout ? l : { ...l, speaker }))
  }

  /** Hand the next waiting line to the browser when it is free. Called every frame. */
  private pump(): void {
    const synth = this.synth
    if (!synth || !this.voice) return
    const now = performance.now()
    if (this.current) {
      // Stuck (the browser never said it finished): let it go.
      if (now - this.currentSince < 15000) return
      synth.cancel()
      this.current = null
      this.holdUntil = now + 250
      return
    }
    if (now < this.holdUntil || !this.queue.length) return
    if (synth.paused) synth.resume()
    const line = this.queue.shift() as Line
    const own = this.voices[(line.speaker ?? 0) % this.voices.length] ?? this.voice
    const voice = line.shout && this.parents.length ? pick(this.parents) : own
    // Only one voice: the second announcer speaks it a little lower.
    const lower = this.voices.length === 1 && line.speaker === 1
    const u = new SpeechSynthesisUtterance(line.text)
    u.voice = voice
    u.lang = voice.lang
    if (line.shout) {
      // A different parent each time: another pitch.
      u.pitch = 1.15 + Math.random() * 0.5
      u.rate = 1.15
      u.volume = 0.75
    } else {
      u.pitch = lower ? 0.78 : 0.95
      u.rate = lower ? 0.97 : 1.02
      u.volume = 1
    }
    if (!line.shout) u.onstart = () => this.onSpeak?.()
    u.onend = () => {
      if (this.current === u) this.current = null
    }
    u.onerror = (e) => {
      if (this.current === u) this.current = null
      if (e.error === 'interrupted' || e.error === 'canceled') return
      // This voice doesn't work here (e.g. an online voice without internet): use another one.
      this.lastProblem = `${voice.name}: ${e.error}`
      console.warn('Announcer voice failed', voice.name, e.error)
      this.failed.add(voice.name)
      this.choose()
    }
    this.current = u
    this.currentSince = now
    synth.speak(u)
  }

  /**
   * Every frame of a hockey match: what happened (`events`, as drained this frame) and the
   * state, for the walk-out. `quiet`: sound off, a menu open or a replay showing.
   */
  watch(match: Match, events: readonly SimEvent[], quiet: boolean): void {
    if (!this.synth || !this.voice) return
    if (quiet) {
      this.stop()
      this.wasIntro = match.introAt >= 0
      return
    }
    // Trainings and the shoot-out have their own rhythm: no announcer (but the whistle that ends
    // a drawn match and starts the shoot-out is still announced).
    const session = match.session !== null
    const started = session && !this.hadSession
    this.hadSession = session
    if (match.training || (session && !started)) return
    this.walkOut(match)
    for (const e of events) this.onEvent(match, e, events)
    this.pump()
  }

  private walkOut(match: Match): void {
    const t = match.introAt
    if (t >= 0 && !this.wasIntro) {
      this.welcomed = false
      this.stop()
    }
    // Skipped: stop the welcome halfway.
    if (t < 0 && this.wasIntro) this.stop()
    this.wasIntro = t >= 0
    if (t < 0) return
    if (!this.welcomed && t > 0.6) {
      this.welcomed = true
      this.say({ text: tr(MODE.indoor ? 'Goedemiddag, en welkom in de sporthal van Gantoise! Vandaag: {a} tegen {b}.' : 'Goedemiddag, en welkom in het Gantoise-stadion! Vandaag: {a} tegen {b}.', { a: match.teamName(0), b: match.teamName(1) }) })
    }
  }

  private onEvent(match: Match, e: SimEvent, all: readonly SimEvent[]): void {
    if (e.kind === 'whistle') {
      switch (e.signal) {
        case 'goal': {
          // The most important line: whatever was being said makes way.
          const p = match.scorerIndex >= 0 ? match.players[match.scorerIndex] : null
          // The first teams by first name and surname.
          const who = p && p.team === e.team ? ` ${tr('Nummer {n}… {name}!', { n: p.number, name: fullName(p.name, p.team) })}` : ''
          this.interrupt([
            ...(e.team === 0 ? [{ text: pick(SHOUTS_GOAL), shout: true }] : []),
            { text: tr('Doelpunt voor {team}!', { team: match.teamName(e.team ?? 0) }) + who },
            { text: scoreLine(match) },
          ])
          break
        }
        case 'corner':
          this.say({ text: tr('Strafcorner voor {team}.', { team: match.teamName(e.team ?? 0) }) })
          break
        case 'stroke':
          this.say({ text: tr('Strafbal voor {team}!', { team: match.teamName(e.team ?? 0) }) })
          break
        case 'end':
          this.say({ text: this.endLine(match) })
          break
        default:
          break
      }
      return
    }
    if (e.kind === 'sub') {
      // One sentence for all of a team's changes at this stop (said with the first of them).
      const subs = all.filter((x) => x.kind === 'sub' && x.team === e.team && x.name)
      if (subs[0] !== e || e.team === undefined) return
      const team = e.team
      const parts = subs.map((x) => tr('{in} voor {out}', { in: fullName(match.players[x.player]?.name ?? '', team), out: fullName(x.name ?? '', team) }))
      const list = parts.length > 1 ? tr('{a} en {b}', { a: parts.slice(0, -1).join(', '), b: parts[parts.length - 1] }) : parts[0]
      this.say({ text: tr('Wissel bij {team}: {list}.', { team: match.teamName(e.team), list }) })
    }
  }

  /** The whistle at the end of a period: half-time, a quarter, or the end of the match. */
  private endLine(match: Match): string {
    if (match.session) return tr('Gelijkspel. {score} Er volgt een shoot-out!', { score: scoreLine(match) })
    if (match.phase === 'full') {
      const [a, b] = match.score
      if (a === b) return tr('Einde van de wedstrijd. Gelijkspel, {a} tegen {b}.', { a, b })
      const winner = a > b ? 0 : 1
      return tr('Einde van de wedstrijd! {team} wint met {a} tegen {b}.', { team: match.teamName(winner), a: Math.max(a, b), b: Math.min(a, b) })
    }
    if (match.message === 'Rust') return tr('Rust. {score}', { score: scoreLine(match) })
    const end = ['Einde van het eerste kwart. {score}', 'Einde van het tweede kwart. {score}', 'Einde van het derde kwart. {score}', 'Einde van het vierde kwart. {score}'][match.quarter - 1]
    return end ? tr(end, { score: scoreLine(match) }) : scoreLine(match)
  }

  /** Put a line in the queue (spoken in turn, see `pump`). */
  private say(line: Line): void {
    if (this.synth && this.voice) this.queue.push(...this.nextSpeaker([line]))
  }
}

/** The regions whose voice suits a club from Ghent best, per language. */
const NEAREST: Record<Lang, [string, string]> = { nl: ['nl-be', 'nl-nl'], en: ['en-gb', 'en-ie'], fr: ['fr-be', 'fr-fr'] }

/**
 * The best voice in the game's language: Flemish before Dutch from the Netherlands (British before
 * other English, Belgian before other French), and the natural-sounding ones (Edge's "Online
 * (Natural)" voices, Google's) before the older robotic ones.
 */
export function pickVoice(voices: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const score = (v: SpeechSynthesisVoice): number => {
    const lang = v.lang.toLowerCase().replace('_', '-')
    if (!lang.startsWith(language())) return -1
    const [best, next] = NEAREST[language()]
    let s = lang === best ? 10 : lang === next ? 6 : 4
    if (/natural|online|neural/i.test(v.name)) s += 3
    else if (/google/i.test(v.name)) s += 2
    return s
  }
  let best: SpeechSynthesisVoice | null = null
  let bestScore = -1
  for (const v of voices) {
    const s = score(v)
    if (s > bestScore) {
      bestScore = s
      best = v
    }
  }
  return bestScore >= 0 ? best : null
}

/** The voices of Edge (Microsoft), Windows, macOS/iOS and Chrome, by the name in them. */
const MALE_VOICES = /arnaud|maarten|frank|bart|xander|guus|daan|ryan|thomas|george|daniel|\bguy\b|david|uk english male|gerard|henri|\bpaul\b|claude/i
const FEMALE_VOICES = /dena|colette|fenna|hanna|ellen|claire|lotte|google nederlands|sonia|libby|maisie|hazel|susan|aria|jenny|zira|uk english female|google us english|charline|denise|eloise|julie|hortense|am[eé]lie|audrey|google français/i

/** A man's or a woman's voice, as far as its name tells (null: unknown). */
export function voiceGender(v: SpeechSynthesisVoice): 'm' | 'f' | null {
  return MALE_VOICES.test(v.name) ? 'm' : FEMALE_VOICES.test(v.name) ? 'f' : null
}

/**
 * The two announcers: the best voice and, beside it, the best one of the other sex (or
 * else another voice that may be). One voice when the browser has only one.
 */
export function pickAnnouncers(voices: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  const first = pickVoice(voices)
  if (!first) return []
  const g = voiceGender(first)
  const rest = voices.filter((v) => v !== first && v.name !== first.name)
  const second =
    (g && pickVoice(rest.filter((v) => voiceGender(v) === (g === 'm' ? 'f' : 'm')))) ||
    pickVoice(rest.filter((v) => !g || voiceGender(v) !== g)) ||
    pickVoice(rest)
  return second ? [first, second] : [first]
}
