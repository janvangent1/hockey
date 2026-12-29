"""The hair of the player models (.glb), made to look less like a cap. Run by pack_glb.py.

Worked out here once and kept in the model files, so the game has nothing extra to load or draw:

- The hairline: the hair models are caps with a photo of combed hair whose transparency ends in one
  sharp, wavy line, a helmet cut out with scissors. The cap runs on for a few centimetres past that
  line, over the forehead and the temples: single strands are drawn from the edge out over it,
  tapering to a point, and thin gaps are cut back into the hair between them.
- The colour is carried on into the transparent parts. They were black, which gave the hair a dark
  rim wherever the texture is blurred over the edge.
- The curls (MakeHuman's afro01) have dark blotches over their cap and white curls on near-black
  between them: coloured light, it read as a woven cap. The blotches are divided out and the
  contrast is about halved, keeping the average the game colours by.
- The light: the hair's cards and the rolled-in edge of the cap face down or inwards, and were lit by
  the blue pitch only: dark blue holes and points in fair hair. The normals are turned towards
  straight out from the head, every triangle's front is its outside, and no part is counted as
  almost shut off from the light.

Needs numpy and Pillow.
"""

import io

import numpy as np
from PIL import Image, ImageChops, ImageDraw

CAPS = ("hair_buzzed", "hair_parted", "hair_curly", "hair_bun", "hair_ponytail")
# In pixels of a 512 px map; one is about 0.6 mm on the head.
LENGTH = (7, 24)
# Hair combed back tight: longer strands would dip into the skin and show as dots.
REACH = {"hair_bun": 0.5, "hair_ponytail": 0.7}
GAP = (5, 16)
WIDTH = 2.1
SHARE = 0.62
GAPS = 0.28
# The least open the hair may be (the `_AO` attribute).
LEAST_AO = 0.6
# How far the normals turn towards straight out from the head.
ROUND = {"hair_curly": 0.85}
FINE = 4
TYPES = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
SIZES = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def view(doc, raw, index):
    """An accessor as a writable array over its buffer view (`raw` holds bytearrays)."""
    a = doc["accessors"][index]
    v = doc["bufferViews"][a["bufferView"]]
    kind = np.dtype(TYPES[a["componentType"]])
    size = SIZES[a["type"]]
    stride = v.get("byteStride", kind.itemsize * size)
    return np.ndarray((a["count"], size), kind, raw[a["bufferView"]], a.get("byteOffset", 0), (stride, kind.itemsize))


def large_parts(solid, least):
    """The pixels of the connected parts covering at least `least` of the picture."""
    h, w = solid.shape
    todo = solid.copy()
    keep = np.zeros_like(solid)
    for start in np.argwhere(solid[::8, ::8]) * 8:
        if not todo[tuple(start)]:
            continue
        part, stack = [], [tuple(start)]
        todo[tuple(start)] = False
        while stack:
            y, x = stack.pop()
            part.append((y, x))
            for j, i in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= j < h and 0 <= i < w and todo[j, i]:
                    todo[j, i] = False
                    stack.append((j, i))
        if len(part) >= least * w * h:
            ys, xs = np.array(part).T
            keep[ys, xs] = True
    return keep


def soften_curls(px):
    lum = (px[..., :3].astype(float).mean(-1) / 255) ** 2.2
    hair = (px[..., 3] > 127).astype(float)
    mean = (lum * hair).sum() / hair.sum()
    r = max(2, round(px.shape[1] * 0.03))

    def blur(a):
        for axis in (0, 1):
            c = np.cumsum(np.pad(a, [(r + 1, r) if k == axis else (0, 0) for k in (0, 1)]), axis)
            n = a.shape[axis]
            a = np.take(c, np.arange(n) + 2 * r + 1, axis) - np.take(c, np.arange(n), axis)
        return a

    count = blur(hair)
    local = np.where(count > 0.5, blur(lum * hair) / np.maximum(count, 0.5), mean)
    flat = np.minimum(1.6, lum / np.maximum(0.01, local) * mean)
    want = np.clip(mean + (flat - mean) * 0.55, 0, 1) ** (1 / 2.2)
    # As a factor on the pixel: its slight tint stays.
    grey = px[..., :3].astype(float).mean(-1) / 255
    k = np.where(grey > 0.01, want / np.maximum(grey, 0.01), 0)[..., None]
    out = np.where(k > 0, px[..., :3] * k, (want * 255)[..., None])
    px[..., :3] = np.clip(np.round(out), 0, 255)


