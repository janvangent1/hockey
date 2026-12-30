import { store } from '../game/storage'

/*
 * The game's languages. The code holds the Dutch texts; en.ts and fr.ts translate them, with the
 * Dutch text as the key:
 *
 *   t('Start wedstrijd')
 *   t('{n} tegen {m} op het veld', { n, m })
 *
 * Without a translation the Dutch text shows. `##` starts a note that only tells two uses of one
 * Dutch word apart: t('Klaar##close').
 *
 * The rules (src/sim: match.ts, set-pieces.ts, ...) keep their messages in Dutch, also over the
 * network: online everyone then reads the referee in their own language. What shows such a message
 * passes it through `tm`, which also finds texts with a name or number filled in, texts joined with
 * " — " or " · ", and texts in capitals.
 *
 * `npm test` checks that both languages have every text (scripts/i18n-check.mjs).
 */

export type Lang = 'nl' | 'en' | 'fr'
export const LANGS: Record<Lang, string> = { nl: 'Nederlands', en: 'English', fr: 'Français' }
const LANG_KEY = 'fieldhockey.lang'

let lang: Lang = 'nl'
let texts: Readonly<Record<string, string>> = {}

export const language = (): Lang => lang

/** The language to start in: the one in the address (?taal=en), the one chosen before, or Dutch. */
export function chosenLanguage(search = location.search): Lang {
  const asked = new URLSearchParams(search).get('taal') ?? store.getItem(LANG_KEY) ?? ''
  return Object.hasOwn(LANGS, asked) ? (asked as Lang) : 'nl'
}

export function rememberLanguage(to: Lang): void {
  store.setItem(LANG_KEY, to)
}

/** Load a language's texts; before anything that shows text is loaded (boot.ts). */
export async function loadLanguage(to: Lang): Promise<void> {
  if (to === 'en') setLanguage(to, (await import('./en')).default)
  else if (to === 'fr') setLanguage(to, (await import('./fr')).default)
}

/** Use this language with these texts (also for the tests). */
export function setLanguage(to: Lang, dictionary: Readonly<Record<string, string>>): void {
  lang = to
  texts = dictionary
  patterns = null
  capitals = null
  messages.clear()
}

const fill = (text: string, params?: Record<string, unknown>): string => (params ? text.replace(/\{(\w+)\}/g, (all, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : all)) : text)

/** A text in the language of the game. */
export function t(key: string, params?: Record<string, unknown>): string {
  const text = Object.hasOwn(texts, key) ? texts[key] : key.split('##')[0]
  return fill(text, params)
}

/** A mark or number with decimals, with the comma or point of the language. */
export function decimal(n: number): string {
  return lang === 'en' ? String(n) : String(n).replace('.', ',')
}

let patterns: Array<{ match: RegExp; names: string[]; text: string }> | null = null
let capitals: Map<string, string> | null = null
/** Messages seen before: the HUD asks for the same ones every frame. */
const messages = new Map<string, string>()

function makePatterns(): NonNullable<typeof patterns> {
  const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return Object.keys(texts)
    .filter((key) => /\{\w+\}/.test(key))
    // The most specific first: the one with the most fixed letters.
    .sort((a, b) => b.replace(/\{\w+\}/g, '').length - a.replace(/\{\w+\}/g, '').length)
    .map((key) => {
      const names: string[] = []
      const parts = key.split(/(\{\w+\})/).map((part) => {
        const name = /^\{(\w+)\}$/.exec(part)?.[1]
        if (!name) return escaped(part)
        names.push(name)
        // One letter that counts: a number.
        return name === 'n' || name === 'm' ? '([\\d.,]+)' : '(.+)'
      })
      return { match: new RegExp(`^${parts.join('')}$`), names, text: texts[key] }
    })
}

function translateMessage(message: string): string {
  if (Object.hasOwn(texts, message)) return texts[message]
  patterns ??= makePatterns()
  for (const p of patterns) {
    // (Two parts of a joined text are looked up one by one, below.)
    const found = p.match.exec(message)
    if (found && !found.slice(1).some((v) => / [—·] /.test(v))) return fill(p.text, Object.fromEntries(p.names.map((name, i) => [name, found[i + 1]])))
  }
  for (const joint of [' — ', ' · ']) {
    if (message.includes(joint)) return message.split(joint).map(translateMessage).join(joint)
  }
  capitals ??= new Map(Object.keys(texts).map((key) => [key.toUpperCase(), key]))
  const key = message === message.toUpperCase() ? capitals.get(message) : undefined
  return key === undefined ? message : texts[key].toUpperCase()
}

/** A message made by the rules or the server (in Dutch) in the language of the game. */
export function tm(message: string): string {
  if (lang === 'nl' || !message) return message
  let text = messages.get(message)
  if (text === undefined) {
    if (messages.size > 400) messages.clear()
    messages.set(message, (text = translateMessage(message)))
  }
  return text
}
