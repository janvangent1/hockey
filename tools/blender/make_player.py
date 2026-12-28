"""Build a realistic player model with MPFB (MakeHuman for Blender) and export it as GLB.

Run headless (Blender 4.5 LTS with the MPFB extension and the MakeHuman system assets, CC0):

    blender.exe -b --factory-startup -P tools/blender/make_player.py -- --out public/models/mh/male.glb --render preview.png

The body uses MPFB's "game_engine" rig. Its bones carry the same names as the Unreal-style
skeleton the game already drives (pelvis, spine_01..03, neck_01, upperarm_l, ...); only the head is
renamed to "Head" here, so src/render/body.ts can pose it with the existing code.

Everything that ships in the game comes from MakeHuman's CC0 assets; the MPFB add-on itself (GPL)
only runs here and is not part of the game.
"""

import argparse
import math
import os
import sys

import addon_utils
import bmesh
import bpy
from mathutils import Vector, interpolate
from mathutils.bvhtree import BVHTree

# --factory-startup leaves extensions off: switch MPFB on for this run.
addon_utils.enable("bl_ext.user_default.mpfb", default_set=True)

from bl_ext.user_default.mpfb.services.exportservice import ExportService  # noqa: E402
from bl_ext.user_default.mpfb.services.humanservice import HumanService  # noqa: E402
from bl_ext.user_default.mpfb.services.locationservice import LocationService  # noqa: E402
from bl_ext.user_default.mpfb.services.targetservice import TargetService  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import faces  # noqa: E402  (per-player face shapes, see faces.py)
import glove  # noqa: E402  (the field player's left-hand glove, see glove.py)
import player_ao  # noqa: E402  (occlusion per vertex, see player_ao.py)

KINDS = {
    "male": {
        "macro": {"gender": 1.0, "age": 0.5, "muscle": 0.72, "weight": 0.5, "height": 0.62, "proportions": 0.7},
        "proxy": "proxymeshes/male_muscle_13290/male_muscle_13290.proxy",
        "skin": "skins/young_caucasian_male/young_caucasian_male.mhmat",
        # One mesh per hairstyle of src/sim/looks.ts; the game shows the player's own.
        # (No "long": short03's fringe hung over one eye; the game shows the parted hair for it.)
        "hair": {"buzzed": "short01", "parted": "short02", "curly": "afro01"},
        # The brows: MakeHuman's, and how dense their strands are drawn (see `grey_hair`).
        "eyebrows": [("eyebrow001", 2.2)],
        "leg": 0.7,  # shorts to just above the knee
    },
    "female": {
        "macro": {"gender": 0.0, "age": 0.5, "muscle": 0.62, "weight": 0.48, "height": 0.55, "proportions": 0.7},
        "proxy": "proxymeshes/female_muscle_13442/female_muscle_13442.proxy",
        "skin": "skins/young_caucasian_female/young_caucasian_female.mhmat",
        # Buns are the slicked-back cap with a knot (see `add_knots`).
        "hair": {"ponytail": "ponytail01", "long": "long01", "bun": "short04"},
        # Two brows (src/render/realbody.ts BROW_MESH picks one per player): thin and softly
        # arched (most of Dames 1), and fuller.
        "eyebrows": [("eyebrow010", 1.6), ("eyebrow008", 1.2)],
        "leg": 0.3,  # under the skirt (src/render/body.ts) the shorts stop high on the thigh
    },
}
# Younger players (--age): MakeHuman's own age macro, which on the way down from 25 years blends in
# its child shape (at 0.1875, 11 years: a bigger head for the height, shorter legs, narrower
# shoulders, no adult chest or hips). The rest of the macros as for the adults, but average muscle
# and ordinary proportions, and the height set for about the stature of that age. "height" is the
# macro, "stature" what the build should come out at (m; printed after the build, see `build`).
# "neck" scales the neckline (NECK_*), made for an adult neck; "base_face" how much of the men's
# base face (faces.MALE_BASE) a boy gets; "gear" the keeper's leg guards,
# kickers and blocker (junior sizes: made round the body, but with an adult's padding on a child's
# thin legs they came out nearly as wide as the child).
AGES = {
    "adult": {},
    # U10 and U12 (8-11 years): about 1.42 m.
    "child": {
        "male": {"age": 0.1875, "muscle": 0.5, "weight": 0.48, "height": 0.556, "proportions": 0.5},
        "female": {"age": 0.1875, "muscle": 0.5, "weight": 0.46, "height": 0.64, "proportions": 0.5},
        "stature": 1.42,
        "neck": 0.85,
        "gear": 0.55,
        "base_face": 0.3,  # the men's base face (faces.MALE_BASE): a boy's face stays a boy's
    },
    # A U14 (13-14 years, 1 + 48 x 0.27 years in MakeHuman's scale): about 1.60 m (1.61 and 1.59 as
    # built). Not used by the game yet; before it is: the girls' shirt hem came out ragged at the
    # front in the preview, with skin showing between it and the skirt.
    "teen": {
        "male": {"age": 0.27, "muscle": 0.55, "weight": 0.48, "height": 0.64, "proportions": 0.55},
        "female": {"age": 0.27, "muscle": 0.52, "weight": 0.47, "height": 0.71, "proportions": 0.55},
        "stature": 1.60,
        "neck": 0.92,
        "gear": 0.9,
        "base_face": 0.6,
    },
}
# The lids a little more closed than MakeHuman's own: its eyes stared wide open, the iris free all
# round with white above and below it. MakeHuman targets (both sides) and their weights, part of the
# base face (the per-player "eyes" axis, faces.py, still opens or narrows them from there). The men's
# eyes are smaller to start with: less.
EYE_RELAX = {
    "female": (("eye-height2-decr", 0.45), ("eye-eyefold-down", 0.35)),
    "male": (("eye-height2-decr", 0.25), ("eye-eyefold-down", 0.25)),
}
# The base face per body, as values of the face axes (faces.py, with the body's own KIND_AXES), the
# zero the game's per-player face shapes start from. MakeHuman's young woman had a narrow, oval face
# and her brows sloped down to the nose as in a frown: next to the Dames 1 portraits nearly every
# face was too narrow and looked stern. Now a little rounder, the jaw a little wider, and the brows
# a little higher and level. (The men's base face is faces.MALE_BASE, shaped in `build`.)
BASE_FACE = {"female": {"full": 0.3, "jaw": 0.2, "brows": 0.4}}
COMMON = {
    "eyes": "eyes/low-poly/low-poly.mhclo",
    "eyelashes": "eyelashes/eyelashes01/eyelashes01.mhclo",
    "shoes": "clothes/shoes05/shoes05.mhclo",  # white sports shoes
}


def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--kind", choices=sorted(KINDS), default="male")
    p.add_argument("--age", choices=sorted(AGES), default="adult", help="child (U10-U12) or teen (U14) instead of an adult")
    p.add_argument("--out", required=True, help="GLB file to write")
    p.add_argument("--render", help="also render a preview PNG")
    p.add_argument("--keeper", action="store_true", help="the goalkeeper: smock, pads, gloves, helmet")
    p.add_argument("--umpire", action="store_true", help="an umpire: long trousers, a whistle on a lanyard and an earpiece (geometry only)")
    p.add_argument("--lod", help="also write the low-poly version (tools/blender/make_lod.py) to this GLB")
    return p.parse_args(argv)


def data(rel):
    path = os.path.join(LocationService.get_user_data(), rel)
    if not os.path.isfile(path):
        raise SystemExit(f"missing MakeHuman asset: {path}")
    return path


def face_marks(basemesh):
    """Where the mouth, the jaw joint and the eyes are (world space, rest pose): the centres of
    MakeHuman's helper joints, read from the shaped mesh before the helpers are removed."""
    masks = [m for m in basemesh.modifiers if m.type == "MASK"]
    for m in masks:
        m.show_viewport = False
    deps = bpy.context.evaluated_depsgraph_get()
    me = basemesh.evaluated_get(deps).to_mesh()
    out = {}
    for key, group in (("mouth", "joint-mouth"), ("jaw", "joint-jaw"), ("eye_l", "joint-l-eye"), ("eye_r", "joint-r-eye"), ("head", "joint-head")):
        g = basemesh.vertex_groups[group].index
        vs = [basemesh.matrix_world @ me.vertices[v.index].co for v in basemesh.data.vertices if any(e.group == g and e.weight > 0.5 for e in v.groups)]
        out[key] = sum(vs, Vector()) / len(vs)
    basemesh.evaluated_get(deps).to_mesh_clear()
    for m in masks:
        m.show_viewport = True
    print("face marks:", {k: tuple(round(c, 3) for c in v) for k, v in out.items()})
    return out


def build(kind, age="adult"):
    spec = KINDS[kind]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    addon_utils.enable("bl_ext.user_default.mpfb", default_set=True)
    macro = TargetService.get_default_macro_info_dict()
    macro.update(spec["macro"])
    macro.update(AGES[age].get(kind, {}))
    basemesh = HumanService.create_human(mask_helpers=True, detailed_helpers=True, extra_vertex_groups=True, feet_on_ground=True, scale=0.1, macro_detail_dict=macro)
    # The base face's own targets (kept as shape keys: the fitted meshes and faces.record see them).
    for name, weight in EYE_RELAX[kind]:
        for side in "lr":
            TargetService.load_target(basemesh, TargetService.target_full_path(f"{side}-{name}"), weight=weight, name=f"base_{side}-{name}")
    for axis, value in BASE_FACE.get(kind, {}).items():
        faces.load_axis(basemesh, kind, axis, value, prefix="base_")
    HumanService.add_builtin_rig(basemesh, "game_engine")
    proxy = HumanService.add_mhclo_asset(data(spec["proxy"]), basemesh, asset_type="Proxymeshes", subdiv_levels=0, material_type="GAMEENGINE")
    brows = [("Eyebrows", f"eyebrows/{b}/{b}.mhclo") for b, _density in spec["eyebrows"]]
    for asset_type, rel in [("Eyes", COMMON["eyes"])] + brows + [("Eyelashes", COMMON["eyelashes"]), ("Clothes", COMMON["shoes"])]:
        HumanService.add_mhclo_asset(data(rel), basemesh, asset_type=asset_type, subdiv_levels=0, material_type="GAMEENGINE")
    hair_styles = {} if KEEPER else {k: v for k, v in spec["hair"].items() if not UMPIRE or k in UMPIRE_HAIR}
    for style, name in hair_styles.items():
        hair = HumanService.add_mhclo_asset(data(f"hair/{name}/{name}.mhclo"), basemesh, asset_type="Hair", subdiv_levels=0, material_type="GAMEENGINE")
        hair.name = f"hair_{style}"
    HumanService.set_character_skin(data(spec["skin"]), basemesh, bodyproxy=proxy, skin_type="GAMEENGINE", material_instances=False)
    # The shoes hide the skin under them with mask modifiers. Keep that skin: the socks are cut
    # from it and must run on into the shoes.
    for o in [basemesh, proxy]:
        for m in [m for m in o.modifiers if m.type == "MASK" and m.name != "Hide helpers"]:
            o.modifiers.remove(m)
    axes = faces.axes_of(kind)  # with the body's own (KIND_AXES)
    if kind == "male":
        # A grown man's face to start from, and the face's length and width as axes (faces.py).
        faces.base_face(basemesh, faces.MALE_BASE, AGES[age].get("base_face", 1.0))
        axes = {**axes, **faces.MALE_AXES}
    marks = face_marks(basemesh)
    global FACE_SHAPES
    FACE_SHAPES = faces.record(basemesh, axes)
    ExportService.bake_modifiers_remove_helpers(basemesh, bake_masks=True, bake_subdiv=False, remove_helpers=True, also_proxy=True)
    rig = basemesh.parent
    rig["face"] = {k: list(v) for k, v in marks.items()}
    # The proxy is the body that ships; the full base mesh is only the source of the shape.
    bpy.data.objects.remove(basemesh, do_unlink=True)
    head = rig.data.bones.get("head")
    if head:
        head.name = "Head"
    return rig


