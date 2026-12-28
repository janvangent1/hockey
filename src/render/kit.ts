/**
 * The kit of the realistic players (tools/blender/make_player.py): the shirt and the shorts are
 * their own meshes with a "kit" UV map, and this file draws each team's kit into a canvas for it.
 *
 * Shirt map (shared with make_player.py): the body round the bottom (v 0..0.70; u 0.25 is the
 * middle of the front, 0.75 the middle of the back, the seam runs down the player's right side),
 * the left sleeve in u 0..0.5 and the right one in 0.5..1 (v 0.72..0.92, shoulder to cuff), the
 * collar on top (v 0.94..1). Shorts map: the left leg in u 0..0.5, the right leg in 0.5..1, the
 * middle of each leg's front at the centre of its half; v from the hem (0) to the waistband (1).
 *
 * Sizes are in metres on the player and turned into pixels with how far the map stretches
 * round the body (about a metre round the chest, 0.55 m from the hem to the collar).
 */

export const SHIRT_V = { torso: [0, 0.7], sleeve: [0.72, 0.92], collar: [0.94, 1] } as const
/** Where the neckline falls in the torso part of the map, at the front and at the back. */
export const NECKLINE = 0.62
/** The chest band (v from, to). */
const BAND = [0.455, 0.545] as const

export interface KitLogo {
  /** An image (a sponsor's logo), or text drawn in its place. */
  image?: CanvasImageSource
  text?: string
  color?: string
  /** Centre: u round the body, v up the map. */
  u: number
  v: number
  /** Width on the player in metres (the height follows the image). */
  width: number
}

export interface KitDesign {
  /** The two colours of the vertical stripes (one colour: a plain shirt). */
  stripes: [string, string]
  /** How many stripe pairs go round the body. */
  pairs: number
  /** Side panels, raglan shoulders and sleeves. */
  sleeve: string
  cuff: string
  collar: string
  /** A band across the chest behind the main sponsor (null: none). */
  band: string | null
  numberColor: string
  shorts: string
  shortsNumberColor: string
  front: KitLogo[]
  back: KitLogo[]
  /** Logos on the shorts (u and v in the shorts map). */
  shortsLogos: KitLogo[]
}

const SIZE = 1024
// Pixels per metre on the shirt and the shorts (round the body, and up it).
const SHIRT_PX = { u: SIZE / 1.0, v: (SIZE * 0.7) / 0.55 }
const SHORTS_PX = { u: SIZE / 2 / 0.6, v: SIZE / 0.38 }

/**
 * The maps' alpha marks what is printed on the fabric (the sponsors, the crest, a drawn number):
 * this value there, 1 on the bare fabric. The kit material (realbody.ts) leaves the knit off the
 * prints and makes them a little more matte, as heat-pressed prints on a polyester shirt.
 */
export const PRINT_ALPHA = 0.75

/** Metres of fabric per repeat of `knitTexture` (4 by 4 eyelets of 3.5 mm). */
export const KNIT_TILE = 0.014

let knit: HTMLCanvasElement | null = null
/**
 * The knit of a sports shirt, an eyelet mesh: rows of small holes, every other row shifted half a
 * hole, with a faint vertical rib between them. Grey around 0.5 on average (the material brightens
 * and darkens the fabric round its own colour); 64 pixels, tiles both ways, made once.
 */
export function knitTexture(): HTMLCanvasElement {
  if (knit) return knit
  const n = 64
  const cell = n / 4
  const values = new Float32Array(n * n)
  let sum = 0
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const row = Math.floor(y / cell)
      const cx = (((x + (row % 2) * (cell / 2)) % cell) + cell) % cell - cell / 2 + 0.5
      const cy = (y % cell) - cell / 2 + 0.5
      const r = Math.hypot(cx, cy * 1.15) / (cell / 2)
      // The hole (dark, soft edge), the yarn round it raised a little (lighter), a fine rib.
      const hole = 1 - Math.min(1, Math.max(0, (r - 0.34) / 0.16))
      const rim = Math.exp(-Math.pow((r - 0.62) / 0.16, 2))
      const rib = 0.5 + 0.5 * Math.cos((x / n) * Math.PI * 2 * 16)
      const v = 0.62 - 0.5 * hole + 0.12 * rim - 0.06 * rib
      values[y * n + x] = v
      sum += v
    }
  }
  const mean = sum / values.length
  const c = document.createElement('canvas')
  c.width = c.height = n
  const g = c.getContext('2d')
  if (!g) throw new Error('knit canvas')
  const img = g.createImageData(n, n)
  for (let i = 0; i < values.length; i++) {
    const v = Math.round(255 * Math.min(1, Math.max(0, values[i] - mean + 0.5)))
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v
    img.data[i * 4 + 3] = 255
  }
  g.putImageData(img, 0, 0)
  return (knit = c)
}

