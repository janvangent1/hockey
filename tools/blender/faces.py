"""Per-player faces for make_player.py: a handful of face shapes (morph targets) on one model.

Each face axis is a mix of MakeHuman's own face targets (CC0), e.g. "jaw" = wider jaw angles and a
wider chin. For an axis, the targets are applied to the base mesh at +1 (the "incr" targets) and
at -1 (the "decr" ones), the body proxy, eyes, eyebrows, lashes and hair are refitted to it each
time, and half the difference becomes the morph: in the game a weight of +1 is the "incr" face,
-1 the "decr" one, 0 the base face (src/render/realbody.ts sets the weights per player from
src/sim/gantoise.ts).

Meshes made later in make_player.py from the body (hair knots, beards, the collar) get the shape of
the nearest bit of skin, so they stay on the face.

Two steps: `record(basemesh)` while the MakeHuman base mesh still exists (in `build`), and
`apply(rig, shapes)` just before the export.
"""

import bpy
from mathutils import Vector
from mathutils.kdtree import KDTree

import os

from bl_ext.user_default.mpfb.services.clothesservice import ClothesService
from bl_ext.user_default.mpfb.services.locationservice import LocationService
from bl_ext.user_default.mpfb.services.objectservice import ObjectService
from bl_ext.user_default.mpfb.services.targetservice import TargetService

# The axes, in the order the game's `face` numbers use (src/sim/looks.ts FACE_AXES). Each target:
# (the target for +1, the one for -1 (either None: nothing), weight). Strong (most weights 1): the game
# uses mostly a half or less of each axis.
def _lr(plus, minus, w):
    return [(f"{s}-{plus}", f"{s}-{minus}" if minus else None, w) for s in ("l", "r")]


AXES = {
    # Narrow, tapered jaw (-) .. wide, square jaw (+).
    "jaw": [("chin-bones-incr", "chin-bones-decr", 1.0), ("chin-width-incr", "chin-width-decr", 1.0)],
    # Short, soft chin (-) .. long, prominent chin (+).
    "chin": [("chin-height-incr", "chin-height-decr", 1.0), ("chin-prominent-incr", "chin-prominent-decr", 0.6)],
    # Flat cheeks (-) .. high, full cheekbones (+).
    "cheeks": _lr("cheek-bones-incr", "cheek-bones-decr", 1.0) + _lr("cheek-volume-incr", "cheek-volume-decr", 0.8),
    # Lean, oval face (-) .. full, round face (+).
    "full": [("head-fat-incr", "head-fat-decr", 1.0), ("head-round", "head-oval", 0.6)],
    # Small nose (-) .. big nose (+).
    "nose": [("nose-scale-horiz-incr", "nose-scale-horiz-decr", 0.8), ("nose-scale-vert-incr", "nose-scale-vert-decr", 1.0), ("nose-scale-depth-incr", "nose-scale-depth-decr", 0.8)],
    # Snub, upturned nose (-) .. hooked, high-bridged nose (+).
    "bridge": [("nose-hump-incr", "nose-hump-decr", 1.0), ("nose-point-down", "nose-point-up", 1.0)],
    # Narrow nostrils (-) .. wide nostrils and tip (+).
    "nostrils": [("nose-nostrils-width-incr", "nose-nostrils-width-decr", 1.0), ("nose-flaring-incr", "nose-flaring-decr", 1.0), ("nose-point-width-incr", "nose-point-width-decr", 0.8)],
    # Thin lips (-) .. full lips (+).
    "lips": [("mouth-upperlip-volume-incr", "mouth-upperlip-volume-decr", 1.0), ("mouth-lowerlip-volume-incr", "mouth-lowerlip-volume-decr", 1.0), ("mouth-scale-vert-incr", "mouth-scale-vert-decr", 0.5)],
    # Narrow mouth (-) .. wide mouth (+).
    "mouth": [("mouth-scale-horiz-incr", "mouth-scale-horiz-decr", 1.0)],
    # Small, narrow eyes (-) .. big, open eyes (+).
    "eyes": _lr("eye-scale-incr", "eye-scale-decr", 0.8) + _lr("eye-height2-incr", "eye-height2-decr", 1.0),
    # Low, straight brows (-) .. high, arched brows (+).
    "brows": [("eyebrows-trans-up", "eyebrows-trans-down", 1.0), ("eyebrows-angle-up", "eyebrows-angle-down", 1.0)],
    # Corners of the mouth down (-) .. a broad closed-lipped smile (+): MakeHuman's expression
    # units. The corner puller (the smiling muscle) alone at 0.7 hardly showed even at 1 (17 Murray
    # grins in his portrait); now twice as strong, with the lips drawn a little wider (retraction):
    # 1 is a broad smile, 0.3 to 0.5 a friendly face.
    "smile": [("expression/units/caucasian/mouth-corner-puller", None, 2.0), ("expression/units/caucasian/mouth-retraction", None, 0.8), (None, "expression/units/caucasian/mouth-depression", 1.0)],
}
# Axes of their own per body (make_player.py's kind), in place of those above. The women's "full":
# MakeHuman's fat head (head-fat) put the fullness in the jowls and under the chin, so the round
# faces of Dames 1 came out heavy and jowly. Here a rounder and a little wider head with fuller
# cheeks, as a round young face; at -1 an oval, narrower one with flatter cheeks.
KIND_AXES = {
    "female": {
        "full": [("head-round", "head-oval", 1.0), ("head-scale-horiz-incr", "head-scale-horiz-decr", 0.25), ("head-fat-incr", "head-fat-decr", 0.3)] + _lr("cheek-volume-incr", "cheek-volume-decr", 0.5),
    },
}