def loose_edge(px, uv, tris, seed, bottom, reach):
    """Draw strands and gaps along the hairline of the cap in the picture `px` (changed in place)."""
    h, w = px.shape[:2]
    k = w / 512
    cover = Image.new("L", (w, h))
    draw = ImageDraw.Draw(cover)
    for t in tris:
        draw.polygon([(uv[i][0] * w, uv[i][1] * h) for i in t], fill=255, outline=255)
    shown = np.asarray(cover) > 127
    solid = px[..., 3] > 127
    # Only the cap itself, not the loose cards and locks (nor the curls' tall card, below `bottom`).
    cap = solid.copy()
    cap[int(h * bottom) :] = False
    cap = large_parts(cap, 0.06)
    mean = px[..., 1][solid].mean()
    rng = np.random.default_rng(seed)

    def at(mask, x, y):
        return 0 <= x < w and 0 <= y < h and mask[int(y), int(x)]

    def strand(x, y, dx, dy, length, width):
        bend = (rng.random() - 0.5) * 0.5
        p0, p2 = np.array([x, y]), np.array([x + dx * length - dy * length * bend, y + dy * length + dx * length * bend])
        p1 = np.array([x + dx * length * 0.5 - dy * length * bend * 0.15, y + dy * length * 0.5 + dx * length * bend * 0.15])
        n = np.array([-dy, dx]) * width / 2
        left, right = [], []
        for t in np.linspace(0, 1, 7):
            p = (1 - t) ** 2 * p0 + 2 * t * (1 - t) * p1 + t * t * p2
            left.append(tuple((p + n * (1 - t**1.6)) * FINE))
            right.append(tuple((p - n * (1 - t**1.6)) * FINE))
        return left + right[::-1]

    gaps = Image.new("L", (w * FINE, h * FINE))
    lines = Image.new("RGBA", (w * FINE, h * FINE))
    cut, line = ImageDraw.Draw(gaps), ImageDraw.Draw(lines)
    inner = np.zeros_like(cap)
    inner[1:-1, 1:-1] = cap[1:-1, 1:-1] & cap[:-2, 1:-1] & cap[2:, 1:-1] & cap[1:-1, :-2] & cap[1:-1, 2:]
    r = round(6 * k)
    made = 0
    for y, x in np.argwhere(cap & ~inner):
        ys, xs = np.mgrid[max(0, y - r) : min(h, y + r + 1), max(0, x - r) : min(w, x + r + 1)]
        near = cap[ys, xs]
        out = -np.array([(xs - x)[near].sum(), (ys - y)[near].sum()], float)
        size = np.hypot(*out)
        if not size or size < 4 * r:
            continue
        ox, oy = out / size
        # Only the hairline: the model goes on beyond it (not at a seam), with a body of hair behind.
        if not at(shown, x + ox * 8 * k, y + oy * 8 * k) or at(solid, x + ox * 5 * k, y + oy * 5 * k):
            continue
        if not at(cap, x - ox * 10 * k, y - oy * 10 * k) or not at(cap, x - ox * 22 * k, y - oy * 22 * k):
            continue
        # Neighbouring hairs lie much the same way, in locks, some reaching further than others.
        lean = 0.55 * np.sin(x * 0.045 / k + seed) + (rng.random() - 0.5) * 0.5
        dx, dy = ox * np.cos(lean) - oy * np.sin(lean), ox * np.sin(lean) + oy * np.cos(lean)
        if rng.random() < GAPS:
            cut.polygon(strand(x + dx * 2 * k, y + dy * 2 * k, -dx, -dy, rng.uniform(*GAP) * k, WIDTH * k), fill=255)
        if rng.random() < SHARE:
            d = rng.uniform(6, 18) * k
            c = px[int(y - oy * d), int(x - ox * d), :3].astype(float)
            # (Never one of the darkest: alone on the skin it reads as a black scratch.)
            c = np.clip(c * max(1, 0.85 * mean / max(1, c[1])), 0, 255).astype(int)
            lock = 0.55 + 0.45 * np.sin(x * 0.11 / k + seed * 2) * np.sin(x * 0.037 / k + seed)
            length = rng.uniform(*LENGTH) * reach * k * lock + 10 * k
            line.polygon(strand(x - dx * 5 * k, y - dy * 5 * k, dx, dy, length, WIDTH * k * rng.uniform(0.7, 1.3)), fill=(*c, 255))
            made += 1
    alpha = Image.fromarray(px[..., 3])
    alpha = np.asarray(ImageChops.subtract(alpha, gaps.resize((w, h), Image.BOX))).astype(float) / 255
    # Averaged with the colour weighted by the cover.
    fine = np.asarray(lines).astype(float).reshape(h, FINE, w, FINE, 4)
    top = fine[..., 3:].mean((1, 3)) / 255
    colour = fine[..., :3].sum((1, 3)) / np.maximum(1, (fine[..., 3:] / 255).sum((1, 3)))
    total = top[..., 0] + alpha * (1 - top[..., 0])
    mixed = (colour * top + px[..., :3] * (alpha[..., None] * (1 - top))) / np.maximum(total, 1e-3)[..., None]
    px[..., :3] = np.where(total[..., None] > 0.01, np.clip(np.round(mixed), 0, 255), px[..., :3])
    px[..., 3] = np.round(total * 255)
    return made


