import * as THREE from 'three';
import { AIRCRAFT, heightAt } from '@mach/shared';
import type { AircraftEntity, GameContext } from '../../core/types';
import { combatOf, readEvent } from '../combat';
import { isStalling, terrainAhead } from '../cues';
import { group, heading3, range, speedIn, SPEED_OF_SOUND } from '../format';
import type { Settings } from '../settings';
import { getSettings } from '../settings';
import { quality } from '../../fx/quality';
import { drawCanyon } from './canyon';
import { drawClash } from './clash';
import '../hud.css';

// Palette from docs/research/visual-board.md: cool own-ship symbology over a warm world.
const RGB = {
  ink: '191, 243, 234', // mint: own-ship lines and numerals
  bone: '242, 235, 221', // labels
  signal: '255, 90, 54', // hostile, lock, damage
  caution: '255, 176, 32', // warnings
} as const;
const HALO = '20, 17, 14';
const MONO = '"B612 Mono", ui-monospace, monospace';
const SANS = 'Saira, Archivo, "Helvetica Neue", Arial, sans-serif';
const RAD = Math.PI / 180;
const RADAR_RANGE = 6000;
const GUN_SPEED = 1200; // m/s, used for the lead estimate when combat supplies none
const FEED_LIFE = 7;

const a = new THREE.Vector3();
const b = new THREE.Vector3();
const fwd = new THREE.Vector3();
const vel = new THREE.Vector3();
const smooth = (lo: number, hi: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};

interface Screen { x: number; y: number; front: boolean }
interface FeedLine { by: string; verb: string; who: string; mine: boolean; t: number }
type Tone = keyof typeof RGB;
const LINE_TONES: Tone[] = ['ink', 'signal', 'caution'];
const newPaths = () => ({ ink: new Path2D(), signal: new Path2D(), caution: new Path2D(), bone: new Path2D() });

/**
 * In-flight symbology on one 2D canvas: conformal pitch ladder, flight path marker, heading tape,
 * speed and altitude, throttle, hull, weapons, radar, target brackets and the kill feed.
 * Reads only the game context; combat data is optional (see ../combat.ts).
 */
export class Hud {
  private canvas = document.createElement('canvas');
  private g = this.canvas.getContext('2d')!;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private s = 1;
  private settings: Settings = getSettings();
  private bound = false;
  private bootT = -1;
  private alpha = 0;
  private time = 0;
  private paths: Record<Tone, Path2D> = newPaths();
  private feed: FeedLine[] = [];
  private names = new Map<string, string>();
  private lastHp = -1;
  private hurtT = 0;
  private hitT = 0;
  private machT = 0;
  private wasSupersonic = false;

  constructor(parent: HTMLElement) {
    this.canvas.className = 'hud';
    this.canvas.setAttribute('aria-hidden', 'true');
    parent.append(this.canvas);
    window.addEventListener('resize', this.resize);
    this.resize();
  }

  configure(s: Settings) {
    this.settings = s;
  }

  /** Plays the power-on when flight begins. */
  boot() {
    this.bootT = 0;
  }

  dispose() {
    window.removeEventListener('resize', this.resize);
    this.canvas.remove();
  }

  private constrained = false;
  private result?: GameContext['clash'];
  private resultRound = -1;
  private resultSolo = false;
  private resize = () => {
    this.result = undefined;
    this.constrained = quality.constrained;
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    const pixels = this.constrained ? 1280 * 720 : 1920 * 1080;
    const limit = Math.sqrt(pixels / Math.max(1, this.w * this.h));
    this.dpr = Math.min(window.devicePixelRatio || 1, limit, 2);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    // The floor keeps symbology legible on small windows, but gives way on narrow ones so the tapes stay on screen.
    this.s = Math.min(1.4, Math.max(Math.min(0.78, this.w / 1000), Math.min(this.w / 1440, this.h / 810)));
  };

  private bind(ctx: GameContext) {
    this.bound = true;
    ctx.events.on('entityAdded', (e) => this.names.set(e.id, e.name));
    ctx.events.on('game', (raw) => {
      const e = readEvent(raw);
      const me = ctx.player?.id;
      const label = (id?: string) => (id ? this.names.get(id) ?? ctx.entities.get(id)?.name ?? null : null);
      if (e.type === 'destroyed') {
        const who = label(e.id);
        if (!who) return;
        const by = label(e.by);
        this.pushFeed({ by: by ?? '', verb: by ? 'downed' : 'lost', who, mine: e.id === me || e.by === me, t: 0 });
      } else if (e.type === 'left') {
        const who = label(e.id);
        if (who) this.pushFeed({ by: '', verb: 'left the sky', who, mine: false, t: 0 });
      } else if (e.type === 'hit' && e.by === me && e.id !== me) {
        this.hitT = 0.25;
      }
    });
  }