# Men only (make_player.py adds them for --kind male): the face's length and width. With the female
# base face the axes above were enough; the men's faces differ most in their proportions (16
# Hendrickx's long, narrow face next to 11 Deplus's broad one), which no axis above changed. Whole
# head scales: the skull and the hair go along, so the hair still fits.
MALE_AXES = {
    # Short face (-) .. long face (+).
    "long": [("head-scale-vert-incr", "head-scale-vert-decr", 1.0)],
    # Narrow face (-) .. broad face (+).
    "wide": [("head-scale-horiz-incr", "head-scale-horiz-decr", 1.0)],
}
# The men's base face: MakeHuman's average young man has a soft, round, boyish face next to the
# club's portraits (a small nose, a round jaw, no brow ridge, full lips). Applied for good to the
# male base mesh before anything is fitted or recorded (`base_face`), so the axes start from it.
# (target, weight); for children a fraction (make_player.py AGES "base_face").
MALE_BASE = [
    ("head-scale-horiz-decr", 0.15),  # a little narrower
    ("head-scale-vert-incr", 0.1),  # and longer
    ("head-rectangular", 0.25),  # straighter sides to the jaw
    ("head-age-incr", 0.4),  # a grown man's face, not a boy's
    ("eyebrows-trans-forward", 0.6),  # a brow ridge: the eyes a little deeper set
    ("l-cheek-inner-decr", 0.3),  # leaner below the cheekbones
    ("r-cheek-inner-decr", 0.3),
    ("nose-scale-vert-incr", 0.2),  # a bigger nose, broader at the tip
    ("nose-scale-horiz-incr", 0.15),
    ("nose-volume-incr", 0.3),
    ("nose-point-width-incr", 0.3),
    ("nose-nostrils-width-incr", 0.3),
    ("chin-height-incr", 0.2),  # a longer, firmer chin
    ("chin-prominent-incr", 0.15),
    ("chin-prognathism-incr", 0.2),
    ("chin-bones-incr", 0.2),  # the jaw's angles a little wider
    ("mouth-upperlip-volume-decr", 0.3),  # thinner lips, a wider mouth
    ("mouth-lowerlip-volume-decr", 0.2),
    ("mouth-scale-horiz-incr", 0.2),
]
PREFIX = "face_"


def axes_of(kind):
    """The face axes of this body: AXES with its own (KIND_AXES) in their place."""
    return {a: KIND_AXES.get(kind, {}).get(a, t) for a, t in AXES.items()}


def _target_path(name):
    path = LocationService.get_mpfb_data(f"targets/{name}.target.gz") if "/" in name else TargetService.target_full_path(name)
    if not path or not os.path.isfile(path):
        raise SystemExit(f"missing MakeHuman target {name}")
    return path


def load_axis(basemesh, kind, axis, value, prefix):
    """Put one axis at this value on the base mesh for good (shape keys named `prefix`...): part of
    the base face, as make_player.py's BASE_FACE."""
    for plus, minus, weight in axes_of(kind)[axis]:
        name = plus if value > 0 else minus
        if name:
            TargetService.load_target(basemesh, _target_path(name), weight=weight * abs(value), name=f"{prefix}{axis}_{name.replace('/', '_')}")


def _world(o):
    mw = o.matrix_world
    return [mw @ v.co for v in o.data.vertices]


def _target(basemesh, name, weight, key):
    """Load a MakeHuman target (a name of targets/, or a path under it) as a shape key."""
    return TargetService.load_target(basemesh, _target_path(name), weight=weight, name=key)


def _fitted_meshes(basemesh):
    rig = basemesh.parent
    return [o for o in ObjectService.find_related_mesh_assets(rig or basemesh, only_children=True) if o.type == "MESH"]


def base_face(basemesh, targets, k=1.0):
    """Shape the base face for good: these (target, weight) at k times their weight, and every
    fitted mesh (body, eyes, brows, lashes, hair) fitted to it again. Before `face_marks` and
    `record`, so everything after starts from this face."""
    if k <= 0:
        return
    for i, (name, weight) in enumerate(targets):
        _target(basemesh, name, weight * k, f"base_face_{i}")
    for o in _fitted_meshes(basemesh):
        ClothesService.fit_clothes_to_human(o, basemesh, set_parent=False)
    bpy.context.view_layer.update()
    print(f"  base face: {len(targets)} targets at {k:g}")


