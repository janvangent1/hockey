"""Bake ambient occlusion for the club buildings (run by tools/bake-export.mjs).

    blender -b --factory-startup -P tools/blender/bake_ao.py -- <export dir> <public/models/env>

The export dir holds <id>.glb (the large parts of one building group, exported from the running
game, see src/render/baked.ts) and <id>.json (the signature of that geometry). For every group:

1. import it, then every other group plus a ground plane, so neighbouring buildings and the
   ground darken each other where they meet;
2. join the group into one object, lay out a second set of texture coordinates ("AO") with one
   island per flat side, and bake Cycles ambient occlusion onto it;
3. write <id>_shade.webp (the shading: 1 - occlusion, grey) and <id>.glb (the same geometry with both sets of
   texture coordinates, no images) and copy <id>.json, all to the output dir.

Material names (bake_<child index>) tie each baked part to its live mesh in the game.
"""

import json
import math
import os
import re
import shutil
import sys

import bmesh
import numpy as np
import bpy

SIZES = {"clubhouse": 1024, "halls": 1024}
DEFAULT_SIZE = 512
SAMPLES = 96
DISTANCE = 3.0  # metres: how far a wall or roof still darkens a surface
MARGIN = 4  # pixels the shading is extended past each island, against seams


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = SAMPLES
    scene.cycles.device = "CPU"
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for kind in ("OPTIX", "CUDA", "HIP", "ONEAPI"):
            try:
                prefs.compute_device_type = kind
            except TypeError:
                continue
            prefs.get_devices()
            gpus = [d for d in prefs.devices if d.type != "CPU"]
            if gpus:
                for d in prefs.devices:
                    d.use = d.type != "CPU"
                scene.cycles.device = "GPU"
                break
    except Exception as err:  # no GPU support in this build: the CPU does it
        print("bake: GPU not available:", err)
    scene.world = bpy.data.worlds.new("World")
    scene.world.light_settings.distance = DISTANCE
    # The image is data, not a picture: no view transform when it is saved.
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    return scene


def import_glb(path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path, merge_vertices=True)
    return [o for o in bpy.data.objects if o not in before and o.type == "MESH"]


def drop_hidden(obj):
    """Remove faces nobody can see (the undersides of slabs lying on the ground): less geometry
    to download and no texture space spent on them."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    world = obj.matrix_world
    turn = world.to_3x3().inverted().transposed()
    left = {}
    for f in bm.faces:
        left[f.material_index] = left.get(f.material_index, 0) + 1
    hidden = []
    for f in bm.faces:
        n = (turn @ f.normal).normalized()
        # Every part keeps at least one face, so the game still finds all of them in the file.
        if n.z < -0.9 and (world @ f.calc_center_median()).z < 0.05 and left[f.material_index] > 1:
            hidden.append(f)
            left[f.material_index] -= 1
    bmesh.ops.delete(bm, geom=hidden, context="FACES")
    bm.to_mesh(obj.data)
    bm.free()


def bake_group(src, out, ident, others):
    scene = reset()
    parts = import_glb(os.path.join(src, f"{ident}.glb"))
    if not parts:
        print(f"bake: {ident} has no parts")
        return
    # Names first, before the other groups bring materials of the same name (bake_3.001).
    names = {m.name for o in parts for m in o.data.materials if m}
    occluders = []
    for other in others:
        occluders += import_glb(os.path.join(src, f"{other}.glb"))
    bpy.ops.mesh.primitive_plane_add(size=600, location=(0, 0, -0.02))
    occluders.append(bpy.context.active_object)

    bpy.ops.object.select_all(action="DESELECT")
    for o in parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    if len(parts) > 1:
        bpy.ops.object.join()
    obj = bpy.context.active_object
    mesh = obj.data
    drop_hidden(obj)
    base_uv = mesh.uv_layers[0].name
    ao_uv = mesh.uv_layers.new(name="AO")
    mesh.uv_layers.active = ao_uv

    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.004, area_weight=0.0, scale_to_bounds=True)
    bpy.ops.object.mode_set(mode="OBJECT")

    size = SIZES.get(ident, DEFAULT_SIZE)
    img = bpy.data.images.new(f"{ident}_ao", size, size, alpha=False, float_buffer=False)
    img.colorspace_settings.name = "Non-Color"
    nodes = []
    for mat in mesh.materials:
        mat.use_nodes = True
        tree = mat.node_tree
        tex = tree.nodes.new("ShaderNodeTexImage")
        tex.image = img
        uv = tree.nodes.new("ShaderNodeUVMap")
        uv.uv_map = "AO"
        tree.links.new(uv.outputs["UV"], tex.inputs["Vector"])
        tree.nodes.active = tex
        nodes.append((tree, tex, uv))

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    scene.render.bake.margin = MARGIN
    scene.render.bake.margin_type = "EXTEND"
    bpy.ops.object.bake(type="AO", uv_layer="AO", use_clear=True)

    # The game takes light away where the file is bright (a light map with negative strength,
    # see src/render/baked.ts): store 1 - occlusion, a little smoothed against sampling grain.
    px = np.empty(size * size * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    ao = px.reshape(size, size, 4)[:, :, 0]
    pad = np.pad(ao, 1, mode="edge")
    soft = sum(pad[y : y + size, x : x + size] for y in range(3) for x in range(3)) / 9
    shade = 1.0 - (ao * 0.5 + soft * 0.5)
    px = np.dstack([shade, shade, shade, np.ones_like(shade)]).astype(np.float32).ravel()
    img.pixels.foreach_set(px)

    settings = scene.render.image_settings
    settings.file_format = "WEBP"
    settings.color_mode = "RGB"  # WebP has no grey mode in Blender
    settings.quality = 85
    img.save_render(os.path.join(out, f"{ident}_shade.webp"), scene=scene)

    # Export the group alone, with its two sets of coordinates and its names, without images.
    for tree, tex, uv in nodes:
        tree.nodes.remove(tex)
        tree.nodes.remove(uv)
    for o in occluders:
        bpy.data.objects.remove(o, do_unlink=True)
    for mat in mesh.materials:
        if mat.name not in names:
            mat.name = re.sub(r"\.\d+$", "", mat.name)
    mesh.uv_layers.active = mesh.uv_layers[base_uv]
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(out, f"{ident}.glb"),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="NONE",
        export_animations=False,
        export_skins=False,
        export_morph=False,
        export_attributes=False,
        export_extras=False,
    )
    shutil.copyfile(os.path.join(src, f"{ident}.json"), os.path.join(out, f"{ident}.json"))
    kb = os.path.getsize(os.path.join(out, f"{ident}.glb")) / 1024
    ao_kb = os.path.getsize(os.path.join(out, f"{ident}_shade.webp")) / 1024
    print(f"bake: {ident} done ({len(mesh.polygons)} faces, {kb:.0f} KB geometry, {ao_kb:.0f} KB shading)")


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if len(argv) < 2:
        raise SystemExit("usage: blender -b -P bake_ao.py -- <export dir> <output dir>")
    src, out = os.path.abspath(argv[0]), os.path.abspath(argv[1])
    os.makedirs(out, exist_ok=True)
    ids = sorted(f[:-4] for f in os.listdir(src) if f.endswith(".glb"))
    only = argv[2:] or ids
    for ident in only:
        bake_group(src, out, ident, [i for i in ids if i != ident])
    print("bake: wrote", json.dumps(only), "to", out)


main()
