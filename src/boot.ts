// The first thing that runs: pick the drawing technique (WebGPU or WebGL, see render/gfx.ts),
// then load the game, which builds its renderer and materials for that choice.
import { prepareGfx } from './render/gfx'

void prepareGfx().finally(() => import('./main'))
