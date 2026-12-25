"""Build the cars parked and driving round the club: three everyday European shapes, one GLB.

Run headless (Blender 4.5 LTS, nothing else needed; everything is generated here, so CC0):

    blender.exe -b --factory-startup -P tools/blender/make_cars.py -- --out public/models/env/cars.glb [--render x.png]

Shapes: a compact hatchback, an estate, a small SUV and a panel van, each in two versions: `near` (about 1500
to 1900 triangles) and `far` (about 350, for the far bank and the car parks across the water).
Each is lofted from cross-sections along its length: rounded sections whose width, sill, belt
line and roof follow a side profile, with wheel arches cut in the sill, glass in the cabin band
between the pillars, and the windscreen and rear window in the roof band.

One mesh object per part, named car_<shape>_<near|far>_<part>:
  paint   coloured per car in the game (vertex colour: darker low down, as the sky reaches it less)
  glass   windows
  trim    black plastic: underside, grille, B-pillars, cowl, SUV cladding, roof bars
  tyres
  rims
  lights  head lights (white), rear lights (red), number plates
Every part carries a vertex colour (COLOR_0): its own colour, so the game can draw all the
parts but paint and glass with one material. Length along +x, nose at +x, centred on x = 0,
standing on the ground (Blender z = 0, the game's y = 0). The game: src/render/cars.ts.
"""

import argparse
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector


def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--render")
    p.add_argument("--cam", help="preview camera: x,y,z,target x,y,z (Blender axes)")
    return p.parse_args(argv)


def lin(c):
    """sRGB (0..1) to linear."""
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgb(hexv):
    return tuple(lin(((hexv >> s) & 255) / 255) for s in (16, 8, 0))


PARTS = ["paint", "glass", "trim", "tyres", "rims", "lights"]
COLOURS = {
    "glass": rgb(0xffffff),
    "trim": rgb(0x2a2b2e),
    "grille": rgb(0x18191b),
    "tyre": rgb(0x232325),
    "tyre_side": rgb(0x2c2c2f),
    "rim": rgb(0xb9bcc0),
    "rim_dark": rgb(0x1a1b1d),
    "head": rgb(0xd8dde2),
    "tail": rgb(0xa3141a),
    "plate": rgb(0xe4e4e0),
}