# The kit: pieces cut from the body itself, so they follow it exactly, pushed out a little. Each is
# (name, bones that own the part, how far it stands off the skin in metres).
# The kit: pieces cut from the body itself, so they follow it exactly, standing off the skin a
# little. Each piece: the bones that own its skin, and where it ends (cut with a flat plane).
KIT = {
    "shirt": ("spine_01", "spine_02", "spine_03", "clavicle_l", "clavicle_r", "neck_01", "pelvis", "upperarm_l", "upperarm_r", "thigh_l", "thigh_r"),
    "shorts": ("pelvis", "thigh_l", "thigh_r"),
    "socks": ("calf_l", "calf_r", "foot_l", "foot_r", "ball_l", "ball_r"),
}
# The keeper's pieces cut from the body: a smock with long sleeves over body armour, padded shorts
# and gloves. The leg guards, kickers, blocker and helmet are modelled (see add_leg_guards ...).
KEEPER_KIT = {
    "shirt": KIT["shirt"] + ("lowerarm_l", "lowerarm_r"),
    "shorts": KIT["shorts"],
    # Both hands: the stick glove on the right, the left one inside the blocker (see add_blocker).
    "glove": tuple(f"{b}_{s}" for s in "lr" for b in ("hand", "lowerarm", "thumb_01", "thumb_02", "thumb_03") + tuple(f"{f}_0{j}" for f in ("index", "middle", "ring", "pinky") for j in (1, 2, 3))),
}
# An umpire: the polo shirt and long trousers (cut from the body like the shorts, down to the shoes;
# named kit_shorts, so the game dresses them as the shorts), no socks or glove.
UMPIRE_KIT = {
    "shirt": KIT["shirt"],
    "shorts": KIT["shorts"] + ("calf_l", "calf_r"),
}
# The umpires' hairstyles (src/render/umpire.ts: "buzzed" and "parted", which the women's model
# shows as the bun and the ponytail, src/render/realbody.ts HAIR_MESH).
UMPIRE_HAIR = ("buzzed", "parted", "bun", "ponytail")
HEM = 0.94  # the trousers end this far down the shin (into the shoe, whose top is cut at the ankle)
FACE_SHAPES = None  # the face shapes recorded in `build`, added as morph targets before the export
GEAR = 1.0  # the keeper's padding is this size (AGES "gear")
KEEPER = False  # --keeper: the goalkeeper's smock, pads, gloves and helmet instead of the field kit
UMPIRE = False  # --umpire: an umpire's trousers, whistle and earpiece instead of the field kit
SLEEVE = 0.42  # short sleeves end this far down the upper arm
KEEPER_CUFF = 0.88  # the smock's long sleeves end this far down the forearm
LEG = 0.7  # shorts end this far down the thigh (just above the knee)
SOCK = 0.12  # socks start this far down the shin
SMOOTH = 6  # how often the shirt and shorts are smoothed
HEM_TUCK = 0.06  # the shorts lie on the skin from this far below the shirt's hem (m)
# The shirt's hem, this far below the pelvis bone (m). It hung 5 cm below it, halfway down the
# seat: when the hips bent it stood out over the backside in a bump and its edge broke up against
# the shorts. Now just above the seat's fullest part (field players; the keeper and the umpire as before).
HEM_BELOW_PELVIS = 0.005
# Where the shirt's map starts (v 0), this far below the pelvis: where the hem was, so the prints
# keep their size and place (src/render/kit.ts) and the shorter shirt just ends higher on it.
MAP_BELOW_PELVIS = 0.05
HEM_GAP = 0.024  # the shirt stays at least this far outside the shorts (m), see `clear_hem`
HEM_EDGE_OFF = 0.004  # ...where the shorts' nearest point lies at most this far to the side (m)
HEM_SPREAD = 6  # rounds of spreading those pushes to the neighbours
HEM_THIGH = 1.0  # the most a thigh may move the shirt's lower half (see `hem_weights`)
HEM_BLUR = 10  # rounds of averaging the shirt's lower half's weights with its neighbours
NECK_R = 0.085  # the neckline's radius round the middle of the neck
NECK_SCOOP = 0.02  # and how much wider it is at the throat
NECK_NARROW = 0.035  # and narrower at the nape (where the ceiling below sets it)
NECK_NAPE = 0.0  # the neckline's height at the nape (along the neck, from its base)
NECK_RISE = 0.06  # how much higher it may lie towards the front
NECK_LOW = -0.12  # how far down the neck's axis it may reach
NECK_TOP = 0.04  # the shirt piece is taken up to this far up the neck (then cut)
NECK_REACH = 0.12  # round the neck the shirt is taken by place, not by bone
COLLAR_STAND = 0.018  # how high the collar's band stands up round the neck
COLLAR_FOLD = 0.022  # how far its folded-down part reaches out past the band
COLLAR_SMOOTH = 4  # rounds of evening out the collar's edges along the ring (along_ring)
COLLAR_GAP = 0.004  # how far the folded-down collar lies off the shirt
COLLAR_NECK = 0.3  # how much of the neck's weight the collar keeps (collar_weights)


def bone_frame(rig, name):
    b = rig.data.bones[name]
    return rig.matrix_world @ b.head_local, rig.matrix_world @ b.tail_local


def along(v, bone):
    """Where v lies along a bone: 0 at its head, 1 at its tail."""
    a, b = bone
    d = b - a
    return (v - a).dot(d) / d.length_squared


def kit_part(name, v, owner, marks, slack):
    """Does a body vertex (rest pose, world space) belong to this piece? `slack` > 0 takes a wider
    band (cut back with a plane afterwards), < 0 a narrower one (the skin that is surely covered)."""
    if name == "shirt":
        if owner.startswith("lowerarm"):
            return along(v, marks[owner]) < KEEPER_CUFF + slack
        if owner.startswith("upperarm"):
            return KEEPER or along(v, marks[owner]) < SLEEVE + slack
        # (The sides of the hips belong to the thighs: the hem runs round them too.) Upwards a
        # wide band runs past the neckline, which is cut with a plane; the skin surely covered
        # stays well under it.
        if slack > 0:
            return marks["hem"] - slack < v.z and NeckRing(marks).split(v)[0] < NECK_TOP
        return marks["hem"] - slack < v.z < marks["collar"] - 0.06
    if name == "shorts":
        if owner.startswith("calf"):
            return UMPIRE and along(v, marks[owner]) < HEM + slack
        if owner.startswith("thigh"):
            return UMPIRE or along(v, marks[owner]) < LEG + slack
        return v.z < marks["waist"] + slack * 0.2
    if name == "socks":
        if owner.startswith("calf"):
            return along(v, marks[owner]) > SOCK - slack
        return v.z > marks["ankle"] - 0.06  # on into the shoe
    if name == "glove":
        if owner.startswith("lowerarm"):
            return along(v, marks[owner]) > 0.86 - slack
        return True
    return False


def loose(name, v, owner, marks):
    """How far the cloth stands off the skin: a shirt hangs wider towards the hem and the sleeve
    ends, shorts widen down the leg, socks lie over shin guards."""
    if name == "shirt" and KEEPER:
        # Over body armour and arm guards, with elbow pads.
        if owner.startswith("upperarm"):
            t = along(v, marks[owner])
            return 0.034 + 0.022 * max(0.0, (t - 0.82) / 0.18)
        if owner.startswith("lowerarm"):
            t = along(v, marks[owner])
            return 0.028 + 0.024 * max(0.0, 1 - t / 0.18)
        h = (marks["collar"] - v.z) / (marks["collar"] - marks["hem"])
        chest = max(0.0, min(1.0, (marks["neck"].y - 0.02 - v.y) / 0.08)) * max(0.0, 1 - abs(h - 0.3) / 0.35)
        return 0.032 + 0.018 * max(0.0, min(1.0, h)) ** 2 + 0.018 * chest
    if name == "shirt":
        if owner.startswith("upperarm"):
            return 0.010 + 0.014 * max(0.0, along(v, marks[owner])) / SLEEVE
        h = (marks["collar"] - v.z) / (marks["collar"] - marks["hem"])
        return 0.010 + 0.022 * max(0.0, min(1.0, h)) ** 2
    if name == "shorts":
        # Under the shirt they lie on the skin (which is gone there), well inside the shirt; from a
        # little below its hem already, so the waistband can't come through it when the hips bend.
        if v.z > marks["hem"] - HEM_TUCK:
            return 0.001
        pad = 0.022 if KEEPER else 0.0
        if UMPIRE:
            # Trousers: loose over the thigh, falling straight round the shin.
            if owner.startswith("calf"):
                return 0.016 + 0.006 * max(0.0, along(v, marks[owner]))
            if owner.startswith("thigh"):
                return 0.010 + 0.006 * max(0.0, along(v, marks[owner]))
            return 0.008
        if owner.startswith("thigh"):
            return pad + 0.008 + 0.016 * max(0.0, along(v, marks[owner])) / LEG
        return pad + 0.008
    if name == "glove":
        if owner.startswith("lowerarm"):
            return 0.03
        return 0.011 if owner[:5] in ("index", "middl", "ring_", "pinky", "thumb") else 0.017
    # Socks: over the shoe's own ankle sock, and over a shin guard at the front of the shin.
    if owner.startswith("calf"):
        a, b = marks[owner]
        t = along(v, marks[owner])
        guard = max(0.0, math.sin(math.pi * max(0.0, min(1.0, (t - 0.15) / 0.7))))
        front = max(0.0, min(1.0, (a.y - v.y) / 0.06))
        # Thinner towards the ankle, where it goes into the shoe.
        return 0.004 + 0.005 * min(1.0, (1 - t) * 4) + 0.008 * guard * front
    return 0.002


def clear_hem(rig):
    """The shirt hangs over the shorts. Smoothed so it doesn't show every muscle, it came in close
    to them over the backside and the hips, and when the hips bent (a hockey player's stance) the
    shorts poked through its lower half in ragged bits. So wherever the shorts come closer under the
    shirt than HEM_GAP, the shirt is moved out from them to that distance.

    Only where the cloth lies right under the shirt point: above the top of the shorts the nearest
    point is their upper edge, and pushing out from there moved the shirt out up to 6 cm above it,
    a step round the women's hips (3 cm out within 1 cm of height) that read as a box. The pushes are
    then spread to their neighbours (never less than a point's own), so the shirt runs out over the
    shorts' top in a slope instead."""
    shirt = bpy.data.objects.get("kit_shirt")
    under = [o for o in (bpy.data.objects.get("kit_shorts"), bpy.data.objects.get("kit_skirt")) if o]
    if not shirt or not under:
        return
    co = []
    faces = []
    for o in under:
        base = len(co)
        co.extend(o.matrix_world @ v.co for v in o.data.vertices)
        faces.extend([base + i for i in p.vertices] for p in o.data.polygons)
    tree = BVHTree.FromPolygons(co, faces)
    mw = shirt.matrix_world
    inv = mw.inverted()
    verts = shirt.data.vertices
    push = [Vector((0.0, 0.0, 0.0)) for _ in verts]
    for v in verts:
        p = mw @ v.co
        loc, n, _i, _d = tree.find_nearest(p, 0.06)
        if loc is None:
            continue
        gap = (p - loc).dot(n)
        if ((p - loc) - n * gap).length > HEM_EDGE_OFF:
            continue
        if gap < HEM_GAP:
            push[v.index] = n * (HEM_GAP - gap)
    links = [[] for _ in verts]
    for e in shirt.data.edges:
        a, b = e.vertices
        links[a].append(b)
        links[b].append(a)
    for _ in range(HEM_SPREAD):
        avg = [sum((push[j] for j in links[i]), Vector()) / len(links[i]) if links[i] else push[i] for i in range(len(verts))]
        push = [avg[i] if avg[i].length > push[i].length else push[i] for i in range(len(verts))]
    moved = 0
    for v in verts:
        if push[v.index].length > 1e-5:
            v.co = inv @ (mw @ v.co + push[v.index])
            moved += 1
    shirt.data.update()
    print(f"  shirt kept off the shorts: {moved} vertices moved")