  private pushFeed(line: FeedLine) {
    this.feed.unshift(line);
    this.feed.length = Math.min(this.feed.length, 5);
  }

  // ---------------------------------------------------------------- drawing helpers

  private line(x1: number, y1: number, x2: number, y2: number, tone: Tone = 'ink') {
    const p = this.paths[tone];
    p.moveTo(x1, y1);
    p.lineTo(x2, y2);
  }

  private dashed(x1: number, y1: number, x2: number, y2: number, dash: number, gap: number, tone: Tone = 'ink') {
    const len = Math.hypot(x2 - x1, y2 - y1);
    // A rung projected from near the camera plane can be millions of pixels long; nothing that long is on screen.
    if (len < 1 || len > 8192) return;
    const ux = (x2 - x1) / len;
    const uy = (y2 - y1) / len;
    for (let d = 0; d < len; d += dash + gap) {
      const e = Math.min(len, d + dash);
      this.line(x1 + ux * d, y1 + uy * d, x1 + ux * e, y1 + uy * e, tone);
    }
  }

  private poly(points: number[], close: boolean, tone: Tone = 'ink') {
    const p = this.paths[tone];
    p.moveTo(points[0], points[1]);
    for (let i = 2; i < points.length; i += 2) p.lineTo(points[i], points[i + 1]);
    if (close) p.closePath();
  }

  private circle(x: number, y: number, r: number, tone: Tone = 'ink', from = 0, to = Math.PI * 2) {
    const p = this.paths[tone];
    p.moveTo(x + Math.cos(from) * r, y + Math.sin(from) * r);
    p.arc(x, y, r, from, to);
  }

  /** Strokes everything queued so far: a dark under-stroke keeps lines legible against pale sky and haze. */
  private flush(width = 1.25) {
    const g = this.g;
    g.lineCap = 'butt';
    g.lineJoin = 'miter';
    for (const tone of LINE_TONES) {
      g.lineWidth = width + 2.5;
      g.strokeStyle = `rgba(${HALO}, ${Math.min(1, 0.8 * this.alpha)})`;
      g.stroke(this.paths[tone]);
    }
    g.lineWidth = width;
    for (const tone of LINE_TONES) {
      g.strokeStyle = `rgba(${RGB[tone]}, ${this.alpha})`;
      g.stroke(this.paths[tone]);
    }
    this.paths = newPaths();
  }

