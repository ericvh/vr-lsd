"""Makes one model and saves it as a .glb file. Run by server/workshop.ts inside Blender:

    blender --background --factory-startup --python blender/build.py -- '{"make":"rock","seed":3,...}' out.glb

The settings are numbers and colors that shared/models.ts has already checked. No code ever arrives here.
"""
import json
import math
import random
import sys

import bpy
from mathutils import Vector, noise

UP = Vector((0, 0, 1))


def linear(color):
    parts = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return Vector([c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in parts])


def add_object(name, mesh):
    thing = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(thing)
    return thing


def settle(thing):
    """Applies every modifier and returns the resulting mesh."""
    shape = bpy.data.meshes.new_from_object(thing.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    thing.modifiers.clear()
    thing.data = shape
    return shape


def reduce_to(thing, triangles):
    now = sum(len(p.vertices) - 2 for p in thing.data.polygons)
    if now > triangles:
        thing.modifiers.new("fewer", "DECIMATE").ratio = triangles / now
        settle(thing)
    for face in thing.data.polygons:
        face.use_smooth = True


def paint(thing, name, color_at, roughness, two_sided=False):
    """Colors every point with color_at(place, normal, index) and gives the surface a material."""
    mesh = thing.data
    normals = [v.normal.copy() for v in mesh.vertices]
    layer = mesh.color_attributes.new("Color", "BYTE_COLOR", "POINT")
    for v in mesh.vertices:
        layer.data[v.index].color = [min(1, max(0, c)) for c in color_at(v.co, normals[v.index], v.index)] + [1]
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    material.use_backface_culling = not two_sided
    surface = material.node_tree.nodes["Principled BSDF"]
    surface.inputs["Roughness"].default_value = roughness
    source = material.node_tree.nodes.new("ShaderNodeVertexColor")
    source.layer_name = "Color"
    material.node_tree.links.new(source.outputs[0], surface.inputs["Base Color"])
    mesh.materials.clear()
    mesh.materials.append(material)


def tree(o, rand):
    """Grown at 6 m tall and then scaled, so one set of proportions suits every height."""
    points, bones, radii, tips = [], [], [], []
    trunk = 0.24 + 0.24 * o["age"]
    gnarl = o["gnarl"]

    def jitter(amount):
        return Vector([rand.uniform(-1, 1) for _ in range(3)]) * amount

    def add(place, radius, parent):
        points.append(place)
        radii.append(radius)
        if parent is not None:
            bones.append((parent, len(points) - 1))
        return len(points) - 1

    def grow(start, way, radius, length, depth):
        steps = max(3, int(length / 0.32))
        place, forks, here = points[start].copy(), [], start
        for s in range(steps):
            way = (way + jitter(0.08 + gnarl * 0.36) + UP * (0.10 if depth < 2 else 0.02)).normalized()
            place = place + way * (length / steps)
            thick = radius * (1 - 0.55 * (s + 1) / steps)
            here = add(place.copy(), max(thick, 0.018), here)
            if depth < 4 and s >= steps * 0.45 and rand.random() < 0.75:
                forks.append((here, way.copy(), thick))
            if depth >= 3:
                tips.append(place.copy())
        if depth < 4:
            forks += [(here, way.copy(), thick)] * 2
            for at, heading, thick in forks[:4]:
                out = heading + jitter(0.95)
                out.z = abs(out.z) * (1.5 - 1.2 * o["spread"]) + 0.12
                grow(at, out.normalized(), thick * 0.74, length * rand.uniform(0.6, 0.78), depth + 1)

    root = add(Vector((0, 0, 0)), trunk * 1.25, None)
    for i in range(6):
        angle = i * math.tau / 6 + rand.uniform(-0.3, 0.3)
        place, here = Vector((0, 0, 0.12)), root
        for s in range(4):
            angle += rand.uniform(-0.35, 0.35)
            place = place + Vector((math.cos(angle), math.sin(angle), 0)) * 0.6 * trunk
            place.z = 0.14 - 0.075 * s
            here = add(place.copy(), trunk * (0.46 - 0.1 * s), here)
    grow(root, Vector((0.2 * gnarl, 0, 1)).normalized(), trunk, 2.5, 0)

    mesh = bpy.data.meshes.new("wood")
    mesh.from_pydata(points, bones, [])
    wood = add_object("wood", mesh)
    bpy.context.view_layer.objects.active = wood
    wood.modifiers.new("skin", "SKIN")
    for v, r in zip(mesh.skin_vertices[0].data, radii):
        v.radius = (r, r)
    mesh.skin_vertices[0].data[0].use_root = True
    wood.modifiers.new("smooth", "SUBSURF").levels = 2
    settle(wood)

    def ridges(p):
        return abs(noise.fractal(Vector((p.x * 5.5, p.y * 5.5, p.z * 1.1)), 1.0, 2.0, 4))

    normals = [v.normal.copy() for v in wood.data.vertices]
    for v, n in zip(wood.data.vertices, normals):
        strength = min(1, max(0.12, 1.25 - v.co.z / 3.75))
        v.co = v.co + n * (ridges(v.co) - 0.35) * (0.05 + 0.08 * o["age"]) * strength
    reduce_to(wood, 12000)
    bark, green = linear(o["bark"]), Vector((0.09, 0.15, 0.03))

    def bark_at(p, n, _):
        moss = max(0, noise.noise(p * 1.3) + n.z * 0.5 - 0.1) * max(0, 1 - p.z / 2.2) * o["age"] * 1.4
        return bark.lerp(green, min(0.75, moss)) * (0.4 + 1.4 * ridges(p))

    paint(wood, "wood", bark_at, 0.95)
    made = [wood]

    clumps = round(260 * o["leaves"])
    if clumps:
        rand.shuffle(tips)
        middle = sum(tips, Vector()) / len(tips)
        leaf, corners, faces, colors, facing = linear(o["leaf"]), [], [], [], []
        for tip in tips[:clumps]:
            tone = rand.uniform(0.65, 1.35)
            for _ in range(24):
                out = jitter(1).normalized() * rand.random() ** 0.5 * 0.52
                out.z *= 0.7
                at = tip + out
                along = (out.normalized() + jitter(0.8)).normalized()
                across = along.cross(jitter(1)).normalized()
                lift = along.cross(across) * 0.12
                s = rand.uniform(0.085, 0.15)
                i = len(corners)
                corners += [at, at + (along + across * 0.42 + lift) * s, at + along * s * 2.1, at + (along - across * 0.42 + lift) * s]
                faces += [(i, i + 1, i + 2), (i, i + 2, i + 3)]
                # Darker toward the middle of the crown, where less light gets in.
                shade = tone * rand.uniform(0.85, 1.15) * (0.55 + 0.75 * min(1, (at - middle).length / 2.6))
                colors += [leaf * shade] * 4
                facing += [(out.normalized() * 0.7 + (at - middle).normalized()).normalized()] * 4
        mesh = bpy.data.meshes.new("leaves")
        mesh.from_pydata(corners, [], faces)
        for face in mesh.polygons:
            face.use_smooth = True
        leaves = add_object("leaves", mesh)
        paint(leaves, "leaves", lambda p, n, i: colors[i], 0.7, two_sided=True)
        mesh.normals_split_custom_set_from_vertices(facing)
        made.append(leaves)

    tall = max(v.co.z for thing in made for v in thing.data.vertices)
    for thing in made:
        thing.scale = [o["height"] / tall] * 3


def rock(o, rand):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=6, radius=0.5)
    stone = bpy.context.object
    shift = Vector([rand.uniform(-50, 50) for _ in range(3)])
    # Flat cuts from random sides give the broken faces that plain noise lacks.
    cuts = []
    for _ in range(9 + round(9 * o["rough"])):
        way = Vector([rand.gauss(0, 1) for _ in range(3)]).normalized()
        cuts.append((way, rand.uniform(0.3, 0.46)))
    for v in stone.data.vertices:
        p = v.co.copy()
        p *= 1 + 0.35 * noise.noise(p * 1.7 + shift)
        for way, reach in cuts:
            over = p.dot(way) - reach
            if over > 0:
                p -= way * over * 0.92
        n = p.normalized()
        p += n * 0.05 * o["rough"] * noise.fractal(p * 5 + shift, 0.9, 2.0, 5)
        v.co = p
    low = min(v.co.z for v in stone.data.vertices)
    size = [max(v.co[i] for v in stone.data.vertices) - min(v.co[i] for v in stone.data.vertices) for i in range(3)]
    for v in stone.data.vertices:
        v.co = Vector((v.co.x / size[0] * o["width"], v.co.y / size[1] * o["width"], (v.co.z - low) / size[2] * o["height"] * 1.35 - o["height"] * 0.35))
    reduce_to(stone, 5000)
    base, green = linear(o["color"]), Vector((0.08, 0.13, 0.03))
    scale = 1 / max(o["width"], o["height"])

    def stone_at(p, n, _):
        q = p * scale + shift
        moss = max(0, n.z * 0.9 + 0.7 * noise.fractal(q * 6, 1.0, 2.0, 3) - 1.05 + 1.1 * o["moss"]) if o["moss"] else 0
        tone = 0.85 + 0.5 * noise.fractal(q * 4, 0.8, 2.0, 5) + 0.15 * n.z
        return (base * max(0.3, tone)).lerp(green * max(0.5, tone), min(0.9, moss * 2))

    paint(stone, "stone", stone_at, 0.9)


