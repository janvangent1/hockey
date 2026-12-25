/**
 * Bake the club buildings' shading: export them from the running game, bake in Blender, done.
 *
 *   node tools/bake-export.mjs [--url http://localhost:5173/] [--blender PATH] [--export-only]
 *
 * 1. Opens the game (the Vite dev server at --url) in the headless browser and asks it for the
 *    groups marked for baking (render/baked.ts, `bakeExport()` in the page): their large parts as
 *    GLB files plus the signature of their geometry. They go to tools/blender/.cache/bake/.
 * 2. Runs tools/blender/bake_ao.py in Blender (headless), which bakes the ambient occlusion and
 *    writes public/models/env/<id>.glb, <id>_ao.webp and <id>.json.
 *
 * Run it again after changing a building in club.ts: the game only uses a bake whose signature
 * still matches the buildings.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : fallback
}
const url = opt('--url', 'http://localhost:5173/')
const blender = opt('--blender', process.env.BLENDER || 'C:/Users/jan/Tools/Blender/blender.exe')
const out = join(root, 'tools', 'blender', '.cache', 'bake')
mkdirSync(out, { recursive: true })

const page = `${url}${url.includes('?') ? '&' : '?'}kwaliteit=0&renderer=webgl`
const run = spawnSync(
  process.execPath,
  [join(here, 'headless.mjs'), '--url', page, '--size', '800x450', '--wait', '10', '--eval', '(async () => JSON.stringify(await window.bakeExport()))()'],
  { cwd: root, encoding: 'utf8', maxBuffer: 1 << 30 },
)
const line = (run.stdout || '').split('\n').find((l) => l.startsWith('eval: '))
if (!line) {
  console.error(run.stdout, run.stderr)
  throw new Error('The page gave no bake export (is the dev server running at ' + url + '?)')
}
const groups = JSON.parse(JSON.parse(line.slice(6)))
for (const [id, g] of Object.entries(groups)) {
  writeFileSync(join(out, `${id}.glb`), Buffer.from(g.glb, 'base64'))
  writeFileSync(join(out, `${id}.json`), JSON.stringify({ signature: g.signature }))
  console.log(`exported ${id}: ${(g.glb.length * 0.75 / 1024).toFixed(0)} KB, signature ${g.signature}`)
}
if (args.includes('--export-only')) process.exit(0)
if (!existsSync(blender)) throw new Error(`Blender not found at ${blender} (pass --blender or set BLENDER)`)
const bake = spawnSync(blender, ['-b', '--factory-startup', '-P', join(here, 'blender', 'bake_ao.py'), '--', out, join(root, 'public', 'models', 'env')], {
  cwd: root,
  stdio: 'inherit',
})
process.exit(bake.status ?? 1)
