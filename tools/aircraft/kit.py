"""Lofting toolkit for the MACH airframes. Runs inside Blender's Python (bpy, bmesh, numpy, Pillow).

Everything is authored in the game body frame: +X right, +Y up, -Z forward, metres.
"""
import math
import bmesh
import bpy
import numpy as np
from mathutils import Vector
from PIL import Image, ImageDraw, ImageFilter, ImageFont

TEX = 1024
SS = 2  # supersampling for the painted maps


def to_blender(p):
    return Vector((p[0], -p[2], p[1]))


def lerp(a, b, t):
    return a + (b - a) * t


def vlerp(a, b, t):
    return tuple(lerp(a[i], b[i], t) for i in range(len(a)))


def pchip(xs, ys, x):
    """Monotone cubic interpolation, so section curves never overshoot."""
    n = len(xs)
    if x <= xs[0]:
        return ys[0]
    if x >= xs[-1]:
        return ys[-1]
    h = [xs[i + 1] - xs[i] for i in range(n - 1)]
    d = [(ys[i + 1] - ys[i]) / h[i] for i in range(n - 1)]
    m = [0.0] * n
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, n - 1):
        if d[i - 1] * d[i] > 0:
            w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
    i = max(j for j in range(n - 1) if xs[j] <= x)
    t = (x - xs[i]) / h[i]
    t2, t3 = t * t, t * t * t
    return ((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i]
            + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1])


class Part:
    def __init__(self, name, material='hull', uv='plan', pivot=None, props=None):
        self.name, self.material, self.uv = name, material, uv
        self.pivot = pivot
        self.props = props or {}
        self.verts, self.faces, self.mats = [], [], []

    def add(self, verts, faces, material=None):
        o = len(self.verts)
        self.verts += [tuple(v) for v in verts]
        for f in faces:
            self.faces.append([i + o for i in f])
            self.mats.append(material or self.material)

    def loft(self, rings, cap_start=True, cap_end=True, material=None, cap_material=None, closed=True):
        n = len(rings[0])
        verts = [p for r in rings for p in r]
        faces = []
        for i in range(len(rings) - 1):
            for k in range(n if closed else n - 1):
                a, b = i * n + k, i * n + (k + 1) % n
                faces.append([a, b, b + n, a + n])
        self.add(verts, faces, material)
        if cap_start:
            self.add(rings[0], [list(range(n))], cap_material or material)
        if cap_end:
            self.add(rings[-1], [list(range(n))[::-1]], cap_material or material)

    def mirrored(self, name=None, props=None):
        p = Part(name or self.name, self.material, self.uv, None, dict(self.props, **(props or {})))
        p.verts = [(-x, y, z) for x, y, z in self.verts]
        p.faces = [f[::-1] for f in self.faces]
        p.mats = list(self.mats)
        if self.pivot:
            p.pivot = (-self.pivot[0], self.pivot[1], self.pivot[2])
        if 'hinge' in self.props:
            # Mirror the axis and flip it, so a positive angle still means trailing edge down on both sides.
            h = self.props['hinge']
            p.props['hinge'] = [h[0], -h[1], -h[2]]
        return p


def ring(z, w, yt, yb, yc=0.0, nt=2.0, nb=2.0, x0=0.0, n=32, y0=0.0):
    """Super-elliptic section: `nt`/`nb` near 1 give a chined diamond, 2 an ellipse, above 3 a box."""
    pts = []
    for k in range(n):
        a = 2 * math.pi * (k + 0.5) / n if n % 2 else 2 * math.pi * k / n
        c, s = math.cos(a), math.sin(a)
        e = nt if s >= 0 else nb
        x = w * math.copysign(abs(c) ** (2 / e), c)
        y = yc + ((yt - yc) if s >= 0 else (yc - yb)) * math.copysign(abs(s) ** (2 / e), s)
        pts.append((x0 + x, y0 + y, z))
    return pts


