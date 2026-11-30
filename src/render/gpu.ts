/**
 * Which graphics chip the browser draws with, and whether a better one sits unused.
 *
 * A web page cannot choose the graphics card: Windows decides per program, and the browser
 * picks its chip when it starts. The game already asks for the fast one (`powerPreference`), which
 * works on Macs but mostly not on Windows laptops with two chips. So the game looks at what it
 * got, and when that is the chip built into the processor while a separate NVIDIA or AMD card is
 * present (or nothing draws in hardware at all), the menu tells the player how to switch.
 */

export interface GpuAdvice {
  /** Short line shown in the menu. */
  title: string
  /** Steps to fix it. */
  steps: string[]
  /** A PowerShell line that makes the same change, to copy and paste (null when it can't help). */
  command: string | null
  /** The browser in use, as the player knows it (e.g. "Edge"), or null when not recognised. */
  browser: string | null
  /** What the browser reports drawing with (remembered when the notice is dismissed). */
  renderer: string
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

/** What WebGL reports drawing with, e.g. "ANGLE (Intel, Intel(R) UHD Graphics 620 ...)". */
export function rendererName(gl: WebGLRenderingContext | WebGL2RenderingContext): string {
  const ext = gl.getExtension('WEBGL_debug_renderer_info')
  return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER))
}

const SOFTWARE = /SwiftShader|Basic Render|llvmpipe|softpipe|Software/i
/** Chips built into the processor (Intel graphics, AMD "Radeon Graphics" / Vega in a Ryzen). */
const BUILT_IN = /Intel|Radeon\(TM\) Graphics|Radeon Graphics|Vega \d+ Graphics/i
/** Separate cards, also ones whose names would match the built-in pattern (Intel Arc A-series). */
const SEPARATE = /NVIDIA|GeForce|Quadro|RTX|Radeon RX|Radeon Pro|Arc\(TM\) A\d|Arc A\d/i

const WINDOWS_STEPS = [
  'Open in Windows: <b>Instellingen → Systeem → Beeldscherm → Grafische kaart</b>.',
  'Zoek je browser in de lijst (staat hij er niet bij: <b>Bladeren</b> en kies het programma, bv. <i>C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe</i>).',
  'Klik erop en kies <b>Hoge prestaties</b>.',
  'Sluit de browser <b>helemaal</b> af (alle vensters) en open hem opnieuw.',
]

/**
 * Look for a better graphics chip than the one in use. Windows only (that is where the browser
 * gets the weaker chip); returns null when there is nothing to advise.
 */
export async function adviseGpu(gl: WebGLRenderingContext | WebGL2RenderingContext): Promise<GpuAdvice | null> {
  if (!/Windows/i.test(navigator.userAgent)) return null
  const renderer = rendererName(gl)
  if (SOFTWARE.test(renderer)) {
    return {
      title: 'Je browser tekent het spel zonder grafische kaart: het loopt daardoor veel trager dan nodig.',
      steps: [
        'Zet in de browser <b>hardwareversnelling</b> aan: Chrome/Edge → Instellingen → Systeem → "Grafische versnelling gebruiken wanneer beschikbaar"; Firefox → Instellingen → Algemeen → Prestaties.',
        'Sluit de browser helemaal af en open hem opnieuw.',
      ],
      command: null,
      browser: currentBrowser(),
      renderer,
    }
  }
  if (!BUILT_IN.test(renderer) || SEPARATE.test(renderer)) return null
  const card = await separateCard(renderer)
  if (!card) return null
  return {
    title: `Je computer heeft een ${card}-kaart, maar de browser gebruikt de zwakkere chip in de processor.`,
    steps: WINDOWS_STEPS,
    command: gpuCommand(currentBrowser()),
    browser: currentBrowser(),
    renderer,
  }
}

/**
 * The fast graphics card the browser can see through WebGPU, as "NVIDIA" or "AMD", or null.
 * WebGPU may list the high-performance card even when WebGL was given the built-in one.
 */
async function separateCard(renderer: string): Promise<string | null> {
  type Info = { vendor?: string; description?: string; architecture?: string }
  type Adapter = { info?: Info; requestAdapterInfo?: () => Promise<Info> }
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(o: object): Promise<Adapter | null> } }).gpu
  if (!gpu) return null
  try {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) return null
    const info = adapter.info ?? (await adapter.requestAdapterInfo?.()) ?? {}
    const text = `${info.vendor ?? ''} ${info.description ?? ''} ${info.architecture ?? ''}`
    if (/nvidia/i.test(text)) return 'NVIDIA'
    // AMD makes built-in chips too: an AMD card next to an Intel chip is a separate one; an AMD
    // next to an AMD chip only when its name says so.
    if (/amd|ati/i.test(info.vendor ?? '') && (/Intel/i.test(renderer) || /Radeon RX|Radeon Pro/i.test(text))) return 'AMD'
    return null
  } catch {
    return null
  }
}
