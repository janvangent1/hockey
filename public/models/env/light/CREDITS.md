# Light environment: sources

| File | Source | Author | Licence |
|---|---|---|---|
| `sky.hdr` | [Noon Grass](https://polyhaven.com/a/noon_grass) HDRI from Poly Haven (1K) | Greg Zaal | CC0 |

`sky.hdr` is made by `tools/blender/env_light.py`: 512 x 256, the sun taken out, the ground
turned into the blue of the turf, the sky normalised to a mean radiance of 1. It only lights the
scene and shows in reflections (src/render/envlight.ts); the visible sky is drawn separately.
The rain, evening and hall environments are made in the game itself.
