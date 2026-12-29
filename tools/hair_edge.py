"""The hair of the player models (.glb), made to look less like a cap. Run by pack_glb.py.

Worked out here once and kept in the model files, so the game has nothing extra to load or draw:

- The hairline: the hair models are caps with a photo of combed hair whose transparency ends in one
  sharp, wavy line, a helmet cut out with scissors. The cap runs on for a few centimetres past that
  line, over the forehead and the temples: single strands are drawn from the edge out over it,
  tapering to a point, and thin gaps are cut back into the hair between them.
- The colour is carried on into the transparent parts. They were black, which gave the hair a dark
  rim wherever the texture is blurred over the edge.
- Longer hair for the boys (`hair_neck`): the parted hair too, running on behind the ears into the
  neck, where it turns outwards.
- The light: the hair's cards and the rolled-in edge of the cap face down or inwards, and were lit by
  the blue pitch only: dark blue holes and points in fair hair. The normals are turned towards
  straight out from the head, every triangle's front is its outside, and no part is counted as
  almost shut off from the light.
- The curls are the other boys' hair (parted), fuller and in waves, in place of MakeHuman's afro01:
  that is a coarse cap with loose cards, a flat-topped block with dark slits from close up.
- The height: the boys' hair stood up to 5 cm above the skull, a high round dome. It is lowered
  towards the skull, and the smooth outline broken into locks.
- Hair combed back tight lay partly in the skin at the temples, and showed there as dark dots: it is
  lifted just clear of it.

Needs numpy and Pillow.
"""

import copy
import io

import numpy as np
from PIL import Image, ImageChops, ImageDraw

CAPS = ("hair_buzzed", "hair_parted", "hair_curly", "hair_neck", "hair_bun", "hair_ponytail")
# In pixels of a 512 px map; one is about 0.6 mm on the head.
LENGTH = (7, 24)
# Hair combed back tight: longer strands would dip into the skin and show as dots.
REACH = {"hair_bun": 0.2, "hair_ponytail": 0.7}
GAP = (5, 16)
WIDTH = 2.1
SHARE = 0.62
GAPS = 0.28
# The least open the hair may be (the `_AO` attribute).
LEAST_AO = 0.6
# How far the normals turn towards straight out from the head.
ROUND = 0.6
# How much of the hair's height above the skull goes, beyond the first LOW metres.
LOWER = {"hair_buzzed": 0.5, "hair_parted": 0.5, "hair_neck": 0.5}
LOW = 0.007
# The hairline brought down over the forehead: the hair tipped forward (radians).
TIP = {"hair_bun": 0.1, "hair_ponytail": 0.1}
# How far the locks stand out or lie in (m).
LOCKS = {"hair_parted": 0.003, "hair_neck": 0.004}
# Hair down into the neck, turning outwards at the ends: how much longer (m).
NECK = {"hair_neck": 0.045, "hair_curly": 0.042}
# The curls: how much fuller than the parted hair, and how far a wave stands out or lies in (m).
FULLER = 0.002
WAVE = 0.006
# Kept at least this far off the skin (m).
LIFT = {"hair_bun": 0.005, "hair_ponytail": 0.005}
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
    # Only the cap itself, not the loose cards and locks .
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
            length = rng.uniform(*LENGTH) * reach * k * lock + 10 * k * min(1, reach * 2)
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