def spread(px, steps=12):
    """Carry the colour of the hair on into the transparent pixels round it."""
    known = px[..., 3] > 100
    colour = px[..., :3].astype(float)
    colour[~known] = colour[known].mean(0)
    for _ in range(steps):
        total, count = np.zeros_like(colour), np.zeros(known.shape)
        for axis, by in ((0, 1), (0, -1), (1, 1), (1, -1)):
            k = np.roll(known, by, axis)
            total += np.roll(colour, by, axis) * k[..., None]
            count += k
        new = ~known & (count > 0)
        colour[new] = total[new] / count[new][:, None]
        known |= new
    px[..., :3] = np.round(colour)


def round_normals(pos, normal, ao, index, share):
    # The middle of the head: as far under the crown and behind the forehead on every model.
    out = pos - np.array([0, pos[:, 1].max() - 0.12, pos[:, 2].max() - 0.1])
    far = np.linalg.norm(out, axis=1)
    # Not the tail hanging down the back.
    head = far < 0.17
    n = normal * (1 - share) + out / np.maximum(far, 1e-6)[:, None] * share
    n /= np.maximum(np.linalg.norm(n, axis=1), 1e-6)[:, None]
    normal[head] = n[head]
    if ao is not None:
        ao[:] = np.maximum(ao, LEAST_AO)
    tri = index.reshape(-1, 3).copy()
    a, b, c = (pos[tri[:, i]].astype(float) for i in range(3))
    wrong = ((np.cross(b - a, c - a) * out[tri[:, 0]]).sum(1) < 0) & head[tri[:, 0]]
    tri[wrong] = tri[wrong][:, [0, 2, 1]]
    index[:] = tri.reshape(index.shape)


def dress(doc, raw, quality):
    """Work on the hair of one model; True when something changed. Once per file (asset.extras)."""
    extras = doc["asset"].setdefault("extras", {})
    if extras.get("hairEdge"):
        return False
    pictures = set()
    for node in doc["nodes"]:
        name = node.get("name", "")
        if "mesh" not in node or not name.startswith("hair_") or "knot" in name:
            continue
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            tex = doc["textures"][doc["materials"][p["material"]]["pbrMetallicRoughness"]["baseColorTexture"]["index"]]
            source = tex.get("source", tex.get("extensions", {}).get("EXT_texture_webp", {}).get("source"))
            img = doc["images"][source]
            attributes = p["attributes"]
            for k in {attributes[a] for a in ("NORMAL", "_AO") if a in attributes} | {p["indices"]}:
                raw[doc["accessors"][k]["bufferView"]] = bytearray(raw[doc["accessors"][k]["bufferView"]])
            uv = view(doc, [bytearray(r) for r in raw], attributes["TEXCOORD_0"])
            index = view(doc, raw, p["indices"])
            if source not in pictures:
                pictures.add(source)
                px = np.array(Image.open(io.BytesIO(raw[img["bufferView"]])).convert("RGBA"))
                made = 0
                if name == "hair_curly":
                    soften_curls(px)
                if name in CAPS:
                    made = loose_edge(px, uv, index.reshape(-1, 3), len(name), 0.6 if name == "hair_curly" else 1, REACH.get(name, 1))
                spread(px)
                out = io.BytesIO()
                Image.fromarray(px).save(out, "WEBP", quality=quality, method=6, exact=True)
                raw[img["bufferView"]] = out.getvalue()
                img["mimeType"] = "image/webp"
                if "source" in tex:
                    tex.setdefault("extensions", {})["EXT_texture_webp"] = {"source": tex.pop("source")}
                print(f"  {name}: {made} strands")
            if name in CAPS:
                pos = view(doc, [bytearray(r) for r in raw], attributes["POSITION"])
                ao = view(doc, raw, attributes["_AO"]) if "_AO" in attributes else None
                round_normals(pos, view(doc, raw, attributes["NORMAL"]), ao, index, ROUND.get(name, 0.6))
    if not pictures:
        return False
    extras["hairEdge"] = 1
    return True