def make_kit(rig, body):
    """Shirt, shorts and socks as their own skinned meshes; the skin hidden under them is removed."""
    marks = {n: bone_frame(rig, n) for n in ("upperarm_l", "upperarm_r", "lowerarm_l", "lowerarm_r", "thigh_l", "thigh_r", "calf_l", "calf_r")}
    pelvis = bone_frame(rig, "pelvis")[0]
    neck = bone_frame(rig, "neck_01")[0]
    marks["hem"] = pelvis.z - (MAP_BELOW_PELVIS if KEEPER or UMPIRE else HEM_BELOW_PELVIS)
    marks["map_hem"] = pelvis.z - MAP_BELOW_PELVIS
    marks["waist"] = pelvis.z + 0.08
    marks["collar"] = neck.z - 0.03
    marks["ankle"] = bone_frame(rig, "foot_l")[0].z
    marks["neck"] = neck
    marks["head"] = bone_frame(rig, "Head" if "Head" in rig.data.bones else "head")[0]
    # Only the bones count: MPFB also adds plain groups ("body", "Left", "Mid", ...) at weight 1.
    bones = set(rig.data.bones.keys())
    groups = {g.index: g.name for g in body.vertex_groups if g.name in bones}
    mw = body.matrix_world
    owner = []
    for vert in body.data.vertices:
        best = max((g for g in vert.groups if g.group in groups), key=lambda g: g.weight, default=None)
        owner.append(groups[best.group] if best else "")
    world = [mw @ v.co for v in body.data.vertices]
    # The bone runs at the back of the neck: the neckline goes round the middle of the neck itself.
    axis = (marks["head"] - neck).normalized()
    ring = [w for w, o in zip(world, owner) if o == "neck_01" and 0.0 < (w - neck).dot(axis) < 0.04]
    centre = sum(ring, Vector()) / len(ring)
    marks["neck_centre"] = centre - axis * (centre - neck).dot(axis)
    print(f"neck centre {(marks['neck_centre'] - neck).length:.3f} m from the bone ({len(ring)} verts)")
    covered = set()
    tree = BVHTree.FromPolygons(world, [p.vertices[:] for p in body.data.polygons])
    weights = [{g.group: g.weight for g in v.groups} for v in body.data.vertices]
    neckline = NeckRing(marks)
    # Round the neck the bones' weights are a patchwork (head, neck, clavicles): there the shirt
    # simply takes everything up to past the neckline, which then cuts it.
    by_neck = [neckline.split(w)[1].length < NECK_REACH and -0.12 < neckline.split(w)[0] < NECK_TOP for w in world]
    for name, bones in (KEEPER_KIT if KEEPER else UMPIRE_KIT if UMPIRE else KIT).items():
        wide = [(owner[i] in bones or (name == "shirt" and by_neck[i])) and kit_part(name, world[i], owner[i], marks, 0.12) for i in range(len(world))]
        piece = body.copy()
        piece.data = body.data.copy()
        piece.name = f"kit_{name}"
        bpy.context.scene.collection.objects.link(piece)
        bm = bmesh.new()
        bm.from_mesh(piece.data)
        bm.verts.ensure_lookup_table()
        src = bm.verts.layers.int.new("src")
        for v in bm.verts:
            v[src] = v.index
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if not all(wide[v.index] for v in f.verts)], context="FACES")
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
        bm.normal_update()
        for v in bm.verts:
            i = v[src]
            v.co += v.normal * loose(name, world[i], owner[i], marks)
        if name in ("shirt", "shorts"):
            # Cloth bridges the hollows: it does not show the navel, the abs or every muscle.
            # (The keeper's smock lies over body armour: smoother still.)
            inner = [v for v in bm.verts if not v.is_boundary]
            for _ in range(SMOOTH * (3 if KEEPER and name == "shirt" else 1)):
                bmesh.ops.smooth_vert(bm, verts=inner, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
            bm.normal_update()
        neck_edge = cut_piece(bm, name, src, owner, marks, mw)
        if name == "shirt":
            collar = add_collar(bm, marks, mw, neck_edge)
            kit_uv(bm, src, owner, marks, mw, collar)
            bm.verts.index_update()
            collar_verts = {v.index for part in ("stand", "fold", "edge") for v in collar[part] if v.is_valid}
        elif name == "shorts":
            shorts_uv(bm, src, owner, marks, mw)
        bm.to_mesh(piece.data)
        bm.free()
        surface_weights(piece, body, tree, weights)
        if name == "shirt":
            hem_weights(piece, marks)
            collar_weights(piece, collar_verts)
        dress(piece, name)
        # Skin surely under this piece is never seen.
        covered.update(i for i in range(len(world)) if owner[i] in bones and kit_part(name, world[i], owner[i], marks, -0.04))
    # The skin inside the shoes.
    covered.update(i for i in range(len(world)) if owner[i].startswith(("foot", "ball")) and world[i].z < marks["ankle"] + 0.01)
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if all(v.index in covered for v in f.verts)], context="FACES")
    bm.to_mesh(body.data)
    bm.free()
    # The shoes come with an ankle sock of their own; the kit's socks take its place.
    for shoe in [o for o in rig.children if o.type == "MESH" and "shoes" in o.name]:
        bm = bmesh.new()
        bm.from_mesh(shoe.data)
        inv = shoe.matrix_world.inverted()
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=inv @ Vector((0, 0, marks["ankle"] + 0.03)), plane_no=(inv.to_3x3() @ Vector((0, 0, 1))).normalized(), clear_outer=True)
        bm.to_mesh(shoe.data)
        bm.free()


def surface_weights(piece, body, tree, weights):
    """Skin a kit piece by where it lies, not by the body vertex it was cut from: each vertex
    takes the weights of the nearest point of the body's surface. Smoothing has moved the cloth
    away from its source; with its own weights the shirt and the shorts under it would then bend
    differently and pass through each other when the legs move."""
    mw = piece.matrix_world
    names = {g.index: g.name for g in body.vertex_groups}
    groups = {g.name: g for g in piece.vertex_groups}
    polys = body.data.polygons
    world = [body.matrix_world @ v.co for v in body.data.vertices]
    for v in piece.data.vertices:
        loc, _, face, _ = tree.find_nearest(mw @ v.co)
        if face is None:
            continue
        idx = polys[face].vertices[:]
        bary = interpolate.poly_3d_calc([world[i] for i in idx], loc)
        mix = {}
        for i, b in zip(idx, bary):
            for g, w in weights[i].items():
                mix[g] = mix.get(g, 0.0) + w * b
        for g in piece.vertex_groups:
            g.remove([v.index])
        for g, w in mix.items():
            if w > 1e-4 and names[g] in groups:
                groups[names[g]].add([v.index], w, "REPLACE")


def collar_weights(piece, verts):
    """The collar lies on the shoulders and moves with the upper back, not with the neck it stands
    round. By the nearest skin it took a third of its weight from the neck (and a little from the
    head): a player bent forward and looking up tipped the neck back against the spine, and that
    pushed the collar up behind it in a flap. Now the neck keeps COLLAR_NECK of its share, the head
    none; the rest goes to spine_03."""
    names = {g.index: g.name for g in piece.vertex_groups}
    groups = {g.name: g for g in piece.vertex_groups}
    if "spine_03" not in groups:
        return
    for i in verts:
        ws = {names[g.group]: g.weight for g in piece.data.vertices[i].groups if g.group in names}
        moved = ws.pop("Head", 0.0) + ws.pop("head", 0.0)
        if "neck_01" in ws:
            moved += ws["neck_01"] * (1.0 - COLLAR_NECK)
            ws["neck_01"] *= COLLAR_NECK
        if moved <= 0.0:
            continue
        ws["spine_03"] = ws.get("spine_03", 0.0) + moved
        for g in piece.vertex_groups:
            g.remove([i])
        for g, x in ws.items():
            if x > 1e-4 and g in groups:
                groups[g].add([i], x, "REPLACE")


def hem_weights(piece, marks):
    """The shirt's lower half hangs from the torso. Each of its vertices took the weights of the
    nearest skin (`surface_weights`), which over the backside and the hips is the thigh's: bending a
    leg then pulled single strips of the hem down and back, like torn tabs. So there a thigh moves
    the shirt at most HEM_THIGH (the rest goes to the pelvis), and the weights are averaged with
    the neighbours' a few times, so the hem moves as one piece."""
    mw = piece.matrix_world
    names = {g.index: g.name for g in piece.vertex_groups}
    groups = {g.name: g for g in piece.vertex_groups}
    if "pelvis" not in groups:
        return
    verts = piece.data.vertices
    low = [(mw @ v.co).z < marks["waist"] for v in verts]
    w = [{names[g.group]: g.weight for g in v.groups if g.group in names} for v in verts]
    for i, ws in enumerate(w):
        if not low[i]:
            continue
        thigh = sum(x for g, x in ws.items() if g.startswith("thigh"))
        if thigh > HEM_THIGH:
            k = HEM_THIGH / thigh
            for g in [g for g in ws if g.startswith("thigh")]:
                ws[g] *= k
            ws["pelvis"] = ws.get("pelvis", 0.0) + thigh - HEM_THIGH
    nb = [[] for _ in verts]
    for e in piece.data.edges:
        a, b = e.vertices
        nb[a].append(b)
        nb[b].append(a)
    for _ in range(HEM_BLUR):
        nxt = list(w)
        for i in range(len(verts)):
            if not low[i] or not nb[i]:
                continue
            mix = dict(w[i])
            for j in nb[i]:
                for g, x in w[j].items():
                    mix[g] = mix.get(g, 0.0) + x
            total = sum(mix.values())
            nxt[i] = {g: x / total for g, x in mix.items()} if total > 0 else w[i]
        w = nxt
    for i, ws in enumerate(w):
        if not low[i]:
            continue
        for g in piece.vertex_groups:
            g.remove([i])
        for g, x in ws.items():
            if x > 1e-4 and g in groups:
                groups[g].add([i], x, "REPLACE")


class NeckRing:
    """The shirt's neckline: where the cloth meets a cylinder round the middle of the neck, NECK_R
    wide and NECK_SCOOP wider at the throat, under a ceiling that keeps it up at the nape.
    Following the cloth, it runs over the shoulders at their own height."""

    def __init__(self, marks):
        self.a = marks["neck_centre"]
        self.axis = (marks["head"] - marks["neck"]).normalized()
        fwd = Vector((0, -1, 0))
        self.fwd = (fwd - self.axis * fwd.dot(self.axis)).normalized()

    def split(self, w):
        """Height along the neck, the radial offset, and how much it faces forward (-1..1)."""
        r = w - self.a
        h = r.dot(self.axis)
        rv = r - self.axis * h
        return h, rv, (rv.normalized().dot(self.fwd) if rv.length > 1e-6 else 0.0)

    def field(self, w):
        """Below zero inside the opening, zero on the neckline."""
        h, rv, f = self.split(w)
        # Inside the cylinder, or above the ceiling (low at the nape, rising to the front): the
        # collar then lies round the base of the neck instead of running down the back.
        cylinder = rv.length - NECK_R - NECK_SCOOP * max(0.0, f) ** 2 + NECK_NARROW * max(0.0, -f)
        ceiling = NECK_NAPE + NECK_RISE * max(0.0, f + 0.3) - h
        return max(min(cylinder, ceiling), NECK_LOW - h)


def iso_cut(bm, field):
    """Cut the mesh exactly along field == 0 (a function of local coordinates) and drop the part
    where it is below zero. Returns the vertices of the new edge."""
    val = {v: field(v.co) for v in bm.verts}
    new = set()
    for e in [e for e in bm.edges if (val[e.verts[0]] < 0) != (val[e.verts[1]] < 0)]:
        v0, v1 = e.verts
        t = val[v0] / (val[v0] - val[v1])
        co = v0.co.lerp(v1.co, t)
        _, nv = bmesh.utils.edge_split(e, v0, t)
        nv.co = co
        val[nv] = 0.0
        new.add(nv)
    for f in list(bm.faces):
        vs = [v for v in f.verts if v in new]
        if len(vs) == 2 and not any(e.other_vert(vs[0]) is vs[1] for e in vs[0].link_edges):
            bmesh.ops.connect_verts(bm, verts=vs)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if all(val[v] <= 0 for v in f.verts) and any(val[v] < 0 for v in f.verts)], context="FACES")
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    return {v for v in new if v.is_valid}


def inherit_src(bm, src, before):
    """The vertices a cut made (those not in `before`) belong to the body vertex of their nearest
    neighbour from before it. Blender averages the layer's numbers along the cut edge, which gives
    the number of some other vertex anywhere on the body: a bit of the shirt's new hem "of the upper
    arm" was then dropped by the sleeve's cut (a notch in the middle of the women's back, 4 cm high,
    and at the men's sides)."""
    for v in bm.verts:
        if v in before:
            continue
        near = [e.other_vert(v) for e in v.link_edges if e.other_vert(v) in before]
        if not near:
            near = [w for f in v.link_faces for w in f.verts if w in before]
        v[src] = min(near, key=lambda w: (w.co - v.co).length)[src] if near else -1