def record(basemesh, axes):
    """For every axis, how each fitted mesh (by name) moves: {axis: {mesh: [world deltas]}}, with
    the rest positions under the key None."""
    meshes = _fitted_meshes(basemesh)
    bpy.context.view_layer.update()
    rest = {o.name: _world(o) for o in meshes}

    def fitted(targets, side):
        keys = []
        for t in targets:
            name, weight = t[side], t[2]
            if not name:
                continue
            keys.append(_target(basemesh, name, weight, f"tmp_face_{len(keys)}"))
        for o in meshes:
            ClothesService.fit_clothes_to_human(o, basemesh, set_parent=False)
        bpy.context.view_layer.update()
        out = {o.name: _world(o) for o in meshes}
        for k in keys:
            basemesh.shape_key_remove(k)
        return out

    shapes = {None: rest}
    for axis, targets in axes.items():
        plus = fitted(targets, 0)
        minus = fitted(targets, 1)
        # Less than 0.1 mm is fitting noise: zero, so the export stores only what really moves.
        shapes[axis] = {n: [d if d.length > 1e-4 else Vector() for d in ((p - m) * 0.5 for p, m in zip(plus[n], minus[n]))] for n in rest}
        top = max((d.length for ds in shapes[axis].values() for d in ds), default=0)
        print(f"  face {axis}: moves up to {top * 1000:.1f} mm")
    # Back to the base face.
    for o in meshes:
        ClothesService.fit_clothes_to_human(o, basemesh, set_parent=False)
    return shapes


def apply(rig, shapes, transfer=("hair_", "beard_")):
    """Add the recorded face shapes as shape keys (glTF morph targets) to the meshes of the rig.
    Meshes that were not fitted by MakeHuman but whose name starts with one of `transfer` take the
    shape of the nearest skin vertex within 2 cm.
    (Not the shirt: the men's face length (MALE_AXES "long") moves the neck enough to give its
    collar a morph target, and a shirt with one made the game's WebGPU renderer report "destroyed
    texture used in a submit" by the hundred in the line-up. The collar stands off the neck by
    more than the few millimetres the face shapes move it.)"""
    rest = shapes[None]
    body = next((n for n in rest if "muscle" in n), None)
    body_tree = None
    if body:
        body_tree = KDTree(len(rest[body]))
        for i, co in enumerate(rest[body]):
            body_tree.insert(co, i)
        body_tree.balance()
    axes = [a for a in shapes if a is not None]
    for o in rig.children:
        if o.type != "MESH":
            continue
        co = _world(o)
        if o.name in rest:
            src = rest[o.name]
            tree = KDTree(len(src))
            for i, c in enumerate(src):
                tree.insert(c, i)
            tree.balance()
            index = []
            for c in co:
                _, i, d = tree.find(c)
                index.append(i if d is not None and d < 2e-4 else None)
            deltas = {a: [shapes[a][o.name][i] if i is not None else Vector() for i in index] for a in axes}
        elif body_tree and o.name.startswith(transfer):
            index = []
            for c in co:
                _, i, d = body_tree.find(c)
                # Full weight on the skin, none from 2 cm away.
                index.append((i, max(0.0, 1.0 - d / 0.02)) if d is not None else (None, 0))
            deltas = {a: [shapes[a][body][i] * w if i is not None and w > 0 else Vector() for i, w in index] for a in axes}
        else:
            continue
        # Only the shapes that move this mesh noticeably: the game's cost per vertex grows with
        # every face shape in use (the skin takes all of them; hair, brows and lashes a few).
        least = 0 if "muscle" in o.name else 1.5e-3
        used = [a for a in axes if max((d.length for d in deltas[a]), default=0) > least]
        if not used or not any(d.length > 1e-5 for a in used for d in deltas[a]):
            continue
        inv = o.matrix_world.inverted().to_3x3()
        if not o.data.shape_keys:
            o.shape_key_add(name="Basis", from_mix=False)
        for a in used:
            sk = o.shape_key_add(name=PREFIX + a, from_mix=False)
            for v, d in zip(sk.data, deltas[a]):
                v.co = v.co + inv @ d
        print(f"  face shapes on {o.name}: {', '.join(used)}")