  private text(str: string, x: number, y: number, o: { size?: number; weight?: number; align?: CanvasTextAlign; base?: CanvasTextBaseline; tone?: Tone; dim?: number; sans?: boolean; track?: number } = {}) {
    const g = this.g;
    // Condensed labels are set a little larger than the numerals beside them to hold the same x-height.
    const size = (o.size ?? 11) * this.s * (o.sans ? 1.2 : 1);
    g.font = `${o.weight ?? (o.sans ? 500 : 400)} ${size.toFixed(1)}px ${o.sans ? SANS : MONO}`;
    g.textAlign = o.align ?? 'left';
    g.textBaseline = o.base ?? 'middle';
    (g as CanvasRenderingContext2D & { fontStretch?: string }).fontStretch = o.sans ? 'condensed' : 'normal';
    (g as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = `${((o.track ?? (o.sans ? 0.14 : 0.02)) * size).toFixed(2)}px`;
    const alpha = this.alpha * (o.dim ?? 1);
    // Dimmed text is mixed toward the dark backing, not toward whatever is behind it, so a faint
    // label over bright haze stays as readable as one over shadow.
    const back = this.alpha * Math.min(1, (o.dim ?? 1) * 1.6);
    g.lineWidth = Math.max(2.5, 3 * this.s);
    g.lineJoin = 'round';
    g.strokeStyle = `rgba(${HALO}, ${Math.min(1, 0.85 * back)})`;
    g.strokeText(str, x, y);
    g.fillStyle = `rgba(${HALO}, ${Math.min(1, 0.6 * back)})`;
    g.fillText(str, x, y);
    g.fillStyle = `rgba(${RGB[o.tone ?? (o.sans ? 'bone' : 'ink')]}, ${Math.min(1, alpha)})`;
    g.fillText(str, x, y);
  }

  private fill(x: number, y: number, w: number, h: number, tone: Tone = 'ink', dim = 1) {
    this.g.fillStyle = `rgba(${HALO}, ${Math.min(1, 0.7 * this.alpha * Math.min(1, dim * 4))})`;
    this.g.fillRect(x - 1, y - 1, w + 2, h + 2);
    this.g.fillStyle = `rgba(${RGB[tone]}, ${Math.min(1, this.alpha * dim)})`;
    this.g.fillRect(x, y, w, h);
  }

  private project(camera: THREE.PerspectiveCamera, world: THREE.Vector3, out: Screen): Screen {
    b.copy(world).applyMatrix4(camera.matrixWorldInverse);
    out.front = b.z < -0.5;
    b.applyMatrix4(camera.projectionMatrix);
    out.x = (b.x * 0.5 + 0.5) * this.w;
    out.y = (-b.y * 0.5 + 0.5) * this.h;
    return out;
  }

  // ---------------------------------------------------------------- frame

  update(ctx: GameContext, dt: number, visible: boolean) {
    if (!this.bound) this.bind(ctx);
    if (this.constrained !== quality.constrained) this.resize();
    const p = ctx.player;
    if (!visible || !p || this.bootT < 0 || ctx.clash?.paused) {
      if (!this.canvas.hidden) this.canvas.hidden = true;
      this.lastHp = -1;
      this.result = undefined;
      return;
    }
    if (this.canvas.hidden) this.canvas.hidden = false;
    const battle = ctx.clash;
    // Final standings are frozen for the intermission. Don't repaint a full
    // screen of translucent pixels and labels while waiting for the next heat.
    if (battle?.finished && battle.status !== 'RECONNECTING' && document.fonts.status === 'loaded') {
      if (this.result === battle && this.resultRound === battle.frame.round && this.resultSolo === battle.solo) return;
      this.result = battle;
      this.resultRound = battle.frame.round;
      this.resultSolo = battle.solo;
    } else this.result = undefined;
    const g = this.g;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    if (ctx.clash) {
      drawClash(g, this.w, this.h, ctx.camera, ctx.clash, this.settings.hud);
      return;
    }
    if (ctx.canyon) {
      const speed = speedIn(p.flight.speed, this.settings.hud.speedUnit);
      drawCanyon(g, this.w, this.h, ctx.camera, ctx.canyon, p.flight.pos[1], `${speed.value} ${speed.unit}`);
      return;
    }
    this.time += dt;
    this.bootT += dt;
    this.hurtT = Math.max(0, this.hurtT - dt);
    this.hitT = Math.max(0, this.hitT - dt);
    this.machT = Math.max(0, this.machT - dt);
    for (const f of this.feed) f.t += dt;
    while (this.feed.length && this.feed[this.feed.length - 1].t > FEED_LIFE) this.feed.pop();

    // Power-on: a short flicker, then steady.
    const boot = this.bootT;
    const flicker = boot < 0.9 ? (Math.sin(boot * 70) > -0.2 ? 1 : 0.35) : 1;
    this.alpha = this.settings.hud.brightness * smooth(0.25, 1.1, boot) * flicker;
    if (this.alpha <= 0.001) return;

    const { w, h, s } = this;
    const cx = w / 2;
    const cy = h / 2;
    const cam = ctx.camera;
    cam.updateMatrixWorld();
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();

    const spec = AIRCRAFT[p.aircraft];
    const f = p.flight;
    const q = p.object.quaternion;
    const pos = p.object.position;
    fwd.set(0, 0, -1).applyQuaternion(q);
    vel.set(f.vel[0], f.vel[1], f.vel[2]);
    const speed = vel.length();
    const hdg = Math.atan2(fwd.x, -fwd.z); // north is -Z, east is +X
    const pitch = Math.asin(Math.max(-1, Math.min(1, fwd.y)));
    const agl = pos.y - heightAt(pos.x, pos.z);
    const combat = combatOf(p);
    const blink = Math.sin(this.time * 14) > 0;

    if (this.lastHp >= 0 && p.hp < this.lastHp - 0.01) this.hurtT = 0.5;
    this.lastHp = p.hp;
    const supersonic = speed >= SPEED_OF_SOUND;
    const stalling = isStalling(f, spec.minSpeed, speed);
    if (supersonic !== this.wasSupersonic && boot > 2) this.machT = 2.2;
    this.wasSupersonic = supersonic;

    const bore: Screen = { x: cx, y: cy, front: true };
    this.project(cam, a.copy(pos).addScaledVector(fwd, 4000), bore);
    if (!bore.front) { bore.x = cx; bore.y = cy; }

    this.drawLadder(cam, hdg, pitch, bore);
    this.drawMarkers(cam, pos, speed, bore);
    this.drawHeading(cx, hdg);
    this.drawSpeed(cx - 340 * s, cy, speed, f.g, f.thrust, f.boost, stalling);
    this.drawAltitude(cx + 340 * s, cy, pos.y, f.vel[1], agl);
    this.drawContacts(ctx, p, cam, pos, speed, bore);
    if (this.settings.hud.radar) this.drawRadar(ctx, p, pos, hdg);
    this.drawStatus(p, spec.hp);
    this.drawFeed();

    // Central cautions, most urgent first.
    const incoming = combat?.incoming?.length ?? 0;
    let caution = '';
    if (p.hp <= 0) caution = 'DESTROYED';
    else if (incoming) caution = 'MISSILE';
    else if (terrainAhead(pos.x, pos.y, pos.z, f.vel)) caution = 'PULL UP';
    else if (stalling) caution = 'STALL';
    else if (combat?.lockedBy) caution = 'LOCK';
    if (caution) {
      const y = cy + 236 * s;
      if (blink || caution === 'LOCK' || caution === 'DESTROYED') {
        const half = (caution.length * 9 + 22) * s;
        const tone: Tone = caution === 'PULL UP' || caution === 'STALL' ? 'caution' : 'signal';
        this.poly([cx - half, y - 13 * s, cx + half, y - 13 * s, cx + half, y + 13 * s, cx - half, y + 13 * s], true, tone);
        this.text(caution, cx, y + 0.5, { size: 13, weight: 700, align: 'center', tone, track: 0.18 });
      }
    } else if (this.machT > 0) {
      this.text(supersonic ? 'SUPERSONIC' : 'SUBSONIC', cx, cy + 236 * s, { size: 10.5, align: 'center', sans: true, dim: smooth(0, 0.5, this.machT), track: 0.22 });
    }

    // Damage: brackets at the frame corners flash when the hull takes a hit.
    if (this.hurtT > 0) {
      const m = 18 * s;
      const l = 46 * s;
      for (const [x, y, dx, dy] of [[m, m, 1, 1], [w - m, m, -1, 1], [m, h - m, 1, -1], [w - m, h - m, -1, -1]]) {
        this.poly([x + dx * l, y, x, y, x, y + dy * l], false, 'signal');
      }
    }
    this.flush(this.hurtT > 0 ? 2 : 1.25);
  }

  // ---------------------------------------------------------------- attitude

  /** Pitch ladder projected through the camera, so the zero rung lies on the real horizon. */
  private drawLadder(cam: THREE.PerspectiveCamera, hdg: number, pitch: number, bore: Screen) {
    const { g, s } = this;
    const clip = 205 * s;
    const L: Screen = { x: 0, y: 0, front: false };
    const R: Screen = { x: 0, y: 0, front: false };
    const dir = (h: number, p: number) => a.set(Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p)).multiplyScalar(50000).add(cam.position);
    const deg = pitch / RAD;
    const first = Math.max(-90, Math.ceil((deg - 22) / 5) * 5);
    const last = Math.min(90, Math.floor((deg + 22) / 5) * 5);
    for (let d = first; d <= last; d += 5) {
      const pr = d * RAD;
      const half = (d === 0 ? 16 : 5.5) * RAD / Math.max(0.2, Math.cos(pr));
      this.project(cam, dir(hdg - half, pr), L);
      this.project(cam, dir(hdg + half, pr), R);
      if (!L.front || !R.front) continue;
      const dx = R.x - L.x;
      const dy = R.y - L.y;
      const gap = d === 0 ? 0.42 : 0.3;
      const ax = L.x + dx * gap, ay = L.y + dy * gap;
      const bx = R.x - dx * gap, by = R.y - dy * gap;
      if (d < 0) {
        this.dashed(L.x, L.y, ax, ay, 7 * s, 5 * s);
        this.dashed(R.x, R.y, bx, by, 7 * s, 5 * s);
      } else {
        this.line(L.x, L.y, ax, ay);
        this.line(R.x, R.y, bx, by);
      }
      if (d !== 0) {
        // End ticks point toward the horizon.
        const len = Math.hypot(dx, dy) || 1;
        const nx = (-dy / len) * 6 * s * Math.sign(d);
        const ny = (dx / len) * 6 * s * Math.sign(d);
        this.line(L.x, L.y, L.x + nx, L.y + ny);
        this.line(R.x, R.y, R.x + nx, R.y + ny);
      }
    }
    g.save();
    g.beginPath();
    g.arc(bore.x, bore.y, clip, 0, Math.PI * 2);
    g.clip();
    this.flush();
    for (let d = first; d <= last; d += 5) {
      if (d === 0 || d % 10 !== 0) continue;
      const pr = d * RAD;
      const half = 7.3 * RAD / Math.max(0.2, Math.cos(pr));
      this.project(cam, dir(hdg + half, pr), R);
      if (R.front) this.text(String(Math.abs(d)), R.x, R.y, { size: 9.5, align: 'center', dim: 0.85 });
    }
    g.restore();
  }

