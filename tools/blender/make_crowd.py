"""Build the spectators: low-poly MakeHuman people, sitting and standing, exported as one GLB.

Run headless (Blender 4.5 LTS with MPFB and the MakeHuman system assets, CC0):

    blender.exe -b --factory-startup -P tools/blender/make_crowd.py -- --out public/models/env/crowd.glb [--render x.png]

Adults (a man, a woman with long hair, a woman with short hair) sit in two ways or stand; children
(a boy, a girl with long hair) sit or stand. Each figure is the MakeHuman "proxy741" body (about 700 triangles after decimation), posed and
frozen (no skeleton in the game). The raised-arms cheer is a morph target on the same mesh. The
vertex colour says what each part is, so the game colours every spectator differently without
textures:
  R  the part: (code + 0.5) / 8, codes in PARTS
  G  ambient occlusion (1 open, lower in folds and under the arms), worked out here
The game (src/render/props.ts) draws all spectators of one figure as one instanced mesh.
"""

import argparse
import math
import os
import sys
import tempfile

import bmesh
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import make_player as mp  # noqa: E402  (MPFB is switched on there)
from make_player import HumanService, ExportService, TargetService, data, face_marks  # noqa: E402

PARTS = {"skin": 0, "shirt": 1, "sleeve": 2, "pants": 3, "shoes": 4, "hair": 5}

FIGURES = {
    "male": {"gender": 1.0, "age": 0.55, "muscle": 0.5, "weight": 0.58, "height": 0.55, "proportions": 0.5},
    "female": {"gender": 0.0, "age": 0.5, "muscle": 0.45, "weight": 0.52, "height": 0.45, "proportions": 0.5},
    # About eleven years old (MakeHuman's age 0.1875): the children at the front of the stand.
    "kid": {"gender": 0.8, "age": 0.19, "muscle": 0.5, "weight": 0.5, "height": 0.5, "proportions": 0.5},
    "kidgirl": {"gender": 0.15, "age": 0.19, "muscle": 0.45, "weight": 0.48, "height": 0.5, "proportions": 0.5},
}
TRIANGLES = 760


def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--render")
    return p.parse_args(argv)


