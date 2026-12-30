/**
 * Which graphics card draws the game, and what to do when it is the weak one.
 *
 * A web page cannot pick the graphics card: it can only ask the browser for the strong one (the
 * game does, see main.ts), and on Windows the browser may ignore that. What a page can do is see
 * which card it got, ask (through WebGPU) which card the strong one would be, and tell the player
 * how to switch, with the steps for their operating system. On Windows the same switch can be
 * made with one PowerShell command, for the browser that is open, without administrator rights.
 */
import { GFX } from './gfx'
import { LAMBERT_LEVEL, LITE_LEVEL, NO_SHADOW_LEVEL } from './quality'
import { t } from '../i18n/i18n'

export type GpuKind = 'dedicated' | 'integrated' | 'software' | 'mobile' | 'unknown'
export type Os = 'windows' | 'mac' | 'linux' | 'chromeos' | 'other'

/** What kind of graphics card a WebGL renderer name is, e.g. "ANGLE (Intel, Intel(R) UHD Graphics 630 ...)". */
export function gpuKind(renderer: string): GpuKind {
  const r = renderer.toLowerCase()
  if (!r) return 'unknown'
  if (/swiftshader|llvmpipe|software|basic render/.test(r)) return 'software'
  if (/nvidia|geforce|rtx|gtx|quadro|radeon rx|radeon pro|radeon r[579]|radeon hd [5-9]\d{3}|\barc\b|arc\(tm\)/.test(r)) return 'dedicated'
  // Phones and tablets (Android's WebGPU names the vendor and architecture: "qualcomm adreno-7xx",
  // "arm valhall"), and Apple's own chips (iPhone, iPad, and the Macs since 2020).
  if (/apple|mali|adreno|powervr|qualcomm|\barm\b|valhall|bifrost|imagination|img tec/.test(r)) return 'mobile'
  if (/intel|radeon\(tm\) graphics|radeon graphics|radeon vega|vega \d|radeon\(tm\) \d{3}m|radeon \d{3}m/.test(r)) return 'integrated'
  return 'unknown'
}

/** A short name for a card: "Intel UHD Graphics 630" from the long ANGLE string. */
export function gpuShortName(renderer: string): string {
  const inner = /ANGLE \([^,]*,\s*([^,]+?)(?:\s+Direct3D.*|\s+\(0x.*|,.*)?\)?$/.exec(renderer)
  const name = (inner ? inner[1] : renderer).replace(/\((R|TM)\)/gi, '').replace(/\s+/g, ' ').trim()
  return name.length > 40 ? name.slice(0, 40) + '…' : name
}

export function detectOs(platform: string, userAgent: string): Os {
  const s = `${platform} ${userAgent}`.toLowerCase()
  if (s.includes('cros')) return 'chromeos'
  if (s.includes('win')) return 'windows'
  if (s.includes('mac')) return 'mac'
  if (s.includes('linux') || s.includes('x11')) return 'linux'
  return 'other'
}

/** What WebGL reports drawing with, e.g. "ANGLE (Intel, Intel(R) UHD Graphics 620 ...)". */
export function rendererName(gl: WebGLRenderingContext | WebGL2RenderingContext): string {
  const ext = gl.getExtension('WEBGL_debug_renderer_info')
  return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER))
}

/**
 * The name of the chip WebGL draws with, from a small canvas of its own (released straight away).
 * For when WebGPU tells no name: Firefox's WebGPU gives none at all, so its built-in Intel chip was
 * taken for an unknown card and the first visit started at full detail, stuttering for a minute.
 */
export function webglRendererName(): string {
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    if (!gl) return ''
    const name = rendererName(gl)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return name
  } catch {
    return ''
  }
}

/**
 * The name of the chip the game draws with: WebGPU's adapter when it tells one, otherwise WebGL's
 * (the renderer's own context under WebGL, a small one of its own under WebGPU).
 */
