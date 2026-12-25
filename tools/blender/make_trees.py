"""Build the broad-leaved trees round the Gantoise ground, exported as one GLB.

Run headless (Blender 4.5 LTS, nothing else needed):

    blender.exe -b --factory-startup -P tools/blender/make_trees.py -- --out public/models/env/trees.glb

Four summer trees as they stand in Ghent's parks and along the Watersportbaan: a lime (ovate,
dense), a plane (broad, open, light green), an oak (wide, irregular, dark) and a Lombardy poplar
(tall and narrow). Round the club Ghent's tree inventory lists mostly oaks and hornbeams, with
walnuts, chestnuts and some planes; the game uses the lime also for hornbeam and beech and the
plane for walnut and chestnut (src/render/club.ts, TREE_MIX). Each comes twice: a near version (about 1000 triangles) for round the pitch
and a far version (about 150) for the far bank of the canal.

A tree is a skeleton of tapered tubes (trunk, limbs, twigs) and a crown of leaf-cluster cards:
quads with an alpha-tested picture of a sprig of leaves, their normals bent outward from the
crown's centre, so the crown shades softly as one volume instead of as hundreds of flat cards.
The file holds one face per card; the game adds the back face (the same vertices in the other
order) and draws them one-sided, so both faces keep the outward normal (a double-sided material
would turn it inward on the back). The
vertex colour is ambient occlusion (darker deep in the crown and underneath it) times, on the
bark, the colour of that species' bark.

Textures are drawn here with numpy (so CC0 by construction): a 512 px atlas of four leaf
sprigs, one per species, and a 256 px bark.

Objects: tree_<species>[_far]_bark and tree_<species>[_far]_leaves. The game
(src/render/trees.ts) draws all trees of one version as one instanced mesh per material.
"""

import argparse
import math
import os
import random
import sys
import tempfile

import bpy
import numpy as np
from mathutils import Vector

# Crown: an ellipsoid round (0, 0, centre) with horizontal radius rx and vertical radii rtop
# (upwards) and rbot (downwards), made lumpy by `lumpy`. clear: trunk height below the crown.
# limbs: how many main limbs; elev: their angle above horizontal (degrees). card: leaf card size
# (m). bark: the bark's colour (multiplies the grey bark picture). crooked: how much limbs wander.
SPECIES = {
    "lime": dict(cell=0, centre=8.2, rx=4.5, rtop=5.0, rbot=4.2, clear=3.0, clumps=28, cards=7, card=(2.0, 2.6), clump=1.6,
                 limbs=5, elev=(38, 62), trunk=0.27, lumpy=0.12, crooked=0.15, bark=(0.78, 0.72, 0.66)),
    "plane": dict(cell=1, centre=9.4, rx=5.5, rtop=5.3, rbot=4.4, clear=3.6, clumps=28, cards=7, card=(2.2, 2.8), clump=1.8,
                  limbs=5, elev=(30, 55), trunk=0.32, lumpy=0.2, crooked=0.2, bark=(0.95, 0.92, 0.80)),
    "oak": dict(cell=2, centre=7.0, rx=5.3, rtop=4.5, rbot=3.9, clear=2.7, clumps=28, cards=7, card=(2.0, 2.6), clump=1.7,
                limbs=6, elev=(18, 48), trunk=0.34, lumpy=0.3, crooked=0.45, bark=(0.62, 0.58, 0.54)),
    "poplar": dict(cell=3, centre=10.4, rx=2.2, rtop=9.0, rbot=8.6, clear=1.6, clumps=28, cards=6, card=(1.7, 2.2), clump=1.3,
                   limbs=8, elev=(66, 80), trunk=0.27, lumpy=0.1, crooked=0.1, bark=(0.60, 0.58, 0.55)),
}

# Leaf sprigs drawn per species: leaf count, length and width (pixels at 512 per cell, drawn at
# twice the final size), green (sRGB 0..1) and its spread.
SPRIGS = {
    "lime": dict(shape="heart", n=110, length=62, width=56, green=(0.33, 0.50, 0.17), spread=0.10),
    "plane": dict(shape="palm", n=70, length=84, width=84, green=(0.42, 0.56, 0.20), spread=0.10),
    "oak": dict(shape="lobed", n=120, length=66, width=38, green=(0.26, 0.40, 0.13), spread=0.09),
    "poplar": dict(shape="rhomb", n=130, length=52, width=48, green=(0.31, 0.47, 0.15), spread=0.10),
}

