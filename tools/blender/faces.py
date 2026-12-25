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

from bl_ext.user_default.mpfb.services.clothesservice import ClothesService
from bl_ext.user_default.mpfb.services.objectservice import ObjectService
from bl_ext.user_default.mpfb.services.targetservice import TargetService

# The axes, in the order the game's `face` numbers use (src/sim/looks.ts FACE_AXES). Each target is
# (name with {} for the direction, weight, (positive direction, negative direction)).
INCR = ("incr", "decr")
UP = ("up", "down")
AXES = {
    # Narrow, tapered jaw (-) .. wide, square jaw (+).
    "jaw": [("chin-bones-{}", 1.0, INCR), ("chin-width-{}", 0.6, INCR)],
    # Short, soft chin (-) .. long, prominent chin (+).
    "chin": [("chin-height-{}", 0.8, INCR), ("chin-prominent-{}", 0.7, INCR)],
    # Flat cheeks (-) .. high, full cheekbones (+).
    "cheeks": [("l-cheek-bones-{}", 1.0, INCR), ("r-cheek-bones-{}", 1.0, INCR), ("l-cheek-volume-{}", 0.5, INCR), ("r-cheek-volume-{}", 0.5, INCR)],
    # Lean face (-) .. full, round face (+).
    "full": [("head-fat-{}", 0.8, INCR)],
    # Small nose (-) .. big nose (+).
    "nose": [("nose-scale-horiz-{}", 0.5, INCR), ("nose-scale-vert-{}", 0.6, INCR), ("nose-scale-depth-{}", 0.5, INCR)],
    # Snub, upturned nose (-) .. hooked, high-bridged nose (+).
    "bridge": [("nose-hump-{}", 1.0, INCR), ("nose-point-{}", 0.6, ("down", "up"))],
    # Narrow nostrils (-) .. wide nostrils and tip (+).
    "nostrils": [("nose-nostrils-width-{}", 0.8, INCR), ("nose-flaring-{}", 0.5, INCR), ("nose-point-width-{}", 0.5, INCR)],
    # Thin lips (-) .. full lips (+).
    "lips": [("mouth-upperlip-volume-{}", 1.0, INCR), ("mouth-lowerlip-volume-{}", 1.0, INCR)],
    # Narrow mouth (-) .. wide mouth (+).
    "mouth": [("mouth-scale-horiz-{}", 0.8, INCR)],
    # Small, narrow eyes (-) .. big, open eyes (+).
    "eyes": [("l-eye-scale-{}", 0.6, INCR), ("r-eye-scale-{}", 0.6, INCR), ("l-eye-height2-{}", 0.6, INCR), ("r-eye-height2-{}", 0.6, INCR)],
    # Low, straight brows (-) .. high, arched brows (+).
    "brows": [("eyebrows-trans-{}", 0.8, UP), ("eyebrows-angle-{}", 0.7, UP)],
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
        for name, weight, dirs in targets:
            path = TargetService.target_full_path(name.format(dirs[side]))
            if not path:
                raise SystemExit(f"missing MakeHuman target {name.format(dirs[side])}")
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