class Body:
    """A lofted body defined by keyed sections: rows of (z, w, yt, yb, yc, nt, nb)."""

    def __init__(self, keys, x0=0.0, y0=0.0):
        self.keys = sorted(keys)
        self.x0, self.y0 = x0, y0
        self.zs = [k[0] for k in self.keys]

    def at(self, z):
        return [pchip(self.zs, [k[i] for k in self.keys], z) for i in range(1, 7)]

    def stations(self, per=5):
        out = []
        for a, b in zip(self.zs, self.zs[1:]):
            out += [lerp(a, b, i / per) for i in range(per)]
        return out + [self.zs[-1]]

    def rings(self, n=32, per=5, z0=None, z1=None):
        zs = [z for z in self.stations(per) if (z0 is None or z >= z0) and (z1 is None or z <= z1)]
        return [ring(z, *self.at(z), x0=self.x0, n=n, y0=self.y0) for z in zs]

    def width(self, z):
        return self.at(z)[0]

    def top(self, z):
        return self.at(z)[1] + self.y0

    def bottom(self, z):
        return self.at(z)[2] + self.y0


def foil(f, t):
    """Half thickness of a NACA 00xx style section at chord fraction f, sharpened towards both edges."""
    f = min(max(f, 0.0), 1.0)
    return 5 * t * (0.2969 * math.sqrt(f) - 0.126 * f - 0.3516 * f ** 2 + 0.2843 * f ** 3 - 0.1036 * f ** 4)


def station(le, chord, t=0.045):
    return {'le': tuple(le), 'chord': chord, 't': t}


def st_lerp(a, b, u):
    return {'le': vlerp(a['le'], b['le'], u), 'chord': lerp(a['chord'], b['chord'], u), 't': lerp(a['t'], b['t'], u)}


def st_at_x(a, b, x):
    return st_lerp(a, b, (x - a['le'][0]) / (b['le'][0] - a['le'][0]))


def st_point(st, f, side=0, normal=(0, 1, 0)):
    le, c = st['le'], st['chord']
    h = foil(f, st['t']) * c * side
    return (le[0] + normal[0] * h, le[1] + normal[1] * h, le[2] + c * f + normal[2] * h)


def span_normal(a, b):
    d = Vector(b['le']) - Vector(a['le'])
    d.z = 0  # thickness is measured square to the chord line
    n = d.cross(Vector((0, 0, 1)))
    n.normalize()
    return (-n.x, -n.y, -n.z) if n.y < -0.5 or (abs(n.y) <= 0.5 and n.x < 0) else (n.x, n.y, n.z)


def wing_rings(a, b, c0, c1, nspan=4, nchord=10, normal=None):
    normal = normal or span_normal(a, b)
    rings = []
    for i in range(nspan + 1):
        st = st_lerp(a, b, i / nspan)
        # Cosine spacing packs points at the leading edge where the curvature is.
        fs = [lerp(c0, c1, (1 - math.cos(math.pi * k / nchord)) / 2 if c0 == 0 else k / nchord) for k in range(nchord + 1)]
        up = [st_point(st, f, 1, normal) for f in fs]
        lo = [st_point(st, f, -1, normal) for f in reversed(fs)]
        rings.append(up + lo)
    return rings


