import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { defineConfig, type Plugin } from 'vite'

/**
 * Dev-only: forwards the browser's console errors/warnings and uncaught exceptions
 * to the dev-server output, so they show up in the terminal (and in launcher.py).
 */
function browserLog(): Plugin {
  const client = `
(() => {
  const send = (level, parts) => {
    try {
      const text = parts.map((p) => {
        if (p instanceof Error) return p.stack || p.message
        if (typeof p === 'object') { try { return JSON.stringify(p) } catch { return String(p) } }
        return String(p)
      }).join(' ')
      fetch('/__browser-log', { method: 'POST', body: JSON.stringify({ level, text }), keepalive: true }).catch(() => {})
    } catch {}
  }
  for (const level of ['error', 'warn', 'info']) {
    const original = console[level].bind(console)
    console[level] = (...args) => { original(...args); send(level, args) }
  }
  window.addEventListener('error', (e) => send('error', [e.error || e.message + ' at ' + e.filename + ':' + e.lineno]))
  window.addEventListener('unhandledrejection', (e) => send('error', ['Unhandled promise rejection:', e.reason]))
  send('info', ['page loaded: ' + location.href])
})()`
  return {
    name: 'browser-log',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__browser-log', (req, res) => {
        let body = ''
        req.on('data', (chunk) => (body += chunk))
        req.on('end', () => {
          try {
            const msg = JSON.parse(body) as { level: string; text: string }
            console.log(`[browser ${msg.level}] ${msg.text}`)
          } catch {
            // ignore malformed reports
          }
          res.statusCode = 204
          res.end()
        })
      })
    },
    transformIndexHtml() {
      return [{ tag: 'script', injectTo: 'head-prepend', children: client }]
    },
  }
}

/**
 * Every build gets its own number. It is baked into the game (__BUILD__) and written next to it
 * as version.json, which the game server reads: a browser still running an older build is told to
 * reload, so everyone in the lobby plays the same version.
 */
const BUILD = Date.now().toString(36)
function buildNumber(): Plugin {
  return {
    name: 'build-number',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD }) })
    },
  }
}

/**
 * A compressed copy beside each 3D model (male.glb.gz), which deploy/serve.py sends instead: the
 * three models the first visit waits for are 6.2 MB, 3.7 MB compressed. Made here, not on the
 * Raspberry Pi, for each download, and Cloudflare leaves this kind of file as it is.
 */
function zipModels(): Plugin {
  let out = ''
  return {
    name: 'zip-models',
    apply: 'build',
    configResolved(config) {
      out = resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      for (const name of readdirSync(join(out, 'models'), { recursive: true }) as string[]) {
        if (!name.endsWith('.glb')) continue
        const file = join(out, 'models', name)
        writeFileSync(`${file}.gz`, gzipSync(readFileSync(file), { level: 9 }))
      }
    },
  }
}

/**
 * The game's code is asked for in three steps (boot.ts, then WebGPU three.js, then the game): the page
 * names the last two as well, so they come in together.
 */
function preloadCode(): Plugin {
  return {
    name: 'preload-code',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        return Object.keys(ctx.bundle ?? {})
          .filter((f) => /assets\/(main|three\.\w+)-[^/]*\.js$/.test(f))
          .map((f) => ({ tag: 'link', injectTo: 'head' as const, attrs: { rel: 'modulepreload', crossorigin: true, href: `/${f}` } }))
      },
    },
  }
}

export default defineConfig({
  plugins: [browserLog(), buildNumber(), zipModels(), preloadCode()],
  define: { __BUILD__: JSON.stringify(BUILD) },
  server: {
    port: 5173,
    strictPort: true,
    // Multiplayer, statistics and admin come from deploy/serve.py; start it locally on port 8766
    // (python deploy/serve.py --site dist) to try them out while developing.
    proxy: {
      '/ws': { target: 'ws://127.0.0.1:8766', ws: true },
      '/api': 'http://127.0.0.1:8766',
      '/admin': 'http://127.0.0.1:8766',
    },
  },
})