export function drawingGpuName(renderer: { getContext(): WebGLRenderingContext | WebGL2RenderingContext }): string {
  if (!GFX.webgpu) return rendererName(renderer.getContext())
  if (GFX.adapter && GFX.adapter !== 'onbekende kaart' && gpuKind(GFX.adapter) !== 'unknown') return GFX.adapter
  return webglRendererName() || GFX.adapter
}

/**
 * The quality level a first visit starts at (render/quality.ts; it climbs from there when there is
 * room, and steps down when not). `pixels`: what level 0 would draw (window times pixel ratio²).
 * Measured on a built-in Intel chip (Firefox, 2026-12-26), the level it settled at: 1280x720 → 1,
 * 1920x1080 → 3, 2560x1440 → 4, 3440x1440 → 5; a built-in chip mostly pays for pixels.
 *  - software drawing: the flat lighting (it is very slow)
 *  - built-in chip (Intel, AMD's in the processor; also Windows tablets): by window size, 2 to 4
 *    (5 on WebGPU, whose levels are in another order)
 *  - phones and tablets: Apple's (iPhone, iPad) without shadows (2), others also with the simpler
 *    crowd and players (3); a tablet with a real graphics card at full detail
 *  - computers with Apple's own chip (Macs since 2020) and real graphics cards: full detail (0)
 */
export function firstQualityLevel(kind: GpuKind, renderer: string, touch: boolean, pixels: number): number {
  if (kind === 'software') return LAMBERT_LEVEL
  if (kind === 'integrated') {
    const [small, hd, large] = GFX.webgpu ? [2, 4, 5] : [2, 3, 4]
    return pixels <= 1_200_000 ? small : pixels <= 2_300_000 ? hd : large
  }
  if (touch && kind !== 'dedicated') return /apple/i.test(renderer) ? NO_SHADOW_LEVEL : LITE_LEVEL
  return 0
}

/** Where each browser is normally installed on Windows (PowerShell paths). */
const BROWSER_PATHS: Record<string, string[]> = {
  Chrome: [
    '$env:ProgramFiles\\Google\\Chrome\\Application\\chrome.exe',
    '${env:ProgramFiles(x86)}\\Google\\Chrome\\Application\\chrome.exe',
    '$env:LOCALAPPDATA\\Google\\Chrome\\Application\\chrome.exe',
  ],
  Edge: ['${env:ProgramFiles(x86)}\\Microsoft\\Edge\\Application\\msedge.exe', '$env:ProgramFiles\\Microsoft\\Edge\\Application\\msedge.exe'],
  Firefox: ['$env:ProgramFiles\\Mozilla Firefox\\firefox.exe', '${env:ProgramFiles(x86)}\\Mozilla Firefox\\firefox.exe'],
  Brave: [
    '$env:ProgramFiles\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    '$env:LOCALAPPDATA\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
  ],
  Opera: ['$env:LOCALAPPDATA\\Programs\\Opera\\opera.exe', '$env:ProgramFiles\\Opera\\opera.exe'],
}

