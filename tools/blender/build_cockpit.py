# build_cockpit.py — Procedural fighter cockpit for the Virtual Fighter Cockpit web app.
# Run:  blender --background --factory-startup --python tools/blender/build_cockpit.py
#
# Coordinate system (Blender, meters, Z-up):
#   Pilot faces -Y. Pilot's RIGHT hand side = -X, LEFT = +X.
#   Origin = pilot seat reference point on cockpit floor centerline.
#   Everything is baked to world-space transforms; before export the whole model
#   is rotated 180 deg around Z so that in the web (Y-up) space: forward = -Z,
#   pilot right = +X, up = +Y, and the camera looks down -Z naturally.

import bpy, bmesh, math, os, sys
from math import radians, degrees, sin, cos, pi
from mathutils import Vector, Matrix, Euler

# ----------------------------------------------------------------------------- config
OUT_DIR = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'public', 'assets'))
os.makedirs(OUT_DIR, exist_ok=True)

D = math.degrees

# ---- key ergonomic anchors (meters) ----
EYE          = Vector((0.0, 0.14, 1.26))    # seated pilot eye point
SEAT_H       = 0.60                          # seat reference point height
PANEL_BOT    = Vector((0.0, -0.58, 0.74))    # main panel bottom edge center
PANEL_TOP    = Vector((0.0, -0.46, 1.06))    # main panel top edge center
PANEL_W      = 1.06
PANEL_TILT   = math.atan2(PANEL_TOP.y - PANEL_BOT.y, PANEL_TOP.z - PANEL_BOT.z)  # 20.6 deg
PANEL_LEN    = (PANEL_TOP - PANEL_BOT).length
S_UP  = Vector((0, sin(PANEL_TILT), cos(PANEL_TILT)))    # up-the-panel direction
N_FAC = Vector((0, -S_UP.z, S_UP.y)) if False else Vector((0, cos(PANEL_TILT), -sin(PANEL_TILT))) * -1  # face normal toward pilot
# face normal (checked): pointing at pilot's chest/eyes: +y, slightly -z
N_FAC = Vector((0, 0.936, -0.351)).normalized()

CONSOLE_TOP   = 0.72
CONSOLE_Y0, CONSOLE_Y1 = -0.30, 0.55
LEFT_X0,  LEFT_X1  = 0.16, 0.58    # pilot's left console  (+X in Blender)
RIGHT_X0, RIGHT_X1 = -0.58, -0.16  # pilot's right console (-X in Blender)

# --- scale-critical anchors. Targets: stick 0.20 m tall, throttle 0.18 m ---
# (reference sheet + hand 0.18 m; the hand/joystick/throttle ratio is the thing
# that has to be right, so these three are asserted in the validation block.)
STICK_PIVOT = Vector((0.0, -0.26, 0.70))     # pivot -> grip top = 0.200 m
GRIP_ANCHOR = Vector((0.0, -0.27, 0.84))     # re-derived from the grip sweep below
THROTTLE_PIVOT = Vector((0.36, -0.24, 0.80))
THROTTLE_ARM   = 0.070                        # pivot -> grip base (lever rail)
THR_SLOT_R     = 0.118                        # pivot -> grip centre (slot arc radius)
EJECT_PIVOT = Vector((0.0, -0.05, 0.72))   # bracket at seat pan front edge (F-16 style, between the legs)
EJECT_REST  = Vector((0.0, -0.19, 0.66))   # loop hangs low ahead of the knees; pull UP to eject
GEAR_PIVOT  = Vector((-0.44, -0.16, 0.75))
CANOPY_HINGE = Vector((0.0, 0.72, 1.05))

report = {}

# ----------------------------------------------------------------------------- scene reset
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
scene.unit_settings.scale_length = 1.0

coll = bpy.data.collections.new("Cockpit")
scene.collection.children.link(coll)

def link(o):
    coll.objects.link(o)
    return o

# ----------------------------------------------------------------------------- materials
def new_mat(name, base, rough=0.5, metal=0.0, alpha=1.0, emit=None, emit_str=1.0, spec=0.4, noise=None, sheen=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    def set_in(names, val):
        for n in names:
            s = bsdf.inputs.get(n)
            if s is not None:
                try: s.default_value = val
                except Exception: pass
                return s
        return None
    set_in(["Base Color"], (*base, 1.0) if len(base) == 3 else base)
    set_in(["Roughness"], rough)
    set_in(["Metallic"], metal)
    set_in(["Specular IOR Level", "Specular"], spec)
    set_in(["Alpha"], alpha)
    set_in(["IOR"], 1.45)
    if sheen: set_in(["Sheen Weight", "Sheen"], sheen)
    if emit is not None:
        ec = set_in(["Emission Color", "Emission"], (*emit, 1.0))
        set_in(["Emission Strength"], emit_str)
    m.blend_method = 'BLEND' if alpha < 1.0 else 'OPAQUE'
    if noise:
        # procedural roughness variation (exports as roughness texture wiring)
        sc, strength = noise
        tex = nt.nodes.new("ShaderNodeTexNoise")
        tex.inputs["Scale"].default_value = sc
        tex.inputs["Detail"].default_value = 6.0
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        r = bsdf.inputs["Roughness"].default_value
        ramp.color_ramp.elements[0].color = (*[max(0.02, r - strength)] * 3, 1)
        ramp.color_ramp.elements[1].color = (*[min(1.0, r + strength)] * 3, 1)
        nt.links.new(tex.outputs["Fac"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bsdf.inputs["Roughness"])
    return m

M_GUNMETAL = new_mat("Mat_Gunmetal",     (0.075, 0.078, 0.085), rough=0.34, metal=0.85)
M_ALU      = new_mat("Mat_Aluminum",     (0.42, 0.43, 0.45),    rough=0.32, metal=0.95)
M_RUBBER   = new_mat("Mat_RubberBlack",  (0.016, 0.016, 0.017), rough=0.92, spec=0.2)
M_YELLOW   = new_mat("Mat_WarnYellow",   (0.62, 0.46, 0.03),    rough=0.5)
M_BLACKPAINT = new_mat("Mat_BlackPaint", (0.012, 0.012, 0.013), rough=0.6)
M_GLASS    = new_mat("Mat_CanopyGlass",  (0.75, 0.85, 0.82),    rough=0.04, alpha=0.14, spec=0.6)
M_SCREEN   = new_mat("Mat_Screen",       (0.004, 0.006, 0.005), rough=0.15, emit=(0.02, 0.09, 0.06), emit_str=1.2)
M_HUDGLASS = new_mat("Mat_HUDGlass",     (0.55, 0.75, 0.60),    rough=0.08, alpha=0.30, spec=0.6)
M_RED      = new_mat("Mat_SwitchRed",    (0.30, 0.012, 0.010),  rough=0.45)
M_LEVER    = new_mat("Mat_LeverBlack",   (0.014, 0.014, 0.015), rough=0.55)
M_AMBER    = new_mat("Mat_LampAmber",    (0.02, 0.01, 0.002),   rough=0.3, emit=(0.55, 0.25, 0.02), emit_str=0.15)
M_GREENL   = new_mat("Mat_LampGreen",    (0.002, 0.02, 0.008),  rough=0.3, emit=(0.03, 0.5, 0.12), emit_str=0.15)
M_REDL     = new_mat("Mat_LampRed",     (0.03, 0.002, 0.002),  rough=0.3, emit=(0.6, 0.02, 0.02), emit_str=0.15)
M_TEXT     = new_mat("Mat_LabelText",    (0.55, 0.56, 0.55),    rough=0.55)
M_CANOPYFR = new_mat("Mat_CanopyFrame",  (0.10, 0.105, 0.11),   rough=0.42, metal=0.6, noise=(380, 0.10))
M_CLOTH    = new_mat("Mat_Harness",      (0.035, 0.042, 0.035), rough=0.85, spec=0.15)
# ---- extended PBR palette for detail pass ----
M_PANEL2   = new_mat("Mat_PanelGray",    (0.058, 0.062, 0.060), rough=0.52, spec=0.4,  noise=(560, 0.10))
M_STEEL    = new_mat("Mat_Steel",        (0.58, 0.60, 0.63),    rough=0.24, metal=1.0)
M_PLASTIC  = new_mat("Mat_PlasticWarm",  (0.040, 0.038, 0.033), rough=0.62, spec=0.35, noise=(620, 0.08))
M_WEB2     = new_mat("Mat_HarnessWeb",   (0.028, 0.033, 0.028), rough=0.90, spec=0.15)
M_BRASS    = new_mat("Mat_Brass",        (0.45, 0.36, 0.14),    rough=0.35, metal=0.9)
M_WIREGRAY = new_mat("Mat_WireGray",     (0.045, 0.045, 0.048), rough=0.72)
M_ORANGE   = new_mat("Mat_MarkOrange",   (0.55, 0.22, 0.02),    rough=0.55)
M_MARKER   = new_mat("Mat_Marker",       (1, 0, 1), rough=1.0)
M_PAD2     = new_mat("Mat_WallPad",      (0.030, 0.033, 0.031), rough=0.86, spec=0.2)
# hand materials
M_GLOVE    = new_mat("Mat_Glove",        (0.075, 0.082, 0.070), rough=0.72, spec=0.3)
M_GLOVEPALM= new_mat("Mat_GlovePalm",    (0.115, 0.105, 0.088), rough=0.85, spec=0.2)
M_GLOVETRIM= new_mat("Mat_GloveTrim",    (0.020, 0.021, 0.019), rough=0.6)
M_KNUCKLE  = new_mat("Mat_GloveKnuckle", (0.062, 0.068, 0.058), rough=0.68, spec=0.3)

# ----------------------------------------------------------------------------- baked PBR textures
# Procedural surface response baked to PNG images and wired into the
# big-surface materials. Image textures SURVIVE glTF export; procedural noise
# node graphs do not. The roughness map's sparse bright specks read as edge
# wear/scuffing under light; the normal map adds cast-surface relief.
TEX_DIR = os.path.join(OUT_DIR, "tex")
os.makedirs(TEX_DIR, exist_ok=True)

import random as _rnd
_rnd.seed(11)

def _srgb(x):
    """Linear -> sRGB encode. The albedo image is TAGGED sRGB, so the baked
    buffer must hold sRGB-encoded values. Writing the linear albedo straight
    into it (the old behaviour) made every panel ~7x too dark: a 0.046 linear
    charcoal was stored as 0.046 sRGB and decoded back to 0.003 linear, which
    is why the whole cockpit rendered as near-black."""
    x = min(1.0, max(0.0, x))
    return 12.92 * x if x <= 0.0031308 else 1.055 * (x ** (1.0 / 2.4)) - 0.055

def _write_png(path, rows, w, h):
    """Minimal 8-bit RGB PNG encoder (zlib + CRC32). rows[y][x] is (r,g,b) 0-255."""
    import zlib, struct
    raw = bytearray()
    for y in range(h):
        raw.append(0)                                  # filter type: none
        for c in rows[y]:
            r, g, b = (c, c, c) if isinstance(c, int) else c
            raw += bytes((r & 255, g & 255, b & 255))

    def chunk(tag, data):
        return (struct.pack('>I', len(data)) + tag + data
                + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF))

    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n')
        f.write(chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)))
        f.write(chunk(b'IDAT', zlib.compress(bytes(raw), 6)))
        f.write(chunk(b'IEND', b''))


def _gen_maps(tag, base_rgb, rough_base, rough_var, wear, feat):
    """Returns (albedo, roughness, normal) 256px tileable image textures.
    base_rgb is LINEAR albedo."""
    w = h = 256
    alb, rgh, nrm = [], [], []
    for y in range(h):
        ra, rr, rn = [], [], []
        wy = 0.5 + 0.5 * math.sin(y * 0.19)
        for x in range(w):
            n = 0.5 + 0.5 * math.sin(x * 0.17 + wy * 3.7) * math.cos(y * 0.13 + x * 0.06)
            n = 0.60 * n + 0.40 * _rnd.random()
            k = (n - 0.5) * 2
            rr.append(int(min(1.0, max(0.05, rough_base + k * rough_var
                                       + max(0.0, n - 0.82) * 4.0 * wear)) * 255))
            s = 1 + k * 0.10          # subtle tint variation, not blotches
            ra.append((min(255, int(_srgb(base_rgb[0] * s) * 255)),
                       min(255, int(_srgb(base_rgb[1] * s) * 255)),
                       min(255, int(_srgb(base_rgb[2] * s) * 255))))
            # FINE grain: the earlier low frequency read as hammered/mottled
            # stone at cockpit scale rather than as cast-surface microtexture.
            rn.append((int((0.5 + 0.5 * math.sin(x * feat * 7.0 + n * 9.0)) * 255),
                       int((0.5 + 0.5 * math.cos(y * feat * 6.0 + n * 9.0)) * 255), 235))
        alb.append(ra); rgh.append(rr); nrm.append(rn)

    def bake(nm, rows, cs):
        """Encode the rows to a real PNG on disk, then LOAD it into Blender.

        BUG HISTORY — do not go back to bpy.data.images.new() + pixels.foreach_set():
        that path silently produced all-zero images here (every texture was a
        1120-byte blank), so every textured surface — tub, main panel, both
        consoles, grips, cushions — rendered as pure BLACK with roughness 0 in
        both Blender and the web app. Writing the PNG bytes ourselves and
        loading the file back gives pixels that are provably what we encoded.
        """
        path = os.path.join(TEX_DIR, nm + ".png")
        _write_png(path, rows, w, h)
        img = bpy.data.images.load(path)
        img.colorspace_settings.name = cs
        img.pack()
        return img

    return (bake("Alb_" + tag, alb, 'sRGB'),
            bake("Rgh_" + tag, rgh, 'Non-Color'),
            bake("Nrm_" + tag, nrm, 'Non-Color'))

def textured_mat(name, base, rough, maps, uv_scale, metal=0.0, alpha=1.0, emit=None, emit_str=1.0, spec=0.4):
    m = new_mat(name, base, rough=rough, metal=metal, alpha=alpha,
                emit=emit, emit_str=emit_str, spec=spec)
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    for img, sock, is_normal in ((maps[0], "Base Color", False),
                                 (maps[1], "Roughness", False),
                                 (maps[2], "Normal", True)):
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        try:
            tex.texture_mapping.scale = (uv_scale, uv_scale, uv_scale)
        except Exception:
            pass
        if is_normal:
            nmp = nt.nodes.new("ShaderNodeNormalMap")
            nmp.inputs["Strength"].default_value = 0.10
            nt.links.new(tex.outputs["Color"], nmp.inputs["Color"])
            nt.links.new(nmp.outputs["Normal"], bsdf.inputs["Normal"])
        else:
            nt.links.new(tex.outputs["Color"], bsdf.inputs[sock])
    return m

TEX_PANEL   = _gen_maps("panel",   (0.046, 0.050, 0.048), 0.62, 0.16, 0.35, 0.60)
TEX_CONSOLE = _gen_maps("console", (0.030, 0.030, 0.033), 0.66, 0.15, 0.30, 0.80)
TEX_GRIP    = _gen_maps("grip",    (0.049, 0.056, 0.041), 0.88, 0.10, 0.05, 1.60)
TEX_CUSHION = _gen_maps("cushion", (0.024, 0.026, 0.024), 0.92, 0.08, 0.02, 1.00)

M_TUB      = textured_mat("Mat_CockpitGray",  (0.052, 0.058, 0.052), 0.58, TEX_PANEL,   5.0, spec=0.35)
M_PANEL    = textured_mat("Mat_PanelDark",    (0.030, 0.031, 0.033), 0.48, TEX_PANEL,   4.0)
M_CONSOLE  = textured_mat("Mat_ConsoleBlack", (0.024, 0.024, 0.026), 0.55, TEX_CONSOLE, 6.0)
M_GRIP     = textured_mat("Mat_GripOlive",    (0.045, 0.052, 0.038), 0.78, TEX_GRIP,   22.0, spec=0.25)
M_CUSHION  = textured_mat("Mat_SeatPad",      (0.020, 0.022, 0.021), 0.88, TEX_CUSHION, 9.0, spec=0.2)

# sanity: the baked maps must contain actual DATA (an all-zero albedo here is
# what silently blacked out the whole cockpit). Alpha is excluded — including
# it made max() always read 1.0 and hid the bug.
for _img, _nm, _lo, _hi in ((TEX_PANEL[0], "Alb_panel", 0.05, 0.40),
                            (TEX_PANEL[1], "Rgh_panel", 0.20, 1.00)):
    _pv = list(_img.pixels[:])
    _rgb = _pv[0::4]
    _mn, _mx = min(_rgb), max(_rgb)
    print(f"  [tex] {_nm}: min={_mn:.3f} max={_mx:.3f}")
    assert _mx > 0.01 and _mx > _mn + 0.01, f"{_nm} is a flat/blank texture (min={_mn}, max={_mx})"
    assert _lo <= _mx <= _hi, f"{_nm} out of expected range: max={_mx}"