def _texels(me, co, w, h, polys):
    """Every texel of the skin map under these polygons: (rows, columns, world points), per
    triangle. `co`: the vertices in world space (numpy)."""
    import numpy as np

    uv = me.uv_layers.active.data
    for poly in polys:
        vids = list(poly.vertices)
        pts = co[vids]
        uvs = np.array([tuple(uv[li].uv) for li in poly.loop_indices])
        for a, b, c in [(0, i, i + 1) for i in range(1, len(vids) - 1)]:
            t = uvs[[a, b, c]] * [w, h]
            x0, y0 = np.floor(t.min(axis=0)).astype(int)
            x1, y1 = np.ceil(t.max(axis=0)).astype(int)
            xs, ys = np.meshgrid(np.arange(max(x0, 0), min(x1 + 1, w)), np.arange(max(y0, 0), min(y1 + 1, h)))
            q = np.stack([xs.ravel() + 0.5, ys.ravel() + 0.5], axis=1)
            m = np.array([t[1] - t[0], t[2] - t[0]]).T
            if abs(np.linalg.det(m)) < 1e-9:
                continue
            l12 = np.linalg.solve(m, (q - t[0]).T).T
            bary = np.column_stack([1 - l12.sum(axis=1), l12])
            inside = (bary >= -1e-3).all(axis=1)
            if not inside.any():
                continue
            yield ys.ravel()[inside], xs.ravel()[inside], bary[inside] @ pts[[a, b, c]]


# The eye sockets: the skin round the eyeball, inside the lids. MakeHuman paints it a bright red
# (as the inside of the mouth), and with the lids' rims it showed between the eyeball and the lids
# as a red-orange ring round every eye, like eye shadow. Within SOCKET_R of an eye's centre (m) the
# red texels (SOCKET_RED: their share of red, the plain skin has about 0.41) take the cheeks' colour
# at their own brightness, a little darker (SOCKET_DARK), as the lid's rim in its own shade. The
# lids' outer skin (from about 1.7 cm) is left as it is.
SOCKET_R = (0.016, 0.026)  # fully .. not at all
SOCKET_RED = (0.43, 0.47)  # not at all .. fully
SOCKET_DARK = 0.85
SOCKET_PAD = 6  # texels