/** Write where the prints are (the alpha of `prints`) into the alpha of the kit map `c`, see PRINT_ALPHA. */
function markPrints(c: HTMLCanvasElement, prints: HTMLCanvasElement): void {
  const g = c.getContext('2d')
  const p = prints.getContext('2d')
  if (!g || !p) return
  const img = g.getImageData(0, 0, SIZE, SIZE)
  const mask = p.getImageData(0, 0, SIZE, SIZE).data
  for (let i = 3; i < mask.length; i += 4) img.data[i] = Math.round(255 - (1 - PRINT_ALPHA) * mask[i])
  g.putImageData(img, 0, 0)
}

function canvas(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = c.height = SIZE
  const g = c.getContext('2d')
  if (!g) throw new Error('kit canvas')
  return [c, g]
}

const X = (u: number) => u * SIZE
const Y = (v: number) => (1 - v) * SIZE

function logo(g: CanvasRenderingContext2D, l: KitLogo, px: { u: number; v: number }): void {
  const w = l.width * px.u
  if (l.image) {
    const img = l.image as HTMLImageElement
    const ratio = (img.naturalHeight || img.height as number) / (img.naturalWidth || img.width as number)
    const h = l.width * ratio * px.v
    g.drawImage(l.image, X(l.u) - w / 2, Y(l.v) - h / 2, w, h)
    return
  }
  if (!l.text) return
  g.save()
  g.fillStyle = l.color ?? '#1d2b4f'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  // Measured at a size, then stretched to the width and to the map's aspect.
  g.font = '800 100px "Segoe UI", Arial, sans-serif'
  const m = g.measureText(l.text).width
  g.translate(X(l.u), Y(l.v))
  g.scale(w / m, (w / m) * (px.v / px.u))
  g.fillText(l.text, 0, 0)
  g.restore()
}

function number(g: CanvasRenderingContext2D, n: number, u: number, v: number, height: number, px: { u: number; v: number }, color: string, outline: string | null): void {
  g.save()
  g.translate(X(u), Y(v))
  // The font is drawn 100 px high, then scaled to the height on the player and the map's aspect.
  const k = (height * px.v) / 100
  g.scale(k * (px.u / px.v), k)
  g.font = '700 100px "Arial Narrow", "Roboto Condensed", Arial, sans-serif'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  if (outline) {
    g.lineWidth = 8
    g.strokeStyle = outline
    g.strokeText(String(n), 0, 4)
  }
  g.fillStyle = color
  g.fillText(String(n), 0, 4)
  g.restore()
}

/** Paint across u, also past the seam (u < 0 or > 1 wraps round). */
function wrapRect(g: CanvasRenderingContext2D, u0: number, u1: number, v0: number, v1: number): void {
  for (const shift of [-1, 0, 1]) g.fillRect(X(u0 + shift), Y(v1), X(u1 - u0), Y(v0) - Y(v1))
}

/** The shirt's map; `n` null leaves the number off (the game puts it on in the shader). */
export function drawShirt(d: KitDesign, n: number | null): HTMLCanvasElement {
  const [c, g] = canvas()
  const [t0, t1] = SHIRT_V.torso
  // The sleeve colour underneath everything, so the gaps between the parts of the map (which
  // mipmaps blend in at the edges) match the shoulders.
  g.fillStyle = d.sleeve
  g.fillRect(0, 0, SIZE, SIZE)
  // Stripes round the body, one of the first colour centred on the middle of the front.
  g.fillStyle = d.stripes[1]
  g.fillRect(0, Y(t1), SIZE, Y(t0) - Y(t1))
  g.fillStyle = d.stripes[0]
  const w = 1 / (d.pairs * 2)
  for (let i = -1; i <= d.pairs * 2; i += 2) wrapRect(g, 0.25 - w / 2 + i * w - w, 0.25 - w / 2 + i * w, t0, t1)
  // Side panels under the arms, widening into raglan shoulders that meet the collar.
  g.fillStyle = d.sleeve
  for (const side of [0, 0.5, 1]) {
    wrapRect(g, side - 0.035, side + 0.035, t0, t1)
    g.beginPath()
    g.moveTo(X(side - 0.035), Y(0.44))
    g.lineTo(X(side - 0.14), Y(NECKLINE))
    g.lineTo(X(side - 0.2), Y(t1))
    g.lineTo(X(side + 0.2), Y(t1))
    g.lineTo(X(side + 0.14), Y(NECKLINE))
    g.lineTo(X(side + 0.035), Y(0.44))
    g.closePath()
    g.fill()
  }
  // The chest band behind the main sponsor.
  if (d.band) {
    g.fillStyle = d.band
    g.fillRect(X(0.125), Y(BAND[1]), X(0.25), Y(BAND[0]) - Y(BAND[1]))
  }
  // The placket under the collar (in the sleeve colour), down to the band, with two buttons.
  g.fillStyle = d.sleeve
  g.fillRect(X(0.25 - 0.014), Y(t1), X(0.028), Y(BAND[1]) - Y(t1))
  for (const v of [NECKLINE - 0.022, NECKLINE - 0.055]) {
    g.beginPath()
    g.arc(X(0.25), Y(v), 4.5, 0, Math.PI * 2)
    g.fillStyle = '#f4f6f8'
    g.fill()
    g.strokeStyle = 'rgba(0,0,0,0.35)'
    g.lineWidth = 1.5
    g.stroke()
  }
  // The prints, and again on a clear canvas to know where they are.
  const [pc, pg] = canvas()
  for (const l of [...d.front, ...d.back]) {
    logo(g, l, SHIRT_PX)
    logo(pg, l, SHIRT_PX)
  }
  if (n !== null) {
    number(g, n, 0.75, 0.49, 0.2, SHIRT_PX, d.numberColor, null)
    number(pg, n, 0.75, 0.49, 0.2, SHIRT_PX, d.numberColor, null)
  }
  // Sleeves, with a cuff at the end; the collar.
  const [s0, s1] = SHIRT_V.sleeve
  g.fillStyle = d.sleeve
  g.fillRect(0, Y(s1), SIZE, Y(s0) - Y(s1))
  g.fillStyle = d.cuff
  g.fillRect(0, Y(s1), SIZE, Y(s1 - 0.03) - Y(s1))
  g.fillStyle = d.collar
  g.fillRect(0, 0, SIZE, Y(SHIRT_V.collar[0]) + 4)
  markPrints(c, pc)
  return c
}