def cut_piece(bm, name, src, owner, marks, mw):
    """Straight ends: cut each opening with a plane and drop what lies beyond it. Returns the
    neckline's vertices (shirt)."""
    inv = mw.inverted()
    cut_edge = set()
    def plane(co, no, bones):
        geom = [f for f in bm.faces if any(owner[v[src]] in bones for v in f.verts if v[src] >= 0)]
        geom = list({e for f in geom for e in f.edges}) + geom + list({v for f in geom for v in f.verts})
        local_co = inv @ co
        local_no = (inv.to_3x3() @ no).normalized()
        before = set(bm.verts)
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=local_co, plane_no=local_no, clear_outer=True)
        inherit_src(bm, src, before)
    if name == "shirt":
        plane(Vector((0, 0, marks["hem"])), Vector((0, 0, -1)), {"pelvis", "spine_01", "spine_02", "spine_03", "thigh_l", "thigh_r"})
        # The neckline (see NeckRing), cut exactly.
        ring = NeckRing(marks)
        before = set(bm.verts)
        edge = iso_cut(bm, lambda co: ring.field(mw @ co))
        inherit_src(bm, src, before)
        print(f"neckline: {len(edge)} verts")
        cut_edge = edge
        for side in ("l", "r"):
            if KEEPER:
                a, b = marks[f"lowerarm_{side}"]
                plane(a + (b - a) * KEEPER_CUFF, (b - a).normalized(), {f"lowerarm_{side}"})
            else:
                a, b = marks[f"upperarm_{side}"]
                plane(a + (b - a) * SLEEVE, (b - a).normalized(), {f"upperarm_{side}"})
    elif name == "shorts" and UMPIRE:
        for side in ("l", "r"):
            a, b = marks[f"calf_{side}"]
            plane(a + (b - a) * HEM, (b - a).normalized(), {f"calf_{side}"})
    elif name == "shorts":
        for side in ("l", "r"):
            a, b = marks[f"thigh_{side}"]
            plane(a + (b - a) * LEG, (b - a).normalized(), {f"thigh_{side}"})
    elif name == "glove":
        for side in ("l", "r"):
            a, b = marks[f"lowerarm_{side}"]
            plane(a + (b - a) * 0.86, -(b - a).normalized(), {f"lowerarm_{side}"})
    elif name == "socks":
        for side in ("l", "r"):
            a, b = marks[f"calf_{side}"]
            plane(a + (b - a) * SOCK, -(b - a).normalized(), {f"calf_{side}"})
        # A straight lower edge, inside the shoe (whose top is cut at ankle + 3 cm).
        plane(Vector((0, 0, marks["ankle"] - 0.035)), Vector((0, 0, -1)), {"calf_l", "calf_r", "foot_l", "foot_r", "ball_l", "ball_r"})
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    return {v for v in cut_edge if v.is_valid}


def dress(piece, name):
    piece.data.materials.clear()
    mat = bpy.data.materials.new(f"kit_{name}")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.8
    piece.data.materials.append(mat)
    if name in ("shirt", "shorts"):
        for layer in [l for l in piece.data.uv_layers if l.name != "kit"]:
            piece.data.uv_layers.remove(layer)
        piece.data.uv_layers.active = piece.data.uv_layers["kit"]
    if name == "shirt":
        # A stand-in (Gantoise stripes); the game draws each team's own kit into this map.
        tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
        tex.image = stripes()
        mat.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        bsdf.inputs["Base Color"].default_value = (0.92, 0.92, 0.9, 1.0)


def stripes(n=10, size=256):
    """Light blue and white vertical stripes, n of each round the body."""
    img = bpy.data.images.new("kit_shirt", size, size)
    blue, white = (0.36, 0.62, 0.86, 1.0), (0.95, 0.95, 0.95, 1.0)
    row = []
    for x in range(size):
        row.extend(blue if int(x / size * n * 2) % 2 == 0 else white)
    pixels = []
    for y in range(size):  # rows from v = 0 up: stripes, blue sleeves, white collar
        v = (y + 0.5) / size
        pixels.extend(white * size if v >= COLLAR_V[0] else blue * size if v >= SLEEVE_V[0] else row)
    img.pixels = pixels
    img.pack()
    return img


# Where each part of the shirt lies in its texture (shared with src/render/kit.ts): the body round
# the bottom, the two sleeves above it, the collar on top.
TORSO_V = (0.0, 0.70)
SLEEVE_V = (0.72, 0.92)
COLLAR_V = (0.94, 1.0)


def round_u(co, centre):
    """Round the body: 0.25 is the middle of the front, 0.75 the middle of the back; the seam runs
    down the player's right side."""
    return (math.atan2(co.x - centre.x, -(co.y - centre.y)) / (2 * math.pi) + 0.25) % 1.0


def add_collar(bm, marks, mw, edge):
    """A polo collar on the neckline: a band standing up, then folded down flat over the shoulders,
    ending in two points at the front with a small opening between them."""
    inv = mw.inverted()
    neck = inv @ marks["neck_centre"]
    ring = NeckRing(marks)
    loop = [e for e in bm.edges if e.is_boundary and all(v in edge for v in e.verts)]
    print(f"collar: {len(loop)} edges on the neckline")
    up = (inv.to_3x3() @ ring.axis).normalized()
    fwd = inv.to_3x3() @ Vector((0, -1, 0))
    fwd = (fwd - up * fwd.dot(up)).normalized()
    side = up.cross(fwd).normalized()

    def facing(co):
        """1 at the middle of the front, -1 at the back; and how far to the side (metres)."""
        r = co - neck
        r -= up * r.dot(up)
        return r.normalized().dot(fwd), abs(r.dot(side))

    # The opening at the front, between the collar points.
    loop = [e for e in loop if not all(facing(v.co)[0] > 0 and facing(v.co)[1] < 0.014 for v in e.verts)]
    # The shirt as it is before the collar, for laying the fold on it.
    cloth = BVHTree.FromBMesh(bm)
    # A child's collar is smaller, as its neckline is (NECK_R, scaled in main).
    k = NECK_R / 0.085
    stand = bmesh.ops.extrude_edge_only(bm, edges=loop)["geom"]
    stand_verts = [g for g in stand if isinstance(g, bmesh.types.BMVert)]
    for v in stand_verts:
        inward = neck - v.co
        inward -= up * inward.dot(up)
        # Lower at the front, where the collar opens.
        v.co += up * (COLLAR_STAND - 0.006 * max(0.0, facing(v.co)[0])) * k + inward.normalized() * 0.003
    # The neckline is where the cut crossed the shirt's faces, unevenly spaced and a little
    # wavy: the band's top edge is evened out along the ring, or the collar's edge looks torn.
    along_ring(stand_verts, COLLAR_SMOOTH)
    top = set(stand_verts)
    rim = [g for g in stand if isinstance(g, bmesh.types.BMEdge) and all(v in top for v in g.verts)]
    fold = bmesh.ops.extrude_edge_only(bm, edges=rim)["geom"]
    fold_verts = [g for g in fold if isinstance(g, bmesh.types.BMVert)]
    # The cloth runs up the band and folds back down over it, so the side facing out on the band
    # faces the shirt on the fold: turned round, or the fold's top was shaded (and its occlusion
    # baked, player_ao.py) as if it looked into the body, a grey ring.
    bmesh.ops.reverse_faces(bm, faces=[g for g in fold if isinstance(g, bmesh.types.BMFace)])
    for v in fold_verts:
        out = v.co - neck
        out -= up * out.dot(up)
        f = facing(v.co)[0]
        # The points: only the last bit either side of the opening reaches down onto the chest.
        point = max(0.0, min(1.0, (f - 0.72) / 0.26)) ** 1.5
        # Folded over: out past the neckline and down below it, the points at the front longer.
        v.co += (out.normalized() * (COLLAR_FOLD + 0.012 * point) - up * (COLLAR_STAND + 0.012 + 0.025 * point)) * k
    along_ring(fold_verts, COLLAR_SMOOTH)
    # Its edge lies on the shirt. Placed by fixed offsets it stood off where the shoulders and
    # the back fall away from the neck faster than it does: a white flap in the air, its grey
    # underside showing.
    for v in fold_verts:
        loc, n, _, _ = cloth.find_nearest(v.co)
        if loc is not None:
            v.co = loc + n.normalized() * COLLAR_GAP
    bm.normal_update()
    return {"stand": set(stand_verts), "fold": set(fold_verts), "edge": edge}


def along_ring(verts, rounds):
    """Even out a ring of vertices along itself (each towards the middle of its two neighbours on
    the ring); the ends of an open ring stay where they are."""
    ring = set(verts)
    nbrs = {v: [e.other_vert(v) for e in v.link_edges if e.other_vert(v) in ring] for v in verts}
    for _ in range(rounds):
        moved = {v: (n[0].co + n[1].co) * 0.5 for v, n in nbrs.items() if len(n) == 2}
        for v, mid in moved.items():
            v.co = v.co.lerp(mid, 0.5)


def shorts_uv(bm, src, owner, marks, mw):
    """The shorts' UV map: the left leg in u 0..0.5, the right one in 0.5..1, each with the middle of
    its front at the centre of its half; v runs from the hem (0) up to the waistband (1)."""
    uvl = bm.loops.layers.uv.new("kit")

    def coords(v):
        w = mw @ v.co
        who = owner[v[src]] if v[src] >= 0 else ""
        side = who[-1] if who.startswith("thigh") else ("l" if w.x > 0 else "r")
        a, b = marks[f"thigh_{side}"]
        d = (b - a).normalized()
        fwd = Vector((0, -1, 0))
        fwd = (fwd - d * fwd.dot(d)).normalized()
        out = d.cross(fwd) if side == "l" else fwd.cross(d)
        p = w - a
        p -= d * p.dot(d)
        u = (math.atan2(p.dot(out), p.dot(fwd)) / (2 * math.pi) + 0.5) % 1.0
        hem = (a + (b - a) * LEG).z
        t = max(0.0, min(1.0, (w.z - hem) / (marks["waist"] - hem)))
        return (0.0 if side == "l" else 0.5), u, t

    for f in bm.faces:
        got = [coords(l.vert) for l in f.loops]
        lo = got[0][0]
        us = [g[1] for g in got]
        if max(us) - min(us) > 0.5:
            us = [u + 1.0 if u < 0.5 else u for u in us]
        for l, u, g in zip(f.loops, us, got):
            l[uvl].uv = (lo + 0.5 * u, g[2])


def kit_uv(bm, src, owner, marks, mw, collar):
    """The kit UV map (see TORSO_V, SLEEVE_V, COLLAR_V)."""
    uvl = bm.loops.layers.uv.new("kit")
    centre = marks["neck_centre"]
    span = marks["collar"] - marks["map_hem"]

    def part_of(v):
        if v in collar["stand"] or v in collar["fold"]:
            return "collar"
        who = owner[v[src]] if v[src] >= 0 else ""
        if who.startswith("lowerarm"):
            return "upperarm" + who[-2:]
        return who if who.startswith("upperarm") else "torso"

    def coords(v, part):
        """Where v lies in the given part of the map (a face is laid wholly in one part, so no
        face stretches across the gap between two)."""
        w = mw @ v.co
        if part == "collar":
            k = 1.0 if v in collar["fold"] else 0.5 if v in collar["stand"] else 0.0
            return round_u(w, centre), COLLAR_V[0] + (COLLAR_V[1] - COLLAR_V[0]) * k
        if part.startswith("upperarm"):
            # The keeper's long sleeve: the upper arm in the first half, the forearm in the second.
            who = owner[v[src]] if v[src] >= 0 else ""
            bone = who if who.startswith("lowerarm") and who[-1] == part[-1] else part
            a, b = marks[bone]
            d = (b - a).normalized()
            ref = (Vector((0, 0, 1)) - d * d.z).normalized()
            p = w - a
            p -= d * p.dot(d)
            ang = math.atan2(p.dot(d.cross(ref)), p.dot(ref))
            u = (0.0 if part.endswith("_l") else 0.5) + 0.5 * ((ang / (2 * math.pi) + 0.5) % 1.0)
            if bone != part:
                t = 0.5 + 0.5 * max(0.0, min(1.0, along(w, marks[bone]) / KEEPER_CUFF))
            elif KEEPER:
                t = 0.5 * max(0.0, min(1.0, along(w, marks[part])))
            else:
                t = max(0.0, min(1.0, along(w, marks[part]) / SLEEVE))
            return u, SLEEVE_V[0] + (SLEEVE_V[1] - SLEEVE_V[0]) * t
        t = max(0.0, min(1.0, (w.z - marks["map_hem"]) / span))
        return round_u(w, centre), TORSO_V[0] + (TORSO_V[1] - TORSO_V[0]) * t

    edge = [(round_u(mw @ v.co, centre), coords(v, "torso")[1]) for v in collar["edge"] if v.is_valid]
    for name, at in (("front", 0.25), ("side", 0.5), ("back", 0.75)):
        vs = [v for u, v in edge if abs(u - at) < 0.03]
        if vs:
            print(f"neckline {name}: v {min(vs):.3f}..{max(vs):.3f}")
    for f in bm.faces:
        parts = [part_of(l.vert) for l in f.loops]
        # The collar wins at the neckline, otherwise the part most of the corners belong to.
        part = "collar" if "collar" in parts else max(set(parts), key=parts.count)
        got = [coords(l.vert, part) for l in f.loops]
        us = [g[0] for g in got]
        lo, hi = (0.5, 1.0) if part.endswith("_r") else (0.0, 0.5) if part.startswith("upperarm") else (0.0, 1.0)
        width = hi - lo
        if max(us) - min(us) > width / 2:
            us = [u + width if u < lo + width / 2 else u for u in us]
        for l, u, g in zip(f.loops, us, got):
            l[uvl].uv = (u, g[1])