  private drawMarkers(cam: THREE.PerspectiveCamera, pos: THREE.Vector3, speed: number, bore: Screen) {
    const s = this.s;
    // Boresight: where the nose (and the cannon) points.
    const { x, y } = bore;
    this.line(x - 26 * s, y, x - 9 * s, y);
    this.line(x + 9 * s, y, x + 26 * s, y);
    this.poly([x - 9 * s, y, x - 4.5 * s, y + 6 * s, x, y, x + 4.5 * s, y + 6 * s, x + 9 * s, y], false);
    // Flight path marker: where the aircraft is actually going.
    if (speed > 1) {
      const v: Screen = { x: 0, y: 0, front: false };
      this.project(cam, a.copy(pos).addScaledVector(vel, 4000 / speed), v);
      if (v.front) {
        const r = 6 * s;
        this.circle(v.x, v.y, r);
        this.line(v.x - r, v.y, v.x - r - 11 * s, v.y);
        this.line(v.x + r, v.y, v.x + r + 11 * s, v.y);
        this.line(v.x, v.y - r, v.x, v.y - r - 6 * s);
      }
    }
  }

  private drawHeading(cx: number, hdg: number) {
    const s = this.s;
    const y = Math.max(46, 62 * s);
    const half = 230 * s;
    const ppd = 7 * s;
    const deg = ((hdg / RAD) % 360 + 360) % 360;
    const from = Math.ceil((deg - half / ppd) / 5) * 5;
    for (let d = from; d * ppd <= deg * ppd + half; d += 5) {
      const x = cx + (d - deg) * ppd;
      const edge = smooth(half, half - 60 * s, Math.abs(x - cx));
      if (edge <= 0) continue;
      const n = ((d % 360) + 360) % 360;
      const major = n % 10 === 0;
      this.line(x, y, x, y - (major ? 9 : 5) * s);
      if (n % 30 === 0) {
        const card = n === 0 ? 'N' : n === 90 ? 'E' : n === 180 ? 'S' : n === 270 ? 'W' : String(n / 10).padStart(2, '0');
        this.text(card, x, y - 20 * s, { size: n % 90 === 0 ? 11 : 9.5, weight: n % 90 === 0 ? 700 : 400, align: 'center', dim: edge * (n % 90 === 0 ? 1 : 0.8) });
      }
    }
    this.poly([cx - 5 * s, y + 11 * s, cx, y + 4 * s, cx + 5 * s, y + 11 * s], false);
    this.text(heading3(deg), cx, y + 25 * s, { size: 14, weight: 700, align: 'center' });
  }