# Shapes. Distances along the car (s) are measured from the nose; heights from the ground.
#   top:  the upper surface (bonnet, windscreen, roof, rear window, tailgate or boot)
#   belt: the shoulder line, under the side windows
#   sill: the bottom of the body (bumpers lower), before the wheel arches are cut in
#   plan: half-width as a share of the widest, along the car
#   wind: windscreen base and top; back: roof end and rear window bottom
#   side: stretches of side glass, the gaps between them are pillars (trim ones in `trim_pillars`)
SHAPES = {
    "hatch": {
        "L": 4.25, "W": 1.79, "R": 0.315, "tyre_w": 0.205, "axles": (0.86, 3.50), "tumble": 0.17,
        "top": [(0, 0.70), (0.08, 0.80), (0.32, 0.90), (1.28, 0.99), (2.06, 1.43), (2.75, 1.465),
                (3.64, 1.415), (3.99, 1.06), (4.18, 1.01), (4.25, 0.97)],
        "belt": [(0, 0.84), (1.3, 0.90), (4.25, 0.98)],
        "sill": [(0, 0.34), (0.14, 0.27), (0.5, 0.28), (3.7, 0.31), (4.12, 0.32), (4.25, 0.37)],
        "plan": [(0, 0.80), (0.12, 0.92), (0.35, 0.985), (0.8, 1.0), (3.7, 1.0), (4.02, 0.975), (4.17, 0.93), (4.25, 0.87)],
        "wind": (1.28, 2.06), "back": (3.64, 3.99),
        "side": [(1.62, 2.66), (2.80, 3.42)], "trim_pillars": [(2.66, 2.80)],
        "cladding": False, "bars": False,
    },
    "estate": {
        "L": 4.69, "W": 1.82, "R": 0.32, "tyre_w": 0.215, "axles": (0.92, 3.61), "tumble": 0.17,
        "top": [(0, 0.70), (0.08, 0.80), (0.32, 0.89), (1.42, 0.99), (2.22, 1.43), (3.2, 1.47),
                (4.32, 1.44), (4.56, 1.10), (4.65, 1.04), (4.69, 1.0)],
        "belt": [(0, 0.85), (1.4, 0.91), (4.69, 0.99)],
        "sill": [(0, 0.34), (0.14, 0.27), (0.5, 0.28), (4.1, 0.31), (4.56, 0.32), (4.69, 0.37)],
        "plan": [(0, 0.80), (0.12, 0.92), (0.35, 0.985), (0.8, 1.0), (4.15, 1.0), (4.47, 0.975), (4.61, 0.93), (4.69, 0.87)],
        "wind": (1.42, 2.22), "back": (4.32, 4.56),
        "side": [(1.76, 2.84), (2.98, 3.72), (3.84, 4.30)], "trim_pillars": [(2.84, 2.98), (3.72, 3.84)],
        "cladding": False, "bars": True,
    },
    "suv": {
        "L": 4.45, "W": 1.84, "R": 0.355, "tyre_w": 0.225, "axles": (0.90, 3.58), "tumble": 0.16,
        "top": [(0, 0.82), (0.08, 0.93), (0.32, 1.03), (1.30, 1.11), (2.06, 1.62), (2.9, 1.66),
                (3.96, 1.62), (4.30, 1.23), (4.41, 1.17), (4.45, 1.12)],
        "belt": [(0, 0.98), (1.3, 1.03), (4.45, 1.11)],
        "sill": [(0, 0.40), (0.16, 0.34), (0.52, 0.38), (3.9, 0.40), (4.3, 0.40), (4.45, 0.44)],
        "plan": [(0, 0.80), (0.12, 0.92), (0.35, 0.985), (0.8, 1.0), (3.9, 1.0), (4.22, 0.975), (4.37, 0.93), (4.45, 0.87)],
        "wind": (1.30, 2.06), "back": (3.96, 4.30),
        "side": [(1.62, 2.70), (2.84, 3.52), (3.62, 3.92)], "trim_pillars": [(2.70, 2.84), (3.52, 3.62)],
        "cladding": True, "bars": True,
    },
    # A panel van (Transporter or Trafic size): short bonnet, tall box, glass only round the cab.
    "van": {
        "L": 4.95, "W": 1.90, "R": 0.335, "tyre_w": 0.215, "axles": (0.95, 3.95), "tumble": 0.07,
        "top": [(0, 0.80), (0.08, 0.93), (0.35, 1.02), (0.80, 1.10), (1.45, 1.88), (2.0, 1.97),
                (4.6, 1.97), (4.86, 1.93), (4.95, 1.86)],
        "belt": [(0, 0.97), (1.0, 1.06), (4.95, 1.10)],
        "sill": [(0, 0.38), (0.15, 0.33), (0.5, 0.34), (4.5, 0.37), (4.85, 0.38), (4.95, 0.42)],
        "plan": [(0, 0.82), (0.12, 0.93), (0.35, 0.985), (0.8, 1.0), (4.6, 1.0), (4.82, 0.985), (4.92, 0.96), (4.95, 0.93)],
        "wind": (0.80, 1.45), "back": (4.93, 4.94),
        "side": [(1.12, 1.92)], "trim_pillars": [],
        "cladding": False, "bars": False,
    },
}
LODS = {
    "near": {"tyre_seg": 12, "arch_steps": 6, "fill": 0.3, "ring": "full", "rims": "spokes", "mirrors": True},
    "far": {"tyre_seg": 6, "arch_steps": 0, "fill": 1.2, "ring": "low", "rims": "disc", "mirrors": False},
}