def build(kind):
    """A low-poly body with the game_engine rig; returns (rig, body, face marks)."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    import addon_utils
    addon_utils.enable("bl_ext.user_default.mpfb", default_set=True)
    macro = TargetService.get_default_macro_info_dict()
    macro.update(FIGURES[kind])
    basemesh = HumanService.create_human(mask_helpers=True, detailed_helpers=True, extra_vertex_groups=True, feet_on_ground=True, scale=0.1, macro_detail_dict=macro)
    HumanService.add_builtin_rig(basemesh, "game_engine")
    proxy = HumanService.add_mhclo_asset(data("proxymeshes/proxy741/proxy741.proxy"), basemesh, asset_type="Proxymeshes", subdiv_levels=0, material_type="GAMEENGINE")
    marks = face_marks(basemesh)
    ExportService.bake_modifiers_remove_helpers(basemesh, bake_masks=True, bake_subdiv=False, remove_helpers=True, also_proxy=True)
    rig = basemesh.parent
    bpy.data.objects.remove(basemesh, do_unlink=True)
    body = proxy
    # Fewer triangles: the figures are seen from the pitch, never up close.
    tris = sum(len(p.vertices) - 2 for p in body.data.polygons)
    dec = body.modifiers.new("Decimate", "DECIMATE")
    dec.ratio = min(1.0, TRIANGLES / tris)
    dec.use_collapse_triangulate = True
    body.modifiers.move(len(body.modifiers) - 1, 0)
    with bpy.context.temp_override(object=body, active_object=body):
        bpy.ops.object.modifier_apply(modifier=dec.name)
    # The body has holes for the eyes (MakeHuman puts separate eyes in them): close them, or the
    # game would show what is behind the head through them.
    bm = bmesh.new()
    bm.from_mesh(body.data)
    holes = [e for e in bm.edges if e.is_boundary]
    bmesh.ops.holes_fill(bm, edges=holes, sides=0)
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4])
    bm.to_mesh(body.data)
    bm.free()
    print(f"{kind}: {tris} -> {len(body.data.polygons)} faces ({len(holes)} hole edges closed)")
    return rig, body, marks


def owners(rig, body):
    bones = set(rig.data.bones.keys())
    groups = {g.index: g.name for g in body.vertex_groups if g.name in bones}
    out = []
    for v in body.data.vertices:
        best = max((g for g in v.groups if g.group in groups), key=lambda g: g.weight, default=None)
        out.append(groups[best.group] if best else "")
    return out


def frame(rig, name):
    b = rig.data.bones[name]
    return rig.matrix_world @ b.head_local, rig.matrix_world @ b.tail_local


def parts(rig, body, marks, long_hair):
    """What each vertex is (PARTS); long hair pushes the back of the head and neck out a little."""
    own = owners(rig, body)
    mw = body.matrix_world
    eyes = (Vector(marks["eye_l"]) + Vector(marks["eye_r"])) / 2
    jaw = Vector(marks["jaw"])
    ankle = frame(rig, "foot_l")[0].z
    waist = frame(rig, "pelvis")[0].z + 0.06
    shoulder = frame(rig, "clavicle_l")[0].z
    neck = frame(rig, "neck_01")[0]
    out = []
    for v, o in zip(body.data.vertices, own):
        w = mw @ v.co
        if o.startswith(("foot", "ball")) or (o.startswith("calf") and w.z < ankle + 0.03):
            p = "shoes"
        elif o.startswith(("thigh", "calf")) or (o in ("pelvis", "spine_01") and w.z < waist):
            p = "pants"
        elif o.startswith("lowerarm"):
            p = "sleeve"
        elif o.startswith(("spine", "clavicle", "upperarm", "pelvis")):
            p = "shirt"
        elif o.startswith(("hand", "thumb", "index", "middle", "ring", "pinky")):
            p = "skin"
        elif o in ("Head", "head", "neck_01"):
            back = w.y > eyes.y + 0.1
            if w.z > eyes.z + 0.03 or (back and w.z > jaw.z + 0.03):
                p = "hair"
            elif long_hair and w.y > neck.y + 0.01 and w.z > shoulder + 0.04:
                p = "hair"
            else:
                p = "skin"
        else:
            p = "skin"
        out.append(PARTS[p])
    if long_hair:
        # Hair hangs over the back of the neck: a little volume there.
        for v, code in zip(body.data.vertices, out):
            w = mw @ v.co
            if code == PARTS["hair"] and w.z < eyes.z:
                v.co += v.normal * 0.018
    return out


def aim(rig, name, direction):
    """Turn a pose bone (about its head) so it points along `direction` (world space)."""
    bpy.context.view_layer.update()
    pb = rig.pose.bones[name]
    inv = rig.matrix_world.inverted().to_3x3()
    want = (inv @ Vector(direction)).normalized()
    cur = (pb.tail - pb.head).normalized()
    q = cur.rotation_difference(want)
    head = pb.head.copy()
    pb.matrix = Matrix.Translation(head) @ q.to_matrix().to_4x4() @ Matrix.Translation(-head) @ pb.matrix
    bpy.context.view_layer.update()


POSES = {
    # Sitting on a terrace step: thighs forward, shins down, forearms on the thighs.
    "sit": {
        "spine_01": (0, -0.12, 1), "thigh_l": (0.12, -1, -0.04), "thigh_r": (-0.12, -1, -0.04),
        "calf_l": (0.03, -0.18, -1), "calf_r": (-0.03, -0.18, -1),
        "upperarm_l": (0.22, -0.35, -1), "upperarm_r": (-0.22, -0.35, -1),
        "lowerarm_l": (0.05, -1, -0.35), "lowerarm_r": (-0.05, -1, -0.35),
    },
    # Sitting back with the arms folded and the knees apart: a second outline on the terraces.
    "sit2": {
        "spine_01": (0, 0.04, 1), "thigh_l": (0.32, -1, -0.02), "thigh_r": (-0.32, -1, -0.02),
        "calf_l": (0.08, -0.08, -1), "calf_r": (-0.08, -0.08, -1),
        "upperarm_l": (0.12, -0.32, -1), "upperarm_r": (-0.12, -0.32, -1),
        "lowerarm_l": (-1, -0.3, 0.12), "lowerarm_r": (1, -0.42, 0.24),
    },
    "stand": {
        "upperarm_l": (0.2, 0.02, -1), "upperarm_r": (-0.2, 0.02, -1),
        "lowerarm_l": (0.06, -0.25, -1), "lowerarm_r": (-0.06, -0.25, -1),
    },
}
CHEER = {
    "upperarm_l": (0.45, -0.15, 1), "upperarm_r": (-0.45, -0.15, 1),
    "lowerarm_l": (0.18, -0.05, 1), "lowerarm_r": (-0.18, -0.05, 1),
}
ORDER = ["spine_01", "thigh_l", "thigh_r", "calf_l", "calf_r", "upperarm_l", "upperarm_r", "lowerarm_l", "lowerarm_r"]


def posed(rig, body, pose):
    for pb in rig.pose.bones:
        pb.matrix_basis = Matrix()
    for name in ORDER:
        if name in pose:
            aim(rig, name, pose[name])
    deps = bpy.context.evaluated_depsgraph_get()
    ev = body.evaluated_get(deps)
    me = ev.to_mesh()
    co = [body.matrix_world @ v.co for v in me.vertices]
    ev.to_mesh_clear()
    return co


def occlusion(co, faces):
    """Ambient occlusion per vertex: the share of a hemisphere of short rays that gets out."""
    tree = BVHTree.FromPolygons(co, faces)
    normals = [Vector() for _ in co]
    for f in faces:
        a, b, c = (co[i] for i in f[:3])
        n = (b - a).cross(c - a)
        for i in f:
            normals[i] += n
    dirs = []
    for k in range(24):
        z = (k + 0.5) / 24
        r = math.sqrt(1 - z * z)
        a = k * 2.39996
        dirs.append(Vector((r * math.cos(a), r * math.sin(a), z)))
    out = []
    for p, n in zip(co, normals):
        n = n.normalized() if n.length > 0 else Vector((0, 0, 1))
        rot = Vector((0, 0, 1)).rotation_difference(n)
        free = 0
        for d in dirs:
            hit = tree.ray_cast(p + n * 0.004, rot @ d, 0.35)
            free += hit[0] is None
        out.append(0.3 + 0.7 * free / len(dirs))
    return out


def figure(kind, pose_name, long_hair):
    rig, body, marks = build(kind)
    code = parts(rig, body, marks, long_hair)
    base = posed(rig, body, POSES[pose_name])
    cheer_pose = dict(POSES[pose_name])
    cheer_pose.update(CHEER)
    cheer = posed(rig, body, cheer_pose)
    faces = [p.vertices[:] for p in body.data.polygons]
    # On the ground: standing on it, or sitting with the seat at 0 (the lowest point of the backside).
    if pose_name.startswith("sit"):
        pelvis = frame(rig, "pelvis")[0]
        own = owners(rig, body)
        seat = min(c.z for c, o in zip(base, own) if o in ("pelvis", "thigh_l", "thigh_r") and c.y > pelvis.y - 0.08)
    else:
        seat = min(c.z for c in base)
    shift = Vector((0, 0, -seat))
    base = [c + shift for c in base]
    cheer = [c + shift for c in cheer]
    ao = occlusion(base, faces)
    name = f"crowd_{kind}{'_long' if long_hair else ''}_{pose_name}"
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(c) for c in base], [], faces)
    me.update()
    for p in me.polygons:
        p.use_smooth = True
    col = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
    for i, (c, a) in enumerate(zip(code, ao)):
        col.data[i].color = ((c + 0.5) / 8, a, 0.0, 1.0)
    me.color_attributes.active_color = col
    ob = bpy.data.objects.new(name, me)
    ob.shape_key_add(name="Basis")
    key = ob.shape_key_add(name="cheer")
    for i, c in enumerate(cheer):
        key.data[i].co = c
    mat = bpy.data.materials.new("crowd")
    me.materials.append(mat)
    print(f"  {name}: {len(me.polygons)} faces")
    return ob


def main():
    a = args()
    built = []
    todo = [(k, h, p) for k, h in (("male", False), ("female", True), ("female", False)) for p in ("sit", "sit2", "stand")]
    todo += [(k, h, p) for k, h in (("kid", False), ("kidgirl", True)) for p in ("sit", "stand")]
    for kind, long_hair, pose_name in todo:
        ob = figure(kind, pose_name, long_hair)
        # Each figure starts from a fresh scene: keep this one in a temporary library.
        path = os.path.join(tempfile.gettempdir(), f"{ob.name}.blend")
        bpy.data.libraries.write(path, {ob}, fake_user=True)
        built.append((ob.name, path))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for i, (name, path) in enumerate(built):
        with bpy.data.libraries.load(path) as (src, dst):
            dst.objects = [name]
        ob = dst.objects[0]
        bpy.context.scene.collection.objects.link(ob)
        # Side by side for the preview render; the game ignores where they stand.
        ob.location.x = (i - len(built) / 2) * 0.7
    for ob in bpy.context.scene.objects:
        ob.select_set(True)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=a.out, export_format="GLB", use_selection=True, export_morph=True, export_morph_normal=True, export_vertex_color="ACTIVE", export_apply=False, export_yup=True, export_extras=False)
    print(f"wrote {a.out} ({os.path.getsize(a.out) / 1e3:.0f} kB)")
    if a.render:
        scene = bpy.context.scene
        scene.render.engine = "BLENDER_EEVEE_NEXT"
        scene.render.resolution_x, scene.render.resolution_y = 1400, 600
        world = bpy.data.worlds.new("W")
        world.color = (0.6, 0.65, 0.72)
        scene.world = world
        mat = bpy.data.materials["crowd"] if "crowd" in bpy.data.materials else None
        if mat:
            mat.use_nodes = True
            attr = mat.node_tree.nodes.new("ShaderNodeVertexColor")
            attr.layer_name = "Col"
            mat.node_tree.links.new(attr.outputs["Color"], mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
        sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
        sun.data.energy = 3
        sun.rotation_euler = (math.radians(50), 0, math.radians(30))
        scene.collection.objects.link(sun)
        cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
        cam.location = (0.3, -9.5, 1.2)
        cam.rotation_euler = (Vector((0, 0, 0.8)) - cam.location).to_track_quat("-Z", "Y").to_euler()
        cam.data.lens = 40
        scene.collection.objects.link(cam)
        scene.camera = cam
        scene.render.filepath = a.render
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    main()