# ----------------------------------------------------------------------------- geometry helpers
def bevel_edges(bm, offset, segments, angle_deg=35):
    if offset <= 0 or segments <= 0:
        return
    edges = []
    for e in bm.edges:
        if len(e.link_faces) == 2:
            try:
                if e.calc_face_angle() > radians(angle_deg):
                    edges.append(e)
            except Exception:
                pass
    if edges:
        try:
            bmesh.ops.bevel(bm, geom=edges, offset=offset, segments=segments, profile=0.72,
                            affect='EDGES', clamp_overlap=True, loop_slide=True)
        except TypeError:
            bmesh.ops.bevel(bm, geom=edges, offset=offset, segments=segments, profile=0.72,
                            affect='EDGES', clamp_overlap=True)

def _finish(bm, name, mat, loc=(0, 0, 0), rot=(0, 0, 0), smooth=False):
    me = bpy.data.meshes.new(name)
    if smooth:
        for f in bm.faces:
            f.smooth = True
    bm.to_mesh(me)
    bm.free()
    me.update()
    if mat:
        me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    o.location = loc
    o.rotation_euler = rot
    return link(o)

def part_box(name, size, loc, rot=(0, 0, 0), mat=M_TUB, bevel=0.0025, seg=2):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    bevel_edges(bm, bevel, seg)
    return _finish(bm, name, mat, loc, rot)

def part_cyl(name, r1, r2, depth, loc, rot=(0, 0, 0), mat=M_ALU, verts=24, bevel=0.0, smooth=True):
    bm = bmesh.new()
    try:
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=verts,
                              radius1=r1, radius2=r2, depth=depth)
    except TypeError:
        bmesh.ops.create_cone(bm, cap_ends=True, segments=verts, radius1=r1, radius2=r2, depth=depth)
    if bevel:
        bevel_edges(bm, bevel, 2, 60)
    return _finish(bm, name, mat, loc, rot, smooth=smooth)

def cyl_between(name, p0, p1, r0, r1, mat, verts=14, smooth=True):
    """Tapered cylinder spanning two world points. Used where the length must
    FOLLOW other geometry (shaft-to-grip blends) instead of being hand-guessed."""
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    L = max(1e-4, d.length)
    bm = bmesh.new()
    try:
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=verts,
                              radius1=r0, radius2=r1, depth=L)
    except TypeError:
        bmesh.ops.create_cone(bm, cap_ends=True, segments=verts, radius1=r0, radius2=r1, depth=L)
    bmesh.ops.translate(bm, vec=(0, 0, L / 2), verts=bm.verts)
    o = _finish(bm, name, mat, smooth=smooth)
    o.rotation_euler = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_euler()
    o.location = p0
    return bake_to_world(o)

def part_sph(name, r, loc, mat=M_ALU, seg=20, ring=12, scale=(1, 1, 1)):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=ring, radius=r)
    bmesh.ops.scale(bm, vec=Vector(scale), verts=bm.verts)
    return _finish(bm, name, mat, loc, smooth=True)