class Painter:
    """Paints the shared texture set: planform projection in the left 3/4, side projection in the right 1/4."""

    def __init__(self, size, zc, side_y0=0.0):
        self.S, self.zc, self.y0 = size, zc, side_y0
        n = TEX * SS
        self.n = n
        self.lines = Image.new('L', (n, n), 0)      # panel grooves
        self.gaps = Image.new('L', (n, n), 0)       # control surface gaps, deeper
        self.accent = Image.new('L', (n, n), 0)     # bone paint on upper wing and tail surfaces
        self.edge = Image.new('L', (n, n), 0)       # darker edge treatment and low-vis markings
        self.glow = Image.new('L', (n, n), 0)       # identity stripe
        self.rivets = Image.new('L', (n, n), 0)
        self.shape = Image.new('L', (n, n), 0)      # where there is airframe, for weathering
        self.body = Image.new('L', (n, n), 0)       # fuselage planform: stays graphite

    def uv(self, p, mode='plan'):
        x, y, z = p
        v = (z - self.zc) / self.S + 0.5
        if mode == 'plan':
            return ((x / self.S + 0.5) * 0.75, v)
        return (0.75 + (y - self.y0) / self.S, v)

    def px(self, p, mode='plan'):
        u, v = self.uv(p, mode)
        return (u * self.n, v * self.n)

    def _draw(self, layer):
        return ImageDraw.Draw(getattr(self, layer))

    def line(self, pts, mode='plan', layer='lines', width=1.6, mirror=True, value=255):
        w = max(1, round(width * SS))
        self._draw(layer).line([self.px(p, mode) for p in pts], fill=value, width=w, joint='curve')
        if mirror and mode == 'plan':
            self._draw(layer).line([self.px((-p[0], p[1], p[2]), mode) for p in pts], fill=value, width=w, joint='curve')

    def poly(self, pts, mode='plan', layer='accent', mirror=True, value=255):
        self._draw(layer).polygon([self.px(p, mode) for p in pts], fill=value)
        if mirror and mode == 'plan':
            self._draw(layer).polygon([self.px((-p[0], p[1], p[2]), mode) for p in pts], fill=value)

    def dots(self, pts, mode='plan', spacing=0.16, mirror=True):
        """Rivet rows along a polyline."""
        d = self._draw('rivets')
        for a, b in zip(pts, pts[1:]):
            n = max(1, int((Vector(b) - Vector(a)).length / spacing))
            for i in range(n + 1):
                for sx in ((1, -1) if mirror and mode == 'plan' else (1,)):
                    p = vlerp(a, b, i / n)
                    x, y = self.px((p[0] * sx, p[1], p[2]), mode)
                    d.ellipse([x - SS * 0.9, y - SS * 0.9, x + SS * 0.9, y + SS * 0.9], fill=255)

    def hatch(self, cx, cz, w, l, mirror=True, r=0.06):
        for sx in ((1, -1) if mirror else (1,)):
            x0, y0 = self.px((sx * cx - w / 2, 0, cz - l / 2))
            x1, y1 = self.px((sx * cx + w / 2, 0, cz + l / 2))
            self._draw('lines').rounded_rectangle([x0, y0, x1, y1], radius=r / self.S * self.n, outline=255, width=round(1.4 * SS))

    def text(self, s, x, z, height, layer='edge', value=255, angle=0, mirror_x=False):
        f = ImageFont.load_default(size=max(8, int(height / self.S * self.n)))
        tmp = Image.new('L', (self.n // 2, self.n // 4), 0)
        ImageDraw.Draw(tmp).text((4, 4), s, font=f, fill=value)
        tmp = tmp.crop(tmp.getbbox())
        if angle:
            tmp = tmp.rotate(angle, expand=True, resample=Image.BICUBIC)
        px, py = self.px((x, 0, z))
        target = getattr(self, layer)
        target.paste(tmp, (int(px - tmp.width / 2), int(py - tmp.height / 2)), tmp)

    def save(self, path_base, seed=1, preview=None):
        n = self.n
        rng = np.random.default_rng(seed)
        A = lambda im: np.asarray(im, dtype=np.float32) / 255.0
        blur = lambda im, r: im.filter(ImageFilter.GaussianBlur(r * SS))
        lines, gaps = A(blur(self.lines, 0.35)), A(blur(self.gaps, 0.5))
        rivets = A(blur(self.rivets, 0.3))
        # Height: grooves and rivet dimples cut into a flat skin, plus a faint oil-canning between frames.
        low = rng.random((n // 64 + 2, n // 64 + 2)).astype(np.float32)
        low = np.asarray(Image.fromarray((low * 255).astype(np.uint8)).resize((n, n), Image.BICUBIC), dtype=np.float32) / 255.0
        # Panels: every region enclosed by grooves gets its own value, found by spreading random
        # seeds until each region agrees on its largest one.
        q = 4
        wall = (lines + gaps).clip(0, 1).reshape(n // q, q, n // q, q).max((1, 3)) > 0.25
        seed_v = rng.random((n // q, n // q)).astype(np.float32)
        seed_v[wall] = 0
        for _ in range(n // q):
            grown = seed_v.copy()
            grown[1:, :] = np.maximum(grown[1:, :], seed_v[:-1, :])
            grown[:-1, :] = np.maximum(grown[:-1, :], seed_v[1:, :])
            grown[:, 1:] = np.maximum(grown[:, 1:], seed_v[:, :-1])
            grown[:, :-1] = np.maximum(grown[:, :-1], seed_v[:, 1:])
            grown[wall] = 0
            if np.array_equal(grown, seed_v):
                break
            seed_v = grown
        ident = np.asarray(Image.fromarray(seed_v).resize((n, n), Image.NEAREST), dtype=np.float32)
        panel = np.modf(ident * 977.13)[0]          # tone, 0..1 per panel
        panel2 = np.modf(ident * 3331.7)[0]         # an independent value for finish
        soft = lambda a, r: np.asarray(Image.fromarray((a * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r * SS)), dtype=np.float32) / 255.0
        panel, panel2 = soft(panel, 0.5), soft(panel2, 0.5)
        fine = rng.random((n // 2, n // 2)).astype(np.float32)
        fine = np.asarray(Image.fromarray((fine * 255).astype(np.uint8)).resize((n, n), Image.BICUBIC), dtype=np.float32) / 255.0
        # Skin panels sit at slightly different heights, so their edges catch the light.
        height = -0.8 * lines - 1.8 * gaps - 0.5 * rivets + 0.22 * (low - 0.5) + 0.3 * (panel - 0.5) + 0.05 * (fine - 0.5)
        hb = np.asarray(Image.fromarray(((height + 3) / 4 * 255).clip(0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.6 * SS)), dtype=np.float32) / 255 * 4 - 3
        gy, gx = np.gradient(hb)
        k = 2.6 * SS
        nx, ny, nz = -gx * k, -gy * k, np.ones_like(gx)
        l = np.sqrt(nx * nx + ny * ny + nz * nz)
        normal = np.stack([nx / l * 0.5 + 0.5, ny / l * 0.5 + 0.5, nz / l * 0.5 + 0.5], -1)
        # glTF normal maps are +Y up in texture space; image rows run down.
        normal[..., 1] = 1 - normal[..., 1]
        Image.fromarray((normal * 255).astype(np.uint8)).resize((TEX, TEX), Image.LANCZOS).save(path_base + '_n.webp', quality=90, method=6)

        # Weathering: grime bleeding aft from every groove, soot from the gaps, mottled paint.
        both = Image.fromarray(((lines + gaps).clip(0, 1) * 255).astype(np.uint8))
        streak = np.zeros((n, n), np.float32)
        acc = A(both)
        for i in range(1, 46 * SS):
            streak[i:, :] += acc[:-i, :] * (1 - i / (46 * SS)) ** 2
        streak = (streak / (10 * SS)).clip(0, 1)
        panel_tone = 0.05 * (low - 0.5) * 2 + 0.16 * (panel - 0.5)
        edge = A(blur(self.edge, 0.6))
        body = A(blur(self.body, 0.8))
        # Soot fans out behind the engines over the aft third of the airframe.
        vv = np.linspace(0, 1, n, dtype=np.float32)[:, None]
        soot = np.clip((vv - 0.72) / 0.2, 0, 1) * body * (0.5 + 0.5 * low)
        dirt = (0.94 + panel_tone - 0.22 * streak - 0.3 * lines - 0.6 * gaps - 0.12 * rivets + 0.03 * (fine - 0.5)) * (1 - 0.42 * edge) * (1 - 0.35 * soot)
        # Finish: most panels satin, some freshly replaced and glossy, a few worn matt; polished leading edges.
        finish = np.where(panel2 > 0.82, -0.22, np.where(panel2 < 0.15, 0.16, 0.0)).astype(np.float32)
        rough = 0.5 + 0.2 * (panel - 0.5) + finish + 0.1 * (low - 0.5) + 0.22 * streak + 0.3 * lines + 0.08 * (fine - 0.5) - 0.22 * edge + 0.3 * soot
        # Bone paint on the lifting surfaces varies panel to panel; the graphite fuselage carries a few lighter access panels.
        accent = A(blur(self.accent, 0.5)) * (1 - body) * (1 - 0.4 * lines) * (0.72 + 0.28 * panel) * (0.92 + 0.08 * fine)
        accent = np.maximum(accent, body * A(self.shape) * np.where(panel2 > 0.7, 0.1 + 0.25 * panel, 0.04 * panel) * (1 - lines))
        glow = A(blur(self.glow, 0.5))
        m = np.stack([dirt.clip(0, 1), rough.clip(0.05, 1), accent.clip(0, 1), glow.clip(0, 1)], -1)
        # Channels are resized one by one: Pillow premultiplies RGBA by alpha when resampling.
        chans = [Image.fromarray((m[..., i] * 255).astype(np.uint8)).resize((TEX, TEX), Image.LANCZOS) for i in range(4)]
        Image.merge('RGBA', chans).save(path_base + '_m.webp', quality=90, method=6, exact=True)
        if preview:
            base = np.array(preview['base'], np.float32)
            acc_c = np.array(preview['accent'], np.float32)
            col = (base[None, None] * (1 - accent[..., None]) + acc_c[None, None] * accent[..., None]) * dirt[..., None]
            col = col * (1 - glow[..., None]) + glow[..., None] * np.array(preview.get('stripe', (0.91, 0.27, 0.17)), np.float32) * dirt[..., None]
            Image.fromarray((col.clip(0, 1) * 255).astype(np.uint8)).resize((TEX, TEX), Image.LANCZOS).save(preview['path'])


class Airframe:
    def __init__(self, ident, size, zc, side_y0=-0.5):
        self.id = ident
        self.parts = []
        self.empties = []
        self.paint = Painter(size, zc, side_y0)

    def part(self, *a, **k):
        p = Part(*a, **k)
        self.parts.append(p)
        return p

    def both(self, p, left_name=None, **props):
        """Register a right-hand part and its mirror."""
        if p not in self.parts:
            self.parts.append(p)
        m = p.mirrored(left_name or p.name.replace('_R', '_L'), props)
        self.parts.append(m)
        return m

    def empty(self, name, pos, mirror=False, **props):
        self.empties.append((name, tuple(pos), props))
        if mirror:
            self.empties.append((name.replace('_R', '_L'), (-pos[0], pos[1], pos[2]), props))

    # ---- high level builders -------------------------------------------------------------

    def body(self, body, name='fuselage', n=36, per=5, material='hull', frames=1.15, stringers=(0.45,), cap_material=None, part=None, paint=True):
        p = part or self.part(name, material)
        p.loft(body.rings(n, per), material=material, cap_material=cap_material or material)
        if paint:
            z0, z1 = body.zs[0], body.zs[-1]
            zs = np.linspace(z0, z1, 60)
            outline = [(body.x0 + body.width(z), 0, z) for z in zs]
            pts = outline + [(body.x0 - body.width(z), 0, z) for z in zs[::-1]]
            self.paint.poly(pts, layer='shape', mirror=body.x0 != 0)
            self.paint.poly(pts, layer='body', mirror=body.x0 != 0)
            z = z0 + frames * 0.8
            while z < z1 - 0.3:
                w = body.width(z)
                seg = [(body.x0 - w, 0, z), (body.x0 + w, 0, z)]
                self.paint.line(seg, mirror=body.x0 != 0)
                self.paint.dots([(seg[0][0], 0, z + 0.07), (seg[1][0], 0, z + 0.07)], mirror=body.x0 != 0)
                z += frames
            for s in stringers:
                for sg in (1, -1):
                    self.paint.line([(body.x0 + sg * s * body.width(z), 0, z) for z in zs[3:-2]], mirror=body.x0 != 0)
        return p

    def wing(self, name, stations, controls=None, uv='plan', nchord=10, tip_cap=True, main=None, gap=0.012, spars=(0.14, 0.42), mirror=True, paint=True, edge=0.07, bone=True):
        """`controls` maps a segment index to (name, kind, hinge_fraction). Returns the main part."""
        controls = controls or {}
        main = main or self.part(name, 'hull', uv)
        made = []
        mode = uv
        for i, (a, b) in enumerate(zip(stations, stations[1:])):
            normal = span_normal(a, b)
            ctrl = controls.get(i)
            c1 = ctrl[2] - gap if ctrl else 1.0
            nspan = max(1, round(abs((Vector(b['le']) - Vector(a['le'])).length) / 1.2))
            rings = wing_rings(a, b, 0.0, c1, nspan, nchord, normal)
            main.loft(rings, cap_start=(i == 0), cap_end=(i == len(stations) - 2 and tip_cap) or bool(ctrl) or bool(controls.get(i + 1)))
            if ctrl:
                cname, kind, hf = ctrl[:3]
                ha, hb = st_point(a, hf), st_point(b, hf)
                pivot = vlerp(ha, hb, 0.5)
                axis = Vector(hb) - Vector(ha)
                axis.normalize()
                cp = Part(cname, 'hull', uv, pivot, {'kind': kind, 'hinge': [axis.x, axis.y, axis.z]})
                ia, ib = st_lerp(a, b, 0.012), st_lerp(a, b, 0.988)
                cp.loft(wing_rings(ia, ib, hf + gap * 0.3, 1.0, nspan, 4, normal))
                made.append(cp)
                self.parts.append(cp)
                if paint:
                    outline = [st_point(a, hf), st_point(b, hf), st_point(b, 1.0), st_point(a, 1.0), st_point(a, hf)]
                    self.paint.line(outline, mode, 'gaps', 2.2, mirror)
                    self.paint.line([st_point(a, lerp(hf, 1, 0.5)), st_point(b, lerp(hf, 1, 0.5))], mode, 'lines', 1.2, mirror)
            if paint:
                quad = [st_point(a, 0), st_point(b, 0), st_point(b, 1), st_point(a, 1)]
                self.paint.poly(quad, mode, 'shape', mirror)
                for f in spars:
                    if not ctrl or f < ctrl[2]:
                        seg = [st_point(a, f), st_point(b, f)]
                        self.paint.line(seg, mode, 'lines', 1.3, mirror)
                        self.paint.dots([st_point(a, f + 0.012), st_point(b, f + 0.012)], mode, mirror=mirror)
                if i > 0:
                    self.paint.line([st_point(a, 0.02), st_point(a, 0.98)], mode, 'lines', 1.5, mirror)
                # Ribs between stations.
                length = (Vector(b['le']) - Vector(a['le'])).length
                # Ribs between stations: staggered and broken at the spars, so the skin reads as panels, not a grid.
                bays = [0.02] + [f for f in spars if not ctrl or f < ctrl[2]] + [c1 - 0.01]
                count = int(length / 1.9) + 1
                for r in range(1, count):
                    for k, (f0, f1) in enumerate(zip(bays, bays[1:])):
                        u = (r + (0.5 if k % 2 else 0.0)) / count
                        if u >= 0.97:
                            continue
                        s = st_lerp(a, b, u)
                        self.paint.line([st_point(s, f0), st_point(s, f1)], mode, 'lines', 1.0, mirror)
                if bone:
                    self.paint.poly([st_point(a, edge), st_point(b, edge), st_point(b, 1), st_point(a, 1)], mode, 'accent', mirror)
                if edge:
                    self.paint.poly([st_point(a, 0), st_point(b, 0), st_point(b, edge), st_point(a, edge)], mode, 'edge', mirror)
        return main, made

    def nozzle_round(self, name, centre, r, length, part=None, n=20, petals=True):
        """Convergent petal nozzle with a glowing throat. `centre` is the exit plane centre."""
        x, y, z = centre
        p = part or self.part(name, 'nozzle')
        z0 = z - length
        outer = [ring(z0 + length * t, r * (1.08 - 0.2 * t * t), r * (1.08 - 0.2 * t * t), -r * (1.08 - 0.2 * t * t), x0=x, y0=y, n=n) for t in (0, 0.35, 0.7, 1.0)]
        inner = [ring(z0 + length * t, r * (0.99 - 0.17 * t * t), r * (0.99 - 0.17 * t * t), -r * (0.99 - 0.17 * t * t), x0=x, y0=y, n=n) for t in (1.0, 0.6, 0.2)]
        # Serrated petal lip: alternate exit vertices sit further aft.
        for rg in (outer[-1], inner[0]):
            for k in range(0, n, 2):
                rg[k] = (rg[k][0], rg[k][1], rg[k][2] + 0.14 * r)
        # A collar where the nozzle meets the airframe gives the engine a readable ring from behind.
        collar = [ring(z0 + length * t, r * s, r * s, -r * s, x0=x, y0=y, n=n) for t, s in ((-0.02, 1.08), (0.0, 1.2), (0.16, 1.2), (0.2, 1.1))]
        p.loft(collar, cap_start=False, cap_end=False, material='nozzle')
        p.loft(outer + inner, cap_start=True, cap_end=False, material='nozzle')
        p.add(inner[-1], [list(range(n))[::-1]], 'glow')
        self.empty(name.replace('nozzle', 'engine'), (x, y, z), radius=r * 0.82, shape='round')
        return p

    def nozzle_flat(self, name, centre, w, h, length, part=None, wedge=0.5):
        """2D thrust-vectoring nozzle: a flattened box with sawtooth lips."""
        x, y, z = centre
        p = part or self.part(name, 'nozzle')
        z0 = z - length
        outer = [ring(z0 + length * t, w * (1.1 - 0.12 * t), h * (1.15 - 0.3 * t), -h * (1.15 - 0.3 * t), nt=5, nb=5, x0=x, y0=y, n=24) for t in (0, 0.5, 1.0)]
        inner = [ring(z0 + length * t, w * (1.0 - 0.1 * t), h * (1.0 - 0.28 * t), -h * (1.0 - 0.28 * t), nt=5, nb=5, x0=x, y0=y, n=24) for t in (1.0, 0.55, 0.15)]
        p.loft(outer + inner, cap_start=True, cap_end=False, material='nozzle')
        p.add(inner[-1], [list(range(24))[::-1]], 'glow')
        self.empty(name.replace('nozzle', 'engine'), (x, y, z), radius=(w + h) * 0.42, shape='flat', width=w, height=h * 0.7)
        return p

    # ---- output ----------------------------------------------------------------------------

    def build(self, out_glb, tex_base, preview_png=None, preview_colors=None):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        self.paint.save(tex_base, seed=sum(map(ord, self.id)), preview={'path': preview_png, **preview_colors} if preview_png else None)
        mats = {}
        colors = {'hull': (0.32, 0.34, 0.37, 1), 'glass': (0.05, 0.04, 0.02, 1), 'dark': (0.02, 0.02, 0.02, 1),
                  'nozzle': (0.12, 0.11, 0.1, 1), 'glow': (1, 0.45, 0.15, 1), 'metal': (0.25, 0.25, 0.26, 1)}

        def mat(name):
            if name not in mats:
                m = bpy.data.materials.new(name)
                m.use_nodes = True
                b = m.node_tree.nodes['Principled BSDF']
                b.inputs['Base Color'].default_value = colors.get(name, (0.5, 0.5, 0.5, 1))
                b.inputs['Metallic'].default_value = 0.9 if name in ('nozzle', 'metal', 'glass') else 0.55
                b.inputs['Roughness'].default_value = 0.12 if name == 'glass' else 0.5
                if name == 'glow':
                    b.inputs['Emission Color'].default_value = (1, 0.45, 0.15, 1)
                    b.inputs['Emission Strength'].default_value = 3
                if name == 'hull' and preview_png:
                    t = m.node_tree.nodes.new('ShaderNodeTexImage')
                    t.image = bpy.data.images.load(preview_png)
                    m.node_tree.links.new(t.outputs['Color'], b.inputs['Base Color'])
                mats[name] = m
            return mats[name]

        root = bpy.data.objects.new(self.id, None)
        bpy.context.scene.collection.objects.link(root)
        tris = 0
        for p in self.parts:
            me = bpy.data.meshes.new(p.name)
            pivot = Vector(p.pivot or (0, 0, 0))
            names = sorted(set(p.mats))
            me.from_pydata([to_blender(Vector(v) - pivot) for v in p.verts], [], p.faces)
            for nme in names:
                me.materials.append(mat(nme))
            for poly, nme in zip(me.polygons, p.mats):
                poly.material_index = names.index(nme)
            bm = bmesh.new()
            bm.from_mesh(me)
            uvl = bm.loops.layers.uv.new('UVMap')
            for f in bm.faces:
                for lp in f.loops:
                    b = lp.vert.co
                    g = (b.x + pivot.x, b.z + pivot.y, -b.y + pivot.z)
                    u, v = self.paint.uv(g, p.uv)
                    lp[uvl].uv = (u, 1 - v)
            bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0004)
            bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=0.0004)
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4])
            bm.to_mesh(me)
            bm.free()
            for poly in me.polygons:
                poly.use_smooth = True
            me.set_sharp_from_angle(angle=math.radians(38))
            tris += sum(len(pl.vertices) - 2 for pl in me.polygons)
            ob = bpy.data.objects.new(p.name, me)
            ob.location = to_blender(pivot)
            ob.parent = root
            for k, v in p.props.items():
                ob[k] = v
            bpy.context.scene.collection.objects.link(ob)
        for name, pos, props in self.empties:
            e = bpy.data.objects.new(name, None)
            e.location = to_blender(pos)
            e.parent = root
            for k, v in props.items():
                e[k] = v
            bpy.context.scene.collection.objects.link(e)
        bpy.ops.export_scene.gltf(filepath=out_glb, export_format='GLB', export_yup=True, export_extras=True, export_apply=True,
                                  export_image_format='NONE', export_materials='EXPORT', export_normals=True, export_texcoords=True,
                                  export_tangents=False, export_animations=False, export_cameras=False, export_lights=False)
        print('MOUNTS', self.id, {n: [round(v, 2) for v in p] for n, p, _ in self.empties if n.startswith(('muzzle', 'hard'))})
        print(f'BUILT {self.id}: {len(self.parts)} parts, {tris} tris, {len(self.empties)} empties')
        return tris


def render_previews(out_base, views=None, res=(900, 600), samples=32):
    sc = bpy.context.scene
    meshes = [o for o in sc.objects if o.type == 'MESH']
    mn, mx = Vector((1e9,) * 3), Vector((-1e9,) * 3)
    for o in meshes:
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            for i in range(3):
                mn[i], mx[i] = min(mn[i], w[i]), max(mx[i], w[i])
    ctr, r = (mn + mx) / 2, (mx - mn).length / 2
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    cam.data.lens = 70
    sc.collection.objects.link(cam)
    sc.camera = cam
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy = 4
    sun.data.angle = 0.05
    sun.rotation_euler = (0.85, 0.15, 0.7)
    sc.collection.objects.link(sun)
    w = bpy.data.worlds.new('w')
    sc.world = w
    w.use_nodes = True
    nt = w.node_tree
    sky = nt.nodes.new('ShaderNodeTexSky')
    sky.sky_type = 'HOSEK_WILKIE'
    nt.links.new(sky.outputs[0], nt.nodes['Background'].inputs[0])
    nt.nodes['Background'].inputs[1].default_value = 0.8
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.render.resolution_x, sc.render.resolution_y = res
    # Blender axes: +Y is the nose.
    views = views or {'front': (0.9, 1.5, 0.55), 'rear': (-1.0, -1.5, 0.6), 'top': (0.001, 0.0, 1.0), 'under': (0.9, 0.9, -0.8), 'side': (1.0, 0.02, 0.06)}
    for name, d in views.items():
        d = Vector(d).normalized()
        cam.location = ctr + d * r * 4.6
        cam.rotation_euler = (ctr - cam.location).to_track_quat('-Z', 'Y').to_euler()
        sc.render.filepath = f'{out_base}_{name}.png'
        bpy.ops.render.render(write_still=True)