def curve(keys):
    """Smooth curve through (x, y) keys that never overshoots them (monotone cubic)."""
    xs = [k[0] for k in keys]
    ys = [k[1] for k in keys]
    n = len(keys)
    d = [(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(n - 1)]
    m = [d[0]] + [0.0 if d[i - 1] * d[i] <= 0 else (d[i - 1] + d[i]) / 2 for i in range(1, n - 1)] + [d[-1]]
    for i in range(n - 1):
        if d[i] == 0:
            m[i] = m[i + 1] = 0.0
            continue
        a, b = m[i] / d[i], m[i + 1] / d[i]
        s = a * a + b * b
        if s > 9:
            t = 3 / math.sqrt(s)
            m[i], m[i + 1] = t * a * d[i], t * b * d[i]

    def f(x):
        x = min(max(x, xs[0]), xs[-1])
        i = max(0, min(n - 2, next((j for j in range(n - 1) if x <= xs[j + 1]), n - 2)))
        h = xs[i + 1] - xs[i]
        t = (x - xs[i]) / h
        t2, t3 = t * t, t * t * t
        return ((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i]
                + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1])
    return f


def smooth(t):
    t = min(max(t, 0.0), 1.0)
    return t * t * (3 - 2 * t)


class Builder:
    """Faces of one car, each with its part and colour, in one bmesh."""

    def __init__(self):
        self.bm = bmesh.new()
        self.col = self.bm.loops.layers.float_color.new("Col")
        self.faces = []  # (face, part)

    def face(self, pts, part, colour, flat=False):
        verts = [self.bm.verts.new(p) for p in pts]
        f = self.bm.faces.new(verts)
        f.smooth = not flat
        f.material_index = PARTS.index(part)
        cols = colour if isinstance(colour, list) else [colour] * len(pts)
        for loop, c in zip(f.loops, cols):
            loop[self.col] = (*c, 1.0)
        self.faces.append((f, part))
        return f

    def orient(self, f, inside):
        """Turn the face so it looks away from the point `inside`."""
        f.normal_update()
        if f.normal.dot(f.calc_center_median() - Vector(inside)) < 0:
            f.normal_flip()

    def box(self, x0, x1, y0, y1, z0, z1, part, colour, skip_bottom=True):
        c = ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
        v = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
        quads = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (1, 5, 7, 3)]
        if not skip_bottom:
            quads.append((0, 2, 6, 4))
        for q in quads:
            self.orient(self.face([v[i] for i in q], part, colour, flat=True), c)