ATLAS = 512
CELL = ATLAS // 2


def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--seed", type=int, default=7)
    p.add_argument("--textures", help="also save the textures as PNG in this folder")
    return p.parse_args(argv)


# ------------------------------------------------------------------ textures

def leaf_profile(shape, t):
    """Half-width (0..1) of a leaf at t (0 at the stalk, 1 at the tip)."""
    t = np.clip(t, 0.0, 1.0)
    if shape == "heart":
        # Broad near the base, a short point at the tip (lime).
        return np.maximum(np.sin(np.pi * t ** 0.7), 0) ** 0.75 * (1.0 - 0.15 * t)
    if shape == "lobed":
        # Oak: rounded lobes along a narrow leaf, widest past the middle.
        lobes = 0.62 + 0.38 * np.abs(np.sin(np.pi * t * 4.5))
        return lobes * np.maximum(np.sin(np.pi * t ** 0.85), 0) ** 0.6
    if shape == "rhomb":
        # Poplar: a rounded triangle, widest near the base.
        return np.minimum(t * 2.2, (1.0 - t) * 1.35).clip(0, 1) ** 0.8
    raise ValueError(shape)


def leaf_cell(kind, rng):
    """One leaf sprig, S x S pixels drawn at twice the size: (rgb, alpha), row 0 at the top."""
    spec = SPRIGS[kind]
    S = CELL * 2
    green = np.array(spec["green"], np.float32)
    # Background in the leaves' own dark green, so the mipmaps don't fringe the leaves.
    rgb = np.empty((S, S, 3), np.float32)
    rgb[:] = green * 0.7
    alpha = np.zeros((S, S), np.float32)
    yy, xx = np.mgrid[0:S, 0:S].astype(np.float32)

    def over(x0, y0, x1, y1, mask, colour):
        """Paint `colour` (h, w, 3) through `mask` (h, w) into the box [x0:x1, y0:y1]."""
        a = mask[..., None]
        rgb[y0:y1, x0:x1] = rgb[y0:y1, x0:x1] * (1 - a) + colour * a
        alpha[y0:y1, x0:x1] = np.maximum(alpha[y0:y1, x0:x1], mask)

    # Twigs: a stem from the bottom middle, forking towards the leaves.
    base = np.array([S * 0.5, S * 0.98])
    twig_ends = []
    for k in range(5):
        # Each twig ends well inside the leaves, so no bare fan shows under the sprig.
        ang = -math.pi / 2 + (k - 2) * 0.55 + rng.uniform(-0.15, 0.15)
        twig_ends.append(np.array([S * 0.5, S * 0.5]) + np.array([math.cos(ang), math.sin(ang)]) * S * rng.uniform(0.15, 0.28))
    bark = np.array([0.30, 0.24, 0.18], np.float32)
    for end in twig_ends:
        for s in np.linspace(0, 1, 160):
            p = base + (end - base) * s
            r = 3.5 * (1 - 0.6 * s)
            x0, x1 = int(max(p[0] - 5, 0)), int(min(p[0] + 6, S))
            y0, y1 = int(max(p[1] - 5, 0)), int(min(p[1] + 6, S))
            d = np.hypot(xx[y0:y1, x0:x1] - p[0], yy[y0:y1, x0:x1] - p[1])
            m = np.clip(r - d + 0.5, 0, 1)
            over(x0, y0, x1, y1, m, bark)

    # Leaves on a rough disc above the stem, darker ones (further back) painted first.
    centre = np.array([S * 0.5, S * 0.47])
    radius = S * 0.47
    lobes = rng.uniform(0, 2 * math.pi, 3)
    spots = []
    tries = 0
    min_d = spec["length"] * 0.3
    while len(spots) < spec["n"] and tries < 6000:
        tries += 1
        a = rng.uniform(0, 2 * math.pi)
        r = radius * math.sqrt(rng.uniform(0, 1))
        edge = radius * (0.86 + 0.14 * math.cos(3 * a + lobes[0]) * math.sin(2 * a + lobes[1]))
        if r > edge - spec["length"] * 0.45:
            continue
        p = centre + np.array([math.cos(a), math.sin(a)]) * r
        if any(np.hypot(*(p - q)) < min_d for q, _ in spots):
            continue
        spots.append((p, rng.uniform(0, 1)))
    spots.sort(key=lambda s: s[1])
    for p, depth in spots:
        # The leaf hangs from its twig: pointing away from the stem's base, give or take.
        away = p - base
        ang = math.atan2(away[1], away[0]) + rng.uniform(-0.8, 0.8)
        L = spec["length"] * rng.uniform(0.8, 1.15)
        W = spec["width"] * rng.uniform(0.85, 1.1)
        stalk = p - np.array([math.cos(ang), math.sin(ang)]) * L * 0.5
        reach = int(L * 0.75) + 3
        x0, x1 = int(max(p[0] - reach, 0)), int(min(p[0] + reach, S))
        y0, y1 = int(max(p[1] - reach, 0)), int(min(p[1] + reach, S))
        if x1 <= x0 or y1 <= y0:
            continue
        dx = xx[y0:y1, x0:x1] - stalk[0]
        dy = yy[y0:y1, x0:x1] - stalk[1]
        u = dx * math.cos(ang) + dy * math.sin(ang)
        v = -dx * math.sin(ang) + dy * math.cos(ang)
        t = u / L
        if spec["shape"] == "palm":
            # Plane: five pointed lobes round the middle of the leaf.
            cu, cv = u - L * 0.5, v
            rr = np.hypot(cu, cv) / (L * 0.5)
            phi = np.arctan2(cv, cu)
            edge = 0.58 + 0.42 * np.clip(np.cos(2.5 * phi), 0, 1) ** 1.5
            inside = edge - rr
            mask = np.clip(inside * L * 0.5 + 0.5, 0, 1) * (rr < 1.05)
            rib = np.exp(-(np.abs(np.sin(2.5 * phi)) * rr * L * 0.5 / 1.6) ** 2) * (np.cos(2.5 * phi) > 0)
            side = np.sign(np.sin(2.5 * phi))
        else:
            half = leaf_profile(spec["shape"], t) * W * 0.5
            inside = half - np.abs(v)
            mask = np.clip(inside + 0.5, 0, 1) * (t > 0) * (t < 1)
            rib = np.exp(-(v / 1.6) ** 2) * (t > 0.02) * (t < 0.92)
            side = np.sign(v)
        if mask.max() <= 0:
            continue
        # Light and dark: back leaves darker; one half of a leaf (folded along its midrib) lighter;
        # a darker midrib; a little noise.
        tone = rng.normal(0, spec["spread"], 3).astype(np.float32) * np.array([1.0, 0.8, 0.6], np.float32)
        value = 0.62 + 0.42 * depth + rng.uniform(-0.08, 0.08)
        hue = green * value * (1 + tone)
        # A few yellower, sunlit leaves.
        if rng.uniform() < 0.12:
            hue = hue * np.array([1.12, 1.06, 0.88], np.float32)
        shade = (1.0 + 0.12 * side * (1 if rng.uniform() < 0.5 else -1))[..., None]
        shade = shade * (1 - 0.22 * rib[..., None])
        shade = shade * (0.96 + 0.08 * rng.random(mask.shape, dtype=np.float32)[..., None])
        colour = np.clip(hue[None, None, :] * shade, 0, 1)
        over(x0, y0, x1, y1, mask.astype(np.float32), colour)
    return rgb, alpha