def mountain(o, rand):
    cells = 170
    shift = Vector((rand.uniform(-50, 50), rand.uniform(-50, 50), 0))
    points, faces = [], []
    for j in range(cells + 1):
        for i in range(cells + 1):
            x, y = i / cells * 2 - 1, j / cells * 2 - 1
            p = Vector((x, y, 0))
            bent = p + Vector((noise.noise(p * 1.5 + shift), noise.noise(p * 1.5 - shift), 0)) * 0.22
            away = min(1, bent.length)
            ridge = noise.ridged_multi_fractal(bent * 1.9 + shift, 0.95, 2.1, 7, 1.0, 2.0) / 2.2
            z = (1 - away) ** (1.25 + 0.5 * o["rugged"]) * (1 - 0.6 * o["rugged"] + 0.9 * o["rugged"] * ridge)
            edge = min(1, max(0, (1 - max(abs(x), abs(y))) * 5))
            points.append(Vector((x, y, z * edge - 0.02 * (1 - edge) - 0.005)))
    for j in range(cells):
        for i in range(cells):
            a = j * (cells + 1) + i
            faces.append((a, a + 1, a + cells + 2, a + cells + 1))
    top = max(p.z for p in points)
    for p in points:
        p.x *= o["width"] / 2
        p.y *= o["width"] / 2
        p.z *= o["height"] / top
    mesh = bpy.data.meshes.new("mountain")
    mesh.from_pydata(points, [], faces)
    hill = add_object("mountain", mesh)
    reduce_to(hill, 14000)
    base, low, white = linear(o["color"]), linear(o["foot"]), Vector((0.85, 0.89, 0.95))
    line = 1 - 0.75 * o["snow"]

    def slope_at(p, n, _):
        h = p.z / o["height"]
        q = Vector((p.x / o["width"], p.y / o["width"], h)) * 9 + shift
        wobble = noise.fractal(q, 0.9, 2.0, 5)
        color = base * max(0.35, 0.85 + 0.45 * wobble)
        color = color.lerp(low, min(1, max(0, 1.3 - h * 4 + wobble * 0.6)) * min(1, max(0, n.z * 2 - 0.5)))
        if o["snow"]:
            color = color.lerp(white, min(1, max(0, (h - line + wobble * 0.12) * 9)) * min(1, max(0, n.z * 2.6 - 0.55)))
        return color

    paint(hill, "mountain", slope_at, 0.95)


BUILDERS = {"tree": tree, "rock": rock, "mountain": mountain}


def main():
    request, out = sys.argv[-2:]
    job = json.loads(request)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    noise.seed_set(1)
    BUILDERS[job["make"]](job, random.Random(job["seed"]))
    bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_vertex_color="ACTIVE", export_all_vertex_colors=False, export_animations=False)


try:
    main()
except Exception:
    import traceback
    traceback.print_exc()
    sys.stderr.flush()
    # Blender otherwise reports success when a script fails.
    import os
    os._exit(1)