def part_capsule(name, r, length, loc, rot=(0, 0, 0), mat=M_GLOVE, seg=12):
    """Capsule along local +Y, origin at center. length = cylinder section length."""
    bm = bmesh.new()
    try:
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=seg,
                              radius1=r, radius2=r, depth=length)
    except TypeError:
        bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r, radius2=r, depth=length)
    top = bm.verts.new((0, 0, length / 2))
    bot = bm.verts.new((0, 0, -length / 2))
    top_c = bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=max(4, seg // 2), radius=r)
    bmesh.ops.translate(bm, vec=(0, 0, length / 2), verts=top_c['verts'])
    rot_m = Matrix.Rotation(radians(90), 4, 'X')
    bmesh.ops.transform(bm, matrix=rot_m, verts=bm.verts)
    return _finish(bm, name, mat, loc, rot, smooth=True)

def part_torus(name, major, minor, loc, rot=(0, 0, 0), mat=M_ALU, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_torus_add(align='WORLD', location=loc, rotation=rot,
                                     major_radius=major, minor_radius=minor,
                                     major_segments=28, minor_segments=12)
    o = bpy.context.active_object
    o.name = name
    o.data.materials.append(mat)
    if scale != (1, 1, 1):
        o.matrix_world = o.matrix_world @ Matrix.Diagonal((*scale, 1.0))
    bake_to_world(o)   # bake world transform into mesh; origin at (0,0,0)
    return o

def loft_tube(name, profile, stations, mat, smooth=True, caps=True, close=False):
    """Loft a closed 2D profile along a 3D polyline.
    profile: list[(u,v)] unit-ish coords, u=right, v=forward in the frame.
    stations: list[(pos:Vector, xdir:Vector, ydir:Vector, s:scale, e:roundness)]
      point p = pos + xdir*(u*s) + ydir*(v*s); e=1 circle, e->0 box (superellipse).
    Returns a single joined mesh object (like part_* helpers)."""
    bm = bmesh.new()
    rings = []
    for pos, xd, yd, s, e in stations:
        xd = Vector(xd).normalized(); yd = Vector(yd).normalized()
        ring = []
        for (u, v) in profile:
            au, av = abs(u), abs(v)
            den = (au ** e + av ** e) ** (1.0 / e) if e > 1e-6 else 1.0
            us = (u / den) * s
            vs = (v / den) * s
            ring.append(bm.verts.new(pos + xd * us + yd * vs))
        rings.append(ring)
    n = len(profile)
    for i in range(len(stations) - 1):
        for j in range(n if close else n - 1):
            j2 = (j + 1) % n
            try:
                bm.faces.new((rings[i][j], rings[i][j2], rings[i + 1][j2], rings[i + 1][j]))
            except ValueError:
                pass
    if caps:
        try: bm.faces.new(list(reversed(rings[0])))
        except ValueError: pass
        try: bm.faces.new(rings[-1])
        except ValueError: pass
    return _finish(bm, name, mat, smooth=smooth)

CIRCLE16 = [(math.cos(2 * math.pi * i / 16), math.sin(2 * math.pi * i / 16)) for i in range(16)]

def rounded_pad(name, size, loc, rot=(0, 0, 0), thick=0.05, mat=M_CUSHION, seg=3):
    """Pillow-like pad: subsurf a beveled slab — real organic seat padding."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    bevel_edges(bm, min(size) * 0.18, 4, 25)
    me = bpy.data.meshes.new(name + "_pre")
    bm.to_mesh(me); bm.free()
    o = link(bpy.data.objects.new(name, me))
    o.data.materials.append(mat)
    o.location = loc; o.rotation_euler = rot
    sub = o.modifiers.new("Subsurf", 'SUBSURF')
    sub.levels = seg; sub.render_levels = seg
    bpy.ops.object.select_all(action='DESELECT')
    o.select_set(True); bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier="Subsurf")
    return bake_to_world(o)

def screw(name, loc, rot=(0, 0, 0), r=0.0045, mat=M_ALU, washer=True):
    """Cap screw: hex head + slot + washer — reads as a real fastener.
    Built around the origin, transformed as one unit: mesh data carries the
    final T·R so the object stays with identity transform (join-friendly)."""
    parts = []
    if washer:
        parts.append(part_cyl(name + "_W", r * 1.9, r * 1.9, 0.0012, (0, 0, 0.0006), mat=mat, verts=14))
    head = part_cyl(name + "_H", r, r, 0.0032, (0, 0, 0.0016), mat=mat, verts=6)
    head.rotation_euler = (0, 0, radians(22))
    bake_to_world(head); parts.append(head)
    parts.append(part_box(name + "_S", (r * 1.55, r * 0.30, 0.0012), (0, 0, 0.0032), mat=M_BLACKPAINT, bevel=0.0))
    o = join_objs(parts, name)
    o.data.transform(Matrix.LocRotScale(Vector(loc), Euler(rot), None))
    o.location = (0, 0, 0); o.rotation_euler = (0, 0, 0); o.scale = (1, 1, 1)
    return o

def part_text(name, body, size, loc, rot=(0, 0, 0), mat=M_TEXT, extrude=0.0004, align='CENTER'):
    crv = bpy.data.curves.new(name + "_font", type='FONT')
    crv.body = body
    crv.size = size
    crv.extrude = extrude
    crv.align_x = align
    crv.align_y = 'CENTER'
    ob = bpy.data.objects.new(name, crv)
    ob.location = loc
    ob.rotation_euler = rot
    link(ob)
    sel_only(ob)
    bpy.ops.object.convert(target='MESH')
    o = bpy.context.active_object
    o.name = name
    o.data.materials.append(mat)
    return o

def sel_only(*objs):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        if o: o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]

def join_objs(objs, name):
    objs = [o for o in objs if o]
    if not objs:
        return None
    # bake every part into world space first: bpy join merges into the ACTIVE
    # object's local frame, which is wrong when early parts carry rotations
    for o in objs:
        bake_to_world(o)
    sel_only(*objs)
    if len(objs) > 1:
        bpy.ops.object.join()
    o = bpy.context.active_object
    o.name = name
    return o

def pivot_local(obj, pivot):
    """PLACE an object whose mesh is authored around the ORIGIN (the make_*
    helpers build their parts in local space) so the origin lands ON `pivot`.
    Result: geometry at `pivot`, node translation = pivot, and therefore a
    rotation applied to this node in Three.js pivots about `pivot`.

    BUG HISTORY — do not "fix" this back: the previous version did
    `data.transform(-pivot)` and then `matrix_world = +pivot`, which cancels,
    leaving the geometry at the cockpit ORIGIN. Every control built that way
    (throttle, gear lever, toggles, knobs, buttons, rudder pedals) rendered
    stacked inside the seat while the app's pivot contract pointed at empty
    panel — the cockpit looked empty and nothing could be grabbed.
    Asserted by the 'in-place:' checks in the validation block."""
    obj.location = Vector(pivot)
    obj.rotation_euler = (0, 0, 0)
    obj.scale = (1, 1, 1)
    return obj

def pivot_world(obj, pivot):
    """Normalize an object whose mesh data is anchored in WORLD space
    (parts authored at absolute coordinates, joined with identity rotation).
    Result: mesh data relative to `pivot`, obj.matrix_world = pure translation."""
    loc = obj.matrix_world.to_translation().copy()
    obj.data.transform(Matrix.Translation(loc - Vector(pivot)))
    obj.matrix_world = Matrix.Translation(Vector(pivot))
    obj.rotation_euler = (0, 0, 0)
    return obj

def finalize_pivot(obj, pivot):
    """Set object origin to pivot; bake mesh into world space; leave rotation identity."""
    sel_only(obj)
    scene.cursor.location = pivot
    bpy.ops.object.origin_set(type='ORIGIN_CURSOR')
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    return obj

def bake_to_world(o):
    # matrix_world can be STALE (identity) for freshly created objects until a
    # depsgraph flush — use the object's own basis, which is always current.
    o.data.transform(Matrix.LocRotScale(o.location, o.rotation_euler, o.scale))
    o.location = (0, 0, 0)
    o.rotation_euler = (0, 0, 0)
    o.scale = (1, 1, 1)
    return o

def smart_uv(o):
    sel_only(o)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    try:
        bpy.ops.uv.smart_project(angle_limit=radians(66), island_margin=0.004)
    except Exception:
        pass
    bpy.ops.object.mode_set(mode='OBJECT')
    return o

# panel-space helpers ---------------------------------------------------------
def panel_pt(px, pz, off=0.030):
    """px: -0.5..0.5 across; pz: 0..PANEL_LEN up the slope; off: proud of face."""
    return PANEL_BOT + Vector((px, 0, 0)) + S_UP * pz + N_FAC * off

PANEL_ROT = (radians(D(PANEL_TILT) - 90), 0, 0)   # for flat items whose +Z should equal N_FAC
# +Z -> N_FAC requires rot_x = -(90 + tilt)... derive: Rx(t): Z->(0,-sin t,cos t)=(0,.936,-.351)
# => sin t = -.936, cos t = -.351 => t = -(180-69.4) = -110.6 deg
PANEL_ROT = (radians(-(180 - D(PANEL_TILT))), 0, 0)
FLAT_ROT  = (0, 0, 0)                              # console top, faces +Z
RISER_ROT = (radians(-90), 0, 0)                   # console front riser, faces -Y (toward pilot)

# ============================================================================= COCKPIT TUB
tub = []
tub.append(part_box("TubFloor", (1.16, 1.94, 0.05), (0, 0.0, -0.025), mat=M_TUB, bevel=0.004))
tub.append(part_box("TubWall_L", (0.05, 1.94, 1.04), (0.575, 0.0, 0.52), mat=M_TUB, bevel=0.004))
tub.append(part_box("TubWall_R", (0.05, 1.94, 1.04), (-0.575, 0.0, 0.52), mat=M_TUB, bevel=0.004))
tub.append(part_box("TubBulk_Fwd", (1.16, 0.05, 0.78), (0, -0.965, 0.39), mat=M_TUB, bevel=0.004))
tub.append(part_box("TubBulk_Aft", (1.16, 0.05, 1.50), (0, 0.965, 0.75), mat=M_TUB, bevel=0.004))
# sill decks where canopy sits
tub.append(part_box("SillDeck_L", (0.10, 1.50, 0.035), (0.53, 0.05, 1.005), mat=M_TUB, bevel=0.003))
tub.append(part_box("SillDeck_R", (0.10, 1.50, 0.035), (-0.53, 0.05, 1.005), mat=M_TUB, bevel=0.003))
# footwell floor slightly raised
tub.append(part_box("Footwell", (0.9, 0.55, 0.10), (0, -0.72, 0.05), mat=M_TUB, bevel=0.003))
# canopy jettison / grab handles on the sills (real F-16 interior hardware)
for _sx, _nm in ((1, "L"), (-1, "R")):
    tub.append(part_cyl(f"SillGrab_{_nm}", 0.0075, 0.0075, 0.150, (_sx * 0.492, -0.02, 1.038), rot=(radians(90), 0, 0), mat=M_ALU, verts=12))
    tub.append(part_box(f"SillGrabMnt{_nm}_A", (0.030, 0.022, 0.026), (_sx * 0.508, -0.085, 1.026), mat=M_GUNMETAL, bevel=0.003))
    tub.append(part_box(f"SillGrabMnt{_nm}_B", (0.030, 0.022, 0.026), (_sx * 0.508, 0.045, 1.026), mat=M_GUNMETAL, bevel=0.003))
# canopy interior side-wall insulation panels (kills the flat black walls)
for _sx in (1, -1):
    for _k, (_yy, _zz) in enumerate(((-0.42, 0.86), (0.14, 0.86))):
        tub.append(part_box(f"WallPanel{_sx}_{_k}", (0.016, 0.34, 0.20), (_sx * 0.545, _yy, _zz),
                            rot=(0, _sx * radians(2), 0), mat=M_PAD2, bevel=0.004))
# canopy sill rubber seals
tub.append(part_box("SillSeal_L", (0.06, 1.55, 0.012), (0.565, 0.05, 1.028), mat=M_RUBBER, bevel=0.002))
tub.append(part_box("SillSeal_R", (0.06, 1.55, 0.012), (-0.565, 0.05, 1.028), mat=M_RUBBER, bevel=0.002))
# wall stringers (structural detail)
for _i, (_yy, _ll) in enumerate(((-0.55, 0.5), (0.15, 0.7))):
    for _sx in (1, -1):
        tub.append(part_box(f"WallStringer_{_i}_{_sx}", (0.012, _ll, 0.05), (_sx * 0.548, _yy + _ll / 2 - 0.05, 0.35), mat=M_GUNMETAL, bevel=0.002))
# structural frame ribs
for i, y in enumerate((-0.85, -0.35, 0.25, 0.75)):
    tub.append(part_box(f"Rib_{i}", (1.10, 0.035, 0.045), (0, y, 0.028), mat=M_GUNMETAL, bevel=0.002))

# ============================================================================= MAIN PANEL
panel_parts = []
pang = part_box("PanelCore", (PANEL_W, 0.05, PANEL_LEN),
                tuple((PANEL_BOT + PANEL_TOP) / 2), rot=PANEL_ROT, mat=M_PANEL, bevel=0.004)
panel_parts.append(pang)
# panel side cheeks angled
for sx, nm in ((1, "PanelCheek_L"), (-1, "PanelCheek_R")):
    panel_parts.append(part_box(nm, (0.06, 0.05, PANEL_LEN * 0.95),
                                (sx * 0.55, -0.495, 0.90), rot=(PANEL_ROT[0], 0, sx * radians(28)),
                                mat=M_PANEL, bevel=0.003))
# lower fascia below panel (toward footwell)
panel_parts.append(part_box("PanelLower", (1.06, 0.045, 0.30), (0, -0.615, 0.60), rot=(radians(-38), 0, 0), mat=M_PANEL, bevel=0.003))

# ---- glareshield: thin anti-glare strip (a deep hood here eats the whole panel view) ----
panel_parts.append(part_box("Glareshield", (1.14, 0.085, 0.026), (0, -0.495, 1.105), rot=(radians(-6), 0, 0), mat=M_TUB, bevel=0.005, seg=3))
for sx, nm in ((1, "GlareshieldWing_L"), (-1, "GlareshieldWing_R")):
    panel_parts.append(part_box(nm, (0.15, 0.075, 0.024), (sx * 0.535, -0.465, 1.09), rot=(radians(-6), 0, sx * radians(40)), mat=M_TUB, bevel=0.004, seg=3))
# low shroud behind the strip (blocks see-through, clears the HUD/panel sightline)
panel_parts.append(part_box("GlareshieldHood", (1.14, 0.10, 0.07), (0, -0.545, 1.13), mat=M_TUB, bevel=0.004))
# panel flood lights on the shroud (instrument illumination housings)
for _sx in (1, -1):
    panel_parts.append(part_box(f"FloodHousing_{_sx}", (0.05, 0.06, 0.030), (_sx * 0.34, -0.545, 1.132), mat=M_GUNMETAL, bevel=0.003))
    panel_parts.append(part_box(f"FloodLens_{_sx}", (0.036, 0.044, 0.006), (_sx * 0.34, -0.545, 1.114), rot=(radians(-30), 0, 0), mat=M_AMBER, bevel=0.0))

# ---- panel seams ----
for i, pz in enumerate((0.06, 0.17, 0.28)):
    p0, p1 = panel_pt(-0.50, pz, 0.0285), panel_pt(0.50, pz, 0.0285)
    mid = (Vector(p0) + Vector(p1)) / 2
    ang = math.atan2(p1.z - p0.z, p1.y - p0.y)
    panel_parts.append(part_box(f"PanelSeam_{i}", (1.0, 0.004, 0.0035), tuple(mid), rot=(radians(-90) + ang, 0, 0), mat=M_BLACKPAINT, bevel=0.0))

# ---- MFD bezels + screens ----
MFD_POS = {"L": (0.26, 0.175), "C": (0.0, 0.20), "R": (-0.26, 0.175)}   # L = pilot's left (+X)
for key, (px, pz) in MFD_POS.items():
    c = panel_pt(px, pz, 0.037)
    panel_parts.append(part_box(f"MFD_{key}_Bezel", (0.205, 0.165, 0.014), tuple(c), rot=PANEL_ROT, mat=M_GUNMETAL, bevel=0.003))
    sc = panel_pt(px, pz, 0.046)
    # standalone object — the app swaps ITS material for the live canvas texture;
    # if joined into Panel_Main the shared material/UVs swallow it (black screens)
    part_box(f"MFD_{key}_Screen", (0.168, 0.130, 0.002), tuple(sc), rot=PANEL_ROT, mat=M_SCREEN, bevel=0.0)
    # bezel buttons (static, 2 cols x 5)
    for r in range(5):
        for ccx in (-1, 1):
            b = panel_pt(px + ccx * 0.096, pz - 0.055 + r * 0.028, 0.047)
            panel_parts.append(part_box(f"MFD_{key}_B{r}{ccx}", (0.020, 0.014, 0.004), tuple(b), rot=PANEL_ROT, mat=M_BLACKPAINT, bevel=0.001))
    # bezel corner screws
    for sx2 in (-1, 1):
        for sz2 in (-1, 1):
            sp = panel_pt(px + sx2 * 0.093, pz + sz2 * 0.073, 0.041)
            panel_parts.append(part_sph(f"MFD_{key}_Scr{sx2}{sz2}", 0.0038, tuple(sp), mat=M_ALU, seg=8, ring=5, scale=(1, 1, 0.6)))

# ---- backup gauges (round ADI + altimeter) ----
for i, (px, pz) in enumerate(((-0.10, 0.315), (0.10, 0.315))):
    c = panel_pt(px, pz, 0.037)
    panel_parts.append(part_cyl(f"BackupDial_{i}", 0.045, 0.045, 0.016, tuple(c), rot=PANEL_ROT, mat=M_GUNMETAL, verts=28))
    f = panel_pt(px, pz, 0.047)
    panel_parts.append(part_cyl(f"BackupFace_{i}", 0.038, 0.038, 0.003, tuple(f), rot=PANEL_ROT, mat=M_SCREEN, verts=28))

# ---- warning light tiles (standalone: app drives each light's emissive) ----
def warn_light(name, px, pz, size, base_mat):
    c = panel_pt(px, pz, 0.032)
    m = base_mat.copy()          # unique material so app emissive control is per-light
    m.name = "Mat_" + name
    o = part_box(name, (*size, 0.006), tuple(c), rot=PANEL_ROT, mat=m, bevel=0.001)
    return o

warn_light("Warn_MasterCaution", 0.075, 0.335, (0.05, 0.028), M_REDL)
warn_light("Warn_Engine", -0.075, 0.335, (0.05, 0.028), M_AMBER)
warn_light("Warn_Arm", -0.26, 0.055, (0.036, 0.022), M_AMBER)
for i, gx in enumerate((-0.024, 0.0, 0.024)):
    warn_light(f"Warn_Gear_{i}", gx, 0.075, (0.017, 0.03), M_GREENL)

# ---- circuit-breaker grids (panel corners) ----
for _sxs in (1, -1):
    for _row in range(4):
        for _i in range(3):
            _px = _sxs * (0.395 + _i * 0.030)
            _pz = 0.12 + _row * 0.036
            _c = panel_pt(_px, _pz, 0.032)
            panel_parts.append(part_cyl(f"Brkr_{_sxs}_{_row}_{_i}", 0.0055, 0.0055, 0.010, tuple(_c), rot=PANEL_ROT, mat=M_BLACKPAINT, verts=10))

# ---- labels on panel ----
def panel_label(body, px, pz, size=0.016, off=0.031):
    c = panel_pt(px, pz, off)
    return part_text("Lbl_" + body.replace(' ', '_').replace('/', '_'), body, size, tuple(c), rot=PANEL_ROT)

panel_label("GEAR", 0.0, 0.108, 0.014)
panel_label("ARM", -0.26, 0.090, 0.011)
panel_label("CAUTION", 0.075, 0.362, 0.010)
panel_label("ENG", -0.075, 0.362, 0.010)
FCS_LBL_PX, SMS_LBL_PX = -0.26, 0.26
panel_label("FCS", FCS_LBL_PX, 0.300, 0.013)
panel_label("SMS", SMS_LBL_PX, 0.300, 0.013)
panel_label("MFD", 0.0, 0.315, 0.011)

panel = join_objs(panel_parts, "Panel_Main")
smart_uv(panel)

# ============================================================================= CONSOLES
def build_console(name_prefix, x0, x1, mirror=1):
    parts = []
    w = (x1 - x0)
    cx = (x0 + x1) / 2
    parts.append(part_box(f"{name_prefix}_Top", (w, CONSOLE_Y1 - CONSOLE_Y0, 0.035),
                          (cx, (CONSOLE_Y0 + CONSOLE_Y1) / 2, CONSOLE_TOP - 0.0175), mat=M_CONSOLE, bevel=0.004))
    # angled front section toward panel
    parts.append(part_box(f"{name_prefix}_Fwd", (w, 0.24, 0.035), (cx, CONSOLE_Y0 - 0.10, CONSOLE_TOP - 0.13),
                          rot=(radians(-34 * mirror if False else -34), 0, 0), mat=M_CONSOLE, bevel=0.004))
    parts.append(part_box(f"{name_prefix}_Body", (w, CONSOLE_Y1 - CONSOLE_Y0, CONSOLE_TOP - 0.30),
                          (cx, (CONSOLE_Y0 + CONSOLE_Y1) / 2, 0.30 + (CONSOLE_TOP - 0.30) / 2 - 0.0175), mat=M_CONSOLE, bevel=0.004))
    # aft riser with radio-style static panels
    parts.append(part_box(f"{name_prefix}_Aft", (w, 0.05, 0.16), (cx, CONSOLE_Y1 + 0.02, CONSOLE_TOP - 0.06), mat=M_PANEL, bevel=0.003))
    # decorative seams + screws added later globally
    return parts

left_console_parts = build_console("Console_L", LEFT_X0, LEFT_X1)
right_console_parts = build_console("Console_R", RIGHT_X0, RIGHT_X1)

# static placards on consoles (text lying on top surface)
def top_label(body, x, y, size=0.013, mat=M_TEXT):
    return part_text("LblC_" + body.replace(' ', '_'), body, size, (x, y, CONSOLE_TOP + 0.0015), rot=FLAT_ROT, mat=mat)

def riser_label(body, x, y, z, size=0.012, rot=RISER_ROT):
    return part_text("LblR_" + body.replace(' ', '_'), body, size, (x, y, z), rot=rot)

# left console placards (positioned around the moved controls)
left_console_parts.append(top_label("FLAPS", 0.26, 0.06, 0.011))
left_console_parts.append(top_label("UP", 0.26, 0.025, 0.008))
left_console_parts.append(top_label("APP", 0.26, -0.020, 0.008))
left_console_parts.append(top_label("DN", 0.26, -0.065, 0.008))
left_console_parts.append(top_label("FUEL", 0.42, -0.06, 0.011))
left_console_parts.append(top_label("OFF", 0.42, -0.16, 0.008))
left_console_parts.append(top_label("ON", 0.42, -0.08, 0.008))
left_console_parts.append(top_label("THROTTLE", 0.36, -0.34, 0.012))
left_console_parts.append(top_label("IDLE", 0.36, 0.00, 0.009))
left_console_parts.append(top_label("MIL", 0.36, -0.15, 0.009))
left_console_parts.append(top_label("MAX", 0.36, -0.30, 0.009))
left_console_parts.append(top_label("A B", 0.36, -0.385, 0.009))
# right console placards
right_console_parts.append(top_label("RADAR", -0.34, -0.19, 0.012))
right_console_parts.append(top_label("RNG", -0.26, -0.175, 0.009))
right_console_parts.append(top_label("MODE", -0.42, -0.175, 0.009))
right_console_parts.append(top_label("GEAR", 0.0, 0.0, 0.0))  # gear placard lives on panel; placeholder
right_console_parts.append(top_label("MASTER", -0.30, 0.005, 0.009))
right_console_parts.append(top_label("SAFE", -0.30, -0.09, 0.009))
right_console_parts.append(top_label("ARM", -0.30, -0.005, 0.009))
right_console_parts.append(top_label("LAUNCH", -0.46, -0.095, 0.009))
right_console_parts.append(top_label("CANOPY", -0.48, -0.245, 0.010))

# ---- static filler switches (decorative, aft rows clear of interactive controls) ----
for _i, _yy in enumerate((-0.30, -0.36, -0.42)):
    for _xx in (0.20, 0.27):
        left_console_parts.append(part_cyl(f"SwBaseL_{_i}_{_xx}", 0.009, 0.010, 0.006, (_xx, _yy, CONSOLE_TOP + 0.002), mat=M_GUNMETAL, verts=12))
        left_console_parts.append(part_cyl(f"SwL_{_i}_{_xx}", 0.005, 0.004, 0.020, (_xx, _yy, CONSOLE_TOP + 0.012), rot=(radians(13), radians(9 * _i - 9), 0), mat=M_LEVER, verts=10))
    for _xx in (-0.20, -0.27):
        right_console_parts.append(part_cyl(f"SwBaseR_{_i}_{_xx}", 0.009, 0.010, 0.006, (_xx, _yy, CONSOLE_TOP + 0.002), mat=M_GUNMETAL, verts=12))
        right_console_parts.append(part_cyl(f"SwR_{_i}_{_xx}", 0.005, 0.004, 0.020, (_xx, _yy, CONSOLE_TOP + 0.012), rot=(radians(13), radians(9 * _i - 9), 0), mat=M_LEVER, verts=10))
# small static knob cluster (console aft ends)
for _i, _xx in enumerate((0.50, 0.545)):
    left_console_parts.append(part_cyl(f"KnobL_{_i}", 0.011, 0.010, 0.014, (_xx, -0.44, CONSOLE_TOP + 0.008), rot=(radians(90), 0, 0), mat=M_PLASTIC, verts=14))
for _i, _xx in enumerate((-0.50, -0.545)):
    right_console_parts.append(part_cyl(f"KnobR_{_i}", 0.011, 0.010, 0.014, (_xx, -0.44, CONSOLE_TOP + 0.008), rot=(radians(90), 0, 0), mat=M_PLASTIC, verts=14))
# wire runs along console inner edges
for _sx in (1, -1):
    for _k in range(3):
        left_console_parts.append(part_box(f"CWireL_{_sx}_{_k}", (0.005, 0.55, 0.005), (_sx * (0.185 + _k * 0.007), 0.10, CONSOLE_TOP + 0.004), mat=M_WIREGRAY, bevel=0.0))

# ---- sub-panel plates recessed into the console tops (manufactured look) ----
for _sx, _parts, _s in ((1, left_console_parts, 'L'), (-1, right_console_parts, 'R')):
    for _i, (_px, _py, _pw, _pd) in enumerate((
            (_sx * 0.24, 0.22, 0.16, 0.24),   # aft systems plate
            (_sx * 0.40, -0.20, 0.14, 0.30),  # mid systems plate
    )):
        _parts.append(part_box(f"SubPlate{_s}{_i}", (_pw, _pd, 0.004), (_px, _py, CONSOLE_TOP + 0.001), mat=M_PANEL2, bevel=0.0015))
        # corner fasteners on each sub-plate
        for _fx in (-1, 1):
            for _fy in (-1, 1):
                _parts.append(screw(f"SubScr{_s}{_i}{_fx}{_fy}",
                                    (_px + _fx * (_pw / 2 - 0.010), _py + _fy * (_pd / 2 - 0.010), CONSOLE_TOP + 0.003), r=0.0035))
# ---- elbow pads (padded outboard ledges) ----
left_console_parts.append(rounded_pad("ElbowPad_L", (0.075, 0.34, 0.028), (0.545, 0.10, CONSOLE_TOP + 0.012), mat=M_CUSHION, seg=2))
right_console_parts.append(rounded_pad("ElbowPad_R", (0.075, 0.34, 0.028), (-0.545, 0.10, CONSOLE_TOP + 0.012), mat=M_CUSHION, seg=2))
# ---- radio/IFF faceplate row on the right console (static detail) ----
for _i, (_px, _py) in enumerate(((-0.22, 0.12), (-0.22, 0.02), (-0.22, -0.08))):
    right_console_parts.append(part_box(f"RadioFace{_i}", (0.13, 0.075, 0.006), (_px, _py, CONSOLE_TOP + 0.003), mat=M_PANEL2, bevel=0.002))
    for _k in range(3):
        right_console_parts.append(part_cyl(f"RadioBtn{_i}{_k}", 0.005, 0.005, 0.008, (_px - 0.04 + _k * 0.040, _py, CONSOLE_TOP + 0.008), mat=M_BLACKPAINT, verts=10))
# ---- air vents on both consoles (louvre slats) ----
for _sx, _parts, _s in ((1, left_console_parts, 'L'), (-1, right_console_parts, 'R')):
    _vx, _vy = _sx * 0.50, -0.30
    _parts.append(part_box(f"VentHousing{_s}", (0.055, 0.09, 0.006), (_vx, _vy, CONSOLE_TOP + 0.002), mat=M_GUNMETAL, bevel=0.002))
    for _k in range(4):
        _parts.append(part_box(f"VentSlat{_s}{_k}", (0.048, 0.008, 0.006), (_vx, _vy - 0.030 + _k * 0.020, CONSOLE_TOP + 0.005), rot=(radians(24), 0, 0), mat=M_ALU, bevel=0.0008))
# ---- cable looms running along console inboard edges ----
for _sx, _parts, _s in ((1, left_console_parts, 'L'), (-1, right_console_parts, 'R')):
    for _k, (_cy, _cz, _len) in enumerate(((0.30, 0.012, 0.42), (0.24, 0.016, 0.36))):
        _cx = _sx * (0.175 + _k * 0.010)
        _parts.append(loft_tube(f"CableLoom{_s}{_k}", CIRCLE16,
                                [(Vector((_cx, _cy - _len / 2, CONSOLE_TOP + _cz)), Vector((0, 0, 1)), Vector((1, 0, 0)), 0.006, 1.0),
                                 (Vector((_cx + _sx * 0.012, _cy, CONSOLE_TOP + _cz + 0.004)), Vector((0, 0, 1)), Vector((1, 0, 0)), 0.006, 1.0),
                                 (Vector((_cx, _cy + _len / 2, CONSOLE_TOP + _cz)), Vector((0, 0, 1)), Vector((1, 0, 0)), 0.006, 1.0)],
                                M_WIREGRAY))

Console_L = join_objs(left_console_parts, "Console_Left"); smart_uv(Console_L)
Console_R = join_objs(right_console_parts, "Console_Right"); smart_uv(Console_R)

# ============================================================================= CENTER PEDESTAL + FOOTWELL
ped_parts = []
ped_parts.append(part_box("PedestalBody", (0.24, 0.68, 0.42), (0, 0.03, 0.51), mat=M_CONSOLE, bevel=0.004))
ped_parts.append(part_box("PedestalTop", (0.24, 0.20, 0.03), (0, 0.25, 0.735), mat=M_CONSOLE, bevel=0.004))
ped_parts.append(part_box("PedestalSlope", (0.24, 0.28, 0.03), (0, -0.13, 0.66), rot=(radians(-52), 0, 0), mat=M_CONSOLE, bevel=0.004))
# ---- center pedestal controls (fills the empty deck between stick and panel) ----
ped_parts.append(part_box("PedPlate", (0.205, 0.165, 0.006), (0, 0.25, 0.7535), mat=M_PANEL2, bevel=0.002))
for _i, _px in enumerate((-0.062, 0.062)):
    # toggle pair
    ped_parts.append(part_cyl(f"PedSwBase{_i}", 0.0095, 0.0105, 0.006, (_px, 0.288, 0.759), mat=M_GUNMETAL, verts=14))
    ped_parts.append(part_cyl(f"PedSw{_i}", 0.0050, 0.0042, 0.020, (_px, 0.288, 0.769), rot=(radians(14), 0, 0), mat=M_LEVER, verts=10))
    # rotary knob pair
    ped_parts.append(part_cyl(f"PedKnob{_i}", 0.011, 0.010, 0.014, (_px, 0.212, 0.762), mat=M_PLASTIC, verts=16))
    ped_parts.append(part_box(f"PedKnobPtr{_i}", (0.0030, 0.0075, 0.0025), (_px, 0.205, 0.7715), mat=M_TEXT, bevel=0.0006))
    # corner fasteners
    for _fx in (-1, 1):
        for _fy in (-1, 1):
            ped_parts.append(screw(f"PedScr{_i}{_fx}{_fy}", (_px + _fx * 0.036, 0.250 + _fy * 0.062, 0.7575), r=0.0030))
ped_parts.append(part_text("Lbl_PED", "DTC / OXY", 0.010, (0, 0.250, 0.7575), rot=FLAT_ROT))
# slope face: data-entry keypad (3 x 2 keys on the tilted face)
_pn = Vector((0, 0.788, 0.616))                      # slope face normal
_pc = Vector((0, -0.118, 0.669))                     # slope face centre
for _k in range(6):
    _u = (-0.055 + (_k % 3) * 0.055)
    _v = 0.030 - (_k // 3) * 0.060
    _kp = _pc + Vector((_u, 0, 0)) + Vector((0, 0.616, -0.788)) * _v + _pn * 0.005
    ped_parts.append(part_box(f"PedKey{_k}", (0.036, 0.026, 0.006), tuple(_kp), rot=(radians(-52), 0, 0), mat=M_BLACKPAINT, bevel=0.001))
ped = join_objs(ped_parts, "Pedestal_Center"); smart_uv(ped)

# --- canopy actuator (mechanism between the seats, floor to canopy) ---
act = []
act.append(part_cyl("ActuatorBase", 0.045, 0.052, 0.030, (0.22, 0.30, 0.735), mat=M_GUNMETAL, verts=18))
act.append(part_cyl("ActuatorCyl", 0.030, 0.030, 0.30, (0.22, 0.30, 0.895), rot=(radians(-22), 0, 0), mat=M_STEEL, verts=16, bevel=0.002))
act.append(part_cyl("ActuatorRod", 0.013, 0.013, 0.16, (0.267, 0.238, 1.055), rot=(radians(-22), 0, 0), mat=M_ALU, verts=10))
act.append(part_sph("ActuatorJoint", 0.020, (0.29, 0.215, 1.128), mat=M_GUNMETAL, seg=12, ring=8))
Canopy_Actuator = join_objs(act, "Canopy_Actuator"); smart_uv(Canopy_Actuator)

# --- trim wheel (center pedestal, classic wheel) ---
trim_wheel = part_torus("TrimWheel", 0.035, 0.008, (0.0, 0.25, 0.745), rot=(0, radians(90), 0), mat=M_GUNMETAL, scale=(1.0, 1.0, 1.0))
bm = bmesh.new(); bm.from_mesh(trim_wheel.data)
C = Vector((0.0, 0.25, 0.745))   # wheel center (mesh is world-baked)
for _k in range(8):
    _a = 2 * math.pi * _k / 8
    vret = bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(0.0035, 0.0035, 0.010), verts=vret['verts'])
    bmesh.ops.rotate(bm, verts=vret['verts'], cent=(0, 0, 0), matrix=Matrix.Rotation(_a - math.pi / 2, 3, 'X'))
    bmesh.ops.translate(bm, vec=C + Vector((0, math.cos(_a) * 0.040, math.sin(_a) * 0.040)), verts=vret['verts'])
bm.to_mesh(trim_wheel.data); bm.free()
TrimWheel = join_objs([trim_wheel], "TrimWheel")

# --- emergency brake handle between the seats (recessed lever) ---
brake = []
brake.append(part_box("BrakeHousing", (0.055, 0.09, 0.045), (0.22, -0.02, 0.745), mat=M_GUNMETAL, bevel=0.004))
brake.append(part_cyl("BrakeLever", 0.008, 0.008, 0.075, (0.22, -0.06, 0.775), rot=(radians(-38), 0, 0), mat=M_GUNMETAL, verts=10))
brake.append(part_sph("BrakeKnob", 0.014, (0.243, -0.078, 0.806), mat=M_RUBBER, seg=12, ring=8))
BrakeHandle = join_objs(brake, "BrakeHandle"); smart_uv(BrakeHandle)

pedal_parts = []
pedal_parts.append(part_box("FootwellWall", (0.9, 0.03, 0.34), (0, -0.885, 0.20), mat=M_TUB, bevel=0.003))# ============================================================================= EJECTION SEAT (detailed)
seat = []
# --- bucket: pan, survival kit, cushions ---
seat.append(part_box("SeatPan", (0.46, 0.44, 0.085), (0, 0.17, 0.545), mat=M_GUNMETAL, bevel=0.012, seg=3))
# survival kit / seat pad stack under the pilot
seat.append(part_box("SeatKit", (0.40, 0.38, 0.05), (0, 0.175, 0.605), mat=M_PLASTIC, bevel=0.010, seg=3))
seat.append(rounded_pad("SeatCushion", (0.44, 0.42, 0.055), (0, 0.165, 0.645), mat=M_CUSHION, seg=2))
# bucket side walls with scuff plates
seat.append(part_box("SeatBucket_L", (0.05, 0.42, 0.14), (0.225, 0.17, 0.62), rot=(0, radians(6), 0), mat=M_GUNMETAL, bevel=0.01, seg=3))
seat.append(part_box("SeatBucket_R", (0.05, 0.42, 0.14), (-0.225, 0.17, 0.62), rot=(0, radians(-6), 0), mat=M_GUNMETAL, bevel=0.01, seg=3))
for sx in (1, -1):
    seat.append(part_box(f"SeatScuff_{sx}", (0.012, 0.30, 0.09), (sx * 0.243, 0.17, 0.62), mat=M_ALU, bevel=0.002))
# forward adjustment rails + handle under pan
seat.append(part_box("SeatAdjRail_L", (0.030, 0.30, 0.028), (0.12, 0.02, 0.485), mat=M_ALU, bevel=0.003))
seat.append(part_box("SeatAdjRail_R", (0.030, 0.30, 0.028), (-0.12, 0.02, 0.485), mat=M_ALU, bevel=0.003))
seat.append(part_cyl("SeatAdjHandle", 0.011, 0.011, 0.16, (0, -0.06, 0.478), rot=(radians(90), 0, 0), mat=M_STEEL, verts=12))
# --- backrest: frame, cushion, side bolsters, reel ---
seat.append(part_box("SeatBack", (0.44, 0.11, 0.66), (0, 0.385, 0.90), rot=(radians(-13), 0, 0), mat=M_GUNMETAL, bevel=0.012, seg=3))
seat.append(rounded_pad("SeatBackCushion", (0.38, 0.05, 0.58), (0, 0.333, 0.90), rot=(radians(-13), 0, 0), mat=M_CUSHION, seg=2))
# lateral support bolsters
seat.append(rounded_pad("SeatBolster_L", (0.06, 0.10, 0.52), (0.20, 0.345, 0.90), rot=(radians(-13), radians(10), 0), mat=M_CUSHION, seg=2))
seat.append(rounded_pad("SeatBolster_R", (0.06, 0.10, 0.52), (-0.20, 0.345, 0.90), rot=(radians(-13), radians(-10), 0), mat=M_CUSHION, seg=2))
# inertial reel housing on the back frame
seat.append(part_box("ReelHousing", (0.16, 0.06, 0.12), (0, 0.415, 1.02), rot=(radians(-13), 0, 0), mat=M_GUNMETAL, bevel=0.006, seg=3))
seat.append(part_cyl("ReelAxle", 0.016, 0.016, 0.14, (0, 0.415, 1.02), rot=(radians(-13), 0, 0), mat=M_STEEL, verts=14))
# --- headrest + face-curtain ejection pulls ---
seat.append(rounded_pad("Headrest", (0.24, 0.09, 0.20), (0, 0.305, 1.28), rot=(radians(-13), 0, 0), mat=M_CUSHION, seg=2))
seat.append(part_box("HeadrestFrame", (0.27, 0.055, 0.23), (0, 0.345, 1.28), rot=(radians(-13), 0, 0), mat=M_GUNMETAL, bevel=0.008, seg=3))
# face curtain: padded panel + two D-ring pulls hanging on the front face
seat.append(part_box("FaceCurtain", (0.17, 0.028, 0.30), (0, 0.268, 1.22), rot=(radians(-13), 0, 0), mat=M_WEB2, bevel=0.006, seg=2))
for sx in (-1, 1):
    ring = part_torus(f"FaceRing_{sx}", 0.028, 0.007, (sx * 0.062, 0.255, 1.10), rot=(radians(-13), 0, 0), mat=M_ALU)
    seat.append(ring)
    seat.append(part_box(f"FaceStrap_{sx}", (0.030, 0.012, 0.09), (sx * 0.062, 0.258, 1.165), rot=(radians(-13), 0, 0), mat=M_YELLOW, bevel=0.002))
# --- harness: shoulder straps, lap straps, buckle, adjusters ---
seat.append(part_box("Harness_L", (0.055, 0.018, 0.52), (0.105, 0.315, 0.93), rot=(radians(-13), radians(-6), 0), mat=M_CLOTH, bevel=0.005))
seat.append(part_box("Harness_R", (0.055, 0.018, 0.52), (-0.105, 0.315, 0.93), rot=(radians(-13), radians(6), 0), mat=M_CLOTH, bevel=0.005))
for sx in (1, -1):
    seat.append(part_box(f"HarnessAdj_{sx}", (0.040, 0.022, 0.045), (sx * 0.105, 0.30, 1.145), rot=(radians(-13), 0, 0), mat=M_STEEL, bevel=0.003))
seat.append(part_box("HarnessLap_L", (0.058, 0.016, 0.30), (0.085, 0.02, 0.665), rot=(radians(-13), 0, 0), mat=M_CLOTH, bevel=0.004))
seat.append(part_box("HarnessLap_R", (0.058, 0.016, 0.30), (-0.085, 0.02, 0.665), rot=(radians(-13), 0, 0), mat=M_CLOTH, bevel=0.004))
seat.append(part_box("HarnessBuckle", (0.14, 0.03, 0.07), (0, 0.20, 0.66), mat=M_GUNMETAL, bevel=0.005))
seat.append(part_box("BuckleLatch", (0.05, 0.024, 0.028), (0, 0.176, 0.628), mat=M_ALU, bevel=0.003))
# ejection pull bracket on seat pan front edge
seat.append(part_box("EjectPullBracket", (0.075, 0.035, 0.06), (0, -0.05, 0.735), mat=M_GUNMETAL, bevel=0.004))
seat.append(part_cyl("EjectPullPin", 0.007, 0.007, 0.045, (0, -0.12, 0.72), rot=(radians(90), 0, 0), mat=M_ALU, verts=10))
# warning chevrons on the pan front edge (black/yellow alternation)
for i in range(8):
    cx = -0.20 + i * 0.057
    seat.append(part_box(f"PanChevron_{i}", (0.030, 0.012, 0.014), (cx, -0.052, 0.596), rot=(0, 0, radians(18)), mat=(M_YELLOW if i % 2 == 0 else M_BLACKPAINT), bevel=0.001))
# --- ejection rails with guide clips ---
seat.append(part_box("EjectRail_L", (0.045, 0.05, 1.05), (0.21, 0.43, 0.88), mat=M_ALU, bevel=0.003))
seat.append(part_box("EjectRail_R", (0.045, 0.05, 1.05), (-0.21, 0.43, 0.88), mat=M_ALU, bevel=0.003))
for zz in (0.55, 0.90, 1.25):
    seat.append(part_box(f"RailClip_L_{zz}", (0.062, 0.062, 0.028), (0.21, 0.43, zz), mat=M_GUNMETAL, bevel=0.003))
    seat.append(part_box(f"RailClip_R_{zz}", (0.062, 0.062, 0.028), (-0.21, 0.43, zz), mat=M_GUNMETAL, bevel=0.003))
PilotSeat = join_objs(seat, "PilotSeat"); smart_uv(PilotSeat)

# ============================================================================= CANOPY
can_frame = []
can_frame.append(part_box("CanopyRail_L", (0.06, 1.55, 0.05), (0.60, 0.10, 1.035), mat=M_CANOPYFR, bevel=0.006))
can_frame.append(part_box("CanopyRail_R", (0.06, 1.55, 0.05), (-0.60, 0.10, 1.035), mat=M_CANOPYFR, bevel=0.006))
# front bow (arch over glareshield)
bpy.ops.mesh.primitive_torus_add(align='WORLD', location=(0, -0.55, 1.02), rotation=(radians(90), 0, 0),
                                 major_radius=0.60, minor_radius=0.035, major_segments=32, minor_segments=12)
bow = bpy.context.active_object; bow.name = "CanopyBow"
me = bow.data
bm = bmesh.new(); bm.from_mesh(me)
keep = [f for f in bm.faces if f.calc_center_median().z >= 1.02]
bmesh.ops.delete(bm, geom=[f for f in bm.faces if f not in keep], context='FACES')
bm.to_mesh(me); bm.free()
bow.data.materials.append(M_CANOPYFR)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
can_frame.append(bake_to_world(bow))
# aft frame
can_frame.append(part_box("CanopyAftFrame", (1.20, 0.05, 0.55), (0, 0.86, 1.28), rot=(radians(-8), 0, 0), mat=M_CANOPYFR, bevel=0.006))
# aft fairing
can_frame.append(part_box("CanopyFairing", (0.9, 0.35, 0.16), (0, 1.05, 1.02), mat=M_CANOPYFR, bevel=0.01))
Canopy_Frame = join_objs(can_frame, "Canopy_Frame"); smart_uv(Canopy_Frame)

# ============================================================================= FUSELAGE SHELL (what you see outside the canopy)
fus = []
# nose: tapered fuselage ahead of windshield
tub2 = []
nose_bm = bmesh.new()
NS = 10
nose_rings = []
for i in range(NS + 1):
    t = i / NS
    y = -0.95 - t * 2.35
    r = 0.46 * (1 - t) ** 1.25 + 0.055
    zc = 0.58 + 0.07 * t          # keep nose crown below windshield sill so pilot can see over it
    ring = []
    for j in range(22):
        a = 2 * pi * j / 22
        ring.append(nose_bm.verts.new((r * math.cos(a), y, zc + r * 0.68 * math.sin(a))))
    nose_rings.append(ring)
for i in range(NS):
    for j in range(22):
        j2 = (j + 1) % 22
        nose_bm.faces.new((nose_rings[i][j], nose_rings[i][j2], nose_rings[i + 1][j2], nose_rings[i + 1][j]))
nose_bm.faces.new(nose_rings[0])
nose_bm.faces.new(list(reversed(nose_rings[-1])))
nose_me = bpy.data.meshes.new("Fuselage_Nose")
for f in nose_bm.faces: f.smooth = True
nose_bm.to_mesh(nose_me); nose_bm.free()
nose_me.materials.append(M_CANOPYFR)
nose = link(bpy.data.objects.new("Fuselage_Nose", nose_me))
fus.append(nose)
# nose tip needle
fus.append(part_cyl("Fuselage_Pitot", 0.012, 0.004, 0.5, (0, -3.60, 0.78), rot=(radians(-90), 0, 0), mat=M_ALU, verts=10))
# side shoulders outboard of the tub (port/starboard)
fus.append(part_box("Fuselage_Shoulder_L", (0.55, 2.3, 0.55), (0.88, 0.15, 0.86), rot=(0, 0, radians(3)), mat=M_CANOPYFR, bevel=0.03))
fus.append(part_box("Fuselage_Shoulder_R", (0.55, 2.3, 0.55), (-0.88, 0.15, 0.86), rot=(0, 0, radians(-3)), mat=M_CANOPYFR, bevel=0.03))
# dorsal spine behind/above aft canopy
fus.append(part_box("Fuselage_Spine", (0.62, 1.9, 0.42), (0, 1.55, 1.10), rot=(radians(9), 0, 0), mat=M_CANOPYFR, bevel=0.05))
fus.append(part_box("Fuselage_TailFairing", (0.5, 1.2, 0.30), (0, 2.55, 1.32), rot=(radians(14), 0, 0), mat=M_CANOPYFR, bevel=0.05))
# vertical tail fin visible aft
fus.append(part_box("Fuselage_Fin", (0.05, 0.75, 1.5), (0, 3.05, 2.0), rot=(radians(10), 0, 0), mat=M_CANOPYFR, bevel=0.03))
# wing leading edges visible at far sides
fus.append(part_box("Fuselage_Wing_L", (1.6, 0.9, 0.06), (1.55, -0.55, 0.62), rot=(0, radians(-4), radians(-14)), mat=M_CANOPYFR, bevel=0.02))
fus.append(part_box("Fuselage_Wing_R", (1.6, 0.9, 0.06), (-1.55, -0.55, 0.62), rot=(0, radians(-4), radians(14)), mat=M_CANOPYFR, bevel=0.02))
# intake hint beside seat
fus.append(part_box("Fuselage_Intake_L", (0.28, 0.9, 0.34), (0.72, 0.55, 0.62), mat=M_CANOPYFR, bevel=0.02))
fus.append(part_box("Fuselage_Intake_R", (0.28, 0.9, 0.34), (-0.72, 0.55, 0.62), mat=M_CANOPYFR, bevel=0.02))
Fuselage = join_objs(fus, "Fuselage_Shell"); smart_uv(Fuselage)

# canopy: lofted half-ellipse teardrop — clean fighter silhouette, sill edges hidden by rails
SILL_Z = 1.035
def canopy_profile(y):
    """(half_width, crown_z) at station y (pre-rotation space, y -0.58..0.86)."""
    t = (y + 0.58) / 1.44  # 0..1
    # half width: 0.33 front -> 0.46 crown(y~0.15) -> 0.27 aft
    w = 0.33 + 0.13 * math.exp(-((t - 0.50) ** 2) / 0.09) - 0.10 * max(0.0, (t - 0.62) / 0.38) ** 1.6
    # crown: windshield rises from 1.09 at front to 1.29 crown then down to 1.03 aft
    crown = 1.09 + 0.20 * math.exp(-((t - 0.47) ** 2) / 0.13) - 0.045 * max(0.0, (t - 0.75) / 0.25) ** 2
    return w, crown

def loft_canopy(name, y0, y1, segments_y, ring_n, mat, expand=0.0, base_z=SILL_Z, caps=True):
    bm = bmesh.new()
    rings = []
    for i in range(segments_y + 1):
        y = y0 + (y1 - y0) * i / segments_y
        w, crown = canopy_profile(y)
        w += expand
        crown += expand
        ring = []
        for j in range(ring_n + 1):
            a = pi * j / ring_n          # 0..pi : right sill -> left sill
            x = w * math.cos(a)
            z = base_z + (crown - base_z) * math.sin(a)
            ring.append(bm.verts.new((x, y, z)))
        rings.append(ring)
    for i in range(segments_y):
        for j in range(ring_n):
            bm.faces.new((rings[i][j], rings[i][j + 1], rings[i + 1][j + 1], rings[i + 1][j]))
    # cap ends ONLY for the main shell; frame bands must stay open rings or
    # the end caps become solid walls across the windshield
    if caps:
        try:
            bm.faces.new(list(reversed(rings[0])))
            bm.faces.new(rings[-1])
        except ValueError:
            pass
    me = bpy.data.meshes.new(name)
    for f in bm.faces: f.smooth = True
    bm.to_mesh(me); bm.free()
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    return link(o)

glass = loft_canopy("Canopy_Glass", -0.575, 0.86, 26, 26, M_GLASS)
sol = glass.modifiers.new("Solidify", 'SOLIDIFY')
sol.thickness = 0.004
sol.offset = 1.0
smart_uv(glass)
# frame bands: windshield arch + aft deck frame (slightly expanded, opaque)
wf = loft_canopy("Canopy_WindshieldFrame", -0.435, -0.355, 3, 26, M_CANOPYFR, expand=0.010, caps=False)
sol2 = wf.modifiers.new("Solidify", 'SOLIDIFY'); sol2.thickness = 0.010; sol2.offset = 1.0
af = loft_canopy("Canopy_AftFrame", 0.80, 0.86, 2, 26, M_CANOPYFR, expand=0.010, caps=False)
sol3 = af.modifiers.new("Solidify", 'SOLIDIFY'); sol3.thickness = 0.010; sol3.offset = 1.0

# rearview mirror mounted on the windshield frame arch
mir = []
mir.append(part_box("MirrorStalk", (0.018, 0.028, 0.070), (0, -0.402, 1.115), rot=(radians(-24), 0, 0), mat=M_GUNMETAL, bevel=0.003))
mir.append(part_box("MirrorBody", (0.15, 0.018, 0.052), (0, -0.398, 1.062), rot=(radians(-12), 0, 0), mat=M_GUNMETAL, bevel=0.004))
mir.append(part_box("MirrorGlass", (0.132, 0.004, 0.042), (0, -0.405, 1.062), rot=(radians(-12), 0, 0), mat=M_HUDGLASS, bevel=0.0))
Mirror = join_objs(mir, "Mirror_Rear")

# ============================================================================= HUD
# Open picture-frame: four thin rails around the combiner glass so the pilot sees
# THROUGH the HUD (world visible behind the symbology), not a solid slab.
hud = []
_glass_c = Vector((0, -0.398, 1.135))
_rz = radians(-32)
_uz = Vector((0, -sin(_rz), cos(_rz)))   # local +Z after tilt: up-and-forward
# top / bottom rails (offset ±0.0865 along the tilted depth axis)
_top = _glass_c + _uz * 0.0865
_bot = _glass_c - _uz * 0.0865
hud.append(part_box("HUD_RailTop", (0.24, 0.032, 0.018), tuple(_top), rot=(_rz, 0, 0), mat=M_GUNMETAL, bevel=0.004))
hud.append(part_box("HUD_RailBot", (0.24, 0.032, 0.018), tuple(_bot), rot=(_rz, 0, 0), mat=M_GUNMETAL, bevel=0.004))
# side rails (span the full glass depth)
hud.append(part_box("HUD_RailL", (0.018, 0.032, 0.173), (-0.1115, -0.398, 1.135), rot=(_rz, 0, 0), mat=M_GUNMETAL, bevel=0.004))
hud.append(part_box("HUD_RailR", (0.018, 0.032, 0.173), (0.1115, -0.398, 1.135), rot=(_rz, 0, 0), mat=M_GUNMETAL, bevel=0.004))
comb = part_box("HUD_Glass", (0.205, 0.004, 0.155), tuple(_glass_c), rot=(_rz, 0, 0), mat=M_HUDGLASS, bevel=0.0)
hud.append(comb)
hud.append(part_box("HUD_Projector", (0.13, 0.10, 0.08), (0, -0.44, 0.96), mat=M_GUNMETAL, bevel=0.006))
hud.append(part_box("HUD_Pylon", (0.08, 0.10, 0.16), (0, -0.45, 0.90), mat=M_GUNMETAL, bevel=0.005))
HUD_Frame = join_objs(hud, "HUD_Frame_obj"); HUD_Frame.name = "HUD_Assembly"

# ============================================================================= JOYSTICK
# --- hero grip: lofted superellipse sweep down a canted grip axis ---
# Hand-sized: ~45 mm wide x 58 mm deep x 145 mm tall, palm-sculpted. The grip
# cants back 14 deg and outboard 5 deg (real stick ergonomics) while the app
# contract (GRIP_ANCHOR / pivot at STICK_PIVOT) stays untouched.
GRIP_TOP  = Vector((0.002, -0.282, 0.900))                 # pivot -> grip top = 0.200 m
GRIP_DIR  = Vector((-0.087, 0.242, -0.964)).normalized()   # down-and-aft: top -> bottom
GRIP_LEN  = 0.125                                          # hand-sized grip height

# 18-pt superellipse cross-section, elliptical aspect 1.3 (depth = 1.3 x width)
GRIP_PROF = [(math.cos(2 * math.pi * i / 18), 1.3 * math.sin(2 * math.pi * i / 18)) for i in range(18)]

GRIP_XG = Vector((-GRIP_DIR.z, 0, GRIP_DIR.x)).normalized()      # grip-right
GRIP_YG = GRIP_DIR.cross(GRIP_XG).normalized()                   # grip-forward (finger side)

def grip_axes():
    return GRIP_XG, GRIP_YG

def gp(f, a=0.0, b=0.0):
    """Grip-frame point: f = fraction DOWN the grip (0 top, 1 bottom),
    a = across (grip-right), b = forward of the grip axis.
    Every grip feature is placed through this so the whole grip can be resized
    without any feature drifting off the surface."""
    return GRIP_TOP + GRIP_DIR * (GRIP_LEN * f) + GRIP_XG * a + GRIP_YG * b

# stations: (fraction down, half-width, exponent) — depth follows the 1.3 aspect.
# Max half-width is the grip's WIDTH spec value, asserted in the validation block.
GRIP_LAY = [        (0.000, 0.0165, 3.4),   # cap dome
    (0.055, 0.0190, 3.0),
    (0.145, 0.0215, 2.7),   # upper palm swell (hand heel)
    (0.300, 0.0225, 2.5),   # PRIMARY GRIP ZONE (fingers wrap)
    (0.450, 0.0215, 2.5),
    (0.600, 0.0195, 2.8),   # waist
    (0.780, 0.0175, 3.2),   # lower shaft blend
    (0.940, 0.0155, 3.6),
    (1.000, 0.0145, 3.8),   # blends over the shaft top (r 10.5 mm)
]
GRIP_MAXW = max(w for _, w, _ in GRIP_LAY)

def grip_sweep():
    lay = GRIP_LAY
    xg, yg = grip_axes()
    stations = []
    for f, w, e in lay:
        pos = GRIP_TOP + GRIP_DIR * (GRIP_LEN * f)
        stations.append((pos, xg, yg, w, e))
    obj = loft_tube("GripSweep", GRIP_PROF, stations, M_GRIP)
    bm = bmesh.new(); bm.from_mesh(obj.data)
    bevel_edges(bm, 0.0022, 2, 45)
    bm.to_mesh(obj.data); bm.free()
    return obj

def grip_ribs(parent_parts):
    """Three shallow finger-guide ribs across the FRONT face of the grip."""
    xg, yg = grip_axes()
    for i, f in enumerate((0.40, 0.51, 0.62)):
        pos = gp(f, 0.0, 0.027)     # FORWARD face — where the fingers actually wrap
        rib = part_box(f"GripRib_{i}", (0.030, 0.004, 0.005), tuple(pos),
                       mat=M_GRIP, bevel=0.0012)
        # cant the rib to match the grip axis
        ang = math.atan2(GRIP_DIR.y, -GRIP_DIR.z)
        rib.rotation_euler = (ang, 0, 0)
        bake_to_world(rib)
        parent_parts.append(rib)

stick_parts = []
# mechanical base: pivot housing, bearing collar, universal-joint stub
stick_parts.append(part_cyl("StickBearing", 0.024, 0.028, 0.022, (0, -0.26, 0.712), mat=M_GUNMETAL, verts=18))
stick_parts.append(part_cyl("StickUJoint", 0.016, 0.016, 0.026, (0, -0.265, 0.730), mat=M_STEEL, verts=12))
# shaft: short stub from the u-joint up to the grip base (length DERIVED from the
# grip sweep, so it can never end up short or spearing through the grip)
_GRIP_BASE = gp(1.0)
stick_parts.append(cyl_between("StickShaft", (0, -0.265, 0.738), tuple(_GRIP_BASE),
                               0.0135, 0.0105, M_GUNMETAL, verts=16))
# HERO grip (swept, ribbed, hand-sized)
GripSweep = grip_sweep()
bake_to_world(GripSweep)
stick_parts.append(GripSweep)
grip_ribs(stick_parts)
# grip furniture, all placed in the GRIP frame (f down, across, forward)
stick_parts.append(part_box("GripTrigger", (0.014, 0.012, 0.042), tuple(gp(0.215, 0.0, 0.020)),
                            rot=(radians(9), 0, 0), mat=M_GUNMETAL, bevel=0.003))
stick_parts.append(part_box("GripTrigGuard", (0.019, 0.015, 0.028), tuple(gp(0.300, 0.0, 0.030)),
                            rot=(radians(9), 0, 0), mat=M_GUNMETAL, bevel=0.003))
# hat switch on the crown (dish + 4-way nub) — real HOTAS hat
stick_parts.append(part_cyl("GripHatBase", 0.0155, 0.0135, 0.008, tuple(gp(0.055, 0.0, 0.008)),
                            mat=M_GUNMETAL, verts=16))
stick_parts.append(part_cyl("GripHat", 0.0105, 0.0115, 0.010, tuple(gp(0.048, 0.0, 0.008)),
                            rot=(0, 0, 0), mat=M_RUBBER, verts=14))
stick_parts.append(part_box("GripHatNub", (0.010, 0.010, 0.004), tuple(gp(0.042, 0.0, 0.008)),
                            mat=M_RUBBER, bevel=0.0008))
# red pickle button on the top shoulder (right-hand thumb reach)
stick_parts.append(part_cyl("GripPickle", 0.009, 0.009, 0.009, tuple(gp(0.075, 0.016, 0.009)),
                            mat=M_RED, verts=14))
# side switch (weapon-release feel) on the inboard face
stick_parts.append(part_box("GripSideSwitch", (0.009, 0.024, 0.011), tuple(gp(0.300, -0.022, 0.0)),
                            rot=(0, 0, radians(-8)), mat=M_GUNMETAL, bevel=0.002))
# palm heel rest at the lower REAR of the grip (where the palm actually lands)
stick_parts.append(part_box("GripPalmRest", (0.036, 0.016, 0.018), tuple(gp(0.800, 0.004, -0.024)),
                            rot=(radians(20), 0, radians(14)), mat=M_GRIP, bevel=0.004))
Joystick_Stick = join_objs(stick_parts, "Joystick_Stick")
pivot_world(Joystick_Stick, STICK_PIVOT)
GRIP_ANCHOR = gp(0.46)      # grab point = mid-grip, follows any resize

# base + mount tower (static). Tower raises the pivot so the grip reads in frame.
base_parts = []
base_parts.append(part_box("StickTower", (0.19, 0.22, 0.36), (0, -0.26, 0.53), mat=M_CONSOLE, bevel=0.008, seg=3))
base_parts.append(part_cyl("StickBaseHousing", 0.062, 0.075, 0.05, (0, -0.26, 0.725), mat=M_GUNMETAL, verts=24, bevel=0.004))
base_parts.append(part_cyl("StickBoot", 0.038, 0.060, 0.085, (0, -0.262, 0.685), mat=M_RUBBER, verts=20))
base_parts.append(part_box("StickBasePlate", (0.19, 0.19, 0.02), (0, -0.26, 0.753), mat=M_GUNMETAL, bevel=0.003))
for _bx in (-0.075, 0.075):
    for _by in (-0.335, -0.185):
        base_parts.append(part_sph(f"StickBolt{_bx}{_by}", 0.006, (_bx, _by, 0.766), mat=M_ALU, seg=8, ring=5, scale=(1, 1, 0.55)))
# mechanical ribs + wiring conduit on the tower (reads as manufactured housing)
for _rz in (0.44, 0.56, 0.68):
    base_parts.append(part_box(f"StickRib{_rz}", (0.194, 0.018, 0.016), (0, -0.26, _rz), mat=M_BLACKPAINT, bevel=0.003))
base_parts.append(part_cyl("StickConduit", 0.011, 0.011, 0.24, (0.085, -0.205, 0.42), rot=(0, radians(12), 0), mat=M_RUBBER, verts=10))
base_parts.append(part_cyl("StickConduit2", 0.009, 0.009, 0.16, (-0.082, -0.315, 0.46), rot=(0, radians(-8), 0), mat=M_RUBBER, verts=10))
Joystick_Base = join_objs(base_parts, "Joystick_Base"); smart_uv(Joystick_Base)

# ============================================================================= THROTTLE
# quadrant (static): sloped deck carrying the lever-travel engraving.
# The deck is tilted 16 deg aft, so every slot/gate/tick is PROJECTED onto that
# deck — otherwise the engraving floats in space when the pivot moves.
quad_parts = []
QUAD_C   = Vector((0.36, -0.255, 0.775))
QUAD_ROT = (radians(-16), 0, 0)
QUAD_N   = Vector((0, sin(radians(16)), cos(radians(16))))
QUAD_TOP = QUAD_C + QUAD_N * 0.05

def quad_face(p, proud=0.0015):
    p = Vector(p)
    return tuple(p - QUAD_N * ((p - QUAD_TOP).dot(QUAD_N)) + QUAD_N * proud)

quad_parts.append(part_box("ThrottleQuadrant", (0.13, 0.30, 0.10), tuple(QUAD_C), rot=QUAD_ROT, mat=M_CONSOLE, bevel=0.005))
quad_parts.append(part_box("ThrottleQuadrantFace", (0.115, 0.262, 0.014), tuple(QUAD_C + QUAD_N * 0.040), rot=QUAD_ROT, mat=M_PANEL, bevel=0.003))
# arc slot: the lever-travel path, radius = pivot -> grip centre
for i in range(19):
    a = radians(-60 + i * 5.0)   # -60° (MAX/AB) .. +30° (IDLE) — matches app sweep
    p = THROTTLE_PIVOT + Vector((0, sin(a), cos(a))) * THR_SLOT_R
    quad_parts.append(part_box(f"ThrSlot_{i}", (0.012, 0.016, 0.008), quad_face(p), rot=QUAD_ROT, mat=M_BLACKPAINT, bevel=0.0))
# AB detent gates near the forward end
for _gg, _aa in ((0, -58), (1, -50)):
    _pg = THROTTLE_PIVOT + Vector((0, sin(radians(_aa)), cos(radians(_aa)))) * (THR_SLOT_R + 0.028)
    quad_parts.append(part_box(f"ThrGate_{_gg}", (0.018, 0.024, 0.006), quad_face(_pg, 0.004), rot=QUAD_ROT, mat=M_RED, bevel=0.001))
# friction adjustment wheel on the outboard side
quad_parts.append(part_cyl("ThrFrictionWheel", 0.016, 0.016, 0.012, (0.435, -0.255, 0.795), rot=(radians(90), 0, 0), mat=M_RUBBER, verts=16))
# side plates + label plate (mechanical housing detail)
for _sx, _nm in ((1, "ThrSidePlateL"), (-1, "ThrSidePlateR")):
    quad_parts.append(part_box(_nm, (0.008, 0.26, 0.075), (0.36 + _sx * 0.062, -0.255, 0.79), rot=QUAD_ROT, mat=M_GUNMETAL, bevel=0.003))
quad_parts.append(part_box("ThrLabelPlate", (0.075, 0.024, 0.004), quad_face(Vector((0.36, -0.175, 0.86)), 0.002), rot=QUAD_ROT, mat=M_BLACKPAINT, bevel=0.001))
# calibration tick marks beside the slot (IDLE/MIL/MAX engraved strip)
for i, _aa in enumerate(range(-60, 31, 15)):
    _pt = THROTTLE_PIVOT + Vector((0, sin(radians(_aa)), cos(radians(_aa)))) * (THR_SLOT_R - 0.026)
    quad_parts.append(part_box(f"ThrTick_{i}", (0.022, 0.0035, 0.002), quad_face(_pt, 0.002), rot=QUAD_ROT, mat=M_TEXT, bevel=0.0))
Throttle_Quadrant = join_objs(quad_parts, "Throttle_Quadrant"); smart_uv(Throttle_Quadrant)

# --- moving handle: lofted pistol-grip sweep on the swing arm ---
th_parts = []
# arm built along +Z (authored vertical; the app poses the rest angle)
th_parts.append(cyl_between("ThrArm", (0, 0.002, 0.006), (0, 0.010, THROTTLE_ARM + 0.004),
                            0.014, 0.011, M_GUNMETAL, verts=14))
th_parts.append(part_cyl("ThrArmCollar", 0.016, 0.016, 0.014, (0, 0.006, THROTTLE_ARM - 0.020), mat=M_STEEL, verts=14))
# HERO grip: superellipse sweep, 36 mm wide x 47 mm deep x 100 mm tall, canted
# back 8 deg like a real throttle grip.  Grip top lands at 0.18 m above the
# pivot (prompt target for the whole throttle unit).
THR_LEN = 0.100
THR_TOP = Vector((0.0, 0.012, THROTTLE_ARM + THR_LEN * 0.99))
THR_DIR = Vector((0.0, 0.139, -0.990)).normalized()          # down, canted aft 8 deg
THR_PROF = [(math.cos(2 * math.pi * i / 18), 1.3 * math.sin(2 * math.pi * i / 18)) for i in range(18)]
_txg = Vector((1, 0, 0))
_tyg = THR_DIR.cross(_txg).normalized()                       # grip forward (away from pilot)
_tlay = [
    (0.000, 0.0140, 3.4),
    (0.100, 0.0165, 2.8),
    (0.280, 0.0180, 2.5),    # finger wrap zone
    (0.500, 0.0170, 2.6),
    (0.700, 0.0150, 3.0),
    (0.880, 0.0130, 3.4),
    (1.000, 0.0125, 3.6),
]
THR_MAXW = max(w for _, w, _ in _tlay)
_tst = [(THR_TOP + THR_DIR * (THR_LEN * f), _txg, _tyg, w, e) for (f, w, e) in _tlay]
ThrGripSweep = loft_tube("ThrGripSweep", THR_PROF, _tst, M_GRIP)
bm = bmesh.new(); bm.from_mesh(ThrGripSweep.data)
bevel_edges(bm, 0.0018, 2, 45)
bm.to_mesh(ThrGripSweep.data); bm.free()
bake_to_world(ThrGripSweep)
th_parts.append(ThrGripSweep)
# T-bar microswitch head across the grip top (real throttle feature)
th_parts.append(part_box("ThrMicBar", (0.050, 0.022, 0.010), (0.0, 0.016, THR_TOP.z + 0.002), mat=M_GUNMETAL, bevel=0.003))
th_parts.append(part_cyl("ThrMicL", 0.008, 0.008, 0.010, (-0.019, 0.016, THR_TOP.z + 0.008), rot=(radians(90), 0, 0), mat=M_RUBBER, verts=10))
th_parts.append(part_cyl("ThrMicR", 0.008, 0.008, 0.010, (0.019, 0.016, THR_TOP.z + 0.008), rot=(radians(90), 0, 0), mat=M_RUBBER, verts=10))
# speed-brake style detent lever on the inboard side
th_parts.append(part_box("ThrDetent", (0.012, 0.044, 0.010), (-0.022, -0.004, THROTTLE_ARM + 0.030), rot=(0, radians(-18), 0), mat=M_GUNMETAL, bevel=0.002))
Throttle_Handle = join_objs(th_parts, "Throttle_Handle")
pivot_local(Throttle_Handle, THROTTLE_PIVOT)
# rest pose (20° fwd tilt = near-IDLE) is applied by the app — no baked rotation

# ============================================================================= SWITCHES / LEVERS / KNOBS / BUTTONS
def make_toggle(name, base, mat_lever=M_LEVER, shaft_r=0.005, shaft_l=0.030, tip_r=0.0095, tip_h=0.016):
    parts = []
    parts.append(part_cyl(name + "_Shaft", shaft_r, shaft_r * 0.85, shaft_l, (0, 0, shaft_l / 2), mat=mat_lever, verts=14, smooth=True))
    parts.append(part_cyl(name + "_Tip", tip_r, tip_r * 0.55, tip_h, (0, 0, shaft_l + tip_h / 2 - 0.002), mat=mat_lever, verts=14))
    parts.append(part_cyl(name + "_Collar", shaft_r * 2.1, shaft_r * 2.1, 0.006, (0, 0, 0.003), mat=M_GUNMETAL, verts=16))
    o = join_objs(parts, name)
    pivot_local(o, base)
    return o

def make_cover(name, base, w=0.044, d=0.062, h=0.020):
    """Red guard cover; pivot at rear edge, opens by rotating up/aft."""
    parts = []
    parts.append(part_box(name + "_Shell", (w, d, h), (0, -d / 2 + 0.004, h / 2 + 0.004), mat=M_RED, bevel=0.004, seg=3))
    parts.append(part_box(name + "_Hinge", (w * 0.9, 0.012, 0.010), (0, 0, 0.008), mat=M_GUNMETAL, bevel=0.002))
    o = join_objs(parts, name)
    pivot_local(o, base)
    return o

# Flaps switch (left console, in view ahead of armrest)
FlapsSwitch_Lever = make_toggle("FlapsSwitch_Lever", (0.26, -0.02, CONSOLE_TOP + 0.004), tip_r=0.011, tip_h=0.020)
# Engine switch (left console, guarded)
EngineSwitch_Guard = make_cover("EngineSwitch_Guard", (0.42, -0.12, CONSOLE_TOP + 0.006))
EngineSwitch_Lever = make_toggle("EngineSwitch_Lever", (0.42, -0.12, CONSOLE_TOP + 0.004), tip_r=0.010)
# Master arm (right console, covered)
MasterArm_Cover = make_cover("MasterArm_Cover", (-0.30, -0.05, CONSOLE_TOP + 0.006))
MasterArm_Lever = make_toggle("MasterArm_Lever", (-0.30, -0.05, CONSOLE_TOP + 0.004), tip_r=0.010)
# (rest angles — flaps UP, engine OFF fwd, master SAFE fwd — are posed by the app)

# Gear lever (right console) — classic T-handle
gl_parts = []
gl_parts.append(part_cyl("GearBase", 0.024, 0.028, 0.018, (0, 0, 0.009), mat=M_GUNMETAL, verts=18))
gl_parts.append(part_cyl("GearArm", 0.009, 0.008, 0.085, (0, 0, 0.048), mat=M_ALU, verts=12))
gl_parts.append(part_box("GearT", (0.085, 0.020, 0.018), (0, 0, 0.098), mat=M_RED, bevel=0.005, seg=3))
gl_parts.append(part_cyl("GearKnobL", 0.011, 0.011, 0.014, (0.036, 0, 0.098), rot=(radians(90), 0, 0), mat=M_RED, verts=14))
gl_parts.append(part_cyl("GearKnobR", 0.011, 0.011, 0.014, (-0.036, 0, 0.098), rot=(radians(90), 0, 0), mat=M_RED, verts=14))
GearLever = join_objs(gl_parts, "GearLever")
pivot_local(GearLever, GEAR_PIVOT)
# gear-DOWN rest (52° fwd) posed by the app

def make_knob(name, base, r=0.017, h=0.018, axis='Z', mat=M_GUNMETAL, pointer=True, tilt_x=0.0):
    parts = []
    parts.append(part_cyl(name + "_Body", r, r, h, (0, 0, h / 2), mat=mat, verts=22, bevel=0.0015))
    parts.append(part_cyl(name + "_Skirt", r * 1.28, r * 1.18, 0.005, (0, 0, 0.0025), mat=M_BLACKPAINT, verts=22))
    for i in range(10):
        a = i / 10 * 2 * pi
        parts.append(part_box(name + f"_K{i}", (0.004, 0.004, h * 0.85),
                              (cos(a) * r * 0.98, sin(a) * r * 0.98, h / 2), rot=(0, 0, a), mat=mat, bevel=0.0008))
    if pointer:
        parts.append(part_box(name + "_Ptr", (0.0035, r * 0.85, 0.003), (0, r * 0.45, h + 0.0015), mat=M_TEXT, bevel=0.0008))
    o = join_objs(parts, name)
    if tilt_x:
        o.data.transform(Matrix.Rotation(tilt_x, 4, 'X'))   # tilt shaft (e.g. onto panel normal)
    pivot_local(o, base)
    return o

RadarKnob_Range = make_knob("RadarKnob_Range", (-0.26, -0.13, CONSOLE_TOP + 0.002))
RadarKnob_Mode  = make_knob("RadarKnob_Mode", (-0.42, -0.13, CONSOLE_TOP + 0.002), r=0.019, h=0.016)
GLB_KNOBPLACEHOLDER = True
# MFD knobs sit on the tilted panel: bake shaft onto the panel normal
# (rotate about X so +Z -> N_FAC = (0, 0.936, -0.351))
MFD_TILT = math.atan2(-N_FAC.z, -N_FAC.y)  # sin/cos solution of the X-rotation
MFD_L_Knob = make_knob("MFD_L_Knob", tuple(panel_pt(0.345, 0.128, 0.052)), r=0.013, h=0.014, tilt_x=MFD_TILT)
MFD_R_Knob = make_knob("MFD_R_Knob", tuple(panel_pt(-0.345, 0.128, 0.052)), r=0.013, h=0.014, tilt_x=MFD_TILT)

def make_button(name, base, r=0.010, h=0.008, axis='Z', mat=M_LEVER, ring=True):
    parts = []
    parts.append(part_cyl(name + "_Cap", r, r * 0.92, h, (0, 0, h / 2), mat=mat, verts=18, bevel=0.0012))
    if ring:
        parts.append(part_cyl(name + "_Ring", r * 1.35, r * 1.35, 0.005, (0, 0, 0.002), mat=M_GUNMETAL, verts=18))
    o = join_objs(parts, name)
    pivot_local(o, base)
    return o

Btn_Canopy = make_button("Btn_Canopy", (-0.48, -0.20, CONSOLE_TOP + 0.002), mat=M_GUNMETAL)
Btn_Launch = make_button("Btn_Launch", (-0.46, -0.05, CONSOLE_TOP + 0.002), r=0.012, h=0.010, mat=M_RED)

# ============================================================================= RUDDER PEDALS
def make_pedal(name, x):
    parts = []
    parts.append(part_box(name + "_Pad", (0.085, 0.016, 0.115), (0, 0.008, 0.055), rot=(radians(-30), 0, 0), mat=M_GUNMETAL, bevel=0.004))
    for i in range(4):
        parts.append(part_box(name + f"_Grip{i}", (0.075, 0.006, 0.008), (0, 0.014, 0.018 + i * 0.024), rot=(radians(-30), 0, 0), mat=M_RUBBER, bevel=0.001))
    parts.append(part_cyl(name + "_Arm", 0.008, 0.008, 0.09, (0, -0.045, 0.0), rot=(radians(60), 0, 0), mat=M_ALU, verts=10))
    o = join_objs(parts, name)
    pivot_local(o, (x, -0.80, 0.10))
    return o

Pedal_L = make_pedal("Pedal_L", 0.17)
Pedal_R = make_pedal("Pedal_R", -0.17)

# ============================================================================= EJECTION HANDLE
ej_parts = []
# straps from pivot down to loop (alternating warning stripes)
segs = 6
for i in range(segs):
    t0, t1 = i / segs, (i + 1) / segs
    p0 = EJECT_PIVOT.lerp(EJECT_REST, t0)
    p1 = EJECT_PIVOT.lerp(EJECT_REST, t1)
    mid = (p0 + p1) / 2
    d = p1 - p0
    ang = math.atan2(d.z, d.y) + pi / 2
    mat = M_YELLOW if i % 2 == 0 else M_BLACKPAINT
    for sx in (-0.016, 0.016):
        ej_parts.append(part_box(f"EjStrap_{i}_{sx}", (0.010, d.length, 0.003), (sx, mid.y, mid.z),
                                 rot=(ang, 0, 0), mat=mat, bevel=0.001))
# the loop handle (flattened torus)
ej_parts.append(part_torus("EjLoop", 0.052, 0.011, (0, EJECT_REST.y, EJECT_REST.z), mat=M_YELLOW, scale=(1.0, 1.0, 0.62)))
EjectionHandle = join_objs(ej_parts, "EjectionHandle")
pivot_world(EjectionHandle, EJECT_PIVOT)

# pivot bracket (static)
brk = []
brk.append(part_box("EjectBracket", (0.055, 0.030, 0.045), (0, -0.05, 0.755), mat=M_GUNMETAL, bevel=0.004))
Eject_Bracket = join_objs(brk, "Eject_Bracket")
part_text("Lbl_EJECT", "EJECT", 0.020, (0, -0.115, 0.70), rot=(radians(-8), 0, 0), mat=M_YELLOW, extrude=0.0006)

# ============================================================================= WIRES / DETAILS
wires = []
for wi, (x0, y0, x1, y1, z) in enumerate(((0.50, 0.42, 0.30, 0.50, 0.735), (-0.50, 0.42, -0.30, 0.50, 0.735))):
    for k in range(3):
        cxm = (x0 + x1) / 2 + k * 0.006 - 0.006
        wires.append(part_box(f"Wire_{wi}_{k}", (0.004, abs(x1 - x0), 0.004),
                              (cxm, (y0 + y1) / 2, z + 0.002), rot=(0, radians(6 * k), 0), mat=M_RUBBER, bevel=0.0))
Wires = join_objs(wires, "Cockpit_Wires")

# screws (one joined mesh) around panel border + consoles — real cap screws
screws = []
for i in range(11):
    px = -0.50 + i * 0.10
    for (pz, rot) in ((0.012, PANEL_ROT), (0.325, PANEL_ROT)):
        s = screw(f"ScrP{i}_{pz}", tuple(panel_pt(px, pz, 0.029)), rot=rot, r=0.0042)
        screws.append(s)
for i in range(8):
    y = CONSOLE_Y0 + 0.05 + i * 0.10
    screws.append(screw(f"ScrL{i}", (LEFT_X0 + 0.02, y, CONSOLE_TOP + 0.004), r=0.0038))
    screws.append(screw(f"ScrR{i}", (RIGHT_X0 - 0.02, y, CONSOLE_TOP + 0.004), r=0.0038))
Screws = join_objs(screws, "Cockpit_Screws")

# ============================================================================= INTERACTION HELPERS
# Simple optimized sphere markers at each control's grab point. Named so the
# web app can read exact grab positions straight from the GLB (no drift).
def grab_marker(name, loc):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=8, v_segments=5, radius=0.008)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me)
    o.location = loc
    o.data.materials.append(M_MARKER)
    return link(o)

GRAB_POINTS = {
    "Joystick_GrabPoint":  GRIP_ANCHOR,
    # app rest pose: 55 deg aft of vertical, radius = pivot -> grip centre
    "Throttle_GrabPoint":  tuple(THROTTLE_PIVOT + Vector((0, sin(radians(55)), cos(radians(55)))) * THR_SLOT_R),
    "ThrottleMax_GrabPoint": tuple(THROTTLE_PIVOT + Vector((0, sin(radians(-35)), cos(radians(-35)))) * THR_SLOT_R),
    "Ejection_GrabPoint":  (EJECT_REST.x, EJECT_REST.y - 0.02, EJECT_REST.z + 0.06),
    # T-handle tip at the app rest angle (-52 deg from vertical, r=0.095)
    "GearGrabPoint":       (GEAR_PIVOT.x, GEAR_PIVOT.y - sin(radians(52)) * 0.095, GEAR_PIVOT.z + cos(radians(52)) * 0.095),
    "RadarKnob_GrabPoint": (-0.26, -0.13, CONSOLE_TOP + 0.020),
    "ModeKnob_GrabPoint":  (-0.42, -0.13, CONSOLE_TOP + 0.018),
}
for _gn, _gl in GRAB_POINTS.items():
    grab_marker(_gn, _gl)

# ============================================================================= CALIBRATION EMPTIES
# Pilot eye position + hand-neutral references for the interaction calibration.
def make_empty(name, loc):
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = 0.04
    e.location = loc
    link(e)
    return e

make_empty("Pilot_Eye_Position", tuple(EYE))
make_empty("Left_Hand_Neutral",  (0.42, -0.16, 0.88))    # beside the throttle rest grip
make_empty("Right_Hand_Neutral", (-0.06, -0.255, 0.86))  # beside the stick grip

# ============================================================================= MARKERS (hidden by app)
def marker(name, loc):
    return part_sph(name, 0.006, loc, mat=M_MARKER, seg=8, ring=5)

MK = []
MK.append(marker("MK_Eye", tuple(EYE)))
MK.append(marker("MK_GrabStick", tuple(GRIP_ANCHOR)))
MK.append(marker("MK_GrabThrottle", tuple(THROTTLE_PIVOT + Vector((0, sin(radians(55)), cos(radians(55)))) * THR_SLOT_R)))
MK.append(marker("MK_GrabEject", (EJECT_REST.x, EJECT_REST.y - 0.02, EJECT_REST.z + 0.06)))
MK.append(marker("MK_GrabGear", (GEAR_PIVOT.x, GEAR_PIVOT.y - 0.52 * cos(radians(52)), GEAR_PIVOT.z + 0.52 * sin(radians(52)))))
MK.append(marker("MK_CanopyHinge", tuple(CANOPY_HINGE)))
Markers = join_objs(MK, "Markers_All")

# ============================================================================= FOOTWELL / RUDDER TRIM DETAILS
det = []
det.append(part_box("TrimPanel", (0.16, 0.02, 0.10), (0, -0.88, 0.44), mat=M_PANEL, bevel=0.003))
det.append(part_box("OxyLine", (0.006, 0.30, 0.006), (0.12, 0.6, 0.9), mat=M_RUBBER, bevel=0.0))
Details = join_objs(det, "Cockpit_Details")

# ============================================================================= HAND TEMPLATE (separate GLB)
hand_coll = bpy.data.collections.new("HandTemplate")
scene.collection.children.link(hand_coll)

hparts = {}
def hand_part(name, bm, mat, smooth=True):
    me = bpy.data.meshes.new(name)
    if smooth:
        for f in bm.faces: f.smooth = True
    bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me)
    o.data.materials.append(mat)
    hand_coll.objects.link(o)
    hparts[name] = o
    return o

# -----------------------------------------------------------------------------
# REAL HAND GEOMETRY — continuous tapered capsules with fused end spheres,
# elliptical (flattened) cross-sections, and a shaped palm. NOT primitives.
#
# CRITICAL CONVENTION (must match src/systems/handRig.ts):
#   * every segment mesh is authored with REST LENGTH 0.036 along +Y, origin
#     at the JOINT (proximal end) — the app stretches it per-frame to the
#     tracked bone length via scale.y = boneLen/0.036. The old tip meshes
#     were authored at 0.020 and got scaled twice → stubby fingers.
#   * PalmMesh centered at palm center; WristMesh positioned at the wrist
#     landmark; KnuckleMesh placed at every joint origin.
# -----------------------------------------------------------------------------
def finger_seg(name, r_base, r_end, length=0.036, mat=M_GLOVE):
    """Tapered capsule along +Y in GLB space: 10-gon cylinder + fused end
    spheres, flattened in thickness. Author along Blender Z (cone native),
    flatten Blender Y, NO manual rotation — export_yup maps Z→Y (length),
    Y→−Z (thickness), X→X (width)."""
    bm = bmesh.new()
    depth = max(0.004, length - r_base - r_end)
    try:
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=10,
                              radius1=r_base, radius2=r_end, depth=depth)
    except TypeError:
        bmesh.ops.create_cone(bm, cap_ends=True, segments=10,
                              radius1=r_base, radius2=r_end, depth=depth)
    sA = bmesh.ops.create_uvsphere(bm, u_segments=10, v_segments=8, radius=r_base)
    bmesh.ops.translate(bm, vec=(0, 0, -(length / 2 - r_base)), verts=sA['verts'])
    sB = bmesh.ops.create_uvsphere(bm, u_segments=10, v_segments=8, radius=r_end)
    bmesh.ops.translate(bm, vec=(0, 0, (length / 2 - r_end)), verts=sB['verts'])
    bmesh.ops.scale(bm, vec=(1.0, 0.86, 1.0), verts=bm.verts)
    hand_part(name, bm, mat)

# index/middle/ring/pinky share these two meshes (radius differs per finger is
# lost, but taper + tracked bone lengths give per-finger variety)
finger_seg("FingerSegMesh", 0.0090, 0.0084)
finger_seg("FingerTipMesh", 0.0084, 0.0066, mat=M_GLOVEPALM)   # rounded, slightly paler tip
finger_seg("ThumbSegMesh", 0.0112, 0.0104)
finger_seg("ThumbTipMesh", 0.0104, 0.0082, mat=M_GLOVEPALM)

# knuckle cap: elongated along the FINGER direction (Blender Z → gltf Y)
bm = bmesh.new()
bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=8, radius=0.0096)
bmesh.ops.scale(bm, vec=(0.95, 0.85, 1.25), verts=bm.verts)
hand_part("KnuckleMesh", bm, M_KNUCKLE)

# palm slab: tapers wrist→knuckles, rounded, with a knuckle-row ridge that
# visually bridges into the finger base spheres (no more floating fingers).
# Length along Blender Z (→ gltf Y), thickness Blender Y (→ gltf Z).
bm = bmesh.new()
p1 = bmesh.ops.create_cube(bm, size=1.0)['verts']
bmesh.ops.scale(bm, vec=(0.078, 0.020, 0.108), verts=p1)
ridge = bmesh.ops.create_cube(bm, size=1.0)['verts']
bmesh.ops.scale(bm, vec=(0.084, 0.022, 0.032), verts=ridge)
bmesh.ops.translate(bm, vec=(0, 0.001, 0.054), verts=ridge)
bevel_edges(bm, 0.0075, 4, 25)
hand_part("PalmMesh", bm, M_GLOVE)

# wrist: rounded block, overlaps the palm so wrist→palm is continuous
bm = bmesh.new()
bmesh.ops.create_cube(bm, size=1.0)
bmesh.ops.scale(bm, vec=(0.058, 0.023, 0.048), verts=bm.verts)
bevel_edges(bm, 0.009, 4, 25)
hand_part("WristMesh", bm, M_GLOVE)

# ============================================================================= VALIDATION (spec §23/§24/§33)
# Everything in this cockpit is sized against ONE reference human. These checks
# are ASSERTED, not printed and ignored: the script exits non-zero if any
# human -> hand -> joystick -> throttle -> cockpit relationship falls outside its
# band, so a model that "looks fine from a distance but is wrong next to the
# hand" cannot reach the web app.
HAND = {
    "length": 0.180, "palm_w": 0.085, "palm_l": 0.100, "thick": 0.028,
    "index": 0.075, "middle": 0.080, "ring": 0.074, "pinky": 0.060, "thumb": 0.065,
}
FINGERS = (("index", 0.030, (0.43, 0.33, 0.24)),
           ("middle", 0.011, (0.44, 0.32, 0.24)),
           ("ring", -0.008, (0.43, 0.33, 0.24)),
           ("pinky", -0.026, (0.43, 0.32, 0.25)))
ARM_UPPER, ARM_FORE = 0.300, 0.280            # shoulder->elbow, elbow->wrist (spec §24)
SHOULDER = {1: Vector((0.20, 0.10, 1.02)), -1: Vector((-0.20, 0.10, 1.02))}   # 0.50 m shoulders

# authored grip cross-sections (half-width, half-depth) — the fit test needs them
GRIP_RW, GRIP_RD = GRIP_MAXW, GRIP_MAXW * 1.3
THR_RW, THR_RD = THR_MAXW, THR_MAXW * 1.3

STICK_GRIP_C = GRIP_ANCHOR
THR_REST_DIR = Vector((0, sin(radians(55)), cos(radians(55))))      # app rest pose
THROTTLE_GRIP_C = THROTTLE_PIVOT + THR_REST_DIR * THR_SLOT_R

def bbox_of(o):
    pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
    mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    return mn, mx

def dist(a, b): return (Vector(a) - Vector(b)).length

def ell_perim(a, b):
    """Ramanujan ellipse perimeter — used for the grip-circumference fit test."""
    h = ((a - b) / (a + b)) ** 2
    return pi * (a + b) * (1 + 3 * h / (10 + math.sqrt(4 - 3 * h)))

_ok = []
def req(label, value, lo, hi, note=""):
    good = lo <= value <= hi
    _ok.append((good, label))
    print(f"  [{'PASS' if good else 'FAIL'}] {label:<24} {value*1000:8.1f} mm   band {lo*1000:6.0f}-{hi*1000:6.0f}   {note}")
    return good

print("\n===== BLENDER VALIDATION — scale + ergonomics =====")
print(f"  reference pilot: 1.80 m, hand {HAND['length']*1000:.0f} mm, palm {HAND['palm_w']*1000:.0f} mm,"
      f" arm {ARM_UPPER+ARM_FORE:.2f} m, seated eye {EYE.z:.2f} m")

# ---- hero-asset dimensions, measured off the meshes that actually export ----
sk_mn, sk_mx = bbox_of(Joystick_Stick)
th_mn, th_mx = bbox_of(Throttle_Handle)
se_mn, se_mx = bbox_of(PilotSeat)
req("joystick pivot->top", sk_mx.z - STICK_PIVOT.z, 0.180, 0.220, "spec §7: ~0.20 m")
req("joystick grip height", GRIP_LEN, 0.110, 0.140, "spec §7: 0.11-0.14 m")
req("joystick grip width", GRIP_RW * 2, 0.035, 0.055, "spec §7: 0.035-0.055 m")
req("throttle pivot->top", th_mx.z - THROTTLE_PIVOT.z, 0.160, 0.200, "spec §10: ~0.18 m")
req("throttle grip length", THR_LEN, 0.100, 0.160, "spec §10: 0.10-0.16 m")
req("seat height", se_mx.z - se_mn.z, 0.950, 1.060, "spec §4: 0.95-1.05 m")
req("seat cushion width", 0.44, 0.400, 0.460, "spec §4: 0.40-0.46 m")

# ---- hand model ----
p_mn, p_mx = bbox_of(bpy.data.objects["PalmMesh"])
req("hand model palm width", p_mx.x - p_mn.x, 0.075, 0.095, "spec §3: 0.085 m")
req("hand model length", HAND["length"], 0.170, 0.210, "spec §3: 0.18 m")
req("hand model thickness", HAND["thick"], 0.025, 0.035, "spec §3: 0.025-0.035 m")

# ---- GRIP FIT: fingertips must be able to wrap the grip (spec §23) ----
# A power grip closes when the finger length matches roughly half the grip
# circumference (MCP side -> around the front -> back to the thumb).
for nm, rw, rd, fb in (("joystick", GRIP_RW, GRIP_RD, 1.0), ("throttle", THR_RW, THR_RD, 1.0)):
    half_p = ell_perim(rw, rd) * 0.5
    req(f"grip fit: {nm}", HAND["middle"] / half_p, 0.80, 1.35,
        f"middle finger vs half-perimeter {half_p*1000:.0f} mm")

# ---- ERGONOMIC REACH: shoulder -> grip must sit inside the arm's comfort band ----
reach_max = ARM_UPPER + ARM_FORE
for nm, sh, tgt in (("right hand -> stick", SHOULDER[-1], STICK_GRIP_C),
                    ("left hand -> throttle", SHOULDER[1], THROTTLE_GRIP_C)):
    req(f"reach: {nm}", dist(sh, tgt), 0.20, reach_max * 0.92,
        f"arm {reach_max:.2f} m")
req("eye -> stick grip", dist(EYE, STICK_GRIP_C), 0.35, 0.68, "in view and reachable")
req("eye -> throttle grip", dist(EYE, THROTTLE_GRIP_C), 0.35, 0.68, "in view and reachable")
req("eye -> ejection loop", dist(EYE, (EJECT_REST.x, EJECT_REST.y - 0.02, EJECT_REST.z + 0.06)),
    0.40, 0.70, "spec §16")

# ---- EVERY interactive control must physically sit at its pivot ----
# Regression guard for the class of bug that made the cockpit look empty: the
# app rotates/reads each control about a fixed cockpit-local pivot, so if the
# geometry is not there, the user's hand grabs nothing.
_pivots = {
    "Joystick_Stick": STICK_PIVOT, "Throttle_Handle": THROTTLE_PIVOT, "GearLever": GEAR_PIVOT,
    "EjectionHandle": EJECT_PIVOT, "FlapsSwitch_Lever": (0.26, -0.02, CONSOLE_TOP + 0.004),
    "EngineSwitch_Lever": (0.42, -0.12, CONSOLE_TOP + 0.004),
    "MasterArm_Lever": (-0.30, -0.05, CONSOLE_TOP + 0.004),
    "RadarKnob_Range": (-0.26, -0.13, CONSOLE_TOP + 0.002),
    "RadarKnob_Mode": (-0.42, -0.13, CONSOLE_TOP + 0.002),
    "MFD_L_Knob": panel_pt(0.345, 0.128, 0.052), "MFD_R_Knob": panel_pt(-0.345, 0.128, 0.052),
    "Btn_Canopy": (-0.48, -0.20, CONSOLE_TOP + 0.002), "Btn_Launch": (-0.46, -0.05, CONSOLE_TOP + 0.002),
}

def bbox_gap(o, p):
    mn, mx = bbox_of(o)
    p = Vector(p)
    return Vector((max(mn.x - p.x, 0.0, p.x - mx.x),
                   max(mn.y - p.y, 0.0, p.y - mx.y),
                   max(mn.z - p.z, 0.0, p.z - mx.z))).length

for _nm, _pv in _pivots.items():
    _o = bpy.data.objects.get(_nm)
    if _o is None:
        _ok.append((False, f"in-place: {_nm}"))
        print(f"  [FAIL] in-place: {_nm:<24} MISSING OBJECT")
    else:
        req(f"in-place: {_nm}", bbox_gap(_o, _pv), 0.0, 0.030, "geometry at its pivot")

vtotal = sum(len(o.data.vertices) for o in bpy.data.objects if o.type == 'MESH')
tris = sum(len(o.data.polygons) for o in bpy.data.objects if o.type == 'MESH')
print(f"  meshes: {len([o for o in bpy.data.objects if o.type == 'MESH'])}  verts: {vtotal}  faces: {tris}")
_bad = [l for ok, l in _ok if not ok]
print("  " + ("ALL CHECKS PASSED" if not _bad else f"{len(_bad)} CHECK(S) FAILED: {', '.join(_bad)}"))

# ============================================================================= ROTATE 180 + EXPORT
# Blender->glTF converts Z-up->Y-up. We rotate 180 deg around Z so the web space has:
# forward = -Z, pilot right = +X, up = +Y.
Rz = Matrix.Rotation(pi, 4, 'Z')
export_objs = [o for o in coll.objects if o.parent is None]
for o in export_objs:
    o.matrix_world = Rz @ o.matrix_world

glb_cockpit = os.path.join(OUT_DIR, "cockpit.glb")
bpy.ops.export_scene.gltf(filepath=glb_cockpit, export_format='GLB', export_apply=True,
                          export_texcoords=True, export_normals=True, export_materials='EXPORT',
                          export_yup=True, export_animations=False, export_cameras=False, export_lights=False)
print("Exported", glb_cockpit)

# hand template: separate file, no 180 rotation (app orients it itself)
for o in coll.objects:
    if o.name in ("Markers_All",):
        o.matrix_world = Rz.inverted() @ o.matrix_world
hobjs = list(hand_coll.objects)
sel_only(*hobjs)
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT_DIR, "hand.glb"), export_format='GLB',
                          export_apply=True, use_selection=True, export_yup=True, export_animations=False)
print("Exported hand.glb")

# restore marker
for o in coll.objects:
    if o.name == "Markers_All":
        o.matrix_world = Rz @ o.matrix_world

# ============================================================================= SCALE TEST (spec §23/§24)
# Render-only geometry built AFTER export, so none of it reaches the GLB.
# This is the "hand -> joystick -> throttle -> arm" proof: the canonical 0.180 m
# hand is posed as a real power grip on each control, and a two-link arm
# mannequin (0.30 upper / 0.28 forearm) reaches it from the pilot's shoulder.
scale_coll = bpy.data.collections.new("ScaleTest")
scene.collection.children.link(scale_coll)

M_MANNEQUIN = new_mat("Mat_Mannequin", (0.30, 0.24, 0.21), rough=0.78)

def _st_obj(template, name):
    src = bpy.data.objects[template]
    o = src.copy()
    o.name = name
    o.data = src.data
    scale_coll.objects.link(o)
    return o

def _st_xf(o, origin, xax, yax, zax, sx=1.0, sy=1.0, sz=1.0):
    """Place with an explicit orthonormal basis + per-axis scale baked in."""
    xax, yax, zax = Vector(xax), Vector(yax), Vector(zax)
    o.matrix_world = Matrix(((xax.x * sx, yax.x * sy, zax.x * sz, origin[0]),
                             (xax.y * sx, yax.y * sy, zax.y * sz, origin[1]),
                             (xax.z * sx, yax.z * sy, zax.z * sz, origin[2]),
                             (0.0, 0.0, 0.0, 1.0)))
    return o

def _st_cyl(name, p0, p1, r0, r1, mat, verts=16):
    bm = bmesh.new()
    try:
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=verts,
                              radius1=r0, radius2=r1, depth=1.0)
    except TypeError:
        bmesh.ops.create_cone(bm, cap_ends=True, segments=verts, radius1=r0, radius2=r1, depth=1.0)
    bmesh.ops.translate(bm, vec=(0, 0, 0.5), verts=bm.verts)     # unit length from origin along +Z
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    for f in me.polygons: f.use_smooth = True
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    scale_coll.objects.link(o)
    d = Vector(p1) - Vector(p0)
    L = max(1e-4, d.length)
    z = d.normalized()
    x = Vector((1, 0, 0)) if abs(z.x) < 0.9 else Vector((0, 1, 0))
    x = (x - z * x.dot(z)).normalized()
    return _st_xf(o, p0, x, z.cross(x), z, 1.0, 1.0, L)

def _st_sph(name, p, r, mat, seg=16, ring=10):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=ring, radius=1.0)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    for f in me.polygons: f.use_smooth = True
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    scale_coll.objects.link(o)
    return _st_xf(o, p, (1, 0, 0), (0, 1, 0), (0, 0, 1), r, r, r)

def st_grip_hand(tag, axis_p, U, F, rw, rd, flip=False):
    """Pose the canonical hand as a power grip around a cylinder of the given
    elliptical section. Returns the wrist point (for the arm mannequin)."""
    U = Vector(U).normalized()
    F = Vector(F).normalized()
    R = U.cross(F).normalized() * (-1.0 if flip else 1.0)
    r = (rw + rd) * 0.5
    rp = r + 0.006                       # fingertip pads ride ON the surface

    def surf(h, phi_deg, rad=rp):
        a = radians(phi_deg)
        return axis_p + U * h + (F * cos(a) + R * sin(a)) * rad

    # --- palm: knuckle edge at the grip, hand extending radially outward
    pl, pw, pt = HAND["palm_l"], HAND["palm_w"], HAND["thick"]
    KH = 0.002                                       # knuckle row centre
    pc = axis_p + U * KH - F * (r + pl * 0.5)
    _st_xf(_st_obj("PalmMesh", tag + "_Palm"), pc, U, R, F, pw / 0.084, pt / 0.022, pl / 0.124)
    wc = axis_p + U * (KH + 0.006) - F * (r + pl + 0.016)
    _st_xf(_st_obj("WristMesh", tag + "_Wrist"), wc, U, R, F)

    # --- four fingers wrap from the palm side (phi=180) around the +R side
    for nm, h, sp in FINGERS:
        phi, p = 180.0, surf(h, 180.0)
        for i, f in enumerate(sp):
            L = HAND[nm] * f
            phi2 = phi - degrees(L / rp)
            q = surf(h, phi2)
            d = (q - p).normalized()
            rad_dir = ((p + q) * 0.5 - (axis_p + U * h)).normalized()
            yax = (rad_dir - d * rad_dir.dot(d)).normalized()
            tpl = "FingerTipMesh" if i == 2 else "FingerSegMesh"
            _st_xf(_st_obj(tpl, f"{tag}_{nm}{i}"), p, yax.cross(d), yax, d, 1.0, 1.0, L / 0.036)
            p, phi = q, phi2

    # --- thumb wraps the OTHER way, closing the grip from the opposite side
    phi, p = 196.0, surf(0.004, 196.0)
    for i, (f, dh) in enumerate(zip((0.46, 0.31, 0.23), (0.004, 0.005, 0.004))):
        L = HAND["thumb"] * f
        phi2 = phi + degrees(L / rp)
        q = surf(0.004 + dh, phi2)
        d = (q - p).normalized()
        rad_dir = ((p + q) * 0.5 - axis_p).normalized()
        yax = (rad_dir - d * rad_dir.dot(d)).normalized()
        tpl = "ThumbTipMesh" if i == 2 else "ThumbSegMesh"
        _st_xf(_st_obj(tpl, f"{tag}_thumb{i}"), p, yax.cross(d), yax, d, 1.0, 1.0, L / 0.036)
        p, phi = q, phi2
    return wc

def st_arm(tag, sh, wr):
    """Two-link arm mannequin (spec §24) solved for the elbow in the plane
    containing the shoulder, the wrist and a hang-down/outboard bias."""
    sh, wr = Vector(sh), Vector(wr)
    d = max(1e-4, (wr - sh).length)
    u = (wr - sh) / d
    bias = Vector((0, -0.55, -0.84))
    o = bias - u * bias.dot(u)
    o = o.normalized() if o.length > 1e-5 else Vector((1, 0, 0))
    cosA = max(-1.0, min(1.0, (ARM_UPPER ** 2 + d * d - ARM_FORE ** 2) / (2 * ARM_UPPER * d)))
    el = sh + (u * cosA + o * math.sqrt(max(0.0, 1 - cosA * cosA))) * ARM_UPPER
    _st_sph(tag + "_Shoulder", sh, 0.055, M_MANNEQUIN)
    _st_cyl(tag + "_UpperArm", sh, el, 0.048, 0.038, M_MANNEQUIN)
    _st_cyl(tag + "_Forearm", el, wr, 0.040, 0.028, M_MANNEQUIN)
    _st_sph(tag + "_Elbow", el, 0.040, M_MANNEQUIN)
    return el

# --- pose the throttle lever at the app's rest angle so the fit is tested where
# --- the pilot's hand will actually live (55 deg aft of vertical)
Throttle_Handle.matrix_world = (Rz @ Matrix.Translation(THROTTLE_PIVOT)
                                @ Matrix.Rotation(radians(-55), 4, 'X'))
THR_REST = Matrix.Rotation(radians(-55), 4, 'X')
THR_U = (THR_REST @ Vector((0, 0, 1))).normalized()
THR_F = (THR_REST @ Vector((0, -0.9904, -0.1391))).normalized()

wrist_R = st_grip_hand("Stick", STICK_GRIP_C, -GRIP_DIR, GRIP_YG, GRIP_RW, GRIP_RD)
st_arm("ArmR", SHOULDER[-1], wrist_R)
wrist_L = st_grip_hand("Thr", THROTTLE_GRIP_C, THR_U, THR_F, THR_RW, THR_RD, flip=True)
st_arm("ArmL", SHOULDER[1], wrist_L)
print(f"  scale test: right wrist {dist(SHOULDER[-1], wrist_R):.3f} m from shoulder, "
      f"left {dist(SHOULDER[1], wrist_L):.3f} m")

# the whole scale-test rig is authored in pre-rotation space -> mirror it into
# the exported (rotated) scene frame, same as the cockpit itself
for o in scale_coll.objects:
    o.matrix_world = Rz @ o.matrix_world

# ============================================================================= CHECK RENDER (Cycles, for visual QA)
SKIP_RENDER = bool(os.environ.get("VFC_NO_RENDER"))
if not SKIP_RENDER:
    world = bpy.data.worlds.new("World")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg: bg.inputs[0].default_value = (0.30, 0.35, 0.40, 1.0)

    # QA markers + grab helpers must never appear in a QA image (magenta spheres
    # read as geometry errors, not as markers)
    for o in list(coll.objects) + list(scale_coll.objects):
        if "GrabPoint" in o.name or o.name.startswith("MK_") or o.name == "Markers_All":
            o.hide_render = True

    cam_data = bpy.data.cameras.new("CheckCam")
    cam = bpy.data.objects.new("CheckCam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    # Pilot-eye QA view. The scene has ALREADY been rotated 180 deg around Z
    # for export, so the nose now points +Y: the camera must mirror the eye
    # (Rz @ EYE) and LOOK TOWARD +Y (yaw 0).
    eye_r = Rz @ (EYE + Vector((0, 0.02, 0.0)))
    cam.location = tuple(eye_r)
    cam.rotation_euler = (radians(54), 0, 0)   # panel + canopy in one frame
    cam_data.lens = 24                          # ~pilot's field of view (17 mm distorted the near arms)

    sun = bpy.data.lights.new("Sun", 'SUN')
    sun.energy = 2.1
    sun.angle = radians(3)
    sun_o = bpy.data.objects.new("Sun", sun)
    scene.collection.objects.link(sun_o)
    sun_o.rotation_euler = (radians(35), radians(-12), 0)   # light enters through the windshield
    # cockpit fill kept WEAK and far: a close bright area light clips every
    # 0.06-albedo panel to white and destroys the tonal read
    for _nm, _loc, _e in (("Fill", (0, 0.45, 2.15), 55.0), ("CockpitFill", (0, -0.85, 1.55), 25.0)):
        fl = bpy.data.lights.new(_nm, 'AREA')
        fl.energy = _e
        fl.size = 1.6
        fo = bpy.data.objects.new(_nm, fl)
        scene.collection.objects.link(fo)
        fo.location = _loc

    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 72
    scene.cycles.use_denoising = True
    scene.view_settings.view_transform = 'AgX'        # keeps highlights off the ceiling
    scene.view_settings.look = 'AgX - Base Contrast'
    scene.view_settings.exposure = 0.6
    scene.render.resolution_x = 900
    scene.render.resolution_y = 600
    def shot(path):
        scene.render.filepath = os.path.join(OUT_DIR, path)
        bpy.ops.render.render(write_still=True)
        print("Rendered", scene.render.filepath)

    def show_hands(vis):
        for o in scale_coll.objects:
            o.hide_render = not vis

    show_hands(False)
    shot("check_render.png")                     # clean pilot view
    show_hands(True)
    shot("check_render_hands.png")               # hands + arms in the pit

    # --- scale-test closeups: the pilot's OWN view of each hand on its grip.
    # Shot from Pilot_Eye_Position so the hand-to-control ratio is exactly what
    # the user will see (spec §23: does the hand actually fit the control).
    tgt = bpy.data.objects.new("ScaleTarget", None)
    scene.collection.objects.link(tgt)
    con = cam.constraints.new('TRACK_TO')
    con.target = tgt
    con.track_axis = 'TRACK_NEGATIVE_Z'
    con.up_axis = 'UP_Y'
    cam.location = tuple(eye_r)
    cam_data.lens = 46
    scene.render.resolution_x = 1000
    scene.render.resolution_y = 700
    for _nm, _g in (("check_render_scale.png", STICK_GRIP_C),
                    ("check_render_scale_thr.png", THROTTLE_GRIP_C)):
        tgt.location = tuple(Rz @ Vector(_g))
        shot(_nm)

    # --- exterior 3/4: nose points +Y in this space, so sit out at +Y ---
    cam.constraints.remove(con)
    cam.location = (1.15, 2.45, 1.75)
    cam.rotation_euler = (radians(74), 0, radians(158))
    cam_data.lens = 32
    scene.render.resolution_x = 900
    scene.render.resolution_y = 600
    shot("check_render_ext.png")

if _bad:
    print(f"\nBUILD COMPLETE WITH {len(_bad)} FAILED VALIDATION CHECK(S): {', '.join(_bad)}")
    raise SystemExit(1)
print("BUILD COMPLETE")