def pixels(img):
    import numpy as np
    px = np.empty(len(img.pixels), np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(-1, 4)


def replace_image(img, px, name):
    """A new (generated) image with these pixels: the exporter encodes it from memory instead of
    copying the original file."""
    out = bpy.data.images.new(name, img.size[0], img.size[1], alpha=True)
    out.pixels.foreach_set(px.ravel())
    out.update()
    for mat in bpy.data.materials:
        if mat.node_tree:
            for n in mat.node_tree.nodes:
                if n.type == "TEX_IMAGE" and n.image == img:
                    n.image = out
    return out


def colour_images(o):
    """The colour (sRGB) images of an object's materials."""
    for slot in o.material_slots:
        if slot.material and slot.material.node_tree:
            for n in slot.material.node_tree.nodes:
                if n.type == "TEX_IMAGE" and n.image and n.image.colorspace_settings.name == "sRGB":
                    yield n.image


def grey_hair(rig, kind):
    """Hair and eyebrows in grey (averaging 0.75 where there is hair), so the game can colour them
    for each player: its colour times this grey."""
    density = dict(KINDS[kind]["eyebrows"])
    done = set()
    for o in rig.children:
        if o.type != "MESH" or not (o.name.startswith("hair_") or "eyebrow" in o.name):
            continue
        for img in list(colour_images(o)):
            if img.name in done:
                continue
            px = pixels(img)
            if "eyebrow" in o.name:
                # The brows: one even grey, the strands are in the alpha alone. Their maps are
                # nearly black (a mean of 0.01-0.04), so brought up to 0.75 like the hair most
                # strands came out white and the faint ones stayed black: drawn blended, those
                # gave every brow a dark rim and dark strands, whatever the player's colour.
                # Drawn blended over the skin, MakeHuman's soft strands came out faint (the
                # men's nearly gone at a few metres): their cover made denser, 1 - (1 - a)^k.
                k = next((d for b, d in density.items() if b in o.name), 1.0)
                px[:, 0] = px[:, 1] = px[:, 2] = 0.75
                px[:, 3] = 1 - (1 - px[:, 3]) ** k
                done.add(replace_image(img, px, img.name + "_grey").name)
                continue
            lum = px[:, :3] @ [0.3, 0.59, 0.11]
            hair = px[:, 3] > 0.5
            mean = float(lum[hair].mean() if hair.any() else lum.mean())
            g = (lum * (0.75 / max(mean, 1e-3))).clip(0, 1)
            px[:, 0] = px[:, 1] = px[:, 2] = g
            done.add(replace_image(img, px, img.name + "_grey").name)


def skin_base(rig, body):
    """The colour (sRGB hex) the skin map averages out to: the game tints it per player
    relative to this."""
    img = next(colour_images(body))
    px = pixels(img)
    keep = (px[:, 3] > 0.5) & (px[:, :3].sum(axis=1) > 0.3)
    mean = px[keep, :3].mean(axis=0)
    rig["skin_base"] = "#" + "".join(f"{round(float(c) * 255):02x}" for c in mean)
    print("skin base", rig["skin_base"])


def _shift(a, dx, dy):
    """`a` moved by (dx, dy) pixels (wrapping round: the maps' borders are empty)."""
    import numpy as np
    out = np.roll(np.roll(a, dy, axis=0), dx, axis=1)
    return out


def _blur(a, r):
    """A box blur of radius r (pixels), wrapping round (fine for these maps' empty borders)."""
    import numpy as np
    k = 2 * r + 1
    c = np.cumsum(np.pad(a, ((0, 0), (r + 1, r)), mode="wrap"), axis=1)
    a = (c[:, k:] - c[:, :-k]) / k
    c = np.cumsum(np.pad(a, ((r + 1, r), (0, 0)), mode="wrap"), axis=0)
    return (c[k:, :] - c[:-k, :]) / k


def _front_edge_uvs(o, rig):
    """The UVs (pixels later) of a hair mesh's open edge along the forehead and temples: where the
    hair stops at the front, which MakeHuman's caps draw as one hard line."""
    marks = rig["face"]
    eye_z = marks["eye_l"][2]
    yc = marks["head"][1]
    mw = o.matrix_world
    bm = bmesh.new()
    bm.from_mesh(o.data)
    uvl = bm.loops.layers.uv.active
    out = []
    for v in bm.verts:
        if not v.is_boundary:
            continue
        p = mw @ v.co
        phi = abs(math.degrees(math.atan2(p.x, -(p.y - yc))))
        if phi < 65 and p.z > eye_z + 0.01:
            out.extend(tuple(l[uvl].uv) for l in v.link_loops)
    bm.free()
    return out


def soft_hairline(rig):
    """The men's caps (short hair, parted, curly) end on the forehead in one hard line with notches
    where the mesh's edge runs: in the hair's map, near that edge, the alpha (the game cuts the
    hair off at a half, softened by the multisampling) frays out over a few millimetres, unevenly,
    so the edge breaks up into tufts and single hairs, over the skin's own hairline (faces.py
    hair_masks and hair_grain)."""
    import numpy as np

    rng = np.random.default_rng(5)
    for style in ("hair_parted", "hair_buzzed", "hair_curly"):
        o = bpy.data.objects.get(style)
        if not o:
            continue
        uvs = _front_edge_uvs(o, rig)
        img = next(colour_images(o), None)
        if img is None or not uvs:
            continue
        w, h = img.size
        px = pixels(img).reshape(h, w, 4).copy()
        a = px[:, :, 3]
        # How far into the hair (pixels, up to D): erode the alpha's inside step by step.
        D = max(6, round(w * 0.022))
        inside = a > 0.5
        dist = np.zeros((h, w), np.float32)
        cur = inside.copy()
        for _ in range(D):
            dist += cur
            cur = cur & _shift(cur, 1, 0) & _shift(cur, -1, 0) & _shift(cur, 0, 1) & _shift(cur, 0, -1)
        # Near the front edge only (the other edges, round the ears and the nape, are fine).
        near = np.zeros((h, w), np.float32)
        yy, xx = np.mgrid[0:h, 0:w]
        R = 3 * D
        for u, v in uvs:
            cx, cy = u * w, v * h
            x0, x1 = max(int(cx - R), 0), min(int(cx + R) + 1, w)
            y0, y1 = max(int(cy - R), 0), min(int(cy + R) + 1, h)
            d = np.hypot(xx[y0:y1, x0:x1] - cx, yy[y0:y1, x0:x1] - cy)
            near[y0:y1, x0:x1] = np.maximum(near[y0:y1, x0:x1], np.clip(1.5 - d / R * 1.5, 0, 1))
        # Uneven: tufts (a few pixels wide) and single hairs (one pixel) reach out differently far.
        tufts = _blur(rng.random((h, w)).astype(np.float32), max(1, D // 4))
        tufts = (tufts - tufts.mean()) / max(tufts.std(), 1e-3)
        hairs = rng.random((h, w)).astype(np.float32)
        t = dist / D + 0.12 * tufts + 0.45 * (hairs - 0.5) - 0.25
        fray = np.clip(t * 1.6, 0, 1)
        px[:, :, 3] = a * (1 - near + near * fray)
        replace_image(img, px, img.name + "_frayed")
        print(f"  soft hairline on {style}: {len(uvs)} edge points, {D} px")


def curl_weave(rig):
    """The curly hair's (MakeHuman's afro01) outer shell has a regular woven pattern in its map,
    which read as a knitted cap. That part of the map is painted over with curls cut from the
    map's own strip of curls (its bottom), at random places, turns and sizes, so no pattern repeats."""
    import numpy as np

    o = bpy.data.objects.get("hair_curly")
    if not o:
        return
    img = next(colour_images(o), None)
    if img is None:
        return
    w, h = img.size
    px = pixels(img).reshape(h, w, 4).copy()
    rng = np.random.default_rng(3)
    # (Blender's rows run bottom-up.) The woven shell: the top right of the map; the curls: the
    # strip along the bottom.
    y0, x0 = int(h * 0.40), int(w * 0.64)
    region = px[y0:, x0:]
    foot = _blur((region[:, :, 3] > 0.02).astype(np.float32), max(2, w // 64)) > 0.25
    mean_a = float(region[:, :, 3][foot].mean())
    src = px[int(h * 0.02):int(h * 0.27), :]
    out = np.zeros_like(region)
    rh, rw = region.shape[:2]
    p = max(16, w // 10)
    # Each patch fades out towards its rim (no square edges).
    yy, xx = (np.mgrid[0:p, 0:p] + 0.5) / p * 2 - 1
    window = np.clip((1 - np.hypot(xx, yy)) * 2.5, 0, 1)[:, :, None]
    while out[:, :, 3][foot].mean() < mean_a:
        sy = rng.integers(0, src.shape[0] - p)
        sx = rng.integers(0, src.shape[1] - p)
        patch = src[sy:sy + p, sx:sx + p]
        patch = np.rot90(patch, rng.integers(0, 4))
        if rng.random() < 0.5:
            patch = patch[:, ::-1]
        ty = rng.integers(-p // 2, rh - p // 2)
        tx = rng.integers(-p // 2, rw - p // 2)
        a0, a1 = max(ty, 0), min(ty + p, rh)
        b0, b1 = max(tx, 0), min(tx + p, rw)
        if a1 <= a0 or b1 <= b0:
            continue
        pt = patch[a0 - ty:a1 - ty, b0 - tx:b1 - tx]
        al = pt[:, :, 3:4] * window[a0 - ty:a1 - ty, b0 - tx:b1 - tx]
        dst = out[a0:a1, b0:b1]
        dst[:, :, :3] = dst[:, :, :3] * (1 - al) + pt[:, :, :3] * al
        dst[:, :, 3:4] = dst[:, :, 3:4] + al * (1 - dst[:, :, 3:4])
    out[:, :, 3] *= foot
    out[:, :, :3] = np.where(foot[:, :, None], out[:, :, :3], region[:, :, :3])
    px[y0:, x0:] = out
    replace_image(img, px, img.name + "_curls")
    print(f"  curls: the woven shell repainted (alpha {mean_a:.2f})")


def hair_volume(rig):
    """MakeHuman's men's caps lie close on the skull; the club's men wear their hair fuller (a
    quiff, curls). The caps pushed out: most on the crown and above the forehead, nothing at the
    hairline and round the ears and the nape, so the edges stay on the skin. The curly cap
    unevenly too (lumps of about 3 cm), so its outline is no longer a smooth cap. Every shape key
    the same (the face shapes, faces.apply, stay as they are)."""
    import numpy as np

    marks = rig["face"]
    eye_z = marks["eye_l"][2]
    yc = marks["head"][1]
    centre = Vector((0.0, yc, eye_z + 0.02))
    rng = np.random.default_rng(9)
    # A smooth random field: a handful of waves in random directions.
    k = rng.normal(size=(12, 3))
    k = k / np.linalg.norm(k, axis=1, keepdims=True) * rng.uniform(140, 260, size=(12, 1))
    ph = rng.uniform(0, 2 * np.pi, 12)
    # style: (push on top (m), lumps (m))
    for style, (top, lumpy) in {"hair_parted": (0.010, 0.0), "hair_curly": (0.012, 0.006)}.items():
        o = bpy.data.objects.get(style)
        if not o:
            continue
        mw = o.matrix_world
        inv = mw.inverted().to_3x3()
        offs = []
        for v in o.data.vertices:
            p = mw @ v.co
            d = p - centre
            if d.length < 1e-6:
                offs.append(Vector())
                continue
            n = d.normalized()
            lumps = float(np.mean(np.sin(k @ np.array(tuple(p)) + ph))) * 2.2
            # From nothing at the hairline (the forehead's, the temples', over the ears) to full
            # 6 cm higher; at the back less (the hair lies flatter at the nape).
            phi = abs(math.degrees(math.atan2(p.x, -(p.y - yc))))
            base = eye_z + faces._interp([(0, 0.05), (60, 0.03), (90, 0.015)], phi)
            up = min(1.0, max(0.0, (p.z - base) / 0.06))
            back = 1.0 - 0.5 * min(1.0, max(0.0, (p.y - yc) / 0.08))
            offs.append(inv @ (n * (top + lumpy * lumps) * up * up * (3 - 2 * up) * back))
        keys = o.data.shape_keys.key_blocks if o.data.shape_keys else None
        for kb in keys or []:
            for d, off in zip(kb.data, offs):
                d.co = d.co + off
        for i, (v, off) in enumerate(zip(o.data.vertices, offs)):
            v.co = keys[0].data[i].co if keys else v.co + off
        print(f"  hair volume on {style}: {len(offs)} vertices")


def add_knots(rig):
    """Buns: a knot of hair high on the crown (as the club's players wear it) on the slicked-back cap (one, or two side by
    side), carried by the head. Plain meshes: the game colours them like the hair."""
    cap = bpy.data.objects.get("hair_bun")
    if not cap:
        return
    cw = [cap.matrix_world @ v.co for v in cap.data.vertices]
    top = max(c.z for c in cw)
    back = max(c.y for c in cw)
    for name, spots, r in (("hair_bun_knot", [(0.0, back - 0.07, top - 0.012)], 0.042), ("hair_buns_knots", [(-0.05, back - 0.045, top - 0.045), (0.05, back - 0.045, top - 0.045)], 0.034)):
        bm = bmesh.new()
        for x, y, z in spots:
            geom = bmesh.ops.create_uvsphere(bm, u_segments=14, v_segments=9, radius=r)
            for v in geom["verts"]:
                v.co = Vector((v.co.x, v.co.y * 0.85, v.co.z * 0.8)) + Vector((x, y, z))
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        for f in me.polygons:
            f.use_smooth = True
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        ob.parent = rig
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
        tex.image = strands()
        mat.node_tree.links.new(tex.outputs["Color"], mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
        me.materials.append(mat)
        uv = me.uv_layers.new(name="UVMap")
        for poly in me.polygons:
            for li in poly.loop_indices:
                co = me.vertices[me.loops[li].vertex_index].co - Vector(spots[0] if len(spots) == 1 or me.vertices[me.loops[li].vertex_index].co.x < 0 else spots[1])
                uv.data[li].uv = ((math.atan2(co.x, co.y) / (2 * math.pi)) % 1.0, 0.5 + math.atan2(co.z, Vector((co.x, co.y)).length) / math.pi)
        ob.vertex_groups.new(name="Head").add(list(range(len(me.vertices))), 1.0, "REPLACE")
        ob.modifiers.new("Armature", "ARMATURE").object = rig


def strands(size=128):
    """Grey hair strands running pole to pole (averaging 0.75 like the hair maps), for the knots."""
    import numpy as np
    img = bpy.data.images.get("knot_strands")
    if img:
        return img
    rng = np.random.default_rng(7)
    cols = 0.75 + 0.16 * (np.convolve(rng.standard_normal(size + 4), np.ones(3) / 3, "same")[:size])
    px = np.ones((size, size, 4), np.float32)
    g = cols[None, :] * (0.94 + 0.06 * rng.random((size, size)))
    px[:, :, 0] = px[:, :, 1] = px[:, :, 2] = g.clip(0, 1)
    img = bpy.data.images.new("knot_strands", size, size)
    img.pixels.foreach_set(px.ravel())
    img.pack()
    return img


def add_skirt(rig, body):
    """Women's skirt: rings from the waist to the hem, each just outside the body's own slice at
    that height (snug at the waist, then hanging straight over hips and thighs), with fine pleats.
    Carried by the pelvis, the thighs taking over towards the hem as the legs move."""
    pelvis = bone_frame(rig, "pelvis")[0]
    waist = bone_frame(rig, "spine_01")[0].z - 0.03
    thigh = bone_frame(rig, "thigh_l")
    calf = bone_frame(rig, "calf_l")[0]
    hem = calf.z + (thigh[0].z - calf.z) * 0.6
    mw = body.matrix_world
    ws = [mw @ v.co for v in body.data.vertices]
    # The skin under the shorts and the shirt is gone by now (make_kit): measured there, the top
    # half of the skirt had no width and closed into a point in front, and the bottom half's top
    # stood out round the hips as a flat ring. The shorts lie on the skin there: measure them too.
    shorts = bpy.data.objects.get("kit_shorts")
    if shorts:
        ws += [shorts.matrix_world @ v.co for v in shorts.data.vertices]
    centre_y = sum(w.y for w in ws if abs(w.z - pelvis.z) < 0.02) / max(1, sum(1 for w in ws if abs(w.z - pelvis.z) < 0.02))
    around, rows = 48, 10
    heights = [waist + (hem - waist) * k / (rows - 1) for k in range(rows)]
    # Under the shirt (down to its hem, as in make_kit) the skirt lies close on the
    # body and moves with the pelvis alone, flaring out only below it: a full skirt up there came
    # through the shirt's hem in ragged bits when the hips bent.
    shirt_hem = pelvis.z - HEM_BELOW_PELVIS

    def loose(z):
        return max(0.0, min(1.0, (shirt_hem - z) / HEM_TUCK))
    radii = []
    for z in heights:
        r = [0.0] * around
        for w in ws:
            if abs(w.z - z) < 0.012 and abs(w.x) < 0.3:
                a = math.atan2(w.x, -(w.y - centre_y))
                i = int((a / (2 * math.pi)) % 1.0 * around) % around
                r[i] = max(r[i], math.hypot(w.x, w.y - centre_y))
        # Fill empty bins and smooth round the ring.
        for _ in range(3):
            r = [max(r[i], (r[i - 1] + r[(i + 1) % around]) / 2) for i in range(around)]
        r = [(r[i - 1] + 2 * r[i] + r[(i + 1) % around]) / 4 for i in range(around)]
        radii.append(r)
    # Hanging cloth never narrows on the way down.
    for k in range(1, rows):
        radii[k] = [max(radii[k][i], radii[k - 1][i]) for i in range(around)]
    bm = bmesh.new()
    grid = []
    for k, z in enumerate(heights):
        row = []
        for i in range(around):
            a = i / around * 2 * math.pi
            pleat = 0.004 * math.sin(a * 24) * (k / (rows - 1))
            r = radii[k][i] + 0.006 + loose(z) * (0.006 + 0.012 * k / (rows - 1) + pleat)
            row.append(bm.verts.new((math.sin(a) * r, centre_y - math.cos(a) * r, z)))
        grid.append(row)
    for k in range(rows - 1):
        for i in range(around):
            bm.faces.new((grid[k][i], grid[k + 1][i], grid[k + 1][(i + 1) % around], grid[k][(i + 1) % around]))
    bm.normal_update()
    me = bpy.data.meshes.new("kit_skirt")
    bm.to_mesh(me)
    bm.free()
    for f in me.polygons:
        f.use_smooth = True
    ob = bpy.data.objects.new("kit_skirt", me)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = rig
    mat = bpy.data.materials.new("kit_skirt")
    mat.use_nodes = True
    me.materials.append(mat)
    groups = {n: ob.vertex_groups.new(name=n) for n in ("pelvis", "thigh_l", "thigh_r")}
    for v in me.vertices:
        down = (waist - v.co.z) / (waist - hem)
        leg = max(0.0, down) ** 1.5 * 0.6 * loose(v.co.z)
        sx = max(-1.0, min(1.0, v.co.x / 0.15))
        wl, wr = leg * (0.5 + 0.5 * sx), leg * (0.5 - 0.5 * sx)
        groups["pelvis"].add([v.index], 1 - wl - wr, "REPLACE")
        groups["thigh_l"].add([v.index], wl, "REPLACE")
        groups["thigh_r"].add([v.index], wr, "REPLACE")
    ob.modifiers.new("Armature", "ARMATURE").object = rig
    print(f"  skirt: waist {waist:.2f} m, hem {hem:.2f} m")


def add_beards(rig, body):
    """Beard and moustache: the face skin there, lifted a hair's breadth and with a soft edge
    (vertex alpha). The game shows the player's own (a faint full beard is stubble). Laid out
    between the chin (0) and the eyes (1) found by `face_marks`."""
    f = rig["face"]
    chin = Vector(f["jaw"])
    eyes = (Vector(f["eye_l"]) + Vector(f["eye_r"])) / 2
    span = eyes.z - chin.z
    mw = body.matrix_world

    # Measured on the face's profile (t from the chin up): lips 0.14..0.41, the strip under the
    # nose 0.41..0.49, the nose from 0.49; under the chin the jaw meets the neck at about -0.27.
    def beard(w):
        """How far inside the beard (metres; below zero: outside)."""
        t = (w.z - chin.z) / span
        side = max(0.0, abs(w.x) - 0.03)
        top = min(0.48 + 0.55 * side / 0.04, 0.95)
        low = -0.27 + 2.5 * side
        m = min((top - t) * span, (t - low) * span, -0.065 - w.y)
        # Not on the lips.
        lips = min(0.026 - abs(w.x), (t - 0.13) * span, (0.41 - t) * span, eyes.y + 0.012 - w.y)
        return min(m, -lips) if lips > 0 else m

    def moustache(w):
        t = (w.z - chin.z) / span
        return min(0.034 - abs(w.x), (t - 0.39) * span, (0.5 - t) * span, eyes.y + 0.015 - w.y)

    if os.environ.get("FACE_PROFILE"):
        ws = [mw @ v.co for v in body.data.vertices]
        for k in range(-8, 30):
            z0 = chin.z + k * 0.004
            ys = [w.y for w in ws if abs(w.x) < 0.006 and z0 <= w.z < z0 + 0.004 and w.y < -0.06]
            if ys:
                print(f"profile z {z0:.3f} t {(z0 - chin.z) / span:+.2f}: front y {min(ys):.3f}")
    for name, inside in (("beard_full", beard), ("beard_moustache", moustache)):
        piece = body.copy()
        piece.data = body.data.copy()
        piece.name = name
        bpy.context.scene.collection.objects.link(piece)
        bm = bmesh.new()
        bm.from_mesh(piece.data)
        depth = bm.verts.layers.float.new("depth")
        for v in bm.verts:
            v[depth] = inside(mw @ v.co)
        bmesh.ops.delete(bm, geom=[fc for fc in bm.faces if not all(v[depth] > -0.004 for v in fc.verts)], context="FACES")
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
        bm.normal_update()
        col = bm.verts.layers.float_color.new("Col")
        for v in bm.verts:
            v.co += v.normal * 0.0012
            a = max(0.0, min(1.0, (v[depth] + 0.004) / 0.01))
            v[col] = (1.0, 1.0, 1.0, a)
        bm.to_mesh(piece.data)
        bm.free()
        piece.data.materials.clear()
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        piece.data.materials.append(mat)
        for layer in list(piece.data.uv_layers):
            piece.data.uv_layers.remove(layer)
        piece.data.color_attributes.active_color = piece.data.color_attributes["Col"]
        print(f"  {name}: {len(piece.data.polygons)} faces")


def rigid(rig, name, bm, bone, mat_name=None):
    """A mesh carried whole by one bone."""
    # (Laid out along the bones' axes, a part may have come out inside out.)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for f in me.polygons:
        f.use_smooth = True
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = rig
    mat = bpy.data.materials.new(mat_name or name)
    mat.use_nodes = True
    me.materials.append(mat)
    ob.vertex_groups.new(name=bone).add(list(range(len(me.vertices))), 1.0, "REPLACE")
    ob.modifiers.new("Armature", "ARMATURE").object = rig
    return ob


def slices(pts, axis_a, d, side, fwd, stations, half=0.025, bins=24):
    """For each station (metres along d from axis_a): the skin's radial extent per angle bin round
    the axis (angle 0 = fwd, positive towards side), or None where the slice is empty."""
    out = []
    for at in stations:
        rad = [0.0] * bins
        for p in pts:
            r = p - axis_a
            if abs(r.dot(d) - at) > half:
                continue
            x, y = r.dot(side), r.dot(fwd)
            k = int(((math.atan2(x, y) / (2 * math.pi)) % 1.0) * bins) % bins
            rad[k] = max(rad[k], math.hypot(x, y))
        out.append(rad)
    return out


def sweep(bm, rings, cap=True):
    """Quads between consecutive closed loops of vertices; the two ends closed with a face."""
    for r0, r1 in zip(rings, rings[1:]):
        n = len(r0)
        for k in range(n):
            bm.faces.new((r0[k], r0[(k + 1) % n], r1[(k + 1) % n], r1[k]))
    if cap:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])


def add_leg_guards(rig, body):
    """Foam leg guards: wide, flat-fronted pads from the top of the foot to well above the knee,
    wrapping round the front and the sides of the leg (the back of the calf stays open), with
    grooves down the front panels. Carried by the calf, the top by the thigh too."""
    bones = set(rig.data.bones.keys())
    groups = {g.index: g.name for g in body.vertex_groups if g.name in bones}
    mw = body.matrix_world
    for sd in ("l", "r"):
        a, b = bone_frame(rig, f"calf_{sd}")
        length = (b - a).length
        d = (b - a).normalized()
        fwd = (Vector((0, -1, 0)) - d * -d.y).normalized()
        side = d.cross(fwd).normalized()
        leg = [mw @ v.co for v in body.data.vertices if any(groups.get(g.group, "") in (f"calf_{sd}", f"thigh_{sd}") and g.weight > 0.3 for g in v.groups)]
        # (Slimmer junior guards still reach as far over the knee.)
        top, bottom = -0.2 * max(GEAR, 0.85), length * 0.9
        stations = [top + (bottom - top) * i / 15 for i in range(16)]
        rads = slices(leg, a, d, side, fwd, stations)
        n = len(stations)
        for i, rad in enumerate(rads):
            fill = [r for r in rad if r > 0]
            base = max(fill) if fill else 0.06
            rads[i] = [r if r > 0 else base for r in rad]

        def inner_of(rad, alpha):
            k = int(((alpha / (2 * math.pi)) % 1.0) * len(rad)) % len(rad)
            return max(rad[k], rad[k - 1], rad[(k + 1) % len(rad)]) + 0.006
        # The pad's own outline is smooth (moulded foam): its width and depth change gently down
        # the leg, never following every bulge of it.
        fronts = [inner_of(r, 0.0) for r in rads]
        wides = [max(inner_of(r, math.pi / 2), inner_of(r, -math.pi / 2)) for r in rads]
        def smooth(xs, k=3):
            return [max(xs[max(0, i - k):i + k + 1]) * 0.5 + sum(xs[max(0, i - k):i + k + 1]) / len(xs[max(0, i - k):i + k + 1]) * 0.5 for i in range(len(xs))]
        fronts, wides = smooth(fronts), smooth(wides)
        bm = bmesh.new()
        rings = []
        for i, (at, rad) in enumerate(zip(stations, rads)):
            inner = lambda alpha: inner_of(rad, alpha)
            t = i / (n - 1)
            # A little wider at the knee, rounded off at both ends.
            ends = math.sin(math.pi * (0.06 + 0.88 * t)) ** 0.25
            half_w = (wides[i] + (0.035 + 0.015 * (1 - t)) * GEAR) * (0.9 + 0.1 * ends)
            depth = fronts[i] + (0.04 + 0.012 * (1 - t)) * GEAR * ends
            loop = []
            arc = [math.radians(-112 + 224 * k / 40) for k in range(41)]
            centre = a + d * at
            for alpha in arc:
                # A rounded-rectangle front (superellipse), grooves down its face.
                c, s_ = math.cos(alpha), math.sin(alpha)
                e = 0.45
                x = half_w * math.copysign(abs(s_) ** e, s_)
                y = depth * math.copysign(abs(c) ** e, c)
                groove = sum(math.exp(-((math.degrees(alpha) - g) / 4.0) ** 2) for g in (-48, -16, 16, 48))
                y -= 0.007 * groove * max(0.0, c)
                r = inner(alpha) + 0.012
                if math.hypot(x, y) < r:
                    x, y = r * s_, r * c
                loop.append(bm.verts.new(centre + side * x + fwd * y))
            for alpha in reversed(arc):
                r = inner(alpha)
                loop.append(bm.verts.new(centre + side * (r * math.sin(alpha)) + fwd * (r * math.cos(alpha))))
            rings.append(loop)
        sweep(bm, rings)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        me = bpy.data.meshes.new(f"gear_legguard_{sd}")
        bm.to_mesh(me)
        bm.free()
        ob = bpy.data.objects.new(me.name, me)
        bpy.context.scene.collection.objects.link(ob)
        ob.parent = rig
        for f in me.polygons:
            f.use_smooth = True
        mat = bpy.data.materials.new(me.name)
        mat.use_nodes = True
        me.materials.append(mat)
        gc, gt = ob.vertex_groups.new(name=f"calf_{sd}"), ob.vertex_groups.new(name=f"thigh_{sd}")
        for v in me.vertices:
            above = -(v.co - a).dot(d)  # metres above the knee
            wt = max(0.0, min(1.0, (above - 0.02) / 0.12))
            gt.add([v.index], wt, "REPLACE")
            gc.add([v.index], 1.0 - wt, "REPLACE")
        ob.modifiers.new("Armature", "ARMATURE").object = rig


def add_kickers(rig, body):
    """Kickers: rounded foam boots over the shoes, flat on the ground, following the foot's
    outline (toes and all hidden inside), carried by the foot."""
    bones = set(rig.data.bones.keys())
    groups = {g.index: g.name for g in body.vertex_groups if g.name in bones}
    mw = body.matrix_world
    ankle = bone_frame(rig, "foot_l")[0].z
    for sd in ("l", "r"):
        heel_a = bone_frame(rig, f"foot_{sd}")[0]
        toe = bone_frame(rig, f"ball_{sd}")[1]
        fwd = Vector((toe.x - heel_a.x, toe.y - heel_a.y, 0)).normalized()
        side = fwd.cross(Vector((0, 0, 1))).normalized()
        foot = [mw @ v.co for v in body.data.vertices if v.co.z < ankle + 0.04 and any(groups.get(g.group, "").endswith(f"_{sd}") and groups.get(g.group, "").startswith(("foot", "ball", "calf")) and g.weight > 0.3 for g in v.groups)]
        f0 = min((p - heel_a).dot(fwd) for p in foot)
        f1 = max((p - heel_a).dot(fwd) for p in foot)
        stations = [f0 - 0.025 + (f1 - f0 + 0.07) * i / 13 for i in range(14)]
        prof = []
        for at in stations:
            sl = [p for p in foot if abs((p - heel_a).dot(fwd) - at) < 0.022]
            if not sl:
                sl = foot
            xs = [(p - heel_a).dot(side) for p in sl]
            prof.append(((min(xs) + max(xs)) / 2, (max(xs) - min(xs)) / 2, max(p.z for p in sl)))
        # Smooth the outline along the foot.
        prof = [tuple(sum(q[c] for q in prof[max(0, i - 1):i + 2]) / len(prof[max(0, i - 1):i + 2]) for c in range(3)) for i in range(len(prof))]
        bm = bmesh.new()
        rings = []
        n = len(stations)
        for i, (at, (mid, half, top)) in enumerate(zip(stations, prof)):
            ends = math.sin(math.pi * (0.08 + 0.84 * i / (n - 1))) ** 0.35
            half_w = (half + 0.034 * GEAR) * ends
            h_top = (top + 0.045 * GEAR) * (0.55 + 0.45 * ends)
            zc = (h_top + 0.006) / 2
            hz = (h_top - 0.006) / 2 * ends + 0.002
            centre = heel_a + fwd * at + side * mid
            loop = []
            for k in range(28):
                th = 2 * math.pi * k / 28
                c, s_ = math.cos(th), math.sin(th)
                e = 0.4
                x = half_w * math.copysign(abs(c) ** e, c)
                z = zc + hz * math.copysign(abs(s_) ** e, s_)
                loop.append(bm.verts.new(Vector((centre.x, centre.y, 0)) + side * x + Vector((0, 0, max(0.006, z)))))
            rings.append(loop)
        sweep(bm, rings)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        rigid(rig, f"gear_kicker_{sd}", bm, f"foot_{sd}")


def add_blocker(rig):
    """The left hand's blocker: a broad, flat padded board on the back of the gloved hand, longer
    than the hand and reaching past the wrist, with a raised rim round its face."""
    a, b = bone_frame(rig, "hand_l")
    tip = bone_frame(rig, "middle_01_l")[1]
    d = (tip - a).normalized()
    # In the rest pose the palms face the thighs: the back of the left hand faces outwards (+x).
    out = (Vector((1, 0, 0)) - d * d.x).normalized()
    across = d.cross(out).normalized()
    centre = a + d * 0.08 * GEAR + out * 0.058 * GEAR
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.18, segments=3, affect="EDGES")
    for v in bm.verts:
        x, y, z = v.co
        v.co = centre + (d * (x * 0.34) + across * (y * 0.21) + out * (z * 0.065)) * GEAR
    # The rim: a second, thinner board standing on its face.
    rim = bmesh.new()
    bmesh.ops.create_cube(rim, size=1.0)
    bmesh.ops.bevel(rim, geom=rim.edges[:], offset=0.2, segments=2, affect="EDGES")
    for v in rim.verts:
        x, y, z = v.co
        v.co = centre + (d * (x * 0.28) + across * (y * 0.16) + out * (0.03 + z * 0.02)) * GEAR
    me = bpy.data.meshes.new("rim")
    rim.to_mesh(me)
    rim.free()
    bm.from_mesh(me)
    bpy.data.meshes.remove(me)
    rigid(rig, "gear_blocker", bm, "hand_l")


def tube(bm, pts, r, sides=6):
    """A round bar along the points."""
    rings = []
    for i, p in enumerate(pts):
        t = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        n = t.orthogonal().normalized()
        m = t.cross(n)
        rings.append([bm.verts.new(p + (n * math.cos(k * 2 * math.pi / sides) + m * math.sin(k * 2 * math.pi / sides)) * r) for k in range(sides)])
    for r0, r1 in zip(rings, rings[1:]):
        for k in range(sides):
            bm.faces.new((r0[k], r0[(k + 1) % sides], r1[(k + 1) % sides], r1[k]))


def add_helmet(rig, body):
    """The keeper's helmet: a smooth shell round the head (just outside its convex outline, so
    over the ears and the nose), a face window in front filled with a cage of round bars, and a
    throat guard hanging from the chin."""
    f = rig["face"]
    chin = Vector(f["jaw"])
    eyes = (Vector(f["eye_l"]) + Vector(f["eye_r"])) / 2
    mw = body.matrix_world
    head = [mw @ v.co for v in body.data.vertices]
    head = [w for w in head if w.z > chin.z - 0.015 and abs(w.x) < 0.14]
    lo = Vector((min(w.x for w in head), min(w.y for w in head), min(w.z for w in head)))
    hi = Vector((max(w.x for w in head), max(w.y for w in head), max(w.z for w in head)))
    c = (lo + hi) / 2
    c.z = (chin.z + hi.z) / 2 + 0.01
    rel = [w - c for w in head]

    def support(dv):
        return max(p.dot(dv) for p in rel)

    def point(az, el, gap):
        """Azimuth 0 = straight ahead (-y), positive to the left (+x); elevation up."""
        dv = Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
        return c + dv * (support(dv) + gap)

    window = math.radians(68)  # half the face window's width
    brow = math.atan2(eyes.z + 0.03 - c.z, c.y - eyes.y)  # its top: above the eyebrows
    bottom = math.radians(-62)  # the helmet's lower edge (under the chin, round the nape)
    chin_el = math.atan2(chin.z - 0.03 - c.z, c.y - chin.y)
    NA, NE = 48, 24
    gap = 0.026
    bm = bmesh.new()
    grid = {}
    for i in range(NA):
        az = 2 * math.pi * i / NA - math.pi
        for j in range(NE + 1):
            el = bottom + (math.pi / 2 - bottom) * j / NE
            grid[i, j] = bm.verts.new(point(az, el, gap))
    for i in range(NA):
        az = 2 * math.pi * (i + 0.5) / NA - math.pi
        for j in range(NE):
            el = bottom + (math.pi / 2 - bottom) * (j + 0.5) / NE
            # The face window, and the lower edge at the back rising over the nape.
            if abs(az) < window and chin_el < el < brow:
                continue
            if abs(az) > math.pi * 0.6 and el < math.radians(-40):
                continue
            bm.faces.new((grid[i, j], grid[(i + 1) % NA, j], grid[(i + 1) % NA, j + 1], grid[i, j + 1]))
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
    # A rim round every edge: the shell's thickness.
    bm.normal_update()
    edges = [e for e in bm.edges if e.is_boundary]
    ext = bmesh.ops.extrude_edge_only(bm, edges=edges)
    for v in [g for g in ext["geom"] if isinstance(g, bmesh.types.BMVert)]:
        v.co = c + (v.co - c) * 0.88
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    rigid(rig, "helmet_shell", bm, "Head")

    # The cage: bars over the face window, standing a little proud of the shell.
    bm = bmesh.new()
    lift = gap + 0.022
    for k in range(5):
        el = chin_el + (brow - chin_el) * k / 4.4
        w = window * (1.0 if k else 0.78)
        tube(bm, [point(-w + 2 * w * s / 20, el, lift) for s in range(21)], 0.0042)
    for k in range(-3, 4):
        az = window * 0.82 * k / 3
        tube(bm, [point(az, chin_el - 0.08 + (brow - chin_el + 0.08) * s / 12, lift) for s in range(13)], 0.0042)
    rigid(rig, "helmet_cage", bm, "Head")

    # The throat guard: a curved plate hanging from the cage's lower edge in front of the throat.
    bm = bmesh.new()
    rows = []
    for j in range(5):
        t = j / 4
        rows.append([])
        for i in range(9):
            az = math.radians(-50 + 100 * i / 8)
            top = point(az * 0.8, chin_el - 0.05, lift - 0.004)
            low = Vector((c.x + math.sin(az) * 0.075, chin.y + 0.045 - math.cos(az) * 0.03, chin.z - 0.085))
            rows[-1].append(bm.verts.new(top.lerp(low, t)))
    for j in range(4):
        for i in range(8):
            bm.faces.new((rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]))
    rigid(rig, "helmet_throat", bm, "Head")
    print(f"  helmet: centre {tuple(round(x, 3) for x in c)}, brow {math.degrees(brow):.0f}, chin {math.degrees(chin_el):.0f}")


def add_umpire_gear(rig, body):
    """The umpire's whistle on a lanyard round the neck and an earpiece with a short microphone
    boom on the right ear: one small mesh (one material, drawn only up close), the lanyard and the
    whistle carried by the chest, the earpiece by the head."""
    mw = body.matrix_world
    pts = [mw @ v.co for v in body.data.vertices]
    neck = bone_frame(rig, "neck_01")[0]
    collar_z = neck.z - 0.03

    # The front of the shirt (the skin under it is gone).
    shirt = next(o for o in rig.children if o.name.startswith("kit_shirt"))
    cloth = [shirt.matrix_world @ v.co for v in shirt.data.vertices] + pts

    def front(x, z, win=0.015):
        """The front surface of the shirt or skin (smallest y) near (x, z)."""
        ys = [p.y for p in cloth if abs(p.x - x) < win and abs(p.z - z) < win]
        return min(ys) if ys else None

    # Round the base of the neck, just outside the collar.
    ring_z = neck.z + 0.015
    near = [p for p in pts if abs(p.z - ring_z) < 0.008 and (Vector((p.x, p.y, 0)) - Vector((neck.x, neck.y, 0))).length < 0.09]
    cx = sum(p.x for p in near) / len(near)
    cy = sum(p.y for p in near) / len(near)
    # Lying on the collar, which stands round the neckline (NECK_R).
    r = NECK_R + 0.022
    whistle = Vector((0.0, 0.0, collar_z - 0.2))
    whistle.y = front(0.0, whistle.z) - 0.02
    path = []
    # From the whistle up the left cord, round the back of the neck, down the right cord.
    start_a = math.radians(55)
    up = 10
    left_top = Vector((cx + r * math.sin(start_a), cy - r * math.cos(start_a), ring_z - 0.02))
    for k in range(up + 1):
        path.append(whistle.lerp(left_top, k / up))
    for k in range(1, 24):
        a = start_a + (2 * math.pi - 2 * start_a) * k / 24
        path.append(Vector((cx + r * math.sin(a), cy - r * math.cos(a), ring_z + 0.01 * math.sin(math.pi * k / 24))))
    right_top = Vector((cx - r * math.sin(start_a), cy - r * math.cos(start_a), ring_z - 0.02))
    for k in range(up + 1):
        path.append(right_top.lerp(whistle, k / up))
    # Over the cloth, never through the chest.
    for p in path:
        if p.y < cy - 0.02:
            f = front(p.x, p.z)
            if f is not None:
                p.y = min(p.y, f - 0.006)
    bm = bmesh.new()
    tube(bm, path, 0.0035, sides=5)
    # The whistle: a small block hanging from the cord, the mouthpiece pointing up.
    w = bmesh.ops.create_cube(bm, size=1.0)["verts"]
    for v in w:
        v.co = Vector((v.co.x * 0.022, v.co.y * 0.016, v.co.z * 0.034)) + whistle + Vector((0, -0.004, -0.02))
    chest = len(bm.verts)
    # The earpiece in the right ear (the character's right is -x), a hook over the ear, and a thin
    # boom to the corner of the mouth.
    f = rig["face"]
    eyes = (Vector(f["eye_l"]) + Vector(f["eye_r"])) / 2
    mouth = Vector(f["mouth"])
    band = [p for p in pts if eyes.z - 0.06 < p.z < eyes.z - 0.01 and abs(p.x) < 0.11]
    mid_y = (min(p.y for p in band) + max(p.y for p in band)) / 2
    side = [p for p in band if p.x < 0 and abs(p.y - (mid_y + 0.01)) < 0.015]
    ear = min(side, key=lambda p: p.x)
    ear = Vector((ear.x - 0.004, ear.y, ear.z))
    bud = bmesh.ops.create_cube(bm, size=1.0)["verts"]
    for v in bud:
        v.co = Vector((v.co.x * 0.014, v.co.y * 0.02, v.co.z * 0.026)) + ear
    hook = [ear + Vector((0.004, 0.004, 0.012)), ear + Vector((0.006, 0.01, 0.03)), ear + Vector((0.012, 0.022, 0.034)), ear + Vector((0.016, 0.03, 0.022))]
    tube(bm, hook, 0.002, sides=4)
    tip = Vector((mouth.x - 0.035, mouth.y + 0.01, mouth.z + 0.005))
    boom = [ear + Vector((0.0, -0.01, -0.012)).lerp(tip - ear, k / 6) for k in range(7)]
    # (Bowed a little outward, clear of the cheek.)
    for k, p in enumerate(boom):
        p.x -= 0.012 * math.sin(math.pi * k / 6)
    tube(bm, boom, 0.0022, sides=4)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    me = bpy.data.meshes.new("umpire_gear")
    bm.to_mesh(me)
    bm.free()
    for poly in me.polygons:
        poly.use_smooth = True
    ob = bpy.data.objects.new("umpire_gear", me)
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = rig
    mat = bpy.data.materials.new("umpire_gear")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.02, 0.02, 0.022, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.45
    me.materials.append(mat)
    n = len(me.vertices)
    ob.vertex_groups.new(name="spine_03").add(list(range(chest)), 1.0, "REPLACE")
    ob.vertex_groups.new(name="Head").add(list(range(chest, n)), 1.0, "REPLACE")
    ob.modifiers.new("Armature", "ARMATURE").object = rig
    print(f"umpire gear: {n} verts, ear at {tuple(round(c, 3) for c in ear)}")


def shrink_textures(rig, body):
    """The skin keeps 1024 px (faces are seen up close); hair, shoes, eyes and the rest 512."""
    big = {img.name for img in colour_images(body)}
    for img in bpy.data.images:
        size = 1024 if img.name in big else 512
        if img.size[0] > size or img.size[1] > size:
            img.scale(min(size, img.size[0]), min(size, img.size[1]))


def stats(rig):
    tris = 0
    for o in rig.children_recursive:
        if o.type == "MESH":
            me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
            me.calc_loop_triangles()
            n = len(me.loop_triangles)
            tris += n
            print(f"  mesh {o.name}: {n} triangles, {len(o.material_slots)} materials")
    print(f"  total {tris} triangles, {len(rig.data.bones)} bones")


def export(rig, out):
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
        # Only the face shapes (faces.py); sparse, so only the moved vertices are stored.
        export_morph=True,
        export_morph_normal=False,  # small shapes: the base normals do (half the size)
        export_morph_tangent=False,
        export_try_sparse_sk=True,
        export_morph_animation=False,
        export_animations=False,
        export_apply=False,
        export_yup=True,
        export_image_format="JPEG",
        export_jpeg_quality=88,
        export_extras=True,
        export_vertex_color="ACTIVE",
        export_attributes=True,  # `_hair` on the skin (faces.hair_masks), `_ao` (player_ao.py)
    )
    print(f"  wrote {out} ({os.path.getsize(out) / 1e6:.2f} MB)")


VIEWS = {
    # name: (camera location, look-at point, lens)
    "full": ((1.6, -4.2, 1.35), (0.0, 0.0, 0.95), 70),
    "chest": ((0.45, -1.25, 1.62), (0.0, 0.0, 1.42), 55),
    "back": ((-0.4, 1.3, 1.6), (0.0, 0.0, 1.38), 55),
    "feet": ((0.45, -1.1, 0.45), (0.0, 0.0, 0.18), 55),
    "face": ((0.25, -0.7, 1.74), (0.0, 0.0, 1.71), 85),
}


def render(rig, png, k=1.0):
    """Preview renders; `k` scales the views to a smaller (younger) player."""
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE_NEXT"
    scene.render.resolution_x, scene.render.resolution_y = 900, 1100
    scene.render.film_transparent = False
    world = bpy.data.worlds.new("World")
    world.color = (0.55, 0.62, 0.72)
    scene.world = world
    sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
    sun.data.energy = 3.5
    sun.rotation_euler = (math.radians(50), 0, math.radians(35))
    scene.collection.objects.link(sun)
    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    base, ext = os.path.splitext(png)
    for name, (loc, at, lens) in VIEWS.items():
        loc, at = Vector(loc), Vector(at)
        loc.z *= k
        at.z *= k
        if name == "full":
            loc *= k
        cam.location = loc
        cam.data.lens = lens
        cam.rotation_euler = (at - loc).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = png if name == "full" else f"{base}_{name}{ext}"
        bpy.ops.render.render(write_still=True)
        print(f"  rendered {scene.render.filepath}")


def main():
    global LEG, KEEPER, UMPIRE, GEAR, NECK_R, NECK_SCOOP, NECK_NARROW, NECK_REACH
    a = args()
    LEG = KINDS[a.kind]["leg"]
    KEEPER = a.keeper
    UMPIRE = a.umpire
    if KEEPER:
        LEG = 0.66  # padded shorts to just above the knee, under the leg guards' tops
    # A child's neck is thinner: the neckline round it smaller.
    neck = AGES[a.age].get("neck", 1.0)
    NECK_R, NECK_SCOOP, NECK_NARROW, NECK_REACH = NECK_R * neck, NECK_SCOOP * neck, NECK_NARROW * neck, NECK_REACH * neck
    GEAR = AGES[a.age].get("gear", 1.0)
    rig = build(a.kind, a.age)
    body = next(o for o in rig.children if o.type == "MESH" and "muscle" in o.name)
    top = max((body.matrix_world @ v.co).z for v in body.data.vertices)
    want = AGES[a.age].get("stature")
    print(f"stature {top:.3f} m" + (f" (aimed at {want:.2f} m)" if want else ""))
    rig["age"] = a.age
    make_kit(rig, body)
    for o in bpy.context.scene.collection.objects:
        if o.name.startswith("kit_") and o.parent is None:
            o.parent = rig
    grey_hair(rig, a.kind)
    if a.kind == "male":
        # The men's hair: no knitted look to the curls, no hard line across the forehead.
        curl_weave(rig)
        soft_hairline(rig)
    skin_base(rig, body)
    # Colour in the cheeks; the skin base from the face alone (faces.py).
    faces.warm_skin(rig, body, colour_images, pixels, replace_image)
    # Where the lips meet, and their paint (faces.py).
    faces.paint_lips(rig, body, colour_images, pixels, replace_image, a.kind == "male")
    faces.hair_masks(rig, body)
    # Single hairs in the stubble, the beards and the hairline (faces.py): the men only so far (the
    # women's hairline stays as it was; the game reads rig["hair_grain"]).
    if a.kind == "male":
        faces.hair_grain(rig, body, colour_images, pixels, replace_image)
    add_knots(rig)
    # (Beards are drawn on the skin in the game now, from faces.hair_masks: no beard meshes.)
    # (Not on the umpire: she wears the same long trousers as the men.)
    if a.kind == "female" and not KEEPER and not UMPIRE:
        add_skirt(rig, body)
    # The shirt over the shorts (and the skirt): no bits of them through it when the hips bend.
    clear_hem(rig)
    if not KEEPER and not UMPIRE:
        glove.add_glove(rig, body)
    if UMPIRE:
        add_umpire_gear(rig, body)
    if KEEPER:
        # The kickers go over the shoes: those are never seen.
        for o in [o for o in rig.children if o.type == "MESH" and "shoes" in o.name]:
            bpy.data.objects.remove(o, do_unlink=True)
        add_leg_guards(rig, body)
        add_kickers(rig, body)
        add_blocker(rig)
        add_helmet(rig, body)
    shrink_textures(rig, body)
    if FACE_SHAPES and not KEEPER and not UMPIRE:  # the face behind the cage: not worth the download
        faces.apply(rig, FACE_SHAPES)
    if a.kind == "male":
        hair_volume(rig)
    # Where the sky's light can't reach (folds, armpits, under the chin): `_ao` per vertex.
    player_ao.bake(rig)
    stats(rig)
    if a.render:
        render(rig, a.render, top / 1.8 if a.age != "adult" else 1.0)
    if UMPIRE:
        # Geometry only, as the low-poly models: the game draws the umpire with the field player's
        # materials and textures (mesh by mesh, by name; src/render/realbody.ts).
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import make_lod

        make_lod.shrink_images()
    export(rig, a.out)
    if a.lod:
        # The low-poly version, from this same build (same skeleton, mesh names and UVs).
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import make_lod

        make_lod.make(rig, a.lod)


if __name__ == "__main__":
    main()