def drop_temple_cards(doc, raw, primitive):
    """The bun's cap has thin cards standing on it, running on past the hairline: at the temples they
    showed as a dark line or dots on the skin. Left out there."""
    index = view(doc, raw, primitive["indices"])
    tri = index.reshape(-1, 3).astype(int)
    pos = view(doc, [bytearray(r) for r in raw], primitive["attributes"]["POSITION"])
    part = np.arange(len(pos))
    while True:
        low = part.copy()
        for k in range(3):
            np.minimum.at(low, tri[:, k], part[tri].min(1))
        low = low[low]
        if (low == part).all():
            break
        part = low
    cap = np.bincount(part[tri[:, 0]]).argmax()
    middle = pos[tri].mean(1)
    front = pos[:, 2].max()
    keep = tri[(part[tri[:, 0]] == cap) | (middle[:, 2] < front - 0.07) | (np.abs(middle[:, 0]) < 0.035)]
    index[: keep.size] = keep.reshape(-1, 1)
    accessor = doc["accessors"][primitive["indices"]]
    accessor["count"] = int(keep.size)
    for k in ("min", "max"):
        accessor.pop(k, None)


def skin_of(doc, raw):
    """The points of the body model and their normals."""
    best = None
    for node in doc["nodes"]:
        if "mesh" not in node or "muscle" not in node.get("name", ""):
            continue
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            a = p["attributes"]
            if best is None or doc["accessors"][a["POSITION"]]["count"] > len(best[0]):
                copy = [bytearray(r) for r in raw]
                best = view(doc, copy, a["POSITION"]).astype(float), view(doc, copy, a["NORMAL"]).astype(float)
    return best


def reshape(name, pos, skin):
    """Lower, break up or lift the hair (see above); `pos` is changed in place."""
    points, normals = skin
    top = points[:, 1].max()
    near = points[:, 1] > top - 0.25
    points, normals = points[near], normals[near]
    p = pos.astype(float)
    middle = np.array([0, top - 0.12, points[:, 2].max() - 0.1])
    out = p - middle
    far = np.linalg.norm(out, axis=1)
    out /= np.maximum(far, 1e-6)[:, None]
    between = np.linalg.norm(p[:, None] - points[None], axis=2)
    nearest = between.argmin(1)
    if name in TIP:
        # All of it in front, nothing at the back and the ears.
        a = TIP[name] * np.clip(out[:, 2] * 1.2 + 0.2, 0, 1)
        y, z = p[:, 1] - middle[1], p[:, 2] - middle[2]
        p[:, 1], p[:, 2] = middle[1] + y * np.cos(a) - z * np.sin(a), middle[2] + z * np.cos(a) + y * np.sin(a)
        between = np.linalg.norm(p[:, None] - points[None], axis=2)
        nearest = between.argmin(1)
        height = ((p - points[nearest]) * normals[nearest]).sum(1)
        p += normals[nearest] * np.where((a > 0.02) & (height < 0.004), np.clip(0.004 - height, 0, 0.02), 0)[:, None]
        between = np.linalg.norm(p[:, None] - points[None], axis=2)
        out = p - middle
        out /= np.maximum(np.linalg.norm(out, axis=1), 1e-6)[:, None]
    if name in LOWER:
        gap = between.min(1)
        # The same for all hair in one place, or the layers would pass through each other.
        w = np.exp(-(((p[:, None] - p[None]) ** 2).sum(2)) / (2 * 0.015**2))
        mean = (w * gap).sum(1) / w.sum(1)
        down = LOWER[name] * np.maximum(0, mean - LOW)
        # Locks of some 3 cm, running back over the head; none at the hairline.
        x, y, z = p.T
        locks = np.sin(x * 190 + 2.1 * np.sin(z * 60)) * 0.6 + np.sin(z * 150 + x * 70 + 1.3) * np.sin(y * 120 + x * 90) * 0.6
        down -= LOCKS.get(name, 0) * locks * np.clip((mean - 0.006) / 0.012, 0, 1)
        p -= out * np.minimum(down, np.maximum(0, gap - 0.005))[:, None]
    if name in LIFT:
        height = ((p - points[nearest]) * normals[nearest]).sum(1)
        # Only what lies on the head, not the tail.
        lift = np.where((far < 0.17) & (between.min(1) < 0.02), np.clip(LIFT[name] - height, 0, 0.008), 0)
        p += normals[nearest] * lift[:, None]
    pos[:] = p