  // ---------------------------------------------------------------- speed, altitude

  /** Scrolling tick column; `dir` is +1 when ticks sit to the right of the spine. */
  private tape(x: number, cy: number, value: number, step: number, dir: number) {
    const s = this.s;
    const half = 104 * s;
    const pps = 11 * s;
    const first = Math.ceil((value - half / pps * step) / step);
    for (let i = first; i * step <= value + (half / pps) * step; i++) {
      const y = cy - ((i * step - value) / step) * pps;
      if (i * step < 0) continue;
      const major = i % 5 === 0;
      this.line(x, y, x + dir * (major ? 11 : 5) * s, y);
    }
    this.poly([x - dir * 12 * s, cy - 5 * s, x - dir * 5 * s, cy, x - dir * 12 * s, cy + 5 * s], false);
  }

  private drawSpeed(x: number, cy: number, speed: number, gLoad: number, thrust: number, boost: number, stall: boolean) {
    const s = this.s;
    const unit = this.settings.hud.speedUnit;
    const shown = speedIn(speed, unit);
    const scaled = unit === 'kts' ? speed * 1.943844 : unit === 'mach' ? speed / SPEED_OF_SOUND : speed * 3.6;
    this.tape(x, cy, scaled, unit === 'mach' ? 0.02 : unit === 'kts' ? 10 : 20, 1);
    const tx = x - 20 * s;
    this.text(shown.value, tx, cy, { size: 23, weight: 700, align: 'right', tone: stall ? 'caution' : 'ink' });
    this.text(shown.unit, tx, cy - 24 * s, { size: 9, align: 'right', sans: true, dim: 0.7 });
    if (unit !== 'mach') this.text(`M ${(speed / SPEED_OF_SOUND).toFixed(2)}`, tx, cy + 26 * s, { size: 11, align: 'right', dim: 0.85 });
    const hard = gLoad > 7 || gLoad < -2;
    this.text(`G ${gLoad.toFixed(1)}`, tx, cy + (unit !== 'mach' ? 44 : 26) * s, { size: 11, align: 'right', tone: hard ? 'caution' : 'ink', dim: hard ? 1 : 0.85 });

    // Throttle: one bar to military power, a second segment for the afterburner.
    const bw = 96 * s;
    const ab = 34 * s;
    const bx = x - 20 * s - bw - ab - 4 * s;
    const by = cy + 132 * s;
    const bh = 5 * s;
    this.fill(bx, by, bw, bh, 'ink', 0.2);
    this.fill(bx, by, bw * Math.min(1, Math.max(0, thrust)), bh);
    this.fill(bx + bw + 4 * s, by, ab, bh, 'ink', 0.2);
    if (boost > 0.02) this.fill(bx + bw + 4 * s, by, ab * Math.min(1, boost), bh, 'caution');
    this.text('THR', bx, by - 12 * s, { size: 9, sans: true, dim: 0.7 });
    this.text(String(Math.round(thrust * 100)).padStart(3, ' '), bx + bw, by - 12 * s, { size: 11, align: 'right' });
    this.text('A/B', bx + bw + 4 * s + ab, by - 12 * s, { size: 9, sans: true, align: 'right', tone: boost > 0.5 ? 'caution' : 'bone', dim: boost > 0.5 ? 1 : 0.45 });
  }