def body(b, sh, lod):
    """The lofted body: paint, glass, trim and the light clusters on the corners."""
    L, half = sh["L"], sh["W"] / 2
    top, belt, sill, plan = curve(sh["top"]), curve(sh["belt"]), curve(sh["sill"]), curve(sh["plan"])
    roof_z = max(z for _, z in sh["top"])
    R = sh["R"]
    ra = R + (0.07 if sh["cladding"] else 0.06)
    lo = LODS[lod]
    x_of = lambda s: L / 2 - s  # noqa: E731  (nose at +x)

    # Stations along the car: ends, arches, every glass edge, and filling between.
    st = {0.0, L}
    if lod == "near":
        st |= {0.04, 0.12, 0.22, 0.35, L - 0.35, L - 0.22, L - 0.12, L - 0.04}
    else:
        st |= {0.12, 0.4, L - 0.4, L - 0.12}
    # Wheel arches (near only: far away the wheels just show under the sill).
    k = lo["arch_steps"]
    for a in sh["axles"] if k else []:
        st |= {a - ra * math.cos(math.pi * i / k) for i in range(k + 1)}
    edges = [*sh["wind"], *sh["back"]]
    if lod == "near":
        for r in sh["side"] + sh["trim_pillars"]:
            edges += list(r)
        edges += [sh["wind"][0] - 0.08]
    st |= set(edges)
    st = sorted(st)
    filled = []
    for s0, s1 in zip(st, st[1:]):
        n = max(1, math.ceil((s1 - s0) / lo["fill"]))
        filled += [s0 + (s1 - s0) * i / n for i in range(n)]
    filled.append(L)
    stations = []
    for s in filled:
        if not stations or s - stations[-1] > 0.015:
            stations.append(s)

    def zb_at(s):
        z = sill(s)
        for a in sh["axles"] if lo["arch_steps"] else []:
            d = s - a
            if abs(d) < ra:
                z = max(z, R + math.sqrt(ra * ra - d * d))
        return z

    def ring(s):
        """Points of one side (y >= 0), from the bottom centre to the top centre."""
        w = half * plan(s)
        zt = top(s)
        zs = min(belt(s), zt - 0.035)
        zb = min(zb_at(s), zs - 0.06)
        h = zt - zs
        c = smooth((h - 0.06) / (roof_z - belt(s) - 0.12))
        wt = min(0.92 * w * (1 - c) + (half - sh["tumble"]) * c, 0.95 * w)
        crown = 0.03
        a1 = min(0.17 if sh["cladding"] else 0.10, 0.3 * (zs - zb))
        a2 = min(0.14, 0.3 * (zs - zb))
        if lo["ring"] == "full":
            return [
                (0.0, zb), (0.80 * w, zb), (0.985 * w, zb + a1), (w, zs - a2), (0.975 * w, zs),
                (0.95 * w, zs + min(0.02, 0.25 * h)), (wt, zt - min(0.07, 0.35 * h)),
                (0.86 * wt, zt - min(0.012, 0.1 * h)), (0.45 * wt, zt + 0.7 * crown), (0.0, zt + crown),
            ]
        # Far away the underside is never seen: the ring starts at the sill.
        return [
            (0.9 * w, zb), (w, zb + a1), (0.97 * w, zs), (wt, zt - min(0.07, 0.35 * h)),
            (0.55 * wt, zt + 0.6 * crown), (0.0, zt + crown),
        ]

    # What each band between two ring points is, bottom to top.
    if lo["ring"] == "full":
        bands = ["under", "sill", "door", "upper", "shoulder", "window", "rail", "roof", "roof"]
    else:
        bands = ["sill", "door", "window", "roof", "roof"]

    def within(s, ranges):
        return any(r0 < s < r1 for r0, r1 in ranges)

    def part_of(band, s):
        """The part (or the light) of a face in `band`, s along the car."""
        w0, w1 = sh["wind"]
        r1, r0 = sh["back"]
        if band == "under":
            return "trim"
        if band == "sill":
            arch = any(abs(s - a) < ra + 0.05 for a in sh["axles"])
            return "trim" if sh["cladding"] or (arch and lod == "far") else "paint"
        if lod == "near" and band in ("upper", "shoulder"):
            # Light clusters wrapping round the corners.
            if s < 0.3:
                return "head"
            if s > L - 0.3:
                return "tail"
        if band == "window":
            if lod == "far":
                return "glass" if sh["side"][0][0] < s < sh["side"][-1][1] else "paint"
            if within(s, sh["side"]):
                return "glass"
            if within(s, sh["trim_pillars"]):
                return "trim"
            return "paint"
        if band == "roof":
            if w0 + 0.02 < s < w1 - 0.02 or r1 + 0.02 < s < r0 - 0.02:
                return "glass"
            if lod == "near" and w0 - 0.08 < s < w0 + 0.02:
                return "trim"
        return "paint"

    def paint_shade(z):
        # Low down the body sees less sky and more ground: a little darker.
        return 0.72 + 0.28 * smooth((z - 0.25) / 0.75)

    def centre(s):
        """A point inside the body at s: faces are turned to look away from it."""
        sc = min(max(s, 0.5), L - 0.5)
        return (x_of(sc), 0.0, (zb_at(sc) + top(sc)) / 2)

    # The ring goes round: up the +y side, down the -y side. Closed underneath (near) or open (far).
    closed = lo["ring"] == "full"
    rings = []
    for s in stations:
        side = ring(s)
        pts = side + [(-y, z) for y, z in reversed(side[1:-1] if closed else side[:-1])]
        rings.append((s, [(x_of(s), y, z) for y, z in pts]))
    n_side = len(bands) + 1
    n_ring = 2 * n_side - (2 if closed else 1)
    for (s0, ring0), (s1, ring1) in zip(rings, rings[1:]):
        sm = (s0 + s1) / 2
        for j in range(n_ring if closed else n_ring - 1):
            k = (j + 1) % n_ring
            band = bands[j] if j < n_side - 1 else bands[n_ring - j - (1 if closed else 2)]
            quad = [ring0[j], ring0[k], ring1[k], ring1[j]]
            key = part_of(band, sm)
            part = "lights" if key in ("head", "tail") else key
            if part == "paint":
                colour = [(paint_shade(p[2]),) * 3 for p in quad]
            else:
                colour = COLOURS[key]
            b.orient(b.face(quad, part, colour), centre(sm))
    # Caps: the nose and the tail, as fans round their middle.
    for s, r in (rings[0], rings[-1]):
        mid = (x_of(s), 0.0, sum(p[2] for p in r) / len(r))
        for j in range(n_ring):
            tri = [mid, r[j], r[(j + 1) % n_ring]]
            b.orient(b.face(tri, "paint", [(paint_shade(p[2]),) * 3 for p in tri]), centre(s))

    # Details on the nose and tail: lights, grille, number plates (a little in front of the caps).
    for end in ("front", "rear"):
        s = 0.0 if end == "front" else L
        x = x_of(s) + (0.006 if end == "front" else -0.006)
        w = half * plan(s)
        zs = min(belt(s), top(s) - 0.035)
        zb = zb_at(s)
        inner = (x - (1 if end == "front" else -1), 0, (zs + zb) / 2)
        quad = lambda y0, y1, z0, z1: [(x, y0, z0), (x, y1, z0), (x, y1, z1), (x, y0, z1)]  # noqa: E731
        lamp = "head" if end == "front" else "tail"
        if lod == "near":
            for sgn in (1, -1):
                y0, y1 = sgn * 0.40, sgn * (w - 0.015)
                b.orient(b.face(quad(min(y0, y1), max(y0, y1), zs - 0.13, zs - 0.015), "lights", COLOURS[lamp], flat=True), inner)
            if end == "front":
                b.orient(b.face(quad(-0.39, 0.39, zs - 0.16, zs - 0.03), "trim", COLOURS["grille"], flat=True), inner)
                b.orient(b.face(quad(-0.48, 0.48, zb + 0.03, zb + 0.13), "trim", COLOURS["grille"], flat=True), inner)
            pz = zb + 0.15 if end == "front" else zs - 0.32
            b.orient(b.face(quad(-0.26, 0.26, pz, pz + 0.11), "lights", COLOURS["plate"], flat=True), inner)
        else:
            for sgn in (1, -1):
                y0, y1 = sgn * 0.38, sgn * (w - 0.02)
                b.orient(b.face(quad(min(y0, y1), max(y0, y1), zs - 0.13, zs - 0.02), "lights", COLOURS[lamp], flat=True), inner)

    # Under the car at the axles: a dark block that fills the wheel wells (not seen from far).
    for a in sh["axles"] if lod == "near" else []:
        inner = half - 0.03 - sh["tyre_w"]
        x0, x1 = sorted((x_of(a - ra), x_of(a + ra)))
        b.box(x0, x1, -inner, inner, 0.16, R + ra - 0.01, "trim", COLOURS["grille"])

    if lo["mirrors"]:
        s = sh["wind"][0] + 0.16
        x = x_of(s)
        zs = belt(s)
        w = half * plan(s)
        for sgn in (1, -1):
            y0, y1 = sorted((sgn * (w - 0.04), sgn * (w + 0.17)))
            b.box(x - 0.13, x + 0.02, y0, y1, zs + 0.04, zs + 0.15, "paint", (0.95,) * 3, skip_bottom=False)
    if sh["bars"] and lod == "near":
        w1, r1 = sh["wind"][1], sh["back"][0]
        x0, x1 = sorted((x_of(w1 + 0.15), x_of(r1 - 0.05)))
        zr = top((w1 + r1) / 2)
        y = (half - sh["tumble"]) * 0.78
        for sgn in (1, -1):
            y0, y1 = sorted((sgn * (y - 0.02), sgn * (y + 0.02)))
            b.box(x0, x1, y0, y1, zr - 0.01, zr + 0.04, "trim", COLOURS["trim"])