def leaf_atlas(seed):
    """Four leaf sprigs in a 2 x 2 atlas (lime, plane, oak, poplar), RGBA float, row 0 at the top."""
    out = np.zeros((ATLAS, ATLAS, 4), np.float32)
    rng = np.random.default_rng(seed)
    for kind, spec in SPECIES.items():
        rgb, alpha = leaf_cell(kind, rng)
        # Down to the cell size (2 x 2 average): smooth edges.
        S = CELL
        rgb = rgb.reshape(S, 2, S, 2, 3).mean(axis=(1, 3))
        alpha = alpha.reshape(S, 2, S, 2).mean(axis=(1, 3))
        cx, cy = spec["cell"] % 2, spec["cell"] // 2
        out[cy * S:(cy + 1) * S, cx * S:(cx + 1) * S, :3] = rgb
        out[cy * S:(cy + 1) * S, cx * S:(cx + 1) * S, 3] = alpha
    return out


def bark_texture(seed, S=256):
    """Grey furrowed bark, tiling, RGBA float, row 0 at the top."""
    rng = np.random.default_rng(seed)
    noise = rng.random((S, S)).astype(np.float32)

    def blur(a, rx, ry):
        for _ in range(2):
            a = sum(np.roll(a, k, axis=1) for k in range(-rx, rx + 1)) / (2 * rx + 1)
            a = sum(np.roll(a, k, axis=0) for k in range(-ry, ry + 1)) / (2 * ry + 1)
        return a

    ridges = blur(noise, 2, 18)
    ridges = (ridges - ridges.min()) / (ridges.max() - ridges.min())
    fine = blur(rng.random((S, S)).astype(np.float32), 1, 3)
    fine = (fine - fine.min()) / (fine.max() - fine.min())
    patches = blur(rng.random((S, S)).astype(np.float32), 12, 12)
    patches = (patches - patches.min()) / (patches.max() - patches.min())
    v = 0.28 + 0.55 * np.clip((ridges - 0.3) * 1.8, 0, 1) ** 0.8 + 0.12 * (fine - 0.5) + 0.1 * (patches - 0.5)
    out = np.ones((S, S, 4), np.float32)
    out[..., 0] = v * 1.02
    out[..., 1] = v * 0.98
    out[..., 2] = v * 0.92
    out[..., :3] = np.clip(out[..., :3], 0, 1)
    return out


