#!/usr/bin/env node
/**
 * The pictures the page opens with (public/opening/<weather>.webp): the stadium as the menu first
 * shows it, one per weather. index.html puts the right one up straight away, while the game and its
 * graphics programs load behind it; the 3D view then fades in over it from the same spot.
 *
 *   node tools/opening.mjs --url http://127.0.0.1:8791/     (a local build or the dev server)
 *
 * Make them again when the stadium or the menu's camera (src/camera/cameras.ts DRONE) changes.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const url = process.argv[process.argv.indexOf('--url') + 1]
if (!process.argv.includes('--url') || !url) throw new Error('--url is required')
const OUT = 'public/opening'
const WEATHERS = ['sun', 'cloudy', 'dusk', 'rain', 'night', 'nightrain']
/** As wide as the widest usual screens: narrower ones show its middle, like the camera does. */
const [W, H] = [1720, 720]
const SHOOT = `(async () => {
  const c = document.querySelector('canvas.view'), cam = post.camera
  const a = Math.atan2(68, 104)
  cam.position.set(6 + Math.cos(a) * 105, 42, -8 + Math.sin(a) * 105)
  cam.lookAt(6, 0, -8)
  cam.updateMatrixWorld()
  renderer._nodes?.nodeFrame?.update()
  post.render()
  const k = document.createElement('canvas')
  k.width = ${W}; k.height = ${H}
  const x = k.getContext('2d')
  x.imageSmoothingQuality = 'high'
  x.drawImage(c, 0, 0, ${W}, ${H})
  return k.toDataURL('image/webp', 0.72)
})()`

const dir = mkdtempSync(join(tmpdir(), 'opening-'))
mkdirSync(OUT, { recursive: true })
function shoot(weather) {
  const init = join(dir, `${weather}.js`)
  writeFileSync(init, `localStorage.setItem('fieldhockey.weather', '${weather}')`)
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['tools/headless.mjs', '--url', `${url}?kwaliteit=0`, '--full', '--size', `${W * 2}x${H * 2}`, '--init', init, '--wait', '25', '--eval', SHOOT])
    let text = ''
    p.stdout.on('data', (d) => (text += d))
    p.stderr.on('data', (d) => (text += d))
    p.on('close', () => {
      const m = /data:image\/webp;base64,([A-Za-z0-9+/=]+)/.exec(text)
      if (!m) return reject(new Error(`${weather}: no picture\n${text.slice(0, 1500)}`))
      const data = Buffer.from(m[1], 'base64')
      writeFileSync(join(OUT, `${weather}.webp`), data)
      console.log(`${OUT}/${weather}.webp ${(data.length / 1000).toFixed(0)} kB`)
      resolve()
    })
  })
}
try {
  for (let i = 0; i < WEATHERS.length; i += 2) await Promise.all(WEATHERS.slice(i, i + 2).map(shoot))
} finally {
  rmSync(dir, { recursive: true, force: true })
}