def waves(p):
    """The curls' pattern at these points, about -1 (between two) to 1 (on top of one)."""
    x, y, z = p.T
    a = x * 260 + 1.8 * np.sin(z * 110 + y * 60)
    b = z * 230 + 1.8 * np.sin(x * 130 + y * 80 + 1)
    c = y * 240 + 1.5 * np.sin((x + z) * 120)
    return (np.sin(a) * np.sin(b) + np.sin(b + 2) * np.sin(c) + np.sin(c + 1) * np.sin(a + 2)) * 0.6


def curl(pos, normal, ao, skin):
    """The parted hair made fuller and wavy; all changed in place."""
    points, _ = skin
    top = points[:, 1].max()
    middle = np.array([0, top - 0.12, points[:, 2].max() - 0.1])
    near = points[points[:, 1] > top - 0.25]
    p = pos.astype(float)
    gap = np.linalg.norm(p[:, None] - near[None], axis=2).min(1)
    out = p - middle
    out /= np.maximum(np.linalg.norm(out, axis=1), 1e-6)[:, None]
    # Nothing at the hairline, where the hair lies on the skin.
    free = np.clip((gap - 0.004) / 0.01, 0, 1)
    w = waves(p)
    e = 0.002
    slope = np.stack([(waves(p + e * axis) - waves(p - e * axis)) / (2 * e) for axis in np.eye(3)], 1)
    slope -= out * (slope * out).sum(1)[:, None]
    pos[:] = p + out * (free * np.maximum(FULLER + WAVE * w, 0.005 - gap))[:, None]
    # (At most some 25 degrees off: a normal pointing inwards is a black hole, one pointing down is
    # lit by the blue pitch.)
    tilt = slope * WAVE * 0.35 * free[:, None]
    tilt /= np.maximum(1, np.linalg.norm(tilt, axis=1) / 0.45)[:, None]
    n = normal - tilt
    normal[:] = n / np.maximum(np.linalg.norm(n, axis=1), 1e-6)[:, None]
    if ao is not None:
        ao[:] *= (1 - 0.3 * free * np.clip(0.5 - w, 0, 1))[:, None]


def lengthen(name, pos, normal, skin):
    """Let the hair behind the ears run on into the neck; changed in place."""
    points, normals = skin
    top = points[:, 1].max()
    middle = np.array([0, top - 0.12, points[:, 2].max() - 0.1])
    near = points[:, 1] > top - 0.35
    points, normals = points[near], normals[near]
    p = pos.astype(float)
    start = middle[1] - 0.005
    t = np.clip((start - p[:, 1]) / (start - p[:, 1].min()), 0, 1)
    t *= np.clip((middle[2] + 0.012 - p[:, 2]) / 0.025, 0, 1)
    side = p - middle
    side[:, 1] = 0
    side /= np.maximum(np.linalg.norm(side, axis=1), 1e-6)[:, None]
    # Uneven ends, in locks.
    around = np.arctan2(side[:, 0], -side[:, 2])
    uneven = 1 + 0.2 * np.sin(around * 9 + 1) + 0.15 * np.sin(around * 21)
    p[:, 1] -= NECK[name] * t**1.3 * uneven
    # Off the neck, which is narrower than the head, and out at the ends.
    # Most to the sides, so it shows beside the neck from the front.
    # (By where it is across the neck: the hair there hangs mostly behind it.)
    across = np.clip(p[:, 0] / 0.035, -1, 1)
    p += side * (0.008 * np.sin(t * np.pi) + 0.015 * t**2 * uneven)[:, None]
    p[:, 0] += across * 0.034 * t**1.2 * uneven
    p[:, 2] += np.abs(across) * 0.02 * t
    for _ in range(2):
        nearest = np.linalg.norm(p[:, None] - points[None], axis=2).argmin(1)
        height = ((p - points[nearest]) * normals[nearest]).sum(1)
        p += normals[nearest] * np.where(t > 0.05, np.clip(0.006 - height, 0, 0.02), 0)[:, None]
    pos[:] = p
    # Lit from the side, not from the blue pitch below.
    n = normal * (1 - t)[:, None] + (side + [0, 0.25, 0]) * t[:, None]
    normal[:] = n / np.maximum(np.linalg.norm(n, axis=1), 1e-6)[:, None]