export function drawShorts(d: KitDesign, n: number | null): HTMLCanvasElement {
  const [c, g] = canvas()
  g.fillStyle = d.shorts
  g.fillRect(0, 0, SIZE, SIZE)
  // The number at the front of the right leg, a little to the outside.
  const [pc, pg] = canvas()
  for (const gg of [g, pg]) {
    if (n !== null) number(gg, n, 0.75 + 0.07, 0.42, 0.075, SHORTS_PX, d.shortsNumberColor, null)
    for (const l of d.shortsLogos) {
      gg.save()
      // Both legs' maps run towards the inside of the leg (make_player.py shorts_uv): on the left leg,
      // the map's first half, that is from right to left, so a print there is drawn mirrored.
      if (l.u < 0.5) {
        gg.translate(2 * X(l.u), 0)
        gg.scale(-1, 1)
      }
      logo(gg, l, SHORTS_PX)
      gg.restore()
    }
  }
  markPrints(c, pc)
  return c
}

/** Load the images a design needs (sponsor logos, club crest). */
export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`kit image ${url}`))
    img.src = url
  })
}

/** Gantoise's home kit (Osaka teamwear): light blue and white stripes, white collar and cuffs. */
export async function gantoiseKit(base: string): Promise<KitDesign> {
  const [degroof, exmar, cmb, acg, crest] = await Promise.all(
    ['sponsors/degroof-petercam.png', 'sponsors/exmar.png', 'sponsors/cmb-tech.png', 'sponsors/acg.png', 'gantoise-logo.png'].map((f) => loadImage(base + f)),
  )
  const blue = '#9fcdec'
  const navy = '#1d2b4f'
  return {
    stripes: [blue, '#f5f7f9'],
    pairs: 10,
    sleeve: blue,
    cuff: '#f5f7f9',
    collar: '#f5f7f9',
    band: '#f5f7f9',
    numberColor: navy,
    shorts: '#f3f4f6',
    shortsNumberColor: navy,
    front: [
      { image: degroof, u: 0.25, v: 0.5, width: 0.2 },
      { text: 'securex', color: '#1f3f99', u: 0.25, v: 0.41, width: 0.15 },
      { image: crest, u: 0.318, v: 0.58, width: 0.05 },
      { text: 'OSAKA', color: '#9aa3ad', u: 0.182, v: 0.58, width: 0.04 },
    ],
    // A little smaller and higher than they might be: the women's shirt ends at v 0.10 on the back
    // (the men's at 0.05), and CMB.TECH's white panel ran into its hem as a grey patch.
    back: [
      { image: exmar, u: 0.75, v: 0.312, width: 0.115 },
      { image: cmb, u: 0.75, v: 0.18, width: 0.115 },
    ],
    shortsLogos: [
      { image: crest, u: 0.82, v: 0.2, width: 0.06 },
      { image: acg, u: 0.18, v: 0.45, width: 0.05 },
      { text: 'OSAKA', color: '#7d8792', u: 0.18, v: 0.3, width: 0.045 },
    ],
  }
}