def blender_image(name, rgba, path):
    """A Blender image from an RGBA array (row 0 at the top), saved as PNG at `path`."""
    h, w = rgba.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=True)
    img.pixels.foreach_set(np.flipud(rgba).ravel())
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    return img


# ------------------------------------------------------------------ geometry

class Part:
    """A mesh under construction: vertices with their normal, uv and colour, and triangles."""

    def __init__(self):
        self.co, self.no, self.uv, self.col, self.tris = [], [], [], [], []

    def vert(self, co, no, uv, col):
        self.co.append(tuple(co))
        n = Vector(no).normalized()
        self.no.append(tuple(n))
        self.uv.append(tuple(uv))
        self.col.append(tuple(col))
        return len(self.co) - 1


def frames(points):
    """A (tangent, normal, binormal) frame at each point of a polyline, by parallel transport."""
    tangents = []
    for i in range(len(points)):
        a = points[max(i - 1, 0)]
        b = points[min(i + 1, len(points) - 1)]
        tangents.append((b - a).normalized())
    t0 = tangents[0]
    ref = Vector((1, 0, 0)) if abs(t0.x) < 0.9 else Vector((0, 1, 0))
    n = t0.cross(ref).normalized()
    out = []
    for t in tangents:
        n = (n - t * n.dot(t)).normalized()
        out.append((t, n, t.cross(n).normalized()))
    return out


def tube(part, points, radii, sides, tint, ao_at):
    """A tapered tube along `points`, uv wrapped twice round and 1.5 m per repeat along it."""
    rings = []
    along = 0.0
    for i, (p, (t, n, b)) in enumerate(zip(points, frames(points))):
        if i:
            along += (points[i] - points[i - 1]).length
        ring = []
        for k in range(sides + 1):
            a = 2 * math.pi * k / sides
            d = n * math.cos(a) + b * math.sin(a)
            co = p + d * radii[i]
            ao = ao_at(co)
            ring.append(part.vert(co, d, (2 * k / sides, along / 1.5), (tint[0] * ao, tint[1] * ao, tint[2] * ao, 1)))
        rings.append(ring)
    for r0, r1 in zip(rings, rings[1:]):
        for k in range(sides):
            a, b, c, d = r0[k], r0[k + 1], r1[k + 1], r1[k]
            part.tris += [(a, b, c), (a, c, d)]