def warm_skin(rig, body, colour_images, pixels, replace_image):
    """The skin map's face is pale and grey next to the club's portraits, and the game tints the
    skin relative to the whole map's average (scalp stubble and the padding round the islands
    included, and the creases and shadows painted into the map), so the cheeks, where the photos
    were measured, came out much paler and greyer than measured. Here, once: a little colour in the
    cheeks and on the nose (as in the photos), and the skin base becomes the colour of the cheeks
    themselves (before that colour), so the cheeks take the photo's colour. And the red taken out of
    the eye sockets (SOCKET_R)."""
    import numpy as np

    img = next(colour_images(body))
    w, h = img.size
    px = pixels(img).reshape(h, w, 4).copy()
    me = body.data
    mw = body.matrix_world
    marks = rig["face"]
    eyes = [Vector(marks["eye_l"]), Vector(marks["eye_r"])]
    eye_z = eyes[0].z
    co = np.array([tuple(mw @ v.co) for v in me.vertices])
    # The face: in front of the eyes' centres less 1 cm, between the outer eye corners, from 3 cm
    # above the eyes to 11 cm below (no ears, temples or scalp).
    front_y = eyes[0].y + 0.01  # Blender: the model looks along -Y
    spots = []
    for e in eyes:
        side = 1 if e.x > 0 else -1
        spots.append((Vector((e.x + side * 0.012, 0, e.z - 0.03)), 0.024, 0.32))  # cheeks
    spots.append((Vector((0, 0, eye_z - 0.035)), 0.014, 0.22))  # nose tip and wings

    def blush(p):
        """How much warmer this point of the face (0..1)."""
        out = np.zeros(len(p))
        for c, r, k in spots:
            d = np.sqrt((p[:, 0] - c.x) ** 2 + (p[:, 2] - c.z) ** 2)
            out = np.maximum(out, k * np.clip(1 - d / r, 0, 1) ** 1.5)
        return out

    def in_face(poly):
        pts = co[list(poly.vertices)]
        return not (pts[:, 1].max() > front_y or np.abs(pts[:, 0]).max() > 0.06 or pts[:, 2].max() < eye_z - 0.11 or pts[:, 2].min() > eye_z + 0.03)

    face_sum = np.zeros(3)
    face_n = 0
    cheeks = spots[:2]
    warm = np.array([0.86, 0.42, 0.38])
    done = np.zeros((h, w), bool)
    for iy, ix, p in _texels(me, co, w, h, [poly for poly in me.polygons if in_face(poly)]):
        texel = px[iy, ix, :3]
        new = ~done[iy, ix]
        # The skin base: the middle of the cheeks (plain skin, where the photos were measured).
        on_cheek = new & np.any([np.hypot(p[:, 0] - c.x, p[:, 2] - c.z) < r * 0.6 for c, r, _ in cheeks], axis=0)
        face_sum += texel[on_cheek].sum(axis=0)
        face_n += int(on_cheek.sum())
        k = blush(p)[:, None] * new[:, None]
        lum = texel @ [0.3, 0.59, 0.11]
        px[iy, ix, :3] = texel * (1 - k) + (warm * lum[:, None] / 0.55).clip(0, 1) * k
        done[iy, ix] = True
    mean = face_sum / max(face_n, 1)
    # The eye sockets (SOCKET_R): the cheeks' colour at each texel's own brightness.
    ec = np.array([tuple(e) for e in eyes])
    lo, hi = SOCKET_R

    def near_eye(poly):
        pts = co[list(poly.vertices)]
        return np.linalg.norm(pts[:, None, :] - ec[None], axis=2).min() < hi

    base_lum = float(mean @ [0.3, 0.59, 0.11])
    sockets = 0
    done[:] = False
    changed = np.zeros((h, w), bool)
    for iy, ix, p in _texels(me, co, w, h, [poly for poly in me.polygons if near_eye(poly)]):
        new = ~done[iy, ix]
        d = np.linalg.norm(p[:, None, :] - ec[None], axis=2).min(axis=1)
        texel = px[iy, ix, :3]
        red = texel[:, 0] / np.maximum(texel.sum(axis=1), 1e-3)
        k = (np.clip((hi - d) / (hi - lo), 0, 1) * np.clip((red - SOCKET_RED[0]) / (SOCKET_RED[1] - SOCKET_RED[0]), 0, 1) * new)[:, None]
        lum = texel @ [0.3, 0.59, 0.11]
        plain = (mean[None] * (lum / max(base_lum, 1e-3))[:, None] * SOCKET_DARK).clip(0, 1)
        px[iy, ix, :3] = texel * (1 - k) + plain * k
        done[iy, ix] = True
        sockets += int((k[:, 0] > 0.5).sum())
        changed[iy, ix] |= k[:, 0] > 0.5
    # The padding round the sockets' islands in the map (read where the picture blends texels, far
    # off): its red the same way, a few texels out from what changed.
    near = changed.copy()
    for _ in range(SOCKET_PAD):
        near[1:] |= near[:-1]
        near[:-1] |= near[1:]
        near[:, 1:] |= near[:, :-1]
        near[:, :-1] |= near[:, 1:]
    texel = px[:, :, :3]
    red = texel[:, :, 0] / np.maximum(texel.sum(axis=2), 1e-3)
    pad = near & ~changed & (red > SOCKET_RED[0])
    k = np.clip((red[pad] - SOCKET_RED[0]) / (SOCKET_RED[1] - SOCKET_RED[0]), 0, 1)[:, None]
    lum = texel[pad] @ [0.3, 0.59, 0.11]
    px[pad, :3] = texel[pad] * (1 - k) + (mean[None] * (lum / max(base_lum, 1e-3))[:, None] * SOCKET_DARK).clip(0, 1) * k
    replace_image(img, px, img.name + "_warm")
    rig["skin_base"] = "#" + "".join(f"{round(float(c) * 255):02x}" for c in mean)
    print(f"  warm skin: {face_n} cheek texels, skin base (cheeks) {rig['skin_base']}, {sockets} eye socket texels")


def mouth_line(rig, body):
    """Where the lips meet, found on the skin itself: the underside of the upper lip faces down,
    the top of the lower lip up, and where they touch (the mouth is closed) the skin's normals turn
    over from one to the other. In thin upright slices of the face, every millimetre out from the
    middle, that turn gives the line's height; the corners are where it stops. Stored on the rig as
    rig["mouth"] = {"line": [(|x|, z), ...] out to the corners, "corner": |x| of the corners}
    (world, metres), for the lips' paint (`paint_lips`) and the moustache (`hair_masks`)."""
    import numpy as np

    marks = rig["face"]
    eye_z = marks["eye_l"][2]
    eye_y = marks["eye_l"][1]
    mw = body.matrix_world
    nm = mw.inverted().transposed().to_3x3()
    co = np.array([tuple(mw @ v.co) for v in body.data.vertices])
    no = np.array([tuple((nm @ v.normal).normalized()) for v in body.data.vertices])
    # The front of the lower face (the model looks along -Y), 3 to 14 cm below the eyes.
    keep = (co[:, 1] < eye_y - 0.005) & (co[:, 2] > eye_z - 0.14) & (co[:, 2] < eye_z - 0.03) & (np.abs(co[:, 0]) < 0.045)
    co, no = co[keep], no[keep]
    chin_z = co[np.abs(co[:, 0]) < 0.012, 2].min()
    # A first guess (as hair_masks had it): a little over half way from the eyes to the chin.
    guess = eye_z - (eye_z - chin_z) * 0.58
    line = []
    misses = 0
    for i in range(45):
        xs = i * 0.001
        s = (np.abs(np.abs(co[:, 0]) - xs) < 0.0015) & (np.abs(co[:, 2] - guess + 0.004) < 0.012)
        up = co[s & (no[:, 2] < -0.6), 2]  # facing down: the upper lip's underside (and lower, the lower lip's)
        dn = np.sort(co[s & (no[:, 2] > 0.6), 2])[::-1]  # facing up: the lower lip's top
        # The highest skin facing up with skin facing down just above it.
        z = next((d for d in dn if np.any((up > d - 0.002) & (up < d + 0.004))), None)
        if z is not None:
            u0 = up[(up > z - 0.002) & (up < z + 0.004)].min()
            line.append((xs, (u0 + z) / 2))
            misses = 0
        elif line:
            # (A slice can miss: the skin's vertices are 2 to 3 mm apart. 5 mm without: the corner.)
            misses += 1
            if misses > 5:
                break
    if len(line) < 10:
        print(f"  mouth line: not found ({len(line)} slices), guessed at {guess:.4f}")
        line = [(i * 0.001, guess - 0.005) for i in range(24)]
    # Smooth the line (the slices see the skin's vertices, 2 to 3 mm apart).
    zs = np.array([z for _, z in line])
    zs = np.convolve(np.pad(zs, 2, mode="edge"), np.ones(5) / 5, "valid")
    line = [(x, float(z)) for (x, _), z in zip(line, zs)]
    rig["mouth"] = {"line": [list(p) for p in line], "corner": line[-1][0]}
    print(f"  mouth line: {line[0][1]:.4f} m in the middle, corners at {line[-1][0] * 1000:.0f} mm, {line[-1][1]:.4f} m (guess {guess:.4f})")