def wheels(b, sh, lod):
    L, half, R, tw = sh["L"], sh["W"] / 2, sh["R"], sh["tyre_w"]
    lo = LODS[lod]
    n = lo["tyre_seg"]
    rim_r = R * 0.66
    for a in sh["axles"]:
        x = L / 2 - a
        for sgn in (1, -1):
            inset = 0.025 if lod == "near" else 0.045
            yo = sgn * (half - inset)  # outer face
            yi = sgn * (half - inset - tw)
            centre = (x, (yo + yi) / 2, R)
            ang = [2 * math.pi * (i + 0.5) / n for i in range(n)]
            pt = lambda r, y, t: (x + r * math.cos(t), y, R + r * math.sin(t))  # noqa: E731
            # Tyre: sidewall from the rim out, the rounded shoulder, the tread.
            if lod == "near":
                prof = [(rim_r, yo - sgn * 0.012), (R - 0.03, yo), (R, yo - sgn * 0.035), (R, yi)]
            else:
                prof = [(rim_r, yo), (R, yo), (R, yi)]
            for p0, p1 in zip(prof, prof[1:]):
                col = COLOURS["tyre"] if min(p0[0], p1[0]) > R - 0.001 else COLOURS["tyre_side"]
                for i in range(n):
                    t0, t1 = ang[i], ang[(i + 1) % n]
                    f = b.face([pt(p0[0], p0[1], t0), pt(p0[0], p0[1], t1), pt(p1[0], p1[1], t1), pt(p1[0], p1[1], t0)], "tyres", col)
                    b.orient(f, (x, (yo + yi) / 2 - sgn * 0.3, R) if p0[1] == yo or p1[1] == yo else centre)
            inner = (x, yo - sgn * 1.0, R)
            if lo["rims"] == "disc":
                yr = yo - sgn * 0.01
                for i in range(n):
                    t0, t1 = ang[i], ang[(i + 1) % n]
                    b.orient(b.face([(x, yr, R), pt(rim_r, yr, t0), pt(rim_r, yr, t1)], "rims", COLOURS["rim"]), inner)
                continue
            # Rim: a dark well, a bright outer band, a hub and five spokes.
            yd = yo - sgn * 0.05
            for i in range(n):
                t0, t1 = ang[i], ang[(i + 1) % n]
                b.orient(b.face([(x, yd, R), pt(rim_r, yd, t0), pt(rim_r, yd, t1)], "rims", COLOURS["rim_dark"], flat=True), inner)
            yb = yo - sgn * 0.014
            for i in range(n):
                t0, t1 = ang[i], ang[(i + 1) % n]
                b.orient(b.face([pt(rim_r - 0.035, yb, t0), pt(rim_r, yb, t0), pt(rim_r, yb, t1), pt(rim_r - 0.035, yb, t1)], "rims", COLOURS["rim"]), inner)
            yh = yo - sgn * 0.02
            hub = [2 * math.pi * i / 6 for i in range(6)]
            for i in range(6):
                b.orient(b.face([(x, yh + sgn * 0.004, R), pt(0.06, yh, hub[i]), pt(0.06, yh, hub[(i + 1) % 6])], "rims", COLOURS["rim"], flat=True), inner)
            for k in range(5):
                t = 2 * math.pi * k / 5 + 0.3
                d = (math.cos(t), math.sin(t))
                p = (-d[1] * 0.024, d[0] * 0.024)
                r0, r1 = 0.05, rim_r - 0.03
                q = [(x + d[0] * r0 + p[0], yh, R + d[1] * r0 + p[1]), (x + d[0] * r1 + p[0] * 1.3, yb, R + d[1] * r1 + p[1] * 1.3),
                     (x + d[0] * r1 - p[0] * 1.3, yb, R + d[1] * r1 - p[1] * 1.3), (x + d[0] * r0 - p[0], yh, R + d[1] * r0 - p[1])]
                b.orient(b.face(q, "rims", COLOURS["rim"], flat=True), inner)


