"""The field player's hockey glove on the left (top) hand, for make_player.py.

Many players wear one: a padded shell over the back of the hand, the knuckles and the fingers, the
palm thin. Made from the skin of the hand itself (so it follows every finger exactly), pushed out:
thick on the back of the hand and the fingers, thin on the palm, with a short cuff over the wrist.
It keeps the skin's bone weights, so it closes round the stick with the hand. The game shows it,
coloured, for the players who wear one (src/render/realbody.ts, `glove_l`).
"""

import bmesh
import bpy
from mathutils import Vector

FINGERS = ("thumb", "index", "middle", "ring", "pinky")
CUFF = 0.035  # the cuff reaches this far up the forearm from the wrist joint (m)
BACK = 0.0065  # shell on the back of the hand and the knuckles (m)
FINGER = 0.004  # over the backs of the fingers
PALM = 0.0015  # the thin palm


def _head(rig, name):
    return rig.matrix_world @ rig.data.bones[name].head_local


def add_glove(rig, body, side="l"):
    hand = {f"hand_{side}"} | {f"{f}_0{j}_{side}" for f in FINGERS for j in (1, 2, 3)}
    fingers = hand - {f"hand_{side}"}
    wrist = _head(rig, f"hand_{side}")
    elbow = _head(rig, f"lowerarm_{side}")
    up_arm = (elbow - wrist).normalized()
    # The hand's frame at rest: along the fingers, towards the thumb, and out of the back of it.
    along = (_head(rig, f"middle_01_{side}") - wrist).normalized()
    thumb = _head(rig, f"thumb_01_{side}") - wrist
    thumb = (thumb - along * thumb.dot(along)).normalized()
    back = along.cross(thumb) if side == "l" else thumb.cross(along)

    names = {g.index: g.name for g in body.vertex_groups}
    mw = body.matrix_world
    bm = bmesh.new()
    bm.from_mesh(body.data)
    deform = bm.verts.layers.deform.verify()
    keep = set()
    finger_w = {}
    for v in bm.verts:
        w = {names[i]: x for i, x in v[deform].items() if i in names}
        on_hand = sum(x for n, x in w.items() if n in hand)
        p = mw @ v.co
        on_cuff = w.get(f"lowerarm_{side}", 0) > 0.3 and 0 <= (p - wrist).dot(up_arm) < CUFF
        if on_hand >= 0.5 or on_cuff:
            keep.add(v.index)
            finger_w[v.index] = sum(x for n, x in w.items() if n in fingers)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not all(v.index in keep for v in f.verts)], context="FACES")
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    bm.normal_update()
    inv = mw.inverted().to_3x3()
    rot = mw.to_3x3()
    out = {}
    for v in bm.verts:
        n = (rot @ v.normal).normalized()
        f = finger_w.get(v.index, 0)
        facing = n.dot(back)
        # Back of the hand: the shell; palm: thin; in between a smooth blend.
        k = max(0.0, min(1.0, (facing + 0.2) / 0.8))
        t = PALM + ((FINGER * f + BACK * (1 - f)) - PALM) * k
        out[v] = v.co + inv @ (n * t)
    for v, co in out.items():
        v.co = co
    me = bpy.data.meshes.new(f"glove_{side}")
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    ob = bpy.data.objects.new(f"glove_{side}", me)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = rig
    ob.matrix_world = mw.copy()
    # Same vertex groups, in the same order, so the copied weights keep their bones.
    for i in sorted(names):
        ob.vertex_groups.new(name=names[i])
    mat = bpy.data.materials.new(f"glove_{side}")
    mat.use_nodes = True
    me.materials.clear()
    me.materials.append(mat)
    # (The UVs came along from the skin; the game colours the glove plainly.)
    ob.modifiers.new("Armature", "ARMATURE").object = rig
    print(f"  glove ({side}): {len(me.vertices)} vertices, {len(me.polygons)} faces")
    return ob
