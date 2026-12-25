"""Make the outdoor light environment (public/models/env/light/sky.hdr) from a Poly Haven HDRI.

Run with Blender (it reads and writes HDR images and has numpy, so no packages are needed):

    blender.exe -b --factory-startup -P tools/blender/env_light.py

The HDRI is only used for light and reflections (scene.environment, see src/render/envlight.ts),
never seen as the sky. So it is made small and changed to fit the game:
- downsampled to 512 x 256;
- the sun taken out (clamped to 2.5 times the median sky): the game's DirectionalLight is the sun,
  with its shadows, and a second sun in the environment would light everything twice;
- the ground below the horizon turned into the blue of the turf from 8 degrees down, fully from
  30 degrees down: what lights the players from below is the pitch, not the grass of the photo;
- normalised to a mean sky radiance of 1, so scene.environmentIntensity is the sky's strength.

The 1K source is cached in tools/blender/.cache/ (not committed). CC0, see
public/models/env/light/CREDITS.md.
"""

import math
import os
import urllib.request

import bpy
import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CACHE = os.path.join(os.path.dirname(__file__), ".cache")
OUT = os.path.join(ROOT, "public", "models", "env", "light", "sky.hdr")
HDRI = "noon_grass"
WIDTH = 512
LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
# The Gantoise turf (#1e60d4) in linear light.
TURF = np.array([0.018, 0.166, 0.94], dtype=np.float32)


def fetch() -> str:
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, f"{HDRI}_1k.hdr")
    if not os.path.exists(path):
        url = f"https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/{HDRI}_1k.hdr"
        req = urllib.request.Request(url, headers={"User-Agent": "asset-fetch/1.0"})
        with urllib.request.urlopen(req) as r, open(path, "wb") as f:
            f.write(r.read())
    return path


def main() -> None:
    img = bpy.data.images.load(fetch())
    w, h = img.size
    W, H = WIDTH, WIDTH // 2
    # Rows run from the bottom (nadir) up.
    px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)[..., :3]
    f = w // W
    px = px.reshape(H, f, W, f, 3).mean(axis=(1, 3))
    elev = ((np.arange(H) + 0.5) / H - 0.5) * math.pi
    up = elev > 0

    # Take the sun (and its glare) out.
    lum = px @ LUMA
    cap = np.median(lum[up]) * 2.5
    px *= np.minimum(1.0, cap / np.maximum(lum, 1e-6))[..., None]

    # The ground becomes the turf, as bright as the photo's ground was.
    lum = px @ LUMA
    blue = TURF * (lum[~up].mean() / float(TURF @ LUMA))
    t = np.clip((-8 - np.degrees(elev)) / 22, 0, 1)[:, None, None]
    px = px * (1 - t) + blue[None, None, :] * t

    # Mean sky radiance (by solid angle) = 1.
    lum = px @ LUMA
    wgt = np.cos(elev)[:, None] * np.ones((1, W))
    px /= (lum * wgt)[up].sum() / wgt[up].sum()

    out = bpy.data.images.new("env", W, H, float_buffer=True)
    out.pixels[:] = np.concatenate([px, np.ones((H, W, 1), np.float32)], axis=2).ravel()
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    out.filepath_raw = OUT
    out.file_format = "HDR"
    out.save()
    print("wrote", OUT)


main()
