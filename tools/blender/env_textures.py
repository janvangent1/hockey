"""Fetch the CC0 surface textures of the club grounds from Poly Haven and make them small.

Run with Blender (it reads and writes the images, so no Python packages are needed):

    blender.exe -b --factory-startup -P tools/blender/env_textures.py

The 1K JPG sources are cached in tools/blender/.cache/ (not committed). The results go to
public/models/env/tex/ as WebP: the colour map at 1024 px, the normal map at 512 px. Every
texture is CC0; tools/blender/.cache is only a download cache. Sources and authors are written
to public/models/env/CREDITS.md.
"""

import json
import os
import urllib.request

import bpy

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
CACHE = os.path.join(os.path.dirname(__file__), ".cache")
OUT = os.path.join(ROOT, "public", "models", "env", "tex")
UA = {"User-Agent": "asset-fetch/1.0"}

# Game name -> Poly Haven id. Sizes: colour map, normal map (pixels).
TEXTURES = {
    "concrete": ("brushed_concrete", 1024, 512),
    "wall": ("preconcrete_wall_001", 1024, 512),
    "cladding": ("wood_planks_grey", 1024, 512),
    "asphalt": ("asphalt_02", 512, 256),
    "lawn": ("leafy_grass", 512, 256),
}


def fetch(url, path):
    if os.path.isfile(path):
        return
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA)) as r, open(path, "wb") as f:
        f.write(r.read())


def info(asset):
    with urllib.request.urlopen(urllib.request.Request(f"https://api.polyhaven.com/info/{asset}", headers=UA)) as r:
        return json.load(r)


def convert(src, dst, size, quality, non_color):
    img = bpy.data.images.load(src)
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    img.scale(size, size)
    scene = bpy.context.scene
    # Saved as they are: no view transform (Blender's default, AgX, would change the photo).
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    settings = scene.render.image_settings
    settings.file_format = "WEBP"
    settings.quality = quality
    settings.color_mode = "RGB"
    img.save_render(dst, scene=scene)
    bpy.data.images.remove(img)


def main():
    os.makedirs(CACHE, exist_ok=True)
    os.makedirs(OUT, exist_ok=True)
    credits = [
        "# Club grounds: sources",
        "",
        "All textures below are CC0 (public domain) from [Poly Haven](https://polyhaven.com).",
        "They are made by `tools/blender/env_textures.py` (1K sources, resized to WebP).",
        "",
        "| File | Poly Haven asset | Authors |",
        "|---|---|---|",
    ]
    for name, (asset, colour_size, normal_size) in TEXTURES.items():
        with urllib.request.urlopen(urllib.request.Request(f"https://api.polyhaven.com/files/{asset}", headers=UA)) as r:
            files = json.load(r)
        diff = os.path.join(CACHE, f"{asset}_diff_1k.jpg")
        nor = os.path.join(CACHE, f"{asset}_nor_gl_1k.jpg")
        fetch(files["Diffuse"]["1k"]["jpg"]["url"], diff)
        fetch(files["nor_gl"]["1k"]["jpg"]["url"], nor)
        convert(diff, os.path.join(OUT, f"{name}.webp"), colour_size, 78, False)
        convert(nor, os.path.join(OUT, f"{name}_n.webp"), normal_size, 85, True)
        authors = ", ".join(info(asset).get("authors", {}).keys())
        credits.append(f"| `tex/{name}.webp`, `tex/{name}_n.webp` | [{asset}](https://polyhaven.com/a/{asset}) | {authors} |")
        print("texture", name, "from", asset)
    with open(os.path.join(ROOT, "public", "models", "env", "CREDITS.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(credits) + "\n")


main()
