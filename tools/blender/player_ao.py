"""Ambient occlusion per vertex for the realistic players (called by make_player.py before export).

Where light from the sky can't reach (the armpits, the folds where the shirt meets the shorts, the
neck under the chin, the eye sockets, the ears, the skin at a sleeve's hem, the inner strands of the
hair) a real player is darker. The game's own shadows only come from the sun, and the soft light
from the sky reaches every point of a player alike, which makes the figures look flat. So the
occlusion is worked out once, here, by casting short rays from every vertex over the hemisphere
around its normal, and stored as the attribute `_ao` (exported to glTF as `_AO`): 1 open, lower
where the player itself is in the way. The game multiplies the sky's light by it
(src/render/playerlight.ts), at the cost of one number per vertex.

The rays see the whole player in its rest pose: body, kit, shoes, glove, pads and helmet. Each
hair mesh only sees the body and itself: the file holds every hairstyle and a player wears one, so
the other styles must not darken the head. The face details (eyes, brows, lashes) are drawn as
they are and get none.
"""

import math

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

#: Rays per vertex (cosine-weighted over the hemisphere).
RAYS = 48
#: How far a ray looks (m): folds and contact, not the whole body (a hand by the hip is enough).
REACH = 0.22
#: Lifted off the surface before casting (m), so a ray doesn't hit its own triangle.
LIFT = 0.0025
#: Share of the hair's own occlusion that counts (see `bake`).
HAIR_SHARE = 0.5
#: Meshes that get no occlusion and don't cast any.
SKIP = ("eyebrow", "eyelash", "low-poly", "high-poly")


def _directions():
    out = []
    for k in range(RAYS):
        u = (k + 0.5) / RAYS
        r = math.sqrt(u)
        a = k * 2.399963  # the golden angle: evenly spread
        out.append(Vector((r * math.cos(a), r * math.sin(a), math.sqrt(1 - u))))
    return out


def _world_mesh(o):
    """The mesh as drawn in the rest pose, in world space: vertices, normals and triangles."""
    dg = bpy.context.evaluated_depsgraph_get()
    ev = o.evaluated_get(dg)
    me = ev.to_mesh()
    mw = o.matrix_world
    rot = mw.to_3x3().inverted().transposed()
    co = [mw @ v.co for v in me.vertices]
    no = [(rot @ v.normal).normalized() for v in me.vertices]
    me.calc_loop_triangles()
    tris = [tuple(t.vertices) for t in me.loop_triangles]
    ev.to_mesh_clear()
    return co, no, tris


def _tree(meshes):
    co = []
    tris = []
    for c, _n, t in meshes:
        base = len(co)
        co.extend(c)
        tris.extend((a + base, b + base, d + base) for a, b, d in t)
    return BVHTree.FromPolygons(co, tris, all_triangles=True)


def _occlusion(co, no, tree, dirs):
    up = Vector((0, 0, 1))
    out = []
    for p, n in zip(co, no):
        if n.length < 0.5:
            out.append(1.0)
            continue
        rot = up.rotation_difference(n)
        start = p + n * LIFT
        blocked = 0.0
        for d in dirs:
            hit = tree.ray_cast(start, rot @ d, REACH)
            if hit[0] is not None:
                # Close by counts fully, at the edge of the reach hardly: soft, no visible rim.
                blocked += 1.0 - (hit[3] / REACH) ** 2
        out.append(1.0 - blocked / len(dirs))
    return out


def _smooth(o, values, rounds=2):
    """Average with the neighbours a little: rays leave a grain from vertex to vertex."""
    me = o.data
    nb = [[] for _ in me.vertices]
    for e in me.edges:
        a, b = e.vertices
        nb[a].append(b)
        nb[b].append(a)
    for _ in range(rounds):
        values = [(v + sum(values[j] for j in js)) / (1 + len(js)) if js else v for v, js in zip(values, nb)]
    return values


def bake(rig):
    meshes = [o for o in rig.children_recursive if o.type == "MESH" and not any(s in o.name for s in SKIP)]
    data = {o.name: _world_mesh(o) for o in meshes}
    hair = [o for o in meshes if o.name.startswith("hair_")]
    solid = [o for o in meshes if o not in hair]
    solid_tree = _tree([data[o.name] for o in solid])
    dirs = _directions()
    for o in meshes:
        co, no, _t = data[o.name]
        if len(co) != len(o.data.vertices):
            print(f"  ao {o.name}: modifiers change the vertices, skipped")
            continue
        tree = _tree([data[x.name] for x in solid] + [data[o.name]]) if o in hair else solid_tree
        ao = _smooth(o, _occlusion(co, no, tree, dirs))
        if o in hair:
            # Hair strands are cards, mostly see-through: light passes between them. Half of what
            # the cards hide counts (the curly style came out at a third of the light otherwise).
            ao = [1 - HAIR_SHARE * (1 - v) for v in ao]
        attr = o.data.attributes.get("_ao") or o.data.attributes.new("_ao", "FLOAT", "POINT")
        attr.data.foreach_set("value", ao)
        print(f"  ao {o.name}: {len(ao)} vertices, mean {sum(ao) / max(1, len(ao)):.2f}, min {min(ao, default=1):.2f}")
