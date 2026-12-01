/**
 * Which graphics card draws the game, and what to do when it is the weak one.
 *
 * A web page cannot pick the graphics card: it can only ask the browser for the strong one (the
 * game does, see main.ts), and on Windows the browser may ignore that. What a page can do is see
 * which card it got, ask (through WebGPU) which card the strong one would be, and tell the player
 * how to switch, with the steps for their operating system. On Windows the same switch can be
 * made with one PowerShell command, for the browser that is open, without administrator rights.
 */
export type GpuKind = 'dedicated' | 'integrated' | 'software' | 'mobile' | 'unknown'
export type Os = 'windows' | 'mac' | 'linux' | 'chromeos' | 'other'

/** What kind of graphics card a WebGL renderer name is, e.g. "ANGLE (Intel, Intel(R) UHD Graphics 630 ...)". */
export function gpuKind(renderer: string): GpuKind {
  const r = renderer.toLowerCase()
  if (!r) return 'unknown'
  if (/swiftshader|llvmpipe|software|basic render/.test(r)) return 'software'
  if (/nvidia|geforce|rtx|gtx|quadro|radeon rx|radeon pro|radeon r[579]|radeon hd [5-9]\d{3}|\barc\b|arc\(tm\)/.test(r)) return 'dedicated'
  if (/apple|mali|adreno|powervr/.test(r)) return 'mobile'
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
      line: 'De browser tekent zonder grafische kaart: het spel loopt daardoor traag.',
      steps: [
        `Zet in ${browser} "Hardwareversnelling gebruiken" aan (Instellingen → Systeem) en herstart de browser.`,
        'Werk het stuurprogramma van je grafische kaart bij.',
        'Druk in het spel op F om te zien welke kaart gebruikt wordt.',
      ],
      command: null,
    }
  }
  const line = vendorName
    ? `Er zit een ${vendorName}-kaart in deze computer, maar de browser tekent met de zwakkere ingebouwde chip (${name}).`
    : `De browser tekent met de ingebouwde chip (${name}). Heeft deze computer een aparte grafische kaart, dan wordt die nu niet gebruikt.`
  const check = 'Start de browser opnieuw en druk in het spel op F: daar staat welke kaart gebruikt wordt.'
  if (os === 'windows') {
    const known = currentBrowser() ?? (browser in BROWSER_PATHS ? browser : null)
    return {
      line,
      steps: [
        'Vaste computer: steek de schermkabel in de grafische kaart (de aansluitingen onderaan de kast), niet in het moederbord.',
        `Windows: Instellingen → Systeem → Beeldscherm → Grafische instellingen. Voeg ${browser} toe, kies Opties en dan "Hoge prestaties".`,
        check,
      ],
      command: gpuCommand(known),
    }
  }
  if (os === 'mac') {
    return { line, steps: ['Systeeminstellingen → Batterij: zet "Automatisch schakelen tussen grafische kaarten" uit.', check], command: null }
  }
  if (os === 'linux') {
    return { line, steps: [`Start ${browser} op de sterke kaart, bv. met "prime-run" (NVIDIA) of "DRI_PRIME=1" ervoor.`, check], command: null }
  }
  return { line, steps: [check], command: null }
}