def make(shape, lod):
    sh = SHAPES[shape]
    b = Builder()
    body(b, sh, lod)
    wheels(b, sh, lod)
    objs = []
    for part in PARTS:
        bm = b.bm.copy()
        k = PARTS.index(part)
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index != k], context="FACES")
        for f in bm.faces:
            f.material_index = 0
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0005)
        if not bm.faces:
            bm.free()
            continue
        name = f"car_{shape}_{lod}_{part}"
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        me.set_sharp_from_angle(angle=math.radians(42))
        me.color_attributes.active_color = me.color_attributes["Col"]
        mat = bpy.data.materials.get(part) or bpy.data.materials.new(part)
        me.materials.append(mat)
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        objs.append(ob)
        print(f"  {name}: {sum(len(p.vertices) - 2 for p in me.polygons)} triangles")
    b.bm.free()
    print(f"{shape} {lod}: {sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in objs)} triangles")
    return objs


PREVIEW_PAINT = [0x2c4f86, 0xa8322d, 0xe9e9e6]


def render(path, objs, cam_at=None):
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE_NEXT"
    scene.render.resolution_x, scene.render.resolution_y = 1600, 900
    world = bpy.data.worlds.new("W")
    world.color = (0.55, 0.6, 0.68)
    scene.world = world
    shades = {"paint": None, "glass": (0.02, 0.025, 0.03)}
    for part in PARTS:
        mat = bpy.data.materials.get(part)
        if not mat:
            continue
        mat.use_nodes = True
        nodes = mat.node_tree.nodes
        bsdf = nodes["Principled BSDF"]
        attr = nodes.new("ShaderNodeVertexColor")
        attr.layer_name = "Col"
        if part == "glass":
            bsdf.inputs["Base Color"].default_value = (*shades["glass"], 1)
            bsdf.inputs["Roughness"].default_value = 0.05
        else:
            mat.node_tree.links.new(attr.outputs["Color"], bsdf.inputs["Base Color"])
            bsdf.inputs["Roughness"].default_value = 0.35 if part == "paint" else 0.7
    # Paint per shape, by a copy of the paint material.
    for i, o in enumerate([o for o in objs if o.name.endswith("_paint")]):
        m = o.data.materials[0].copy()
        mix = m.node_tree.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = 1
        c = rgb(PREVIEW_PAINT[(i // 2) % 3])
        mix.inputs[7].default_value = (*c, 1)
        attr = [n for n in m.node_tree.nodes if n.type == "VERTEX_COLOR"][0]
        m.node_tree.links.new(attr.outputs["Color"], mix.inputs[6])
        m.node_tree.links.new(mix.outputs[2], m.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
        o.data.materials[0] = m
    ground = bpy.data.meshes.new("ground")
    ground.from_pydata([(-30, -30, 0), (30, -30, 0), (30, 30, 0), (-30, 30, 0)], [], [(0, 1, 2, 3)])
    scene.collection.objects.link(bpy.data.objects.new("ground", ground))
    sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
    sun.data.energy = 3.5
    sun.rotation_euler = (math.radians(40), 0, math.radians(35))
    scene.collection.objects.link(sun)
    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
    v = [float(c) for c in cam_at.split(",")] if cam_at else [9, -13, 6, 0, 1.5, 0.6]
    cam.location = v[:3]
    cam.rotation_euler = (Vector(v[3:]) - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.lens = 38
    scene.collection.objects.link(cam)
    scene.camera = cam
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def main():
    a = args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    objs = []
    for shape in SHAPES:
        for lod in LODS:
            objs += make(shape, lod)
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=a.out, export_format="GLB", use_selection=True, export_vertex_color="NAME", export_vertex_color_name="Col", export_all_vertex_colors=False,
                              export_normals=True, export_texcoords=False, export_apply=False, export_yup=True, export_extras=False)
    print(f"wrote {a.out} ({os.path.getsize(a.out) / 1e3:.0f} kB)")
    if a.render:
        # Side by side for the preview only (the game ignores where they stand): near in front.
        shapes = list(SHAPES)
        for o in objs:
            _, shape, lod, _ = o.name.split("_")
            o.location = ((shapes.index(shape) - 1) * 5.2 - (0 if lod == "near" else 1.2), 0 if lod == "near" else 5, 0)
            if lod == "near" and shape == "estate":
                o.rotation_euler.z = math.pi
        render(a.render, objs, a.cam)


main()