  private drawAltitude(x: number, cy: number, alt: number, climb: number, agl: number) {
    const s = this.s;
    this.tape(x, cy, alt, 20, -1);
    const tx = x + 20 * s;
    this.text(group(Math.max(0, alt)), tx, cy, { size: 23, weight: 700 });
    this.text('ALT M', tx, cy - 24 * s, { size: 9, sans: true, dim: 0.7 });
    const vs = Math.round(climb);
    this.text(`VS ${vs > 0 ? '+' : vs < 0 ? '\u2212' : ' '}${Math.abs(vs)}`, tx, cy + 26 * s, { size: 11, dim: 0.85 });
    const low = agl < 150;
    this.text(`R ${group(Math.max(0, agl))}`, tx, cy + 44 * s, { size: 11, tone: low ? 'caution' : 'ink', dim: low ? 1 : 0.85 });
  }

  // ---------------------------------------------------------------- other aircraft

  private drawContacts(ctx: GameContext, p: AircraftEntity, cam: THREE.PerspectiveCamera, pos: THREE.Vector3, speed: number, bore: Screen) {
    const { w, h, s } = this;
    const combat = combatOf(p);
    const sc: Screen = { x: 0, y: 0, front: false };

    // Without a combat system, track whoever is closest to the nose.
    let targetId = combat?.targetId ?? null;
    if (combat?.targetId === undefined) {
      let best = Math.cos(28 * RAD);
      for (const e of ctx.entities.values()) {
        if (e === p || e.hp <= 0) continue;
        a.copy(e.object.position).sub(pos);
        const d = a.length();
        if (d > 9000 || d < 1) continue;
        const dot = a.dot(fwd) / d;
        if (dot > best) { best = dot; targetId = e.id; }
      }
    }
    const lock = combat?.lock ?? 0;

    for (const e of ctx.entities.values()) {
      if (e === p || e.hp <= 0) continue;
      const ep = e.object.position;
      const dist = ep.distanceTo(pos);
      this.project(cam, ep, sc);
      const isTarget = e.id === targetId;
      const margin = 44 * s;
      const on = sc.front && sc.x > margin && sc.x < w - margin && sc.y > margin && sc.y < h - margin;
      if (!on) {
        // Edge arrow pointing the shortest way to turn.
        let dx = sc.x - w / 2;
        let dy = sc.y - h / 2;
        if (!sc.front) { dx = -dx; dy = -dy; }
        const len = Math.hypot(dx, dy) || 1;
        dx /= len; dy /= len;
        const r = Math.min(w, h) * 0.5 - 70 * s;
        const x = w / 2 + dx * r * Math.min(1.6, (w / h) * 0.9);
        const y = h / 2 + dy * r;
        const tone: Tone = 'signal';
        const px = -dy, py = dx;
        const k = (isTarget ? 9 : 6.5) * s;
        this.poly([x + dx * k, y + dy * k, x - dx * k * 0.6 + px * k * 0.75, y - dy * k * 0.6 + py * k * 0.75, x - dx * k * 0.6 - px * k * 0.75, y - dy * k * 0.6 - py * k * 0.75], true, tone);
        if (isTarget) this.text(range(dist), x - dx * 30 * s, y - dy * 22 * s, { size: 9.5, align: 'center', dim: 0.85 });
        continue;
      }

      const half = Math.max(11, Math.min(34, (22 * 60) / Math.max(60, dist) * 12)) * s;
      const { x, y } = sc;
      const locked = isTarget && lock >= 1;
      const tone: Tone = 'signal';
      if (isTarget) {
        // Full box for the tracked aircraft; it closes from brackets as the lock builds.
        const c = half * (0.35 + 0.65 * Math.max(lock, locked ? 1 : 0));
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          this.poly([x + sx * half, y + sy * (half - c), x + sx * half, y + sy * half, x + sx * (half - c), y + sy * half], false, tone);
        }
        if (locked) this.text('LOCK', x, y - half - 11 * s, { size: 9.5, weight: 700, align: 'center', tone: 'signal', track: 0.2 });
      } else {
        const c = half * 0.3;
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          this.poly([x + sx * half, y + sy * (half - c), x + sx * half, y + sy * half, x + sx * (half - c), y + sy * half], false, tone);
        }
      }
      if (this.settings.hud.names || isTarget) {
        const label = this.settings.hud.names ? `${e.name.toUpperCase()}  ${range(dist)}` : range(dist);
        this.text(label, x, y + half + 12 * s, { size: 9.5, align: 'center', dim: isTarget ? 1 : 0.75, tone });
      }
      if (isTarget) {
        // Hull of the tracked aircraft as a thin bar under its label.
        const max = AIRCRAFT[e.aircraft].hp;
        const bw = half * 2;
        this.fill(x - half, y + half + 21 * s, bw, 2 * s, 'ink', 0.25);
        this.fill(x - half, y + half + 21 * s, bw * Math.max(0, Math.min(1, e.hp / max)), 2 * s, tone);

        // Lead: where to put the nose so cannon rounds arrive with the target.
        if (dist < 2600) {
          const lead = combat?.lead;
          if (lead) a.set(lead[0], lead[1], lead[2]);
          else {
            const t = dist / (GUN_SPEED + speed);
            const ev = e.flight.vel;
            a.set(ep.x + (ev[0] - vel.x) * t + fwd.x * speed * t, ep.y + (ev[1] - vel.y) * t + fwd.y * speed * t, ep.z + (ev[2] - vel.z) * t + fwd.z * speed * t);
          }
          const l: Screen = { x: 0, y: 0, front: false };
          this.project(cam, a, l);
          if (l.front) {
            const r = 7 * s;
            const d = Math.hypot(l.x - x, l.y - y);
            if (d > half + r) {
              const ux = (l.x - x) / d, uy = (l.y - y) / d;
              this.dashed(x + ux * half, y + uy * half, l.x - ux * r, l.y - uy * r, 3 * s, 4 * s, 'ink');
            }
            this.circle(l.x, l.y, r, 'ink');
            this.circle(l.x, l.y, 1.2 * s, 'ink');
            const onAim = Math.hypot(l.x - bore.x, l.y - bore.y) < r * 1.6;
            if (onAim) this.circle(l.x, l.y, r + 4 * s, 'ink');
          }
        }
      }
    }

    if (this.hitT > 0) {
      const k = 9 * s, j = 4 * s;
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) this.line(bore.x + sx * j, bore.y + sy * j, bore.x + sx * k, bore.y + sy * k, 'signal');
    }

    // Missiles homing on us: chevrons on a ring around the centre, pointing at each one.
    for (const m of combat?.incoming ?? []) {
      this.project(cam, a.set(m[0], m[1], m[2]), sc);
      let dx = sc.x - w / 2, dy = sc.y - h / 2;
      if (!sc.front) { dx = -dx; dy = -dy; }
      const len = Math.hypot(dx, dy) || 1;
      dx /= len; dy /= len;
      const r = 200 * s;
      const x = w / 2 + dx * r, y = h / 2 + dy * r;
      const px = -dy, py = dx, k = 9 * s;
      this.poly([x - dx * k + px * k, y - dy * k + py * k, x + dx * k * 0.4, y + dy * k * 0.4, x - dx * k - px * k, y - dy * k - py * k], false, 'signal');
    }
  }

  // ---------------------------------------------------------------- radar

  private drawRadar(ctx: GameContext, p: AircraftEntity, pos: THREE.Vector3, hdg: number) {
    const { h, s } = this;
    const pad = Math.max(24, Math.min(64, this.w * 0.034));
    const R = 82 * s;
    const cx = pad + R;
    const cy = h - pad - R - 6 * s;
    const sin = Math.sin(hdg), cos = Math.cos(hdg);
    this.circle(cx, cy, R);
    this.g.setLineDash([]);
    // Inner ring and cross ticks.
    for (let i = 0; i < 48; i += 2) {
      const a0 = (i / 48) * Math.PI * 2, a1 = ((i + 1) / 48) * Math.PI * 2;
      this.circle(cx, cy, R / 2, 'ink', a0, a1);
    }
    for (let i = 0; i < 4; i++) {
      const an = (i * Math.PI) / 2;
      this.line(cx + Math.cos(an) * (R - 6 * s), cy + Math.sin(an) * (R - 6 * s), cx + Math.cos(an) * R, cy + Math.sin(an) * R);
    }
    // North marker rides the rim.
    this.text('N', cx - sin * (R + 10 * s), cy - cos * (R + 10 * s), { size: 9, weight: 700, align: 'center', dim: 0.8 });
    // Own aircraft.
    this.poly([cx, cy - 6 * s, cx + 4.5 * s, cy + 5 * s, cx, cy + 2.5 * s, cx - 4.5 * s, cy + 5 * s], true);

    const place = (x: number, z: number) => {
      const east = x - pos.x, north = -(z - pos.z);
      let rx = (east * cos - north * sin) / RADAR_RANGE;
      let ry = (east * sin + north * cos) / RADAR_RANGE;
      const d = Math.hypot(rx, ry);
      const out = d > 1;
      if (out) { rx /= d; ry /= d; }
      return { x: cx + rx * R, y: cy - ry * R, out };
    };
        for (const e of ctx.entities.values()) {
      if (e === p || e.hp <= 0) continue;
      const ep = e.object.position;
      const m = place(ep.x, ep.z);
      if (m.out) {
        this.fill(m.x - 1.5 * s, m.y - 1.5 * s, 3 * s, 3 * s, 'signal', 0.8);
        continue;
      }
      // Arrowhead along the contact's own heading, relative to ours.
      const ev = e.flight.vel;
      const eh = Math.atan2(ev[0], -ev[2]) - hdg;
      const dx = Math.sin(eh), dy = -Math.cos(eh), k = 5.5 * s;
      const tone: Tone = 'signal';
      this.poly([m.x + dx * k, m.y + dy * k, m.x - dx * k * 0.7 - dy * k * 0.7, m.y - dy * k * 0.7 + dx * k * 0.7, m.x - dx * k * 0.7 + dy * k * 0.7, m.y - dy * k * 0.7 - dx * k * 0.7], true, tone);
      // A tick above or below shows whether it is higher or lower than us.
      const dh = ep.y - pos.y;
      if (Math.abs(dh) > 200) this.line(m.x + 8 * s, m.y, m.x + 8 * s, m.y - Math.sign(dh) * 6 * s, tone);
    }
    for (const mis of combatOf(p)?.incoming ?? []) {
      const m = place(mis[0], mis[2]);
      this.fill(m.x - 2 * s, m.y - 2 * s, 4 * s, 4 * s, 'caution');
    }
    this.text(`${RADAR_RANGE / 1000} KM`, cx + R * 0.74, cy + R * 0.86, { size: 8.5, dim: 0.6 });
  }

  // ---------------------------------------------------------------- hull, weapons, feed

  private drawStatus(p: AircraftEntity, maxHp: number) {
    const { w, h, s } = this;
    const pad = Math.max(24, Math.min(64, w * 0.034));
    const right = w - pad;
    const combat = combatOf(p);
    let y = h - pad - 6 * s;
    const colW = 150 * s;

    // Hull: ten cells.
    const frac = Math.max(0, Math.min(1, p.hp / maxHp));
    const low = frac <= 0.3;
    const tone: Tone = low || this.hurtT > 0 ? 'signal' : 'ink';
    const cells = 10;
    const gap = 2 * s;
    const cw = (colW - gap * (cells - 1)) / cells;
    for (let i = 0; i < cells; i++) {
      const on = frac * cells > i + 0.001;
      this.fill(right - colW + i * (cw + gap), y - 5 * s, cw, 5 * s, on ? tone : 'ink', on ? 1 : 0.18);
    }
    this.text('HULL', right - colW, y - 18 * s, { size: 9, sans: true, dim: 0.7, tone: low ? 'signal' : 'ink' });
    this.text(String(Math.round(frac * 100)), right, y - 18 * s, { size: 11, align: 'right', tone });
    y -= 44 * s;

    const row = (label: string, st: { ammo: number; max: number; ready?: number } | undefined, pips: boolean) => {
      if (!st) return;
      const empty = st.ammo <= 0;
      this.text(label, right - colW, y, { size: 9, sans: true, dim: 0.7 });
      if (pips && st.max <= 8) {
        for (let i = 0; i < st.max; i++) {
          const x = right - (st.max - i) * 11 * s + 4 * s;
          if (i < st.ammo) this.fill(x, y - 4 * s, 7 * s, 7 * s);
          else this.poly([x, y - 4 * s, x + 7 * s, y - 4 * s, x + 7 * s, y + 3 * s, x, y + 3 * s], true);
        }
      } else {
        this.text(group(st.ammo), right, y, { size: 12, weight: 700, align: 'right', tone: empty ? 'signal' : 'ink' });
      }
      if (st.ready !== undefined && st.ready < 1) {
        this.fill(right - colW, y + 9 * s, colW, 1.5 * s, 'ink', 0.18);
        this.fill(right - colW, y + 9 * s, colW * Math.max(0, st.ready), 1.5 * s);
      }
      y -= 24 * s;
    };
    row('FLR', combat?.flares, true);
    row('MSL', combat?.missiles, true);
    row('GUN', combat?.cannon, false);
  }

  private drawFeed() {
    const { w, s } = this;
    const pad = Math.max(24, Math.min(64, w * 0.034));
    let y = pad + 8 * s;
    for (const f of this.feed) {
      const dim = smooth(0, 0.25, f.t) * (1 - smooth(FEED_LIFE - 1.2, FEED_LIFE, f.t));
      const tone: Tone = f.mine ? 'signal' : 'ink';
      let x = w - pad;
      const part = (str: string, o: { weight?: number; dim?: number; tone?: Tone }) => {
        this.text(str, x, y, { size: 10.5, align: 'right', weight: o.weight, dim: dim * (o.dim ?? 1), tone: o.tone });
        x -= this.g.measureText(str).width + 9 * s;
      };
      part(f.who.toUpperCase(), { weight: 700, tone });
      part(f.verb.toUpperCase(), { dim: 0.6 });
      if (f.by) part(f.by.toUpperCase(), { weight: 700, tone });
      y += 20 * s;
    }
  }
}