def _mouth_z(rig, ax):
    """The height of the lips' line at |x| = ax (beyond the corners: the corner's)."""
    line = rig["mouth"]["line"]
    for (x0, z0), (x1, z1) in zip(line, line[1:]):
        if ax <= x1:
            return z0 + (z1 - z0) * (ax - x0) / (x1 - x0)
    return line[-1][1]


def paint_lips(rig, body, colour_images, pixels, replace_image, male):
    """The skin map's lips are one smooth pink patch with a light streak where they meet: in the
    game the mouth read as a flat pink bar. Painted here, once (the face shapes then carry the
    paint along): a thin dark line where the lips meet, deepest at the corners and running a few
    millimetres past them into the cheek (the commissures), a little shade under the lower lip, and
    for men the lips' pink toned down towards the skin's own colour (men's lips are browner)."""
    import numpy as np

    mouth_line(rig, body)
    corner = rig["mouth"]["corner"]
    mid = rig["mouth"]["line"][0][1]
    img = next(colour_images(body))
    w, h = img.size
    px = pixels(img).reshape(h, w, 4).copy()
    me = body.data
    uv = me.uv_layers.active.data
    mw = body.matrix_world
    eye_y = rig["face"]["eye_l"][1]
    co = np.array([tuple(mw @ v.co) for v in me.vertices])
    done = np.zeros((h, w), bool)
    zfun = np.vectorize(lambda ax: _mouth_z(rig, ax))
    n = 0
    for poly in me.polygons:
        vids = list(poly.vertices)
        pts = co[vids]
        # Only the front of the mouth and a little round it.
        if pts[:, 1].max() > eye_y or np.abs(pts[:, 0]).min() > corner + 0.012 or pts[:, 2].max() < mid - 0.022 or pts[:, 2].min() > mid + 0.016:
            continue
        uvs = np.array([tuple(uv[li].uv) for li in poly.loop_indices])
        for a, b, c in [(0, i, i + 1) for i in range(1, len(vids) - 1)]:
            t = uvs[[a, b, c]] * [w, h]
            x0, y0 = np.floor(t.min(axis=0)).astype(int)
            x1, y1 = np.ceil(t.max(axis=0)).astype(int)
            xs, ys = np.meshgrid(np.arange(max(x0, 0), min(x1 + 1, w)), np.arange(max(y0, 0), min(y1 + 1, h)))
            q = np.stack([xs.ravel() + 0.5, ys.ravel() + 0.5], axis=1)
            m = np.array([t[1] - t[0], t[2] - t[0]]).T
            if abs(np.linalg.det(m)) < 1e-9:
                continue
            l12 = np.linalg.solve(m, (q - t[0]).T).T
            bary = np.column_stack([1 - l12.sum(axis=1), l12])
            inside = (bary >= -1e-3).all(axis=1)
            ix = xs.ravel()[inside]
            iy = ys.ravel()[inside]
            new = ~done[iy, ix]
            if not new.any():
                continue
            ix, iy = ix[new], iy[new]
            p = bary[inside][new] @ pts[[a, b, c]]
            done[iy, ix] = True
            n += len(ix)
            ax = np.abs(p[:, 0])
            dz = p[:, 2] - zfun(ax)
            u = ax / corner  # 0 in the middle, 1 at the corners
            texel = px[iy, ix, :3]
            # Men: the lips' pink (redder than the skin round them) halfway back to the skin's hue.
            if male:
                lips = np.exp(-((dz + 0.0005) / 0.0085) ** 4) * np.clip(1.15 - u, 0, 1) ** 0.5
                lum = texel @ [0.3, 0.59, 0.11]
                skinlike = lum[:, None] * np.array([1.22, 0.93, 0.80])
                texel = texel + (skinlike - texel) * (0.35 * lips)[:, None]
            # The line where the lips meet: thin in the middle, wider and darker to the corners,
            # fading out 5 mm past them.
            width = 0.0006 + 0.0006 * np.clip(u, 0, 1)
            fade = np.clip((corner + 0.005 - ax) / 0.005, 0, 1) ** 1.5
            dark = (0.5 + 0.25 * np.clip(u, 0, 1) ** 2) * np.exp(-(dz / width) ** 2) * fade
            # The shade under the lower lip (it bulges out over the chin), soft.
            under = 0.12 * np.exp(-((dz + 0.012) / 0.003) ** 2) * np.clip(1.2 - u, 0, 1)
            texel = texel * (1 - dark[:, None] * np.array([0.62, 0.78, 0.76])) * (1 - under[:, None])
            px[iy, ix, :3] = texel.clip(0, 1)
    replace_image(img, px, img.name + "_lips")
    print(f"  lips painted: {n} texels")


