"""Renders the close-up of one material's top left corner on a painted wall, without any map on it.

  pip install bpy; python3 scene.py paper|canvas|framed <out folder> [width=1600] [samples=192]

Writes white.exr and black.exr (the same scene with a white and a black print) and uv.exr
(which point of the map each pixel sees, in cm from the map's top left corner).
encode.py turns them into the files the shop lays any map into. Units here are cm.
"""
import math, os, sys
import bpy
from mathutils import Vector, noise

kind, out = sys.argv[1], sys.argv[2]
W = int(sys.argv[3]) if len(sys.argv) > 3 else 1600
SPP = int(sys.argv[4]) if len(sys.argv) > 4 else 192
os.makedirs(out, exist_ok=True)

# How each is made. Paper is about 225 gsm and canvas goes over a 32 mm frame, as NZ printers list them.
# Framed is a laminated print on board in a black frame 20 mm wide and 30 mm deep, no glass; the printer hasn't confirmed those two.
MAKE = {
    'paper': dict(gap=0.05, depth=0.03, radius=0.0),
    'canvas': dict(gap=0.15, depth=3.2, radius=0.3),
    'framed': dict(gap=0.0, depth=3.0, radius=0.0),
}[kind]
GAP, DEPTH, R = MAKE['gap'], MAKE['depth'], MAKE['radius']
SIZE = 130.0                                    # runs well out of the picture right and down
FACE = GAP + DEPTH

bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene
S.render.engine = 'CYCLES'
S.cycles.device = 'CPU'
S.cycles.samples = SPP
S.cycles.use_denoising = True
S.cycles.denoiser = 'OPENIMAGEDENOISE'
S.cycles.max_bounces = 6
S.cycles.caustics_reflective = False
S.render.resolution_x, S.render.resolution_y = W, round(W * 0.8)
S.render.image_settings.file_format = 'OPEN_EXR'
S.render.image_settings.color_depth = '32'
S.view_settings.view_transform = 'Raw'
S.view_settings.look = 'None'


