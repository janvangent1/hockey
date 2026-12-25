"""The low-poly version (LOD) of a realistic player, made from the same build as the full model.

make_player.py calls `make(rig, out)` after it has written the full model when it gets --lod:

    blender.exe -b --factory-startup -P tools/blender/make_player.py -- --out public/models/mh/male.glb --lod public/models/mh/male_lod.glb

So the low-poly model has exactly the same skeleton (bones, rest pose, names), the same mesh names
and the same UV layout as the full one: the game draws it with the full model's own materials and
textures (src/render/realbody.ts), so switching between the two changes nothing in colour, kit or
size, only the number of triangles. The file holds geometry only (its images are a few pixels).

Every mesh is decimated (edge collapse, symmetric about the body's middle) to its own share of the
triangles; the edges where the kit meets the skin (sleeves, collar, hem, sock tops) are kept where they
are, so no gaps open between the pieces. The face details
(eyes, eyebrows, eyelashes) are drawn only up close and stay as they are.
"""

import os

import bpy
import bmesh

# Share of the triangles each mesh keeps (first match on the object's name).
RATIO = (
    ("muscle", 0.2),  # the body: mostly head, hands, arms and legs
    ("kit_shirt", 0.3),
    ("kit_shorts", 0.32),
    ("kit_skirt", 0.5),
    ("kit_socks", 0.25),
    ("kit_glove", 0.12),
    ("shoes", 0.18),
    ("hair_", 0.3),
    ("beard_", 0.35),
    ("gear_legguard", 0.2),
    ("gear_kicker", 0.3),
    ("helmet_cage", 0.35),
    ("helmet_shell", 0.3),
)
# Drawn only up close (src/render/body.ts `setDetail`), or already tiny: left as they are.
KEEP = ("eyebrow", "eyelash", "low-poly", "gear_blocker", "helmet_throat", "knot")
# How strongly the kept edges resist collapsing (the decimate modifier's vertex group factor).
EDGE_HOLD = 50.0


def ratio_of(name):
    if any(k in name for k in KEEP):
        return 1.0
    return next((r for key, r in RATIO if key in name), 0.3)


def triangles(o):
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    me.calc_loop_triangles()
    n = len(me.loop_triangles)
    o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh_clear()
    return n


def hold_edges(o):
    """A vertex group of the open edges (where a piece ends): the decimation leaves them be."""
    bm = bmesh.new()
    bm.from_mesh(o.data)
    # (Not the hair and beards: their strands are cards that are edge all over.)
    cards = o.name.startswith(("hair_", "beard_"))
    edge = [] if cards else [v.index for v in bm.verts if v.is_boundary]
    bm.free()
    group = o.vertex_groups.new(name="lod_hold")
    if edge:
        group.add(edge, 1.0, "REPLACE")
    return group


def decimate(o, ratio):
    if o.data.shape_keys:
        o.shape_key_clear()
    group = hold_edges(o)
    m = o.modifiers.new("LOD", "DECIMATE")
    m.decimate_type = "COLLAPSE"
    m.ratio = ratio
    m.use_collapse_triangulate = True
    # The bodies and kits are symmetric left to right (Blender's X).
    m.use_symmetry = not o.name.endswith(("_l", "_r"))
    m.symmetry_axis = "X"
    # Not in the group: weight 0, inverted 1 (collapse freely). The open edges: 0, held.
    m.vertex_group = group.name  # (the group itself goes again after the apply)
    m.invert_vertex_group = True
    m.vertex_group_factor = EDGE_HOLD
    # Before the armature, so it works on the rest shape.
    o.modifiers.move(len(o.modifiers) - 1, 0)
    with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o]):
        bpy.ops.object.modifier_apply(modifier=m.name)
    held = o.vertex_groups.get("lod_hold")
    if held:
        o.vertex_groups.remove(held)


def shrink_images():
    """Geometry only: the game draws the low-poly model with the full model's materials and
    textures. The images shrink to a few pixels (the materials keep them, so every mesh still
    writes its UVs, which the exporter only does for maps a material uses)."""
    for img in bpy.data.images:
        if img.size[0] > 4 or img.size[1] > 4:
            img.scale(4, 4)


def make(rig, out):
    print(f"LOD {out}")
    before = after = 0
    for o in [o for o in rig.children_recursive if o.type == "MESH"]:
        n = triangles(o)
        r = ratio_of(o.name)
        if r < 1.0:
            decimate(o, r)
        k = triangles(o)
        before += n
        after += k
        print(f"  lod {o.name}: {n} -> {k} triangles ({k / max(n, 1):.0%})")
    print(f"  lod total {before} -> {after} triangles ({after / max(before, 1):.0%})")
    shrink_images()
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    rig.select_set(True)
    for o in rig.children_recursive:
        o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=out,
        export_format="GLB",
        use_selection=True,
        export_skins=True,
        export_morph=False,
        export_animations=False,
        export_apply=False,
        export_yup=True,
        export_image_format="JPEG",
        export_jpeg_quality=50,
        export_extras=True,
        export_vertex_color="ACTIVE",
    )
    print(f"  wrote {out} ({os.path.getsize(out) / 1e6:.2f} MB)")