class Crown:
    """The crown's envelope: a lumpy ellipsoid."""

    def __init__(self, s, rng):
        self.c = Vector((0, 0, s["centre"]))
        self.rx, self.rtop, self.rbot = s["rx"], s["rtop"], s["rbot"]
        self.lumpy = s["lumpy"]
        self.waves = [(Vector((rng.gauss(0, 1), rng.gauss(0, 1), rng.gauss(0, 1))).normalized(), rng.uniform(0, 6.3), rng.uniform(1.5, 3.0)) for _ in range(4)]

    def radius(self, d):
        """Distance from the centre to the envelope in direction d (unit)."""
        rz = self.rtop if d.z > 0 else self.rbot
        base = 1 / math.sqrt((d.x * d.x + d.y * d.y) / self.rx ** 2 + d.z * d.z / rz ** 2)
        bump = sum(math.cos(f * d.dot(w) * math.pi + ph) for w, ph, f in self.waves) / len(self.waves)
        return base * (1 + self.lumpy * bump)

    def depth(self, p):
        """0 at the centre, 1 on the envelope."""
        q = p - self.c
        if q.length < 1e-6:
            return 0.0
        return q.length / self.radius(q.normalized())

    def normal(self, p):
        """The envelope's outward normal for a point in the crown (the bent leaf normal)."""
        q = p - self.c
        rz = self.rtop if q.z > 0 else self.rbot
        n = Vector((q.x / self.rx ** 2, q.y / self.rx ** 2, q.z / rz ** 2))
        return n.normalized() if n.length > 1e-6 else Vector((0, 0, 1))

    def leaf_ao(self, p):
        """Ambient occlusion of leaves: dark deep inside and underneath the crown."""
        f = min(self.depth(p), 1.1)
        k = max(0.0, min(1.0, (f - 0.3) / 0.75))
        open_ = 0.5 + 0.5 * k * k * (3 - 2 * k)
        q = p - self.c
        rz = self.rtop if q.z > 0 else self.rbot
        h = max(-1.0, min(1.0, q.z / rz))
        return open_ * (0.84 + 0.16 * (h + 1) / 2)


def random_unit(rng):
    while True:
        v = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1)))
        if 0.01 < v.length <= 1:
            return v.normalized()


def clump_centres(s, crown, rng):
    """Where the leaf clumps hang: spread through the outer part of the crown, a gap between."""
    n = s["clumps"]
    shell = 4 * math.pi * ((crown.rx * 2 + crown.rtop + crown.rbot) / 4) ** 2
    min_d = math.sqrt(shell / n) * 0.78
    pts = []
    tries = 0
    while len(pts) < n and tries < 20000:
        tries += 1
        if tries % 1500 == 0:
            min_d *= 0.9
        d = random_unit(rng)
        f = 0.55 + 0.4 * math.sqrt(rng.random())
        p = crown.c + d * crown.radius(d) * f
        if p.z < s["clear"] + 1.2:
            continue
        if any((p - q).length < min_d for q in pts):
            continue
        pts.append(p)
    return pts


def card(part, centre, normal, up, size, cell, ao, crown, mirror):
    """One leaf card (one face: the game adds the back face), normals bent outward from the crown."""
    side = up.cross(normal).normalized()
    up = normal.cross(side).normalized()
    h = size / 2
    corners = [centre - side * h - up * h, centre + side * h - up * h, centre + side * h + up * h, centre - side * h + up * h]
    cx, cy = cell % 2, cell // 2
    inset = 2 / ATLAS
    u0, u1 = cx * 0.5 + inset, (cx + 1) * 0.5 - inset
    v1, v0 = 1 - cy * 0.5 - inset, 1 - (cy + 1) * 0.5 + inset
    if mirror:
        u0, u1 = u1, u0
    uvs = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
    ids = []
    for co, uv in zip(corners, uvs):
        # Tilted up a little: the underside of a real crown still catches light from the sky.
        bent = crown.normal(co) * 0.85 + normal * 0.15 + Vector((0, 0, 0.3))
        a = crown.leaf_ao(co) * ao
        ids.append(part.vert(co, bent, uv, (a, a, a, 1)))
    a, b, c, d = ids
    part.tris += [(a, b, c), (a, c, d)] if not mirror else [(a, c, b), (a, d, c)]