def from_parted(doc, raw):
    """The curls and the longer hair as copies of the parted hair's mesh, with positions, normals and
    light of their own."""
    nodes = {n.get("name"): n for n in doc["nodes"] if "mesh" in n}
    if "hair_parted" not in nodes:
        return
    if "hair_curly" in nodes:
        copy_parted(doc, raw, nodes, "hair_curly")
    parted = doc["nodes"].index(nodes["hair_parted"])
    nodes["hair_neck"] = {**nodes["hair_parted"], "name": "hair_neck", "mesh": len(doc["meshes"])}
    doc["meshes"].append({})
    doc["nodes"].append(nodes["hair_neck"])
    for holder in (*doc["nodes"], *doc["scenes"]):
        for children in (holder.get("children", []), holder.get("nodes", [])):
            if parted in children:
                children.append(len(doc["nodes"]) - 1)
    copy_parted(doc, raw, nodes, "hair_neck")
    prune(doc, raw)


def copy_parted(doc, raw, nodes, name):
    mesh = copy.deepcopy(doc["meshes"][nodes["hair_parted"]["mesh"]])
    mesh["name"] = name
    for p in mesh["primitives"]:
        for a in ("POSITION", "NORMAL", "_AO"):
            if a not in p["attributes"]:
                continue
            old = p["attributes"][a]
            data = np.ascontiguousarray(view(doc, [bytearray(r) for r in raw], old))
            accessor = {k: v for k, v in doc["accessors"][old].items() if k != "byteOffset"}
            accessor["bufferView"] = len(raw)
            raw.append(bytearray(data.tobytes()))
            doc["bufferViews"].append({"buffer": 0, "target": 34962})
            p["attributes"][a] = len(doc["accessors"])
            doc["accessors"].append(accessor)
    doc["meshes"][nodes[name]["mesh"]] = mesh
    nodes[name].pop("extras", None)


def prune(doc, raw):
    """Leave out the materials, textures, images, accessors and data nothing uses any more."""

    def keep(items, used):
        order = sorted(used)
        doc[items] = [doc[items][i] for i in order]
        return {old: new for new, old in enumerate(order)}

    primitives = [p for m in doc["meshes"] for p in m["primitives"]]
    to = keep("materials", {p["material"] for p in primitives if "material" in p})
    for p in primitives:
        if "material" in p:
            p["material"] = to[p["material"]]

    def slots(o):
        """The places in a material that name a texture."""
        for k, v in o.items():
            if isinstance(v, dict):
                if k.endswith("Texture"):
                    yield v
                yield from slots(v)

    places = [t for m in doc["materials"] for t in slots(m)]
    to = keep("textures", {t["index"] for t in places})
    for t in places:
        t["index"] = to[t["index"]]
    sources = [o for t in doc["textures"] for o in (t, t.get("extensions", {}).get("EXT_texture_webp", {})) if "source" in o]
    to = keep("images", {o["source"] for o in sources})
    for o in sources:
        o["source"] = to[o["source"]]
    # (Lists and keys that hold an accessor's number.)
    refs = [(p, "indices") for p in primitives if "indices" in p]
    refs += [(a, k) for p in primitives for a in (p["attributes"], *p.get("targets", [])) for k in a]
    refs += [(s, "inverseBindMatrices") for s in doc.get("skins", []) if "inverseBindMatrices" in s]
    refs += [(s, k) for a in doc.get("animations", []) for s in a["samplers"] for k in ("input", "output")]
    to = keep("accessors", {o[k] for o, k in refs})
    for o, k in refs:
        o[k] = to[o[k]]
    holders = [a for a in doc["accessors"] if "bufferView" in a] + [i for i in doc["images"] if "bufferView" in i]
    holders += [a["sparse"][k] for a in doc["accessors"] if "sparse" in a for k in ("indices", "values")]
    used = {h["bufferView"] for h in holders}
    raw[:] = [raw[i] for i in sorted(used)]
    to = keep("bufferViews", used)
    for h in holders:
        h["bufferView"] = to[h["bufferView"]]


