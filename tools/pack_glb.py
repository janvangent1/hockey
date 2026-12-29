"""Make the pictures inside player models (.glb) smaller, as WebP.

Blender writes the skin, hair and eyes as PNG: 3 of the 5.5 MB of male.glb. As WebP (quality 92, the
transparency kept exactly) they take a quarter of that and look the same. Run it after
tools/blender/make_player.py; files already done are left alone. The hair is finished here too
(hair_edge.py).

    python tools/pack_glb.py public/models/mh/*.glb

Needs Pillow and numpy. The WebP textures are stored as glTF describes it (EXT_texture_webp), which three.js reads.
"""

import glob
import io
import json
import os
import struct
import sys

from PIL import Image

import hair_edge

QUALITY = 92


def pack(path: str) -> None:
    data = open(path, "rb").read()
    magic, version, _ = struct.unpack("<4sII", data[:12])
    if magic != b"glTF" or version != 2:
        raise ValueError(f"{path}: not a binary glTF 2 file")
    n = struct.unpack("<I", data[12:16])[0]
    doc = json.loads(data[20 : 20 + n])
    blob = data[28 + n :]
    views = doc["bufferViews"]
    raw = [blob[v.get("byteOffset", 0) : v.get("byteOffset", 0) + v["byteLength"]] for v in views]
    done = set()
    for i, img in enumerate(doc.get("images", [])):
        if img["mimeType"] == "image/webp":
            continue
        k = img["bufferView"]
        out = io.BytesIO()
        Image.open(io.BytesIO(raw[k])).save(out, "WEBP", quality=QUALITY, method=6, exact=True)
        raw[k] = out.getvalue()
        img["mimeType"] = "image/webp"
        done.add(i)
    hair = hair_edge.dress(doc, raw, QUALITY)
    if not done and not hair:
        print(f"{path}: already done")
        return
    for tex in doc.get("textures", []):
        if tex.get("source") in done:
            tex.setdefault("extensions", {})["EXT_texture_webp"] = {"source": tex.pop("source")}
    for key in ("extensionsUsed", "extensionsRequired"):
        doc[key] = sorted({*doc.get(key, []), "EXT_texture_webp"})
    packed = bytearray()
    for v, r in zip(doc["bufferViews"], raw):
        packed += bytes(-len(packed) % 4)
        v["byteOffset"], v["byteLength"] = len(packed), len(r)
        packed += r
    packed += bytes(-len(packed) % 4)
    doc["buffers"][0]["byteLength"] = len(packed)
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    total = 12 + 8 + len(text) + 8 + len(packed)
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total))
        f.write(struct.pack("<I4s", len(text), b"JSON") + text)
        f.write(struct.pack("<I4s", len(packed), b"BIN\0") + packed)
    os.replace(tmp, path)
    print(f"{path}: {len(data) / 1e6:.2f} -> {total / 1e6:.2f} MB")


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        for name in sorted(glob.glob(arg)) or [arg]:
            pack(name)