def build_tree(name, s, rng):
    """(near bark, near leaves, far bark, far leaves) of one species."""
    crown = Crown(s, rng)
    near_bark, near_leaves, far_bark, far_leaves = Part(), Part(), Part(), Part()
    tint = s["bark"]

    def bark_ao(p):
        # Lighter where the trunk is in the open, darker inside the crown and at the very foot.
        inside = max(0.0, 1.0 - crown.depth(p)) if p.z > s["clear"] else 0.0
        foot = 0.8 + 0.2 * min(1.0, p.z / 0.8)
        return (1.0 - 0.45 * inside) * foot

    # Trunk: from just under the ground up into the crown as a leader, leaning a little.
    lean = Vector((rng.gauss(0, 0.05), rng.gauss(0, 0.05), 0))
    top = crown.c.z + (crown.rtop * 0.75 if name == "poplar" else crown.rtop * 0.15)
    trunk_pts, trunk_r = [], []
    steps = 6
    for i in range(steps + 1):
        f = i / steps
        z = -0.2 + (top + 0.2) * f
        wob = Vector((rng.gauss(0, 0.08), rng.gauss(0, 0.08), 0)) * f * (1 + s["crooked"])
        trunk_pts.append(Vector((0, 0, z)) + lean * z + wob)
        flare = 1 + 0.35 * max(0.0, 1 - z / 0.7)
        trunk_r.append(s["trunk"] * flare * (1 - 0.82 * f ** 0.8))
    tube(near_bark, trunk_pts, trunk_r, 7, tint, bark_ao)
    tube(far_bark, [trunk_pts[0], trunk_pts[2], trunk_pts[4]], [trunk_r[0], trunk_r[2], trunk_r[4]], 5, tint, bark_ao)

    def trunk_at(z):
        for i in range(len(trunk_pts) - 1):
            a, b = trunk_pts[i], trunk_pts[i + 1]
            if a.z <= z <= b.z:
                f = (z - a.z) / (b.z - a.z)
                return a.lerp(b, f), trunk_r[i] + (trunk_r[i + 1] - trunk_r[i]) * f
        return trunk_pts[-1], trunk_r[-1]

    # Limbs: from the upper trunk outwards and upwards to about two thirds of the crown.
    nodes = [(p, r) for p, r in zip(trunk_pts, trunk_r) if p.z > s["clear"]]
    k = s["limbs"]
    az0 = rng.uniform(0, 2 * math.pi)
    for i in range(k):
        az = az0 + 2 * math.pi * i / k + rng.uniform(-0.35, 0.35)
        el = math.radians(rng.uniform(*s["elev"]))
        z0 = s["clear"] + (top - s["clear"]) * (0.05 + 0.55 * i / max(k - 1, 1)) * rng.uniform(0.85, 1.1)
        start, r0 = trunk_at(z0)
        d = Vector((math.cos(az) * math.cos(el), math.sin(az) * math.cos(el), math.sin(el)))
        # Reach towards the envelope seen from the crown's centre in about that direction.
        towards = (start + d * 2 - crown.c).normalized()
        end = crown.c + towards * crown.radius(towards) * rng.uniform(0.6, 0.75)
        pts, radii = [], []
        segs = 3
        for j in range(segs + 1):
            f = j / segs
            p = start.lerp(end, f)
            # An arch: limbs rise first, then spread.
            p += Vector((0, 0, 1)) * math.sin(math.pi * f) * 0.6
            if 0 < j < segs:
                p += Vector((rng.gauss(0, 1), rng.gauss(0, 1), rng.gauss(0, 0.5))) * s["crooked"]
            pts.append(p)
            radii.append(max(0.04, r0 * 0.62 * (1 - 0.85 * f)))
        tube(near_bark, pts, radii, 4, tint, bark_ao)
        if i % 2 == 0:
            tube(far_bark, [pts[0], pts[-1]], [radii[0], radii[-1]], 3, tint, bark_ao)
        nodes += list(zip(pts[1:], radii[1:]))

    # Leaf clumps, each on a twig from the nearest limb.
    centres = clump_centres(s, crown, rng)
    lo, hi = s["card"]
    for p in centres:
        node, nr = min(nodes, key=lambda n: (n[0] - p).length)
        stem = p - (p - node) * 0.15
        tube(near_bark, [node, stem], [min(nr, 0.06), 0.02], 3, tint, bark_ao)
        radial = crown.normal(p)
        for _ in range(s["cards"]):
            off = random_unit(rng) * s["clump"] * 0.75 * rng.random() ** 0.5
            off += radial * s["clump"] * 0.1
            c = p + off
            n = (radial * 1.0 + random_unit(rng) * 0.75).normalized()
            ao = rng.uniform(0.84, 1.08)
            card(near_leaves, c, n, random_unit(rng), rng.uniform(lo, hi), s["cell"], ao, crown, rng.random() < 0.5)
        # Far: two bigger cards per clump.
        for _ in range(2):
            c = p + random_unit(rng) * s["clump"] * 0.45
            n = (radial + random_unit(rng) * 0.5).normalized()
            card(far_leaves, c, n, random_unit(rng), s["clump"] * 1.7, s["cell"], rng.uniform(0.88, 1.05), crown, rng.random() < 0.5)
    # Far: a few more cards to fill the crown's inside.
    for _ in range(8):
        d = random_unit(rng)
        c = crown.c + d * crown.radius(d) * rng.uniform(0.25, 0.55)
        card(far_leaves, c, (crown.normal(c) + random_unit(rng)).normalized(), random_unit(rng), s["clump"] * 2.3, s["cell"], 1.0, crown, rng.random() < 0.5)
    return near_bark, near_leaves, far_bark, far_leaves