def dress(doc, raw, quality):
    """Work on the hair of one model; True when something changed. Once per file (asset.extras)."""
    extras = doc["asset"].setdefault("extras", {})
    if extras.get("hairEdge"):
        return False
    pictures = set()
    skin = skin_of(doc, raw)
    from_parted(doc, raw)
    for node in doc["nodes"]:
        name = node.get("name", "")
        if "mesh" not in node or not name.startswith("hair_") or "knot" in name:
            continue
        for p in doc["meshes"][node["mesh"]]["primitives"]:
            tex = doc["textures"][doc["materials"][p["material"]]["pbrMetallicRoughness"]["baseColorTexture"]["index"]]
            source = tex.get("source", tex.get("extensions", {}).get("EXT_texture_webp", {}).get("source"))
            img = doc["images"][source]
            attributes = p["attributes"]
            for k in {attributes[a] for a in ("POSITION", "NORMAL", "_AO") if a in attributes} | {p["indices"]}:
                raw[doc["accessors"][k]["bufferView"]] = bytearray(raw[doc["accessors"][k]["bufferView"]])
            uv = view(doc, [bytearray(r) for r in raw], attributes["TEXCOORD_0"])
            if name == "hair_bun":
                drop_temple_cards(doc, raw, p)
            index = view(doc, raw, p["indices"])
            if source not in pictures:
                pictures.add(source)
                px = np.array(Image.open(io.BytesIO(raw[img["bufferView"]])).convert("RGBA"))
                made = 0
                if name in CAPS:
                    made = loose_edge(px, uv, index.reshape(-1, 3), len(name), 1, REACH.get(name, 1))
                if name in LIFT:
                    # Bits of hair apart from the rest: dark dots on the temple.
                    px[..., 3][~large_parts(px[..., 3] > 60, 0.0005)] = 0
                # Gaps closed off by the strands over them: a row of dots of skin above the fringe.
                clear = px[..., 3] <= 110
                holes = clear & ~large_parts(clear, 0.002) if name in CAPS else None
                spread(px)
                if holes is not None:
                    px[..., 3][holes] = 255
                out = io.BytesIO()
                Image.fromarray(px).save(out, "WEBP", quality=quality, method=6, exact=True)
                raw[img["bufferView"]] = out.getvalue()
                img["mimeType"] = "image/webp"
                if "source" in tex:
                    tex.setdefault("extensions", {})["EXT_texture_webp"] = {"source": tex.pop("source")}
                print(f"  {name}: {made} strands")
            if name in CAPS:
                pos = view(doc, raw, attributes["POSITION"])
                if skin:
                    reshape(name, pos, skin)
                    a = doc["accessors"][attributes["POSITION"]]
                    a["min"], a["max"] = pos.min(0).tolist(), pos.max(0).tolist()
                ao = view(doc, raw, attributes["_AO"]) if "_AO" in attributes else None
                round_normals(pos, view(doc, raw, attributes["NORMAL"]), ao, index, ROUND)
                if name == "hair_curly" and skin:
                    curl(pos, view(doc, raw, attributes["NORMAL"]), ao, skin)
                if name in NECK and skin:
                    lengthen(name, pos, view(doc, raw, attributes["NORMAL"]), skin)
                    a["min"], a["max"] = pos.min(0).tolist(), pos.max(0).tolist()
    if not pictures:
        return False
    extras["hairEdge"] = 1
    return True