# Where the hair grows on the scalp: the hairline's height above the eyes (m) at angles round the
# head from the front (degrees): high on the forehead, down at the temples, over the ears, low at
# the nape.
HAIRLINE = [(0, 0.056), (30, 0.052), (55, 0.034), (75, 0.022), (88, 0.013), (102, 0.013), (118, -0.02), (140, -0.058), (180, -0.075)]


def _interp(table, x):
    for (x0, y0), (x1, y1) in zip(table, table[1:]):
        if x <= x1:
            t = (x - x0) / (x1 - x0)
            return y0 + (y1 - y0) * t
    return table[-1][1]


def _smooth(e0, e1, x):
    t = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


def hair_masks(rig, body):
    """Per skin vertex, where hair grows: (scalp, beard, moustache), each 0..1 with soft edges,
    stored as the attribute `_hair` (exported to glTF as `_HAIR`). The game colours the skin there
    in the player's hair colour: the scalp under the hair's edge gives a soft hairline instead of
    the hair cap's hard rim, and stubble, beards and moustaches are drawn on the skin itself.
    The beard and the moustache follow the lips (`mouth_line`): the moustache lies over the upper
    lip from under the nose, thickest in the middle, and runs down past the corners of the mouth;
    the beard leaves the lips and the underside of the nose free."""
    import math

    marks = rig["face"]
    eyes = [Vector(marks["eye_l"]), Vector(marks["eye_r"])]
    eye_z = eyes[0].z
    eye_y = eyes[0].y
    yc = marks["head"][1]
    mw = body.matrix_world
    co = [mw @ v.co for v in body.data.vertices]
    chin_z = min((p.z for p in co if abs(p.x) < 0.012 and p.y < eye_y - 0.005 and eye_z - 0.17 < p.z < eye_z - 0.06), default=eye_z - 0.115)
    if "mouth" not in rig:
        mouth_line(rig, body)
    corner = rig["mouth"]["corner"]
    mid = rig["mouth"]["line"][0][1]
    # Under the nose (where the moustache starts): about 16 mm over the lips' line for a man.
    nose_z = mid + (eye_z - mid) * 0.21
    print(f"  hair masks: eyes {eye_z:.3f}, lips {mid:.3f} (corners {corner * 1000:.0f} mm), under the nose {nose_z:.3f}, chin {chin_z:.3f} m")
    out = []
    for p in co:
        phi = abs(math.degrees(math.atan2(p.x, -(p.y - yc))))
        front = 1.0 if p.y < eye_y else 0.0
        ax = abs(p.x)
        u = ax / corner
        h = eye_z + _interp(HAIRLINE, phi)
        scalp = _smooth(h - 0.004, h + 0.008, p.z) if p.z > eye_z - 0.1 else 0.0
        seam = _mouth_z(rig, ax)
        # The lips, free of hair: up to the upper lip's edge (9 mm over the line in the middle, 4 at
        # the corners), down to the lower lip's (8 and 4 mm).
        ul = 0.004 + 0.005 * math.sqrt(max(0.0, 1 - min(u, 1.0) ** 2))
        ll = 0.004 + 0.004 * math.sqrt(max(0.0, 1 - min(u, 1.0) ** 2))
        lips = _smooth(1.15, 0.95, u) * _smooth(seam + ul + 0.0015, seam + ul - 0.0005, p.z) * _smooth(seam - ll - 0.0015, seam - ll + 0.0005, p.z) * front
        # Beard: from under the nose and below the cheek line (rising into the sideburns), down
        # under the chin.
        top = eye_z + _interp([(0, nose_z - eye_z), (14, nose_z - eye_z + 0.002), (40, -0.052), (66, -0.04), (80, -0.008), (88, 0.012)], phi)
        beard = _smooth(top + 0.004, top - 0.004, p.z) * _smooth(chin_z - 0.035, chin_z - 0.015, p.z) * _smooth(94, 86, phi)
        beard *= 1 - lips
        # Moustache: between the upper lip's edge (its hair hangs a few millimetres over it) and
        # the nose, out past the corners, where it thins and runs 6 mm down beside the mouth.
        if u <= 1:
            lo = seam + ul - 0.003
            hi = nose_z + 0.001 - 0.004 * u * u
        else:
            t = min(1.0, (u - 1) / 0.3)
            lo = seam + 0.003 - 0.009 * t
            hi = nose_z - 0.004 - 0.008 * t
        must = _smooth(lo - 0.0008, lo + 0.0008, p.z) * _smooth(hi + 0.0015, hi - 0.0015, p.z) * _smooth(1.32, 1.18, u) * front
        out.append((scalp, beard, must))
    attr = body.data.attributes.new("_hair", "FLOAT_VECTOR", "POINT")
    attr.data.foreach_set("vector", [c for t in out for c in t])


