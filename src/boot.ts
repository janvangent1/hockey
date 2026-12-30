// The first thing that runs: the language (i18n/i18n.ts) and the drawing technique (WebGPU or WebGL,
// see render/gfx.ts), then the game, which builds its texts, renderer and materials for those.
import { chosenLanguage, loadLanguage } from './i18n/i18n'
import { prepareGfx } from './render/gfx'

const lang = chosenLanguage()
document.documentElement.lang = lang
const texts = loadLanguage(lang).catch((err) => console.error('The language could not be loaded; the game is in Dutch.', err))

void Promise.allSettled([prepareGfx(), texts]).then(() => import('./main'))
