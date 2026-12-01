/**
 * Runs the rule checks (src/sim/simtest.ts and src/racket/racktest.ts) in Node, without a browser.
 * Vite loads the TypeScript modules the same way the dev server does. Exit code 1 on a failure,
 * so CI (and `npm test`) stops there.
 */
import { createServer } from 'vite'

const server = await createServer({
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
  optimizeDeps: { noDiscovery: true, include: [] },
})

let failures = []
try {
  const suites = [
    ['spelregels hockey', '/src/sim/simtest.ts', 'runSimTests'],
    ['tennis en padel', '/src/racket/racktest.ts', 'runRacketTests'],
    ['toernooi, statistieken en tactiek', '/src/game/gametest.ts', 'runGameTests'],
  ]
  for (const [label, path, fn] of suites) {
    const started = Date.now()
    const mod = await server.ssrLoadModule(path)
    const result = mod[fn]()
    const ms = Date.now() - started
    if (result.length) {
      console.log(`✗ ${label}: ${result.length} mislukt (${ms} ms)`)
      for (const f of result) console.log(`    - ${f}`)
    } else console.log(`✓ ${label} (${ms} ms)`)
    failures = failures.concat(result)
  }
} catch (err) {
  console.error(err)
  failures.push(String(err))
} finally {
  await server.close()
}
process.exit(failures.length ? 1 : 0)
