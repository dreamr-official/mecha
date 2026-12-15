"""Builds the four MACH airframes: blender -b -P tools/aircraft/build.py -- [ids...] [--preview DIR]

Original designs, authored as code so they stay editable. Outputs client/public/assets/aircraft/<id>.glb plus
<id>_n.png (normal) and <id>_m.png (R grime, G roughness, B accent paint, A formation lights).
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import importlib
import kit
importlib.reload(kit)
from kit import Airframe, Body, Part, ring, station, st_at_x, st_lerp, st_point, render_previews, lerp

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
OUT = os.path.join(ROOT, 'client', 'public', 'assets', 'aircraft')


def canopy(af, keys, n=20, per=6, frame=True):
    """Glass bubble: sections are (z, w, ytop); the sill sits at ybase."""
    b = Body([(z, w, yt, yb, yb, 2.2, 2.0) for z, w, yt, yb in keys])
    p = af.part('canopy', 'glass')
    p.loft(b.rings(n, per), material='glass')
    if frame:
        zs = [lerp(b.zs[0], b.zs[-1], i / 30) for i in range(31)]
        af.paint.line([(b.width(z) * 1.08, 0, z) for z in zs], layer='gaps', width=2.0)
    return b


def gun_port(af, pos, r=0.09, length=0.9):
    x, y, z = pos
    p = af.part('gun', 'dark')
    p.loft([ring(z + length * t, r, r, -r, x0=x, y0=y, n=10) for t in (0, 1)], material='dark')
    return p


def pylon(af, pos, length=1.6, depth=0.28, name='pylon'):
    """Under-wing pylon with its top buried in the wing; `pos` is where the missile hangs."""
    x, y, z = pos
    p = Part(name, 'hull')
    a = station((x, y + 0.02, z - length * 0.5), length, 0.07)
    b = station((x, y + depth + 0.12, z - length * 0.42), length * 0.9, 0.07)
    p.loft(kit.wing_rings(a, b, 0, 1, 1, 6, (1, 0, 0)))
    return p


def pod(af, name, x, y, z0, z1, r, flat=1.0):
    """Slim pointed body: wingtip rails, tail stingers, sensor pods. Mirrored when off the centreline."""
    b = Body([(z0, 0.02, 0.02, -0.02, 0, 2, 2), (lerp(z0, z1, 0.18), r, r * flat, -r * flat, 0, 2, 2), (lerp(z0, z1, 0.8), r, r * flat, -r * flat, 0, 2, 2),
              (z1, r * 0.35, r * 0.35 * flat, -r * 0.35 * flat, 0, 2, 2)], x0=x, y0=y)
    p = Part(name, 'hull')
    af.body(b, n=10, per=2, paint=False, part=p)
    if x:
        af.both(p)
    else:
        af.parts.append(p)
    return p


def lights(af, tip, tail):
    af.empty('light_R', tip, mirror=True)
    af.empty('light_tail', tail)


# -------------------------------------------------------------------------------------------------
GRAPHITE = (0.17, 0.165, 0.173)
BONE = (0.81, 0.78, 0.71)
COLORS = {'base': GRAPHITE, 'accent': BONE}


def scoop(af, name, x, y_top, y_bot, z0, z1, w0, w1, rake=0.7, top_rake=True):
    """Raked box intake with a dark throat. The lip that leads is the top one unless `top_rake` is False."""
    p = Part(name, 'hull')
    rings = []
    for t in (0, 0.3, 0.65, 1.0):
        z = lerp(z0, z1, t)
        w = lerp(w0, w1, t)
        pts = []
        for k, (sx, y) in enumerate(((-1, y_top), (1, y_top), (1, y_bot), (-1, y_bot))):
            lead = (k < 2) == top_rake
            pts.append((x + sx * w, y, z + (rake if t == 0 and not lead else 0)))
        rings.append(pts)
    p.loft(rings, cap_end=False, cap_material='dark')
    return p


def nacelle(af, x, y, z0, z1, r, part, intake=False):
    b = Body([(z0, 0.03 if not intake else r * 0.8, r * (0.2 if not intake else 0.8), -r * (0.2 if not intake else 0.8), 0, 2.2, 2.2),
              (lerp(z0, z1, 0.3), r, r, -r, 0, 2.2, 2.2), (lerp(z0, z1, 0.75), r * 1.02, r * 1.02, -r * 1.02, 0, 2.2, 2.2), (z1, r * 0.95, r * 0.95, -r * 0.95, 0, 2.2, 2.2)], x0=x, y0=y)
    af.body(b, n=16, per=3, paint=False, part=part, cap_material='dark')
    return b


def edge_band(af, body, z0, z1, width=0.1):
    zs = [lerp(z0, z1, i / 30) for i in range(31)]
    af.paint.poly([(body.width(z), 0, z) for z in zs] + [(max(0, body.width(z) - width), 0, z) for z in zs[::-1]], layer='edge')


def stripe_wing(af, a, b, f0=0.0, f1=1.0):
    """Identity band across the left wing only, so roll direction reads from behind."""
    pts = [st_point(a, f0), st_point(b, f0), st_point(b, f1), st_point(a, f1)]
    af.paint.poly([(-x, y, z) for x, y, z in pts], layer='glow', mirror=False)


def stripe_fin(af, root, tip, u0=0.74):
    a = st_lerp(root, tip, u0)
    af.paint.poly([st_point(a, 0), st_point(tip, 0), st_point(tip, 1), st_point(a, 1)], 'side', 'glow')


def phantom():
    """Air superiority, 17 x 11 m: chined needle nose, cranked delta, canted twin tails, two round nozzles."""
    af = Airframe('phantom', 17.6, 0.0)
    fus = Body([
        # z, half width, top, bottom, chine height, top exponent, bottom exponent
        (-8.5, 0.02, -0.10, -0.14, -0.12, 1.3, 1.4),
        (-7.9, 0.2, 0.05, -0.28, -0.11, 1.3, 1.5),
        (-6.6, 0.52, 0.28, -0.5, -0.1, 1.3, 1.6),
        (-5.2, 0.76, 0.44, -0.64, -0.08, 1.3, 1.7),
        (-3.8, 0.92, 0.56, -0.74, -0.05, 1.35, 1.9),
        (-2.4, 1.08, 0.66, -0.8, -0.02, 1.5, 2.2),
        (-1.0, 1.45, 0.7, -0.82, 0.0, 1.8, 2.6),
        (0.8, 1.7, 0.7, -0.82, 0.0, 2.0, 3.0),
        (3.2, 1.7, 0.64, -0.76, 0.0, 2.0, 3.0),
        (5.4, 1.58, 0.5, -0.6, 0.0, 2.0, 2.8),
        (6.8, 1.36, 0.32, -0.4, 0.0, 1.9, 2.4),
        (7.4, 1.16, 0.2, -0.24, 0.0, 1.8, 2.2),
    ])
    hull = af.body(fus, n=40, per=5)
    canopy(af, [(-6.5, 0.03, 0.3, 0.28), (-5.9, 0.32, 0.66, 0.36), (-5.0, 0.46, 0.96, 0.44), (-4.0, 0.46, 1.0, 0.5),
                (-3.0, 0.36, 0.88, 0.58), (-2.0, 0.2, 0.76, 0.66), (-1.2, 0.03, 0.7, 0.68)])
    spine = Body([(-2.2, 0.03, 0.7, 0.6, 0.6, 1.6, 2), (-1.0, 0.26, 0.86, 0.5, 0.5, 1.6, 2), (2.0, 0.3, 0.8, 0.4, 0.4, 1.6, 2), (5.0, 0.03, 0.5, 0.4, 0.4, 1.6, 2)])
    af.body(spine, n=14, per=4, paint=False, part=hull)
    for sx in (1, -1):
        nacelle(af, sx * 0.82, 0.12, -0.4, 7.3, 0.62, hull)
        af.nozzle_round('nozzle_%s' % ('R' if sx > 0 else 'L'), (sx * 0.82, 0.12, 8.5), 0.56, 1.5)
    af.both(scoop(af, 'intake_R', 1.34, 0.0, -0.8, -3.5, -0.4, 0.42, 0.5, 0.75))
    root = station((0.95, -0.04, -4.4), 10.4, 0.034)
    crank = station((3.0, -0.08, 0.7), 5.3, 0.036)
    tip = station((5.5, -0.13, 4.0), 1.45, 0.036)
    s1 = st_at_x(root, crank, 1.95)
    s2 = st_at_x(crank, tip, 5.25)
    main, ctrls = af.wing('wing_R', [root, s1, crank, s2, tip], {1: ('elevon_in_R', 'elevon', 0.88), 2: ('elevon_out_R', 'elevon', 0.74)})
    af.both(main)
    for c in ctrls:
        af.both(c)
    # From behind: wingtip rails, canted ventral fins and a sensor stinger between the engines.
    pod(af, 'rail_R', 5.52, -0.13, 2.9, 5.9, 0.085)
    pod(af, 'stinger', 0.0, 0.2, 5.6, 9.3, 0.2, 0.7)
    vroot, vtip = station((1.3, -0.42, 4.3), 2.5, 0.04), station((1.95, -1.4, 5.7), 0.9, 0.04)
    af.both(af.wing('ventral_R', [vroot, vtip], spars=(), paint=False)[0])
    cant = math.radians(24)
    froot = station((1.42, 0.46, 2.5), 3.7, 0.045)
    ftip = station((1.42 + 2.55 * math.tan(cant), 0.46 + 2.55, 5.2), 1.25, 0.04)
    f1, f2 = st_lerp(froot, ftip, 0.12), st_lerp(froot, ftip, 0.9)
    fin, rud = af.wing('fin_R', [froot, f1, f2, ftip], {1: ('rudder_R', 'rudder', 0.68)}, uv='side', spars=(0.2,))
    af.both(fin)
    af.both(rud[0])
    for sx in (1, -1):
        gun_port(af, (sx * 1.2, 0.22, -3.0))
        af.empty('muzzle_%s' % ('R' if sx > 0 else 'L'), (sx * 1.2, 0.22, -3.1))
    for i, (x, y, z) in enumerate([(2.6, -0.42, 1.9), (3.9, -0.4, 3.2)]):
        af.both(pylon(af, (x, y, z), name='pylon%d_R' % i))
        af.empty('hard%d_R' % i, (x, y - 0.12, z), mirror=True)
    af.empty('tip_R', (5.5, -0.13, 5.2), mirror=True)
    af.empty('vortex_R', (1.5, 0.15, -1.6), mirror=True)
    lights(af, (5.5, -0.1, 4.8), (0, 0.45, 7.4))
    P = af.paint
    edge_band(af, fus, -8.4, -1.0)
    stripe_wing(af, st_at_x(crank, tip, 3.6), st_at_x(crank, tip, 4.3))
    stripe_fin(af, froot, ftip)
    P.text('07', 3.4, 3.4, 0.8, value=170)
    for cx, cz, w, l in ((0.0, -3.2, 0.45, 0.8), (0.0, 3.4, 0.5, 1.0), (1.3, 4.4, 0.4, 0.7), (2.4, 1.2, 0.45, 0.6), (3.6, 3.0, 0.35, 0.45)):
        P.hatch(cx, cz, w, l, mirror=cx != 0)
    return af, COLORS


def viper():
    """Interceptor, 14 x 8 m: needle body, forward-swept wing, canards, one large engine."""
    af = Airframe('viper', 14.6, 0.0)
    fus = Body([
        (-7.0, 0.02, -0.04, -0.08, -0.06, 1.3, 1.4),
        (-6.2, 0.16, 0.08, -0.22, -0.06, 1.3, 1.5),
        (-4.8, 0.4, 0.28, -0.42, -0.05, 1.3, 1.6),
        (-3.4, 0.56, 0.44, -0.56, -0.04, 1.35, 1.8),
        (-1.8, 0.68, 0.54, -0.64, -0.02, 1.5, 2.0),
        (0.2, 0.82, 0.6, -0.7, 0.0, 1.7, 2.2),
        (2.6, 0.92, 0.64, -0.72, 0.0, 1.9, 2.2),
        (4.6, 0.88, 0.62, -0.68, 0.0, 2.0, 2.1),
        (5.7, 0.78, 0.6, -0.62, 0.0, 2.0, 2.0),
    ])
    hull = af.body(fus, n=36, per=5, stringers=(0.5,))
    canopy(af, [(-5.3, 0.03, 0.22, 0.2), (-4.7, 0.26, 0.54, 0.28), (-3.9, 0.36, 0.78, 0.36), (-3.0, 0.34, 0.8, 0.44), (-2.0, 0.2, 0.66, 0.5), (-1.2, 0.03, 0.58, 0.56)])
    spine = Body([(-1.4, 0.03, 0.58, 0.5, 0.5, 1.5, 2), (0.0, 0.24, 0.78, 0.4, 0.4, 1.5, 2), (3.0, 0.26, 0.82, 0.4, 0.4, 1.5, 2), (5.6, 0.2, 0.66, 0.4, 0.4, 1.5, 2)])
    af.body(spine, n=14, per=4, paint=False, part=hull)
    # Chin intake.
    chin = scoop(af, 'intake', 0.0, -0.5, -1.0, -2.6, 1.6, 0.46, 0.6, 0.7)
    af.parts.append(chin)
    af.nozzle_round('nozzle_C', (0, 0.0, 7.0), 0.66, 1.6, n=24)
    # Forward-swept wing.
    root = station((0.7, 0.02, 1.9), 3.5, 0.045)
    tip = station((4.0, 0.12, -0.9), 1.2, 0.04)
    s1, s2 = st_at_x(root, tip, 1.5), st_at_x(root, tip, 3.7)
    main, ctrls = af.wing('wing_R', [root, s1, s2, tip], {1: ('elevon_R', 'elevon', 0.7)}, spars=(0.16, 0.44))
    af.both(main)
    af.both(ctrls[0])
    # Strake running the chine from the nose into the wing root.
    strake = station((0.45, -0.04, -2.0), 4.4, 0.03)
    strake_t = station((0.95, 0.0, 0.6), 2.2, 0.03)
    af.both(af.wing('strake_R', [strake, strake_t], spars=(), bone=False)[0])
    # All-moving canards.
    croot, ctip = station((0.5, -0.02, -3.9), 1.45, 0.04), station((1.75, -0.02, -3.0), 0.5, 0.035)
    can = Part('canard_R', 'hull', pivot=(0.55, -0.02, -3.25), props={'kind': 'canard', 'hinge': [1, 0, 0]})
    af.wing('canard_R', [croot, ctip], main=can, spars=(0.4,))
    af.both(can)
    # Single fin, twin ventral strakes.
    froot, ftip = station((0, 0.62, 2.7), 3.3, 0.05), station((0, 2.75, 5.5), 1.0, 0.04)
    f1, f2 = st_lerp(froot, ftip, 0.14), st_lerp(froot, ftip, 0.9)
    fin, rud = af.wing('fin', [froot, f1, f2, ftip], {1: ('rudder_C', 'rudder', 0.68)}, uv='side', spars=(0.2,), mirror=False)
    vroot, vtip = station((0.62, -0.5, 3.6), 2.2, 0.04), station((1.15, -1.3, 4.9), 0.8, 0.04)
    af.both(af.wing('ventral_R', [vroot, vtip], spars=(), paint=False)[0])
    pod(af, 'rail_R', 4.02, 0.12, -1.3, 1.5, 0.075)
    # Fairings either side of the nozzle carry the airbrakes and give the tail a broader, layered outline.
    pod(af, 'fairing_R', 0.86, 0.1, 3.4, 7.2, 0.2, 0.8)
    gun_port(af, (0.0, -0.36, -5.0), 0.1)
    af.empty('muzzle_C', (0.0, -0.36, -5.1))
    af.both(pylon(af, (2.3, -0.2, 1.3), 1.4, name='pylon0_R'))
    af.empty('hard0_R', (2.3, -0.32, 1.3), mirror=True)
    af.empty('tip_R', (4.0, 0.12, 0.3), mirror=True)
    af.empty('vortex_R', (0.9, 0.1, -0.6), mirror=True)
    lights(af, (4.0, 0.14, 0.1), (0, 2.75, 6.5))
    P = af.paint
    edge_band(af, fus, -6.9, -2.0, 0.08)
    stripe_wing(af, st_at_x(root, tip, 2.3), st_at_x(root, tip, 2.9))
    stripe_fin(af, froot, ftip)
    P.text('21', 2.2, 1.5, 0.6, value=170)
    for cx, cz, w, l in ((0.0, -2.4, 0.35, 0.7), (0.0, 1.6, 0.4, 0.9), (0.45, 4.0, 0.3, 0.6), (1.6, 1.6, 0.35, 0.45)):
        P.hatch(cx, cz, w, l, mirror=cx != 0)
    return af, COLORS


def titan():
    """Heavy strike, 21 x 17 m: armoured pod, broad wing, twin booms, four engines in a row."""
    af = Airframe('titan', 21.6, 0.0)
    fus = Body([
        (-10.5, 0.02, -0.2, -0.26, -0.23, 1.3, 1.4),
        (-9.7, 0.36, 0.1, -0.5, -0.2, 1.3, 1.6),
        (-8.2, 0.84, 0.5, -0.82, -0.16, 1.3, 1.8),
        (-6.2, 1.2, 0.8, -1.02, -0.1, 1.35, 2.2),
        (-3.4, 1.46, 0.92, -1.12, -0.04, 1.5, 2.6),
        (-0.4, 1.56, 0.92, -1.12, 0.0, 1.7, 2.8),
        (2.4, 1.46, 0.8, -1.02, 0.0, 1.7, 2.6),
        (4.4, 1.14, 0.52, -0.72, 0.0, 1.6, 2.2),
        (5.6, 0.7, 0.26, -0.36, 0.0, 1.5, 1.8),
        (6.3, 0.2, 0.1, -0.12, 0.0, 1.5, 1.6),
    ])
    hull = af.body(fus, n=40, per=5)
    canopy(af, [(-8.6, 0.03, 0.42, 0.4), (-7.9, 0.4, 0.86, 0.5), (-6.8, 0.56, 1.2, 0.62), (-5.4, 0.56, 1.26, 0.7), (-4.2, 0.42, 1.1, 0.78), (-3.2, 0.03, 0.92, 0.9)])
    # Wing: centre section to the booms, then tapered outer panels.
    root = station((1.1, 0.12, -3.4), 7.3, 0.05)
    boom_st = station((3.3, 0.1, -2.1), 5.8, 0.05)
    tip = station((8.5, 0.0, 1.3), 2.2, 0.045)
    s1, s2, s3 = st_at_x(boom_st, tip, 3.9), st_at_x(boom_st, tip, 6.1), st_at_x(boom_st, tip, 8.2)
    main, ctrls = af.wing('wing_R', [root, boom_st, s1, s2, s3, tip], {2: ('flap_R', 'flap', 0.78), 3: ('aileron_R', 'aileron', 0.74)})
    af.both(main)
    for c in ctrls:
        af.both(c)
    # Booms and tail.
    boom = Body([(-3.4, 0.02, 0.0, -0.04, -0.02, 1.4, 1.4), (-2.4, 0.3, 0.3, -0.36, 0, 1.4, 1.6), (0.0, 0.44, 0.42, -0.48, 0, 1.5, 1.8),
                 (5.0, 0.4, 0.38, -0.42, 0, 1.5, 1.8), (9.0, 0.28, 0.28, -0.3, 0, 1.5, 1.6), (10.5, 0.1, 0.12, -0.12, 0, 1.5, 1.5)], x0=3.3, y0=0.08)
    bp = Part('boom_R', 'hull')
    af.body(boom, n=20, per=4, part=bp, stringers=())
    af.both(bp)
    froot, ftip = station((3.3, 0.36, 6.3), 3.6, 0.05), station((3.3, 3.1, 8.5), 1.5, 0.04)
    f1, f2 = st_lerp(froot, ftip, 0.14), st_lerp(froot, ftip, 0.9)
    fin, rud = af.wing('fin_R', [froot, f1, f2, ftip], {1: ('rudder_R', 'rudder', 0.68)}, uv='side', spars=(0.2,))
    af.both(fin)
    af.both(rud[0])
    t0, t1 = station((0.0, 0.34, 7.7), 2.5, 0.05), station((3.3, 0.34, 7.7), 2.5, 0.05)
    tp, el = af.wing('tailplane_R', [t0, t1], {0: ('elevator_R', 'elevator', 0.62)}, spars=(0.25,), edge=0.1)
    af.both(tp)
    af.both(el[0])
    # Four engines in a row across the centre section.
    for i, x in enumerate((-2.2, -0.75, 0.75, 2.2)):
        nacelle(af, x, 0.62, -2.2, 4.4, 0.5, hull, intake=True)
        af.nozzle_round('nozzle_%d' % i, (x, 0.62, 5.5), 0.44, 1.3, n=16)
    pod(af, 'tippod_R', 8.55, 0.0, 0.6, 4.4, 0.17)
    for i, (x, y, z) in enumerate(((0.5, -0.72, -8.0), (0.95, -0.8, -7.2))):
        for sx in (1, -1):
            gun_port(af, (sx * x, y, z), 0.085, 1.2)
            af.empty('muzzle%d_%s' % (i, 'R' if sx > 0 else 'L'), (sx * x, y, z - 0.1))
    for i, (x, z) in enumerate(((4.7, 0.5), (6.0, 1.0), (7.3, 1.5))):
        af.both(pylon(af, (x, -0.4, z), 1.7, name='pylon%d_R' % i))
        af.empty('hard%d_R' % i, (x, -0.54, z), mirror=True)
    af.empty('tip_R', (8.5, 0.0, 3.2), mirror=True)
    af.empty('vortex_R', (1.6, 0.3, -2.4), mirror=True)
    lights(af, (8.5, 0.03, 2.9), (0, 0.4, 10.2))
    P = af.paint
    edge_band(af, fus, -10.4, -3.4, 0.12)
    stripe_wing(af, st_at_x(boom_st, tip, 5.2), st_at_x(boom_st, tip, 6.1))
    stripe_fin(af, froot, ftip)
    P.text('44', 5.4, 1.4, 1.0, value=170)
    for cx, cz, w, l in ((0.0, -2.4, 0.6, 1.0), (0.0, 1.2, 0.6, 1.2), (1.5, -1.0, 0.45, 0.7), (4.6, 0.2, 0.5, 0.7), (6.6, 1.2, 0.4, 0.5)):
        P.hatch(cx, cz, w, l, mirror=cx != 0)
    return af, COLORS


def ghost():
    """Recon, 15 x 13 m: tailless lambda wing with a sawtooth trailing edge and one flat slot exhaust."""
    af = Airframe('ghost', 15.6, 0.0)
    fus = Body([
        (-7.5, 0.02, -0.02, -0.06, -0.04, 1.2, 1.3),
        (-6.6, 0.3, 0.12, -0.2, -0.04, 1.2, 1.3),
        (-5.0, 0.72, 0.36, -0.38, -0.03, 1.25, 1.35),
        (-3.0, 1.15, 0.58, -0.52, -0.02, 1.3, 1.45),
        (-0.6, 1.45, 0.68, -0.58, 0.0, 1.35, 1.5),
        (2.0, 1.42, 0.6, -0.5, 0.0, 1.35, 1.5),
        (4.4, 1.12, 0.38, -0.3, 0.0, 1.3, 1.45),
        (5.8, 0.92, 0.2, -0.14, 0.0, 1.3, 1.4),
    ])
    hull = af.body(fus, n=36, per=5, stringers=(0.5,))
    canopy(af, [(-5.5, 0.03, 0.26, 0.24), (-4.9, 0.3, 0.52, 0.3), (-4.0, 0.42, 0.72, 0.38), (-3.0, 0.4, 0.78, 0.44), (-2.0, 0.26, 0.7, 0.5), (-1.2, 0.03, 0.66, 0.62)])
    # Dorsal flush intake feeding the buried engine.
    af.parts.append(scoop(af, 'intake', 0.0, 0.84, 0.5, -1.2, 3.4, 0.5, 0.3, 0.9, top_rake=False))
    af.nozzle_flat('nozzle_C', (0, 0.06, 6.4), 0.86, 0.15, 1.3)
    root = station((0.8, 0.0, -4.75), 10.0, 0.032)
    kink = station((3.0, -0.03, -1.5), 3.9, 0.04)
    tip = station((6.5, -0.08, 3.65), 0.95, 0.04)
    s0, s1 = st_at_x(root, kink, 1.7), st_at_x(root, kink, 2.9)
    s2, s3 = st_at_x(kink, tip, 3.3), st_at_x(kink, tip, 6.2)
    main, ctrls = af.wing('wing_R', [root, s0, s1, kink, s2, s3, tip],
                          {1: ('elevon_in_R', 'elevon', 0.86), 4: ('elevon_out_R', 'elevon', 0.7)}, spars=(0.12, 0.4))
    af.both(main)
    for c in ctrls:
        af.both(c)
    # Tailless, so the outline comes from a beaver tail: two stingers flanking the slot, and low canted fins.
    pod(af, 'stinger_R', 1.15, 0.04, 3.6, 7.3, 0.17, 0.6)
    gfr, gft = station((1.3, 0.12, 3.9), 2.3, 0.04), station((2.15, 1.0, 5.6), 0.8, 0.035)
    af.both(af.wing('fin_R', [gfr, gft], spars=(), paint=False)[0])
    for sx in (1, -1):
        gun_port(af, (sx * 1.1, -0.02, -4.2), 0.07, 0.8)
        af.empty('muzzle_%s' % ('R' if sx > 0 else 'L'), (sx * 1.1, -0.02, -4.3))
    af.empty('hard0_R', (2.3, -0.3, 0.2), mirror=True)
    af.both(pylon(af, (2.3, -0.18, 0.2), 1.3, 0.16, name='pylon0_R'))
    af.empty('tip_R', (6.5, -0.08, 4.6), mirror=True)
    af.empty('vortex_R', (1.6, 0.2, -2.6), mirror=True)
    lights(af, (6.5, -0.05, 4.3), (0, 0.22, 5.9))
    P = af.paint
    edge_band(af, fus, -7.4, -4.6, 0.1)
    stripe_wing(af, st_at_x(kink, tip, 4.4), st_at_x(kink, tip, 5.1))
    P.poly([(-0.25, 0, 4.9), (0.25, 0, 4.9), (0.25, 0, 5.6), (-0.25, 0, 5.6)], layer='glow', mirror=False)
    P.text('13', 3.9, 1.0, 0.7, value=170)
    for cx, cz, w, l in ((0.0, -1.9, 0.4, 0.5), (0.7, 3.4, 0.4, 0.8), (2.2, -0.6, 0.45, 0.6), (4.2, 1.6, 0.35, 0.45)):
        P.hatch(cx, cz, w, l, mirror=cx != 0)
    return af, COLORS


BUILDERS = {'phantom': phantom, 'viper': viper, 'titan': titan, 'ghost': ghost}


def main():
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    preview = None
    if '--preview' in args:
        i = args.index('--preview')
        preview = args[i + 1]
        args = args[:i] + args[i + 2:]
    os.makedirs(OUT, exist_ok=True)
    for ident in args or list(BUILDERS):
        af, colors = BUILDERS[ident]()
        if preview:
            os.makedirs(preview, exist_ok=True)
        af.build(os.path.join(OUT, ident + '.glb'), os.path.join(OUT, ident),
                 os.path.join(preview, ident + '_albedo.png') if preview else None, colors)
        if preview:
            render_previews(os.path.join(preview, ident))


main()
