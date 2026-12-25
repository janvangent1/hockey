"""Build the people along the side-line: substitutes, coaches, officials, ball kids, a photographer.

Run headless (Blender 4.5 LTS with MPFB and the MakeHuman system assets, CC0):

    blender.exe -b --factory-startup -P tools/blender/make_sideline.py -- --out public/models/env/sideline.glb [--render x.png]

The same low-poly MakeHuman bodies as the spectators (make_crowd.py), in the poses of the bench:
sitting on a bucket seat, standing (the bench jumping up after a goal, a substitute warming up),
a coach with folded arms or hands on the hips, an official with the forearms on the table, a
photographer kneeling with the camera at the eye, and children standing behind the goal. The
raised-arms cheer is a morph target (zero for the poses that never cheer).

The vertex colour says what each part is, as for the crowd, with the legs split for kit:
  R  the part: (code + 0.5) / 8, codes in PARTS (shorts, knee and socks instead of trousers)
  G  ambient occlusion
The game (src/render/sideline.ts) colours them: bare knees and socks for players, one colour from
the waist down for staff in trousers.
"""

import argparse
import math
import os
import sys
import tempfile

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import make_crowd as mc  # noqa: E402  (also switches MPFB on, through make_player)

PARTS = {"skin": 0, "shirt": 1, "sleeve": 2, "shorts": 3, "shoes": 4, "hair": 5, "knee": 6, "socks": 7}

STAND = mc.POSES["stand"]
SIT = mc.POSES["sit"]

POSES = {
    # On a bucket seat, forearms on the thighs (the spectators' sitting pose).
    "sit": SIT,
    # Standing, arms down: the bench on its feet after a goal, a substitute warming up.
    "stand": STAND,
    # The head coach: standing with folded arms.
    "fold": {
        "upperarm_l": (0.12, -0.32, -1), "upperarm_r": (-0.12, -0.32, -1),
        "lowerarm_l": (-1, -0.3, 0.12), "lowerarm_r": (1, -0.42, 0.24),
    },
    # The assistant: hands on the hips, elbows out.
    "hips": {
        "upperarm_l": (0.6, 0.12, -0.8), "upperarm_r": (-0.6, 0.12, -0.8),
        "lowerarm_l": (-0.7, -0.15, -0.7), "lowerarm_r": (0.7, -0.15, -0.7),
    },
    # An official at the table: sitting upright, forearms forward on the table top.
    "table": {
        "spine_01": (0, -0.05, 1), "thigh_l": (0.1, -1, -0.03), "thigh_r": (-0.1, -1, -0.03),
        "calf_l": (0.02, -0.12, -1), "calf_r": (-0.02, -0.12, -1),
        "upperarm_l": (0.14, -0.3, -1), "upperarm_r": (-0.14, -0.3, -1),
        "lowerarm_l": (-0.18, -1, 0.06), "lowerarm_r": (0.18, -1, 0.06),
    },
    # The photographer: down on the right knee (shin and instep on the ground), the camera held at
    # the eye with both hands.
    "kneel": {
        "spine_01": (0, -0.22, 1),
        "thigh_l": (0.12, -1, -0.05), "calf_l": (0.02, 0.08, -1),
        "thigh_r": (-0.08, -0.08, -1), "calf_r": (-0.02, 1, 0.03), "foot_r": (0, 1, -0.12),
        "upperarm_l": (0.3, -0.55, -0.75), "upperarm_r": (-0.3, -0.55, -0.75),
        "lowerarm_l": (-0.35, -0.45, 0.8), "lowerarm_r": (0.3, -0.45, 0.82),
    },
}
CHEERS = {"sit", "stand", "fold", "hips"}
# The kneeling photographer's back foot lies flat behind the knee (the crowd never moves feet).
if "foot_r" not in mc.ORDER:
    mc.ORDER.append("foot_r")

# (body, long hair, pose)
TODO = [("male", False, p) for p in ("sit", "stand", "fold", "hips", "table", "kneel")]
TODO += [("female", True, p) for p in ("sit", "stand", "table")]
TODO += [(k, h, p) for k, h in (("kid", False), ("kidgirl", True)) for p in ("sit", "stand")]


def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--render")
    return p.parse_args(argv)


def leg_parts(rig, body, code):
    """Split the crowd's trousers into shorts, bare knee and socks (the hockey kit)."""
    mw = body.matrix_world
    knee = mc.frame(rig, "calf_l")[0].z
    out = []
    for v, c in zip(body.data.vertices, code):
        if c == mc.PARTS["pants"]:
            z = (mw @ v.co).z
            c = PARTS["socks"] if z < knee - 0.05 else PARTS["knee"] if z < knee + 0.13 else PARTS["shorts"]
        out.append(c)
    return out


def box(lo, hi):
    """Corners and quads of an axis-aligned box."""
    v = [mc.Vector((x, y, z)) for x in (lo.x, hi.x) for y in (lo.y, hi.y) for z in (lo.z, hi.z)]
    f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    return v, f