def make_object(name, part, material):
    me = bpy.data.meshes.new(name)
    me.from_pydata(part.co, [], part.tris)
    me.update()
    uv = me.uv_layers.new(name="UVMap")
    for loop in me.loops:
        uv.data[loop.index].uv = part.uv[loop.vertex_index]
    col = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
    for i, c in enumerate(part.col):
        col.data[i].color = c
    me.color_attributes.active_color = col
    for p in me.polygons:
        p.use_smooth = True
    me.normals_split_custom_set_from_vertices(part.no)
    me.materials.append(material)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    print(f"  {name}: {len(me.polygons)} triangles")
    return ob


def material(name, image, alpha):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    bsdf = nodes["Principled BSDF"]
    tex = nodes.new("ShaderNodeTexImage")
    tex.image = image
    mat.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    if alpha:
        mat.node_tree.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
    bsdf.inputs["Roughness"].default_value = 0.85
    return mat


def main():
    a = args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    tmp = a.textures or tempfile.mkdtemp()
    os.makedirs(tmp, exist_ok=True)
    leaves_img = blender_image("tree_leaves", leaf_atlas(a.seed), os.path.join(tmp, "tree_leaves.png"))
    bark_img = blender_image("tree_bark", bark_texture(a.seed), os.path.join(tmp, "tree_bark.png"))
    leaves_mat = material("tree_leaves", leaves_img, True)
    bark_mat = material("tree_bark", bark_img, False)
    rng = random.Random(a.seed)
    for i, (name, s) in enumerate(SPECIES.items()):
        nb, nl, fb, fl = build_tree(name, s, rng)
        for suffix, part, mat, x in (("bark", nb, bark_mat, 0), ("leaves", nl, leaves_mat, 0), ("far_bark", fb, bark_mat, 14), ("far_leaves", fl, leaves_mat, 14)):
            ob = make_object(f"tree_{name}_{suffix}", part, mat)
            # Side by side for looking at in Blender; the game ignores where they stand.
            ob.location = (i * 16, x, 0)
    for ob in bpy.context.scene.objects:
        ob.select_set(True)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=a.out, export_format="GLB", use_selection=True, export_vertex_color="ACTIVE", export_normals=True,
                              export_image_format="WEBP", export_image_quality=90, export_apply=False, export_yup=True, export_extras=False)
    print(f"wrote {a.out} ({os.path.getsize(a.out) / 1e3:.0f} kB)")


main()