def material(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    return m, n, l, n['Principled BSDF']


def add(n, kind_, **sockets):
    node = n.new(kind_)
    for k, v in sockets.items():
        if k in node.inputs: node.inputs[k].default_value = v
        else: setattr(node, k, v)
    return node


# --- the wall: plasterboard with a rolled coat of off-white paint
wall_m, n, l, bsdf = material('wall')
bsdf.inputs['Base Color'].default_value = (0.80, 0.785, 0.755, 1)
bsdf.inputs['Roughness'].default_value = 0.85
co = add(n, 'ShaderNodeTexCoord')
stipple = add(n, 'ShaderNodeTexNoise', Scale=5.5, Detail=3.0, Roughness=0.55)
broad = add(n, 'ShaderNodeTexNoise', Scale=0.09, Detail=2.0)
b1 = add(n, 'ShaderNodeBump', Strength=0.55, Distance=0.035)
b2 = add(n, 'ShaderNodeBump', Strength=0.5, Distance=0.25)
l.new(co.outputs['Object'], stipple.inputs['Vector']); l.new(co.outputs['Object'], broad.inputs['Vector'])
l.new(stipple.outputs[0], b1.inputs['Height']); l.new(broad.outputs[0], b2.inputs['Height'])
l.new(b2.outputs[0], b1.inputs['Normal']); l.new(b1.outputs[0], bsdf.inputs['Normal'])
bpy.ops.mesh.primitive_plane_add(size=900, location=(0, 0, 0), rotation=(math.pi / 2, 0, 0))
bpy.context.object.data.materials.append(wall_m)

# --- the print. x runs right, z up, y towards the room is negative.
def mesh(name, verts, faces, smooth=True):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.validate(); me.update()
    for p in me.polygons: p.use_smooth = smooth
    o = bpy.data.objects.new(name, me)
    S.collection.objects.link(o)
    return o


def sheet():
    """Paper: a thin skin that lifts off the wall towards its corner, as a sheet out of a tube does."""
    N, verts, faces, uv = 260, [], [], []
    xs = [SIZE * (i / N) ** 1.7 for i in range(N + 1)]
    for z in xs:
        for x in xs:
            corner = max(0, 1 - (x + z * 0.8) / 17)
            left = math.exp(-x / 7)
            y = GAP + 1.55 * corner ** 2.2 + 0.24 * left * (0.75 + 0.5 * math.sin(z / 9 + 0.6)) + 0.06 * noise.noise(Vector((x / 14, z / 14, 3)))
            pull = 0.12 * corner ** 2
            verts.append((x + pull, -y, -z - pull)); uv.append((x, z))
    for j in range(N):
        for i in range(N):
            a = j * (N + 1) + i
            faces.append((a, a + N + 1, a + N + 2, a + 1))
    o = mesh('print', verts, faces)
    attr = o.data.attributes.new('map', 'FLOAT_VECTOR', 'POINT')
    for i, (u, v) in enumerate(uv): attr.data[i].vector = (u, v, 0)
    s = o.modifiers.new('thick', 'SOLIDIFY'); s.thickness = DEPTH; s.offset = 0
    return o


FRAME = dict(face=2.0, lip=0.5, back=0.7)       # moulding width, how far it overlaps the print, how deep the print sits


def framed():
    """The print on board in a black frame, mitred at the corner. No glass."""
    a, b, D = FRAME['lip'] - FRAME['face'], FRAME['lip'], DEPTH
    for name, turn in (('left', False), ('top', True)):
        # the same bar twice, the second one mirrored about the mitre
        v = [(a, 0, -a), (b, 0, -b), (b, 0, -SIZE), (a, 0, -SIZE), (a, -D, -a), (b, -D, -b), (b, -D, -SIZE), (a, -D, -SIZE)]
        f = [(0, 1, 2, 3), (4, 7, 6, 5), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]
        if turn: v = [(-z, y, -x) for x, y, z in v]; f = [t[::-1] for t in f]
        o = mesh(name, v, f, False)
        bev = o.modifiers.new('soft', 'BEVEL'); bev.width = 0.05; bev.segments = 3
        m, n, l, p = material('wood ' + name)
        co, mp = add(n, 'ShaderNodeTexCoord'), add(n, 'ShaderNodeMapping')
        mp.inputs['Scale'].default_value = (0.05, 1, 1) if turn else (1, 1, 0.05)
        mp.inputs['Location'].default_value = (3.1, 7.7, 1.3) if turn else (0, 0, 0)
        l.new(co.outputs['Object'], mp.inputs[0])
        grain, pores = add(n, 'ShaderNodeTexNoise', Scale=2.4, Detail=6.0, Roughness=0.62, Distortion=0.35), add(n, 'ShaderNodeTexNoise', Scale=26.0, Detail=2.0)
        ramp, dark = add(n, 'ShaderNodeValToRGB'), add(n, 'ShaderNodeValToRGB')
        ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[1].position = 0.3, 0.72
        ramp.color_ramp.elements[0].color, ramp.color_ramp.elements[1].color = (0.012, 0.012, 0.012, 1), (0.02, 0.019, 0.018, 1)
        dark.color_ramp.elements[0].position, dark.color_ramp.elements[1].position = 0.3, 0.42
        dark.color_ramp.elements[0].color, dark.color_ramp.elements[1].color = (0.62, 0.55, 0.5, 1), (1, 1, 1, 1)
        mul = add(n, 'ShaderNodeMixRGB', blend_type='MULTIPLY'); mul.inputs[0].default_value = 0.8
        for t in (grain, pores): l.new(mp.outputs[0], t.inputs['Vector'])
        l.new(grain.outputs[0], ramp.inputs[0]); l.new(pores.outputs[0], dark.inputs[0])
        l.new(ramp.outputs[0], mul.inputs[1]); l.new(dark.outputs[0], mul.inputs[2]); l.new(mul.outputs[0], p.inputs['Base Color'])
        bump = add(n, 'ShaderNodeBump', Strength=0.25, Distance=0.008); l.new(pores.outputs[0], bump.inputs['Height']); l.new(bump.outputs[0], p.inputs['Normal'])
        p.inputs['Roughness'].default_value = 0.5; p.inputs['Specular IOR Level'].default_value = 0.16
        o.data.materials.append(m)
    y = -(D - FRAME['back'])
    o = mesh('print', [(0, y, 0), (SIZE, y, 0), (SIZE, y, -SIZE), (0, y, -SIZE)], [(0, 3, 2, 1)], False)
    at = o.data.attributes.new('map', 'FLOAT_VECTOR', 'POINT')
    for i, q in enumerate(((0, 0), (SIZE, 0), (SIZE, SIZE), (0, SIZE))): at.data[i].vector = (*q, 0)
    return [o]


def panel():
    """Canvas: the face, its left side and its top, bent round an edge of radius R.

    Off the face, map cm run negative: a canvas side shows the map carrying on past the edge."""
    verts, faces, uv = [], [], []
    def grid(rows):
        base, cols = len(verts), len(rows[0])
        for row in rows:
            for p, m in row: verts.append(p); uv.append(m)
        for j in range(len(rows) - 1):
            for i in range(cols - 1):
                a = base + j * cols + i
                faces.append((a, a + cols, a + cols + 1, a + 1))
    K = 240
    run = [(SIZE - R) * (k / K) ** 1.8 for k in range(K + 1)]
    sag = lambda x, z: 0 if kind != 'canvas' else 0.11 * (1 - math.exp(-x / 9)) * (1 - math.exp(-z / 9)) + 0.035 * (noise.noise(Vector((x / 16, z / 16, 1))) + 0.4) * (1 - math.exp(-min(x, z) / 2))
    wob = lambda s, d: 0 if kind != 'canvas' else 0.05 * noise.noise(Vector((s / 5, d / 3, 9))) * min(1, d / 1.5)
    grid([[((R + x, -FACE + sag(x, z), -R - z), (R * .8 + x, R * .8 + z)) for x in run] for z in run])
    T = [math.pi / 2 * k / 10 for k in range(11)]
    down = [(DEPTH - R) * k / 30 for k in range(31)]
    # left: round the edge, then back to the wall
    side = lambda s: [(R - R * math.sin(t), FACE - R + R * math.cos(t), R * .8 - R * t) for t in T] + [(0 + wob(s, d), FACE - R - d, -R * .77 - d) for d in down[1:]]
    grid([[((x, -y, -R - z), (m, R * .8 + z)) for x, y, m in reversed(side(z))] for z in run])
    grid([[((R + x, -y, -q), (R * .8 + x, m)) for x in run] for q, y, m in reversed([(p[0], p[1], p[2]) for p in side(77)])])
    # the corner post
    P = [math.pi / 2 * k / 10 for k in range(11)]
    prof = [(R * math.sin(t), FACE - R + R * math.cos(t), R * .8 - R * t) for t in T] + [(R, FACE - R - d, -R * .77 - d) for d in down[1:]]
    grid([[((R - r * math.cos(p), -y, -R + r * math.sin(p)), (m if p < math.pi / 4 else R * .8 - R * (math.pi / 2 - p), R * .8 if p < math.pi / 4 else m)) for p in P] for r, y, m in prof])
    o = mesh('print', verts, faces)
    attr = o.data.attributes.new('map', 'FLOAT_VECTOR', 'POINT')
    for i, (u, v) in enumerate(uv): attr.data[i].vector = (u, v, 0)
    if kind == 'canvas':                        # the folded flap: canvas doubled over on the top, tucked at the corner
        # it thins to nothing at its far end, where the fold is pulled flat
        f, y0 = 0.05, FACE - R - .1
        flap = mesh('fold', [(R + .05, -y0, f), (R + .05, -GAP, f), (3.6, -GAP, .002), (R + .05, -y0, 0)], [(0, 1, 2), (0, 2, 3)], False)
        a = flap.data.attributes.new('map', 'FLOAT_VECTOR', 'POINT')
        for i, p in enumerate(flap.data.vertices): a.data[i].vector = (p.co.x, -(FACE + p.co.y), 0)
        return [o, flap]
    return [o]


objs = {'paper': lambda: [sheet()], 'framed': framed}.get(kind, panel)()

ink_m, n, l, bsdf = material('ink')
bsdf.inputs['Base Color'].default_value = (1, 1, 1, 1)
at = add(n, 'ShaderNodeAttribute', attribute_name='map')
if kind == 'paper':
    bsdf.inputs['Roughness'].default_value = 0.5
    bsdf.inputs['Specular IOR Level'].default_value = 0.2
elif kind == 'framed':                          # a matte laminate with a lightly embossed face
    bsdf.inputs['Roughness'].default_value = 0.42
    bsdf.inputs['Specular IOR Level'].default_value = 0.14
    emboss = add(n, 'ShaderNodeTexNoise', Scale=9.0, Detail=1.0)
    b = add(n, 'ShaderNodeBump', Strength=0.3, Distance=0.006)
    l.new(at.outputs['Vector'], emboss.inputs['Vector']); l.new(emboss.outputs[0], b.inputs['Height']); l.new(b.outputs[0], bsdf.inputs['Normal'])
else:                                           # plain weave, 14 threads to the cm, each a little uneven
    bsdf.inputs['Roughness'].default_value = 0.72
    bsdf.inputs['Specular IOR Level'].default_value = 0.2
    warp = add(n, 'ShaderNodeTexNoise', Scale=1.3, Detail=2.0)
    l.new(at.outputs['Vector'], warp.inputs['Vector'])
    mix = add(n, 'ShaderNodeMixRGB', blend_type='LINEAR_LIGHT'); mix.inputs[0].default_value = 0.035
    l.new(at.outputs['Vector'], mix.inputs[1]); l.new(warp.outputs['Color'], mix.inputs[2])
    sep = add(n, 'ShaderNodeSeparateXYZ'); l.new(mix.outputs[0], sep.inputs[0])
    def math_(op, a, b=None):
        m = n.new('ShaderNodeMath'); m.operation = op
        for i, v in enumerate((a, b)):
            if v is None: continue
            if isinstance(v, (int, float)): m.inputs[i].default_value = v
            else: l.new(v, m.inputs[i])
        return m.outputs[0]
    k = 14 * math.pi
    X, Z = math_('MULTIPLY', sep.outputs[0], k), math_('MULTIPLY', sep.outputs[1], k)
    sx, sz = math_('ABSOLUTE', math_('SINE', X)), math_('ABSOLUTE', math_('SINE', Z))
    over = math_('MULTIPLY', math_('SINE', math_('ADD', X, math.pi / 2)), math_('SINE', math_('ADD', Z, math.pi / 2)))
    up = math_('GREATER_THAN', over, 0)
    h = math_('ADD', math_('MULTIPLY', math_('MULTIPLY', sx, up), 1), math_('MULTIPLY', sz, math_('SUBTRACT', 1, up)))
    slub = add(n, 'ShaderNodeTexNoise', Scale=6.0, Detail=1.0)
    l.new(at.outputs['Vector'], slub.inputs['Vector'])
    h = math_('ADD', h, math_('MULTIPLY', slub.outputs[0], 0.9))
    b = add(n, 'ShaderNodeBump', Strength=0.9, Distance=0.02)
    l.new(h, b.inputs['Height']); l.new(b.outputs[0], bsdf.inputs['Normal'])
for o in objs: o.data.materials.append(ink_m)

# --- daylight: a tall window up to the right, and the soft rest of the room
def window(x, y, z, w, h, power, col, aim):
    d = bpy.data.lights.new('window', 'AREA'); d.shape = 'RECTANGLE'; d.size, d.size_y = w, h
    d.energy, d.color = power, col
    o = bpy.data.objects.new('window', d); o.location = (x, y, z)
    o.rotation_euler = (Vector(aim) - Vector((x, y, z))).to_track_quat('-Z', 'Y').to_euler()
    S.collection.objects.link(o)
for i in (0, 1):                                # glazed doors, floor to ceiling, with a mullion between
    window(225 + i * 30, -170 - i * 78, 10, 70, 330, 1.25e6, (1.0, 0.965, 0.92), (20, 0, -20))
world = bpy.data.worlds.new('room'); S.world = world; world.use_nodes = True
wn, wl = world.node_tree.nodes, world.node_tree.links
tc, sp, rp = add(wn, 'ShaderNodeTexCoord'), add(wn, 'ShaderNodeSeparateXYZ'), add(wn, 'ShaderNodeValToRGB')
wl.new(tc.outputs['Generated'], sp.inputs[0])
mr = add(wn, 'ShaderNodeMapRange'); mr.inputs[1].default_value = -1; mr.inputs[2].default_value = 1
wl.new(sp.outputs[2], mr.inputs[0]); wl.new(mr.outputs[0], rp.inputs[0])
rp.color_ramp.elements[0].color = (0.17, 0.15, 0.13, 1); rp.color_ramp.elements[1].color = (0.44, 0.47, 0.52, 1)
wl.new(rp.outputs[0], wn['Background'].inputs[0]); wn['Background'].inputs[1].default_value = 0.85

# --- the camera stands to the left, a little above the corner
cam = bpy.data.cameras.new('cam'); cam.lens = 76; cam.clip_end = 5000
co_ = bpy.data.objects.new('cam', cam); S.collection.objects.link(co_); S.camera = co_
co_.location = (-31, -48, 17)
aim = Vector((7.6, -FACE * 0.5, -6.6))
co_.rotation_euler = (aim - co_.location).to_track_quat('-Z', 'Y').to_euler()
cam.dof.use_dof = True
cam.dof.focus_distance = (Vector((3, -FACE, -4)) - co_.location).length * 0.995
cam.dof.aperture_fstop = 0.09                   # Blender counts in metres, this scene in cm: about f/9

def shoot(name):
    S.render.filepath = os.path.join(out, name + '.exr'); bpy.ops.render.render(write_still=True)

shoot('white')
bsdf.inputs['Base Color'].default_value = (0, 0, 0, 1)
shoot('black')

# which cm of the map each pixel sees
cam.dof.use_dof = False
S.cycles.samples = 1; S.cycles.use_denoising = False; S.cycles.pixel_filter_type = 'BOX'; S.cycles.filter_width = 0.01
flat, n, l, _ = material('uv')
e, at = add(n, 'ShaderNodeEmission'), add(n, 'ShaderNodeAttribute', attribute_name='map')
plus = add(n, 'ShaderNodeVectorMath'); plus.inputs[1].default_value = (20, 20, 20)
l.new(at.outputs['Vector'], plus.inputs[0]); l.new(plus.outputs[0], e.inputs[0]); l.new(e.outputs[0], n['Material Output'].inputs[0])
black, n, l, _ = material('none')
e = add(n, 'ShaderNodeEmission'); e.inputs[0].default_value = (0, 0, 0, 1); l.new(e.outputs[0], n['Material Output'].inputs[0])
for o in S.objects:
    if o.type == 'MESH': o.data.materials.clear(); o.data.materials.append(flat if o in objs else black)
wn['Background'].inputs[1].default_value = 0
shoot('uv')
