/**
 * Are the languages complete? (part of `npm test`)
 *  - every text given to t() has an English and a French translation, with the same names in {braces};
 *  - no translation is left over from a Dutch text that has changed or gone;
 *  - every message the rules make (they stay Dutch, see src/i18n/i18n.ts) is found by tm().
 */
import { readdirSync, readFileSync } from 'node:fs'
import ts from 'typescript'

const root = new URL('../src/', import.meta.url)
const files = readdirSync(root, { recursive: true })
  .map((f) => f.replaceAll('\\', '/'))
  .filter((f) => f.endsWith('.ts') && !f.endsWith('test.ts') && !f.startsWith('i18n/'))

/** Files whose messages go through tm() where they are shown. */
const MESSAGES = ['sim/match.ts', 'sim/ball-play.ts', 'sim/set-pieces.ts', 'sim/gates.ts', 'sim/drills.ts', 'racket/sim.ts']
/** In those files, but not text of its own: roles, a team's name, the crash message of a missing role. */
const NOT_SHOWN = /^(missing |[A-Z]{1,3}$|GANTOISE$)/

const names = (text) => [...text.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join()

/** A string or template as the pieces between its expressions, or null. */
function pieces(node) {
  if (ts.isStringLiteralLike(node)) return [node.text]
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map((s) => s.literal.text)]
  return null
}

/** The texts a call to t() can get: a string, or a choice between strings. */
function keysOf(node) {
  if (ts.isStringLiteralLike(node)) return [node.text]
  if (ts.isParenthesizedExpression(node)) return keysOf(node.expression)
  if (ts.isConditionalExpression(node)) return [...keysOf(node.whenTrue), ...keysOf(node.whenFalse)]
  return []
}

export async function checkLanguages(server) {
  const failures = []
  const { setLanguage, tm } = await server.ssrLoadModule('/src/i18n/i18n.ts')
  const en = (await server.ssrLoadModule('/src/i18n/en.ts')).default
  const fr = (await server.ssrLoadModule('/src/i18n/fr.ts')).default

  const used = new Set()
  const written = new Set()
  const messages = []
  let everything = readFileSync(new URL('../deploy/serve.py', import.meta.url), 'utf8')
  for (const file of files) {
    const code = readFileSync(new URL(file, root), 'utf8')
    everything += code
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
    const visit = (node) => {
      if (ts.isImportDeclaration(node) || ts.isLiteralTypeNode(node)) return
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ['t', 'tr'].includes(node.expression.text) && node.arguments[0]) for (const key of keysOf(node.arguments[0])) used.add(key)
      const parts = pieces(node)
      if (parts) {
        written.add(parts.join('\0'))
        const inT = node.parent && ts.isCallExpression(node.parent) && ['t', 'tr'].includes(node.parent.expression.getText())
        // A sentence, or a title in capitals.
        if (MESSAGES.includes(file) && !inT && !used.has(parts[0]) && (/[a-z]{3,} .*[a-z]{2,}/i.test(parts.join('')) || /^[A-Z -]{3,}!?$/.test(parts.join('').trim())) && !NOT_SHOWN.test(parts[0])) messages.push([file, parts])
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }

  everything = everything.toUpperCase()
  for (const [lang, texts] of [['en', en], ['fr', fr]]) {
    for (const key of used) if (!Object.hasOwn(texts, key)) failures.push(`${lang}: no translation of "${key}"`)
    for (const [key, text] of Object.entries(texts)) {
      if (!text.trim()) failures.push(`${lang}: empty translation of "${key}"`)
      if ([...new Set(names(text).split(','))].some((n) => n && !key.includes(n))) failures.push(`${lang}: a name in {braces} that "${key}" does not have`)
      // The Dutch text as it is written: whole, as a template, or (a piece of a longer message) its words.
      const words = key.split(/\{\w+\}/).map((w) => w.trim().toUpperCase())
      if (!used.has(key) && !written.has(key) && !words.every((w) => everything.includes(w))) failures.push(`${lang}: left over, no text says "${key}"`)
    }
    // Every expression in a message as a number and as a name: one of them must be found.
    setLanguage(lang, texts)
    for (const [file, parts] of messages) {
      const same = Object.keys(texts).some((key) => key.replace(/\{\w+\}/g, '\0') === parts.join('\0'))
      const found = same || [parts.join('7'), parts.join('Lotte'), parts.join('GANTOISE')].some((m) => tm(m) !== m || Object.hasOwn(texts, m))
      if (!found) failures.push(`${lang}: no translation of the message "${parts.join('…')}" (${file})`)
    }
  }
  setLanguage('nl', {})
  return [...new Set(failures)]
}