def camera_mesh(c):
    """A camera body at `c` with a telephoto lens along -y (the way the figure faces), in the shoes' code."""
    v, f = box(c + mc.Vector((-0.07, -0.04, -0.05)), c + mc.Vector((0.07, 0.04, 0.05)))
    lv, lf = [], []
    seg = 8
    for k in range(2):
        y = c.y - 0.04 - k * 0.26
        r = 0.04 + k * 0.008
        for i in range(seg):
            a = i / seg * 6.2832
            lv.append(mc.Vector((c.x + r * math.cos(a), y, c.z + r * math.sin(a))))
    for i in range(seg):
        j = (i + 1) % seg
        lf.append((8 + i, 8 + j, 8 + seg + j, 8 + seg + i))
    lf.append(tuple(8 + seg + i for i in range(seg)))
    verts = v + lv
    out = []
    # Wind every face outwards (from the box centre, from the lens axis, the cap to the front).
    for face in f + lf:
        p = [verts[i] for i in face]
        mid = sum(p, mc.Vector()) / len(p)
        if face[0] < 8:
            ref = mid - c
        elif len(face) == seg:
            ref = mc.Vector((0, -1, 0))
        else:
            ref = mid - mc.Vector((c.x, mid.y, c.z))
        n = (p[1] - p[0]).cross(p[2] - p[0])
        out.append(face if n.dot(ref) > 0 else tuple(reversed(face)))
    return verts, out


def figure(kind, pose_name, long_hair):
    # The crowd's codes 0..5 are the same here (pants = shorts); 6 and 7 are new.
    rig, body, marks = mc.build(kind)
    code = leg_parts(rig, body, mc.parts(rig, body, marks, long_hair))
    pose = POSES[pose_name]
    base = mc.posed(rig, body, pose)
    rw = rig.matrix_world
    hands = [rw @ rig.pose.bones[h].head for h in ("hand_l", "hand_r")]
    if pose_name in CHEERS:
        cheer_pose = dict(pose)
        cheer_pose.update(mc.CHEER)
        cheer = mc.posed(rig, body, cheer_pose)
    else:
        cheer = list(base)
    faces = [p.vertices[:] for p in body.data.polygons]
    if pose_name == "kneel":
        # The photographer's camera between the hands, its long lens to the front.
        cam = camera_mesh((hands[0] + hands[1]) / 2 + mc.Vector((0, -0.05, 0.04)))
        n0 = len(base)
        base = base + cam[0]
        cheer = cheer + cam[0]
        faces = faces + [tuple(i + n0 for i in f) for f in cam[1]]
        code = code + [PARTS["shoes"]] * len(cam[0])
    if pose_name in ("sit", "table"):
        pelvis = mc.frame(rig, "pelvis")[0]
        own = mc.owners(rig, body)
        seat = min(c.z for c, o in zip(base, own) if o in ("pelvis", "thigh_l", "thigh_r") and c.y > pelvis.y - 0.08)
    else:
        seat = min(c.z for c in base)
    shift = mc.Vector((0, 0, -seat))
    base = [c + shift for c in base]
    cheer = [c + shift for c in cheer]
    ao = mc.occlusion(base, faces)
    name = f"side_{kind}{'_long' if long_hair else ''}_{pose_name}"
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
    me.materials.append(bpy.data.materials.get("crowd") or bpy.data.materials.new("crowd"))
    print(f"  {name}: {len(me.polygons)} faces")
    return ob


def main():
    a = args()
    built = []
    for kind, long_hair, pose_name in TODO:
        ob = figure(kind, pose_name, long_hair)
        path = os.path.join(tempfile.gettempdir(), f"{ob.name}.blend")
        bpy.data.libraries.write(path, {ob}, fake_user=True)
        built.append((ob.name, path))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for i, (name, path) in enumerate(built):
        with bpy.data.libraries.load(path) as (src, dst):
            dst.objects = [name]
        ob = dst.objects[0]
        bpy.context.scene.collection.objects.link(ob)
        ob.location.x = (i - len(built) / 2) * 0.8
    for ob in bpy.context.scene.objects:
        ob.select_set(True)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    # No morphed normals: the game only moves the arms of the cheer, the shading can stay.
    bpy.ops.export_scene.gltf(filepath=a.out, export_format="GLB", use_selection=True, export_morph=True, export_morph_normal=False, export_vertex_color="ACTIVE", export_apply=False, export_yup=True, export_extras=False)
    print(f"wrote {a.out} ({os.path.getsize(a.out) / 1e3:.0f} kB)")
    if a.render:
        scene = bpy.context.scene
        scene.render.engine = "BLENDER_EEVEE_NEXT"
        scene.render.resolution_x, scene.render.resolution_y = 1600, 600
        world = bpy.data.worlds.new("W")
        world.color = (0.6, 0.65, 0.72)
        scene.world = world
        mat = bpy.data.materials.get("crowd")
        if mat:
            mat.use_nodes = True
            attr = mat.node_tree.nodes.new("ShaderNodeVertexColor")
            attr.layer_name = "Col"
            mat.node_tree.links.new(attr.outputs["Color"], mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
        sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
        sun.data.energy = 3
        sun.rotation_euler = (0.87, 0, 0.5)
        scene.collection.objects.link(sun)
        cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
        cam.location = (0.3, -11, 1.2)
        cam.rotation_euler = (mc.Vector((0, 0, 0.8)) - cam.location).to_track_quat("-Z", "Y").to_euler()
        cam.data.lens = 40
        scene.collection.objects.link(cam)
        scene.camera = cam
        scene.render.filepath = a.render
        bpy.ops.render.render(write_still=True)


main()