/** The browser this page runs in, as named in `BROWSER_PATHS`, or null. */
export function currentBrowser(): string | null {
  const ua = navigator.userAgent
  if (/Edg\//.test(ua)) return 'Edge'
  if (/OPR\//.test(ua)) return 'Opera'
  if (/Firefox\//.test(ua)) return 'Firefox'
  // Brave reports itself as Chrome; it adds navigator.brave.
  if ((navigator as Navigator & { brave?: unknown }).brave) return 'Brave'
  if (/Chrome\//.test(ua)) return 'Chrome'
  return null
}

/**
 * The same as choosing "High performance" in Windows' graphics settings, for one browser.
 * Windows keeps that choice per program in the user's own registry
 * (HKCU\Software\Microsoft\DirectX\UserGpuPreferences, value "GpuPreference=2;"), so no
 * administrator rights are needed; other programs' entries are left alone, and the settings
 * screen can undo it. Null for a browser it doesn't know.
 */
export function gpuCommand(browser: string | null): string | null {
  const paths = browser ? BROWSER_PATHS[browser] : undefined
  if (!paths) return null
  return (
    "$k='HKCU:\\Software\\Microsoft\\DirectX\\UserGpuPreferences'; if(!(Test-Path $k)){New-Item $k|Out-Null}; $n=0; " +
    `foreach($p in ${paths.map((b) => `"${b}"`).join(',')})` +
    `{if(Test-Path $p){Set-ItemProperty $k -Name $p -Value 'GpuPreference=2;'; $n++; "Snelle grafische kaart ingesteld voor ${browser}: $p"}}; ` +
    `if(!$n){"${browser} niet gevonden op de gewone plaats: kies hem in Instellingen > Systeem > Beeldscherm > Grafische kaart"}`
  )
}

/** The strong graphics card of this computer, if the browser tells (through WebGPU), e.g. "nvidia". */
export async function strongGpuVendor(): Promise<string | null> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(o: { powerPreference: string }): Promise<{ info?: { vendor?: string } } | null> } }).gpu
    const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' })
    return adapter?.info?.vendor?.toLowerCase() || null
  } catch {
    return null
  }
}

export interface GpuAdvice {
  /** One line for the menu. */
  line: string
  /** What to do, step by step. */
  steps: string[]
  /** A PowerShell line that sets the same Windows choice, or null when it can't help. */
  command: string | null
}

/**
 * Advice when the game is drawn by the processor's built-in chip (or without a card at all).
 * `strong`: the vendor of the strong card when the browser reports one that is not in use.
 * Null when nothing needs doing.
 */
export function gpuAdvice(renderer: string, os: Os, browser: string, strong: string | null): GpuAdvice | null {
  const kind = gpuKind(renderer)
  if (kind !== 'integrated' && kind !== 'software') return null
  const name = gpuShortName(renderer)
  const vendor = strong && !renderer.toLowerCase().includes(strong) ? strong : null
  const vendorName = vendor === 'nvidia' ? 'NVIDIA' : vendor === 'amd' ? 'AMD' : vendor
  if (kind === 'software') {
    return {
      line: t('De browser tekent zonder grafische kaart: het spel loopt daardoor traag.'),
      steps: [
        t('Zet in {browser} "Hardwareversnelling gebruiken" aan (Instellingen → Systeem) en herstart de browser.', { browser }),
        t('Werk het stuurprogramma van je grafische kaart bij.'),
        t('Druk in het spel op F om te zien welke kaart gebruikt wordt.'),
      ],
      command: null,
    }
  }
  const line = vendorName
    ? t('Er zit een {vendor}-kaart in deze computer, maar de browser tekent met de zwakkere ingebouwde chip ({name}).', { vendor: vendorName, name })
    : t('De browser tekent met de ingebouwde chip ({name}). Heeft deze computer een aparte grafische kaart, dan wordt die nu niet gebruikt.', { name })
  const check = t('Start de browser opnieuw en druk in het spel op F: daar staat welke kaart gebruikt wordt.')
  if (os === 'windows') {
    const known = currentBrowser() ?? (browser in BROWSER_PATHS ? browser : null)
    return {
      line,
      steps: [
        t('Vaste computer: steek de schermkabel in de grafische kaart (de aansluitingen onderaan de kast), niet in het moederbord.'),
        t('Windows: Instellingen → Systeem → Beeldscherm → Grafische instellingen. Voeg {browser} toe, kies Opties en dan "Hoge prestaties".', { browser }),
        check,
      ],
      command: gpuCommand(known),
    }
  }
  if (os === 'mac') {
    return { line, steps: [t('Systeeminstellingen → Batterij: zet "Automatisch schakelen tussen grafische kaarten" uit.'), check], command: null }
  }
  if (os === 'linux') {
    return { line, steps: [t('Start {browser} op de sterke kaart, bv. met "prime-run" (NVIDIA) of "DRI_PRIME=1" ervoor.', { browser }), check], command: null }
  }
  return { line, steps: [check], command: null }
}
