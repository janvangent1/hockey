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
# (the target for +1, the one for -1 (None: nothing), weight). Strong (most weights 1): the game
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
    # Corners of the mouth down (-) .. a closed-lipped smile (+): MakeHuman's expression units.
    "smile": [("expression/units/caucasian/mouth-corner-puller", "expression/units/caucasian/mouth-depression", 0.7)],
}
PREFIX = "face_"


def _world(o):
    mw = o.matrix_world
    return [mw @ v.co for v in o.data.vertices]


def record(basemesh):
    """For every axis, how each fitted mesh (by name) moves: {axis: {mesh: [world deltas]}}, with
    the rest positions under the key None."""
    rig = basemesh.parent
    meshes = [o for o in ObjectService.find_related_mesh_assets(rig or basemesh, only_children=True) if o.type == "MESH"]
    bpy.context.view_layer.update()
    rest = {o.name: _world(o) for o in meshes}

    def fitted(targets, side):
        keys = []
        for t in targets:
            name, weight = t[side], t[2]
            if not name:
                continue
            path = LocationService.get_mpfb_data(f"targets/{name}.target.gz") if "/" in name else TargetService.target_full_path(name)
            if not path or not os.path.isfile(path):
                raise SystemExit(f"missing MakeHuman target {name}")
            keys.append(TargetService.load_target(basemesh, path, weight=weight, name=f"tmp_face_{len(keys)}"))
        for o in meshes:
            ClothesService.fit_clothes_to_human(o, basemesh, set_parent=False)
        bpy.context.view_layer.update()
        out = {o.name: _world(o) for o in meshes}
        for k in keys:
            basemesh.shape_key_remove(k)
        return out

    shapes = {None: rest}
    for axis, targets in AXES.items():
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


def apply(rig, shapes, transfer=("hair_", "beard_", "kit_shirt")):
    """Add the recorded face shapes as shape keys (glTF morph targets) to the meshes of the rig.
    Meshes that were not fitted by MakeHuman but whose name starts with one of `transfer` take the
    shape of the nearest skin vertex within 2 cm."""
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
        if not any(d.length > 1e-5 for a in axes for d in deltas[a]):
            continue
        inv = o.matrix_world.inverted().to_3x3()
        if not o.data.shape_keys:
            o.shape_key_add(name="Basis", from_mix=False)
        for a in axes:
            sk = o.shape_key_add(name=PREFIX + a, from_mix=False)
            for v, d in zip(sk.data, deltas[a]):
                v.co = v.co + inv @ d
        print(f"  face shapes on {o.name}")


def warm_skin(rig, body, colour_images, pixels, replace_image):
    """The skin map's face is pale and grey next to the club's portraits, and the game tints the
    skin relative to the whole map's average (scalp stubble and the padding round the islands
    included, and the creases and shadows painted into the map), so the cheeks, where the photos
    were measured, came out much paler and greyer than measured. Here, once: a little colour in the
    cheeks and on the nose (as in the photos), and the skin base becomes the colour of the cheeks
    themselves (before that colour), so the cheeks take the photo's colour."""
    import numpy as np

    img = next(colour_images(body))
    w, h = img.size
    px = pixels(img).reshape(h, w, 4).copy()
    me = body.data
    uv = me.uv_layers.active.data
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

    face_sum = np.zeros(3)
    face_n = 0
    cheeks = spots[:2]
    warm = np.array([0.86, 0.42, 0.38])
    done = np.zeros((h, w), bool)
    for poly in me.polygons:
        vids = list(poly.vertices)
        pts = co[vids]
        if pts[:, 1].max() > front_y or np.abs(pts[:, 0]).max() > 0.06 or pts[:, 2].max() < eye_z - 0.11 or pts[:, 2].min() > eye_z + 0.03:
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
            if not inside.any():
                continue
            bary = bary[inside]
            ix = xs.ravel()[inside]
            iy = ys.ravel()[inside]
            p = bary @ pts[[a, b, c]]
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
    replace_image(img, px, img.name + "_warm")
    mean = face_sum / max(face_n, 1)
    rig["skin_base"] = "#" + "".join(f"{round(float(c) * 255):02x}" for c in mean)
    print(f"  warm skin: {face_n} cheek texels, skin base (cheeks) {rig['skin_base']}")