def hair_grain(rig, body, colour_images, pixels, replace_image):
    """Hairs in the skin map's alpha (unused by the skin otherwise: it is drawn opaque): where the
    hair masks (`hair_masks`) are on, each texel a random fraction of hair, so stubble shows as
    stubble (fine dark dots) instead of an even brown smudge, and the hairline as single hairs
    thinning out. The game multiplies the hair's cover by (alpha - 0.55) / 0.45: 1 where alpha is
    1 (everywhere else, and in maps without grain), 0.55 is no hair at all. rig["hair_grain"] tells
    the game the map has it (its amounts are set for it, see src/render/realbody.ts)."""
    import numpy as np

    img = next(colour_images(body))
    w, h = img.size
    px = pixels(img).reshape(h, w, 4).copy()
    me = body.data
    uv = me.uv_layers.active.data
    mw = body.matrix_world
    co = np.array([tuple(mw @ v.co) for v in me.vertices])
    masks = np.zeros((len(me.vertices), 3), np.float32)
    me.attributes["_hair"].data.foreach_get("vector", masks.ravel())
    rng = np.random.default_rng(11)
    # The hairs: a random amount per texel (1 to 2 mm on the face), from full to 0.35 of the
    # cover: a fine, even sprinkle (full contrast, the texels showed as coarse blobs).
    dots = 0.65 * rng.random((h, w)).astype(np.float32) ** 0.7
    done = np.zeros((h, w), bool)
    n = 0
    for poly in me.polygons:
        vids = list(poly.vertices)
        mk = masks[vids]
        if mk.max() < 0.01:
            continue
        uvs = np.array([tuple(uv[li].uv) for li in poly.loop_indices])
        for a, b, c in [(0, i, i + 1) for i in range(1, len(vids) - 1)]:
            t = uvs[[a, b, c]] * [w, h]
            x0, y0 = np.floor(t.min(axis=0)).astype(int)
            x1, y1 = np.ceil(t.max(axis=0)).astype(int)
            xs, ys = np.meshgrid(np.arange(max(x0, 0), min(x1 + 1, w)), np.arange(max(y0, 0), min(y1 + 1, h)))
            q = np.stack([xs.ravel() + 0.5, ys.ravel() + 0.5], axis=1)
            m = np.array([t[1] - t[0], t[2] - t[0]]).T
            if abs(np.linalg.det(m)) < 1e-9:
                continue
            l12 = np.linalg.solve(m, (q - t[0]).T).T
            bary = np.column_stack([1 - l12.sum(axis=1), l12])
            inside = (bary >= -1e-3).all(axis=1)
            ix = xs.ravel()[inside]
            iy = ys.ravel()[inside]
            new = ~done[iy, ix]
            if not new.any():
                continue
            ix, iy = ix[new], iy[new]
            k = bary[inside][new] @ mk[[a, b, c]]
            done[iy, ix] = True
            n += len(ix)
            # Full grain in the beard and the moustache, less on the scalp (under the hair's edge
            # it should mostly cover).
            # (Where the scalp is fully covered, deep under the hair, no grain: a smaller file.)
            strength = np.clip(np.maximum(k[:, 1], k[:, 2]) + 0.6 * k[:, 0] * (k[:, 0] < 0.97), 0, 1)
            # Grown in from the masks' edge a little, so the grain covers where they fade out.
            strength = np.clip(strength * 4, 0, 1)
            px[iy, ix, 3] = 1 - 0.45 * strength * dots[iy, ix]
    replace_image(img, px, img.name + "_grain")
    rig["hair_grain"] = True
    print(f"  hair grain: {n} texels")


