import * as THREE from 'three';
import { AIRCRAFT, type AircraftId } from '@mach/shared';
import { createAircraftObject } from '../aircraft/createAircraft';
import type { GameContext } from '../core/types';

/**
 * The launch bay behind the menus: four aircraft on their catapult lanes in a hall
 * six hundred metres long, open to the desert at the far end.
 *
 * It lives in the game scene on its own render layer. While it is active the camera sees
 * only that layer, so the world outside costs nothing and nothing in it needs to cooperate.
 */
export const HANGAR_LAYER = 12;

export type HangarView = 'title' | 'select' | 'launch';

const W = 150; // hall width
const H = 46; // hall height
const Z_BACK = 70;
const Z_MOUTH = -640;
const BAY = 32; // rib spacing
const LANE_SPACING = 30;
const REST_Y = 3.1; // aircraft centreline above the floor
const CATAPULT_AT = 2.7; // seconds into the launch
const CATAPULT_ACCEL = 96; // m/s²

export const ROSTER = Object.keys(AIRCRAFT) as AircraftId[];
const laneX = (i: number) => (i - (ROSTER.length - 1) / 2) * LANE_SPACING;

const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Small deterministic generator so the generated textures are identical on every load. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) | 0;
    return (seed >>> 0) / 4294967296;
  };
}

function canvasTexture(size: [number, number], draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, srgb = true) {
  const c = document.createElement('canvas');
  [c.width, c.height] = size;
  draw(c.getContext('2d')!, c.width, c.height);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

/** One 32 m floor tile: poured slabs, seams, tyre and fluid staining, lit in bands by the roof lights. */
function floorTextures() {
  const paint = (lit: boolean) => (g: CanvasRenderingContext2D, w: number, h: number) => {
    const r = rng(7);
    g.fillStyle = lit ? '#3b3c3d' : '#8c8c8c';
    g.fillRect(0, 0, w, h);
    // Slab-to-slab tone variation.
    const n = 4;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const v = r();
      g.fillStyle = lit ? `rgba(${v > 0.5 ? '255,255,255' : '0,0,0'},${0.03 + r() * 0.05})` : `rgba(${v > 0.5 ? '255,255,255' : '0,0,0'},${0.05 + r() * 0.12})`;
      g.fillRect((i * w) / n, (j * h) / n, w / n, h / n);
    }
    // Fine aggregate.
    for (let i = 0; i < 9000; i++) {
      g.fillStyle = `rgba(${r() > 0.5 ? 255 : 0},${r() > 0.5 ? 255 : 0},${r() > 0.5 ? 255 : 0},${r() * 0.05})`;
      g.fillRect(r() * w, r() * h, 1 + r() * 2, 1 + r() * 2);
    }
    // Stains: long smears along the direction of travel (canvas y is the hall's length).
    for (let i = 0; i < 46; i++) {
      const x = r() * w, y = r() * h, len = 60 + r() * 420, wd = 3 + r() * 26;
      const grad = g.createLinearGradient(0, y, 0, y + len);
      const a = 0.05 + r() * (lit ? 0.16 : 0.3);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(0.3, `rgba(0,0,0,${a})`);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grad;
      g.fillRect(x, y, wd, len);
      g.fillRect(x, y - h, wd, len);
    }
    // Seams.
    g.strokeStyle = lit ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.5)';
    g.lineWidth = 2;
    for (let i = 0; i <= n; i++) {
      g.beginPath(); g.moveTo((i * w) / n, 0); g.lineTo((i * w) / n, h); g.stroke();
      g.beginPath(); g.moveTo(0, (i * h) / n); g.lineTo(w, (i * h) / n); g.stroke();
    }
    if (lit) {
      // Baked illumination: a band of light under each row of roof fixtures, dark under the ribs.
      const band = g.createLinearGradient(0, 0, 0, h);
      band.addColorStop(0, 'rgba(0,0,0,0.78)');
      band.addColorStop(0.5, 'rgba(0,0,0,0.12)');
      band.addColorStop(1, 'rgba(0,0,0,0.78)');
      g.fillStyle = band;
      g.fillRect(0, 0, w, h);
    }
  };
  return { lit: canvasTexture([1024, 1024], paint(true)), rough: canvasTexture([1024, 1024], paint(false), false) };
}

/** One bay of side wall: cladding courses, a service gallery line and wash light falling from the top. */
function wallTexture() {
  return canvasTexture([512, 1024], (g, w, h) => {
    const r = rng(21);
    g.fillStyle = '#2c2d2e';
    g.fillRect(0, 0, w, h);
    const courses = 14;
    for (let j = 0; j < courses; j++) {
      const y = (j * h) / courses;
      for (let i = 0; i < 4; i++) {
        g.fillStyle = `rgba(${r() > 0.5 ? '255,255,255' : '0,0,0'},${r() * 0.07})`;
        g.fillRect((i * w) / 4, y, w / 4, h / courses);
      }
      g.fillStyle = 'rgba(0,0,0,0.5)';
      g.fillRect(0, y, w, 2);
    }
    for (let i = 0; i <= 4; i++) { g.fillStyle = 'rgba(0,0,0,0.4)'; g.fillRect((i * w) / 4 - 1, 0, 2, h); }
    // Rain-streak weathering below the cladding joints.
    for (let i = 0; i < 70; i++) {
      const x = r() * w, y = r() * h, len = 30 + r() * 200;
      const grad = g.createLinearGradient(0, y, 0, y + len);
      grad.addColorStop(0, `rgba(0,0,0,${0.1 + r() * 0.22})`);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grad;
      g.fillRect(x, y, 1 + r() * 5, len);
    }
    // Light: washers at the eaves, a second faint band from the gallery lamps, darkness at the floor.
    const wash = g.createLinearGradient(0, 0, 0, h);
    wash.addColorStop(0, 'rgba(0,0,0,0.25)');
    wash.addColorStop(0.08, 'rgba(0,0,0,0.05)');
    wash.addColorStop(0.5, 'rgba(0,0,0,0.72)');
    wash.addColorStop(1, 'rgba(0,0,0,0.9)');
    g.fillStyle = wash;
    g.fillRect(0, 0, w, h);
    const side = g.createLinearGradient(0, 0, w, 0);
    side.addColorStop(0, 'rgba(0,0,0,0.5)');
    side.addColorStop(0.5, 'rgba(0,0,0,0)');
    side.addColorStop(1, 'rgba(0,0,0,0.5)');
    g.fillStyle = side;
    g.fillRect(0, 0, w, h);
  });
}

/** What the open end of the hall looks out on: haze-bright sky over the silhouettes of DUST. */
function mouthTexture() {
  const t = canvasTexture([512, 256], (g, w, h) => {
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#f1e3cf');
    sky.addColorStop(0.55, '#fff3e2');
    sky.addColorStop(0.7, '#ffe9cf');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);
    const r = rng(3);
    const ridge = (base: number, amp: number, color: string) => {
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(0, h);
      let y = base;
      for (let x = 0; x <= w; x += 8) {
        y += (r() - 0.5) * amp;
        y = Math.min(base + amp * 2, Math.max(base - amp * 2, y));
        const mesa = r() > 0.93 ? -amp * 2.5 : 0;
        g.lineTo(x, y + mesa);
      }
      g.lineTo(w, h);
      g.fill();
    };
    ridge(h * 0.7, 3, '#f3d6b4');
    ridge(h * 0.78, 4, '#e2bb92');
    ridge(h * 0.88, 5, '#c99a6e');
  });
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

function radialTexture(stops: [number, string][]) {
  const t = canvasTexture([256, 256], (g, w, h) => {
    const grad = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    for (const [o, c] of stops) grad.addColorStop(o, c);
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  });
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

function linearTexture(stops: [number, string][]) {
  const t = canvasTexture([4, 256], (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    for (const [o, c] of stops) grad.addColorStop(o, c);
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  });
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

interface Pose {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
}

interface Slot {
  id: AircraftId;
  x: number;
  root: THREE.Group;
  model: THREE.Object3D;
  tail: number;
  glow: THREE.Mesh;
  edge: THREE.MeshBasicMaterial;
}

export class Hangar {
  readonly group = new THREE.Group();
  private slots: Slot[] = [];
  private selected = 0;
  private view: HangarView = 'title';
  private pose: Pose = { pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 40 };
  private want: Pose = { pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: 40 };
  private snap = true;
  private clock = 0;
  private launchT = -1;
  private prepared = false;
  private key!: THREE.SpotLight;
  private keyX = 0;
  private engineLight!: THREE.PointLight;
  private guides!: THREE.InstancedMesh;
  private guideCount = 0;
  private env: THREE.WebGLRenderTarget | null = null;
  private fog = new THREE.FogExp2(0x0b0a09, 0.0021);
  private background = new THREE.Color(0x030303);
  private saved: { mask: number; fog: THREE.Scene['fog']; background: THREE.Scene['background']; environment: THREE.Scene['environment']; near: number } | null = null;
  private layerSweep = 0;
  private disposables: { dispose(): void }[] = [];
  /** Fired once at the listed moments of the launch so audio and UI can follow it. */
  onCue: (cue: 'ignite' | 'catapult') => void = () => {};
  private cued = { ignite: false, catapult: false };

  constructor(renderer: THREE.WebGLRenderer) {
    this.build();
    // Reflections for the airframes come from the hall itself, captured once before the
    // contents move to their private layer (the capture camera only sees the default one).
    const pmrem = new THREE.PMREMGenerator(renderer);
    const probe = new THREE.Scene();
    probe.add(this.group);
    this.group.position.y = -REST_Y;
    for (const s of this.slots) s.root.visible = false;
    this.env = pmrem.fromScene(probe, 0.03, 0.5, 900);
    for (const s of this.slots) s.root.visible = true;
    this.group.position.y = 0;
    probe.remove(this.group);
    pmrem.dispose();
    this.assignLayer();
    this.setView('title', true);
  }

  private track<T extends { dispose(): void }>(v: T): T {
    this.disposables.push(v);
    return v;
  }

  private build() {
    const length = Z_BACK - Z_MOUTH;
    const zMid = (Z_BACK + Z_MOUTH) / 2;
    const g = this.group;

    // Floor.
    const ft = floorTextures();
    for (const t of [ft.lit, ft.rough]) t.repeat.set(W / BAY, length / BAY);
    // Shift the bands so the bright part falls between ribs.
    ft.lit.offset.y = ft.rough.offset.y = 0.5;
    const floorMat = this.track(new THREE.MeshStandardMaterial({
      map: this.track(ft.lit), emissiveMap: ft.lit, emissive: new THREE.Color(0x9aa7b4), emissiveIntensity: 0.34,
      roughnessMap: this.track(ft.rough), roughness: 0.62, metalness: 0.0, color: 0x9a9a9a,
    }));
    const floor = new THREE.Mesh(this.track(new THREE.PlaneGeometry(W, length)), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0, zMid);
    g.add(floor);

    // Walls and roof.
    const wt = this.track(wallTexture());
    wt.repeat.set(length / BAY, 1);
    const wallMat = this.track(new THREE.MeshStandardMaterial({ map: wt, emissiveMap: wt, emissive: new THREE.Color(0xa8b4c2), emissiveIntensity: 0.42, roughness: 0.85, color: 0x808080 }));
    const wallGeo = this.track(new THREE.PlaneGeometry(length, H));
    for (const side of [-1, 1]) {
      const wall = new THREE.Mesh(wallGeo, wallMat);
      wall.rotation.y = -side * Math.PI / 2;
      wall.position.set((side * W) / 2, H / 2, zMid);
      g.add(wall);
    }
    const dark = this.track(new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: 0.9 }));
    const roof = new THREE.Mesh(this.track(new THREE.PlaneGeometry(W, length)), dark);
    roof.rotation.x = Math.PI / 2;
    roof.position.set(0, H, zMid);
    g.add(roof);
    const backTex = this.track(wallTexture());
    backTex.repeat.set(W / BAY, 1);
    const back = new THREE.Mesh(this.track(new THREE.PlaneGeometry(W, H)), this.track(new THREE.MeshStandardMaterial({ map: backTex, emissiveMap: backTex, emissive: new THREE.Color(0xc2a88a), emissiveIntensity: 0.22, roughness: 0.85, color: 0x707070 })));
    back.rotation.y = Math.PI;
    back.position.set(0, H / 2, Z_BACK);
    g.add(back);

    // Structure: portal frames every bay, instanced.
    const steel = this.track(new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.7, metalness: 0.3 }));
    const box = this.track(new THREE.BoxGeometry(1, 1, 1));
    const ribs = Math.floor(length / BAY) + 1;
    const frame = new THREE.InstancedMesh(box, steel, ribs * 7);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const put = (mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, rz = 0, rx = 0) => {
      q.setFromEuler(new THREE.Euler(rx, 0, rz));
      m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
      mesh.setMatrixAt(i, m);
    };
    let n = 0;
    for (let i = 0; i < ribs; i++) {
      const z = Z_BACK - i * BAY;
      for (const side of [-1, 1]) {
        put(frame, n++, side * (W / 2 - 2.2), H / 2, z, 4.4, H, 3.2);
        put(frame, n++, side * (W / 2 - 10), H - 9.5, z, 2.4, 22, 2.4, side * -0.82); // haunch brace
        put(frame, n++, side * (W / 2 - 4.6), 17.2, z, 5, 0.5, 4.2); // gallery bracket
      }
      put(frame, n++, 0, H - 2.4, z, W, 4.8, 3.2);
    }
    frame.count = n;
    g.add(frame);

    // Roof lights: broken rows of fixtures across each bay.
    const lamp = this.track(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.95, 1.1, 1.3) }));
    const perBay = 6;
    const lamps = new THREE.InstancedMesh(box, lamp, ribs * perBay);
    n = 0;
    for (let i = 0; i < ribs - 1; i++) {
      const z = Z_BACK - (i + 0.5) * BAY;
      for (let k = 0; k < perBay; k++) put(lamps, n++, (k - (perBay - 1) / 2) * (W / perBay) * 0.92, H - 5.6, z, (W / perBay) * 0.62, 0.35, 0.9);
    }
    lamps.count = n;
    g.add(lamps);

    // Galleries along both walls, with a string of sodium work lights underneath for scale.
    const galleries = new THREE.InstancedMesh(box, steel, 6);
    n = 0;
    for (const side of [-1, 1]) {
      put(galleries, n++, side * (W / 2 - 4.6), 17.6, zMid, 5, 0.3, length);
      put(galleries, n++, side * (W / 2 - 7), 18.8, zMid, 0.1, 0.1, length);
      put(galleries, n++, side * (W / 2 - 7), 18.25, zMid, 0.06, 0.06, length);
    }
    g.add(galleries);
    const sodium = this.track(new THREE.MeshBasicMaterial({ color: new THREE.Color(3.6, 1.9, 0.7) }));
    const lampsPerSide = Math.floor(length / (BAY / 2));
    const work = new THREE.InstancedMesh(box, sodium, lampsPerSide * 2);
    n = 0;
    for (const side of [-1, 1]) for (let i = 0; i < lampsPerSide; i++) put(work, n++, side * (W / 2 - 6.2), 16.9, Z_BACK - 8 - i * (BAY / 2), 0.55, 0.14, 0.2);
    g.add(work);
    // Their spill on the wall below.
    const spillTex = this.track(radialTexture([[0, 'rgba(255,170,90,0.5)'], [0.4, 'rgba(255,150,70,0.14)'], [1, 'rgba(255,140,60,0)']]));
    const spillMat = this.track(new THREE.MeshBasicMaterial({ map: spillTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    const spill = new THREE.InstancedMesh(this.track(new THREE.PlaneGeometry(1, 1)), spillMat, lampsPerSide * 2);
    n = 0;
    for (const side of [-1, 1]) for (let i = 0; i < lampsPerSide; i++) {
      q.setFromEuler(new THREE.Euler(0, -side * Math.PI / 2, 0));
      m.compose(new THREE.Vector3(side * (W / 2 - 0.15), 13.5, Z_BACK - 8 - i * (BAY / 2)), q, new THREE.Vector3(13, 15, 1));
      spill.setMatrixAt(n++, m);
    }
    g.add(spill);

    // The open end.
    const mouth = new THREE.Mesh(this.track(new THREE.PlaneGeometry(W, H)), this.track(new THREE.MeshBasicMaterial({ map: this.track(mouthTexture()), color: new THREE.Color(2.5, 2.25, 1.95), fog: false })));
    mouth.position.set(0, H / 2, Z_MOUTH);
    g.add(mouth);
    // Daylight scattering in the hall's dust: a soft bloom around the opening...
    const bloomTex = this.track(radialTexture([[0, 'rgba(255,236,208,0.85)'], [0.25, 'rgba(255,224,186,0.4)'], [0.6, 'rgba(255,210,160,0.1)'], [1, 'rgba(255,200,150,0)']]));
    const bloom = new THREE.Mesh(this.track(new THREE.PlaneGeometry(W * 3.4, H * 5.2)), this.track(new THREE.MeshBasicMaterial({ map: bloomTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, fog: false, opacity: 0.9 })));
    bloom.position.set(0, H / 2, Z_MOUTH + 6);
    bloom.renderOrder = 5;
    g.add(bloom);
    // ...and its reflection running down the polished floor towards the aircraft.
    const sheenTex = this.track(linearTexture([[0, 'rgba(255,232,200,0.9)'], [0.2, 'rgba(255,225,190,0.42)'], [0.6, 'rgba(255,220,180,0.1)'], [1, 'rgba(255,220,180,0)']]));
    const sheen = new THREE.Mesh(this.track(new THREE.PlaneGeometry(W * 0.86, 560)), this.track(new THREE.MeshBasicMaterial({ map: sheenTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, opacity: 0.5 })));
    sheen.rotation.x = -Math.PI / 2;
    sheen.position.set(0, 0.03, Z_MOUTH + 280);
    g.add(sheen);

    // Catapult lanes.
    const railMat = this.track(new THREE.MeshStandardMaterial({ color: 0x101112, roughness: 0.35, metalness: 0.85 }));
    const paintMat = this.track(new THREE.MeshStandardMaterial({ color: 0xb9b3a4, roughness: 0.7, emissive: 0x8d8778, emissiveIntensity: 0.16 }));
    const lanes = new THREE.InstancedMesh(box, railMat, ROSTER.length * 2);
    const lines = new THREE.InstancedMesh(box, paintMat, ROSTER.length * 2);
    const railLen = -Z_MOUTH + 14;
    n = 0;
    let n2 = 0;
    ROSTER.forEach((_, i) => {
      const x = laneX(i);
      put(lanes, n++, x, 0.09, 14 - railLen / 2, 1.5, 0.18, railLen);
      put(lanes, n++, x, 0.2, 14 - railLen / 2, 0.34, 0.2, railLen);
      for (const side of [-1, 1]) put(lines, n2++, x + side * 6.5, 0.012, 14 - railLen / 2, 0.22, 0.02, railLen);
    });
    g.add(lanes, lines);

    // Guide lights set into the floor beside each rail; they run towards the mouth during launch.
    const guideMat = this.track(new THREE.MeshBasicMaterial({ color: 0xffffff }));
    const perLane = Math.floor(railLen / 8);
    this.guideCount = perLane;
    this.guides = new THREE.InstancedMesh(box, guideMat, ROSTER.length * perLane * 2);
    n = 0;
    ROSTER.forEach((_, i) => {
      for (let k = 0; k < perLane; k++) for (const side of [-1, 1]) {
        put(this.guides, n, laneX(i) + side * 1.25, 0.03, 8 - k * 8, 0.16, 0.05, 0.9);
        this.guides.setColorAt(n++, new THREE.Color(0, 0, 0));
      }
    });
    g.add(this.guides);

    // Blast deflectors behind each aircraft.
    const deflectors = new THREE.InstancedMesh(box, steel, ROSTER.length * 3);
    n = 0;
    ROSTER.forEach((_, i) => {
      put(deflectors, n++, laneX(i), 3.6, 27, 17, 9.5, 0.5, 0, -0.62);
      for (const side of [-1, 1]) put(deflectors, n++, laneX(i) + side * 7, 2.2, 30.5, 0.5, 4.4, 5.5);
    });
    g.add(deflectors);

    // Aircraft on their shuttles.
    const shadowTex = this.track(radialTexture([[0, 'rgba(0,0,0,0.85)'], [0.55, 'rgba(0,0,0,0.45)'], [1, 'rgba(0,0,0,0)']]));
    const shadowMat = this.track(new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
    const glowTex = this.track(linearTexture([[0, 'rgba(255,255,255,0)'], [0.12, 'rgba(255,255,255,1)'], [1, 'rgba(255,255,255,0)']]));
    ROSTER.forEach((id, i) => {
      const root = new THREE.Group();
      root.position.set(laneX(i), 0, 0);
      const model = createAircraftObject(id);
      model.position.y = REST_Y;
      root.add(model);
      const bounds = new THREE.Box3().setFromObject(model);
      const size = bounds.getSize(new THREE.Vector3());
      const span = Math.max(size.x, 8);
      const len = Math.max(size.z, 8);

      const shadow = new THREE.Mesh(this.track(new THREE.PlaneGeometry(span * 1.5, len * 1.5)), shadowMat);
      shadow.rotation.x = -Math.PI / 2;
      shadow.position.set(0, 0.34, (bounds.min.z + bounds.max.z) / 2);
      root.add(shadow);

      // Shuttle: the sled that carries the aircraft down the rail.
      const sled = new THREE.Mesh(box, railMat);
      sled.scale.set(2.6, 0.7, len * 0.55);
      sled.position.set(0, 0.55, (bounds.min.z + bounds.max.z) / 2);
      const post = new THREE.Mesh(box, railMat);
      post.scale.set(0.5, Math.max(0.2, REST_Y + bounds.min.y - 0.9 + 0.5), 1.6);
      post.position.set(0, 0.9 + post.scale.y / 2, sled.position.z);
      const edge = this.track(new THREE.MeshBasicMaterial({ color: 0x000000 }));
      for (const side of [-1, 1]) {
        const strip = new THREE.Mesh(box, edge);
        strip.scale.set(0.05, 0.05, sled.scale.z * 0.92);
        strip.position.set(side * 1.32, 0.78, sled.position.z);
        root.add(strip);
      }
      root.add(sled, post);

      // Exhaust plume, unlit until the engines light.
      const glowMat = this.track(new THREE.MeshBasicMaterial({ map: glowTex, color: new THREE.Color(0, 0, 0), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
      const plume = new THREE.Mesh(this.track(new THREE.CylinderGeometry(0.16, 0.95, 1, 20, 1, true)), glowMat);
      plume.rotation.x = -Math.PI / 2; // cylinder +Y (texture top) → -Z, so the bright end sits at the nozzle
      plume.rotation.z = Math.PI;
      plume.position.set(0, REST_Y, bounds.max.z);
      root.add(plume);

      g.add(root);
      this.slots.push({ id, x: laneX(i), root, model, tail: bounds.max.z, glow: plume, edge });
    });

    // Lighting. Daylight from the open end rakes down the hall; one key follows the selection.
    g.add(new THREE.HemisphereLight(0x9fb2c8, 0x2a221a, 1.1));
    const day = new THREE.DirectionalLight(0xffd7a6, 2.4);
    day.position.set(0, 40, -260);
    day.target.position.set(0, 0, 40);
    g.add(day, day.target);
    this.key = new THREE.SpotLight(0xe6eeff, 15000, 110, 0.5, 0.85, 2);
    this.key.position.set(6, 38, -14);
    this.key.target.position.set(0, REST_Y, 0);
    g.add(this.key, this.key.target);
    const rim = new THREE.DirectionalLight(0x7f9bc4, 1.3);
    rim.position.set(-30, 30, 60);
    rim.target.position.set(0, 0, 0);
    g.add(rim, rim.target);
    this.engineLight = new THREE.PointLight(0x7fb8ff, 0, 70, 2);
    g.add(this.engineLight);
  }

  private assignLayer() {
    this.group.traverse((o) => o.layers.set(HANGAR_LAYER));
  }

  /** Takes over the camera and the scene's atmosphere. */
  enter(ctx: GameContext) {
    if (this.saved) return;
    const { scene, camera } = ctx;
    this.saved = { mask: camera.layers.mask, fog: scene.fog, background: scene.background, environment: scene.environment, near: camera.near };
    scene.add(this.group);
    camera.layers.set(HANGAR_LAYER);
  }

  /** Hands the camera and scene back exactly as they were found. */
  exit(ctx: GameContext) {
    if (!this.saved) return;
    const { scene, camera } = ctx;
    camera.layers.mask = this.saved.mask;
    scene.fog = this.saved.fog;
    scene.background = this.saved.background;
    scene.environment = this.saved.environment;
    camera.near = this.saved.near;
    camera.updateProjectionMatrix();
    this.saved = null;
    scene.remove(this.group);
  }

  get active() { return this.saved !== null; }

  prepareFlight(ctx: GameContext) {
    if (this.prepared || !this.saved || this.launchTime<1) return;
    this.prepared=true;
    // Compile against outdoor light and fog without reparenting the aircraft or changing the live camera.
    const world=new THREE.Scene();
    world.children=ctx.scene.children.filter(o=>o!==this.group);
    world.fog=this.saved.fog;
    world.environment=this.saved.environment;
    const camera=new THREE.PerspectiveCamera();
    camera.layers.mask=this.saved.mask;
    ctx.prepareFlight?.(world,camera);
  }

  select(index: number) {
    this.selected = ((index % ROSTER.length) + ROSTER.length) % ROSTER.length;
    this.setView(this.view);
  }

  setView(view: HangarView, snap = false) {
    this.view = view;
    this.snap ||= snap;
  }

  startLaunch(snap = false) {
    this.view = 'launch';
    this.launchT = 0;
    this.snap ||= snap;
    this.cued = { ignite: false, catapult: false };
  }

  get launching() { return this.launchT >= 0; }
  get launchTime() { return Math.max(0, this.launchT); }
  readonly catapultAt = CATAPULT_AT;

  /** 0..1 over the launch: how far the aircraft is through the white of the hangar mouth. */
  get whiteout() {
    const z = this.slots[this.selected].root.position.z;
    return smooth(-250, -590, z);
  }

  /** True once the aircraft has left the hall. */
  get launched() {
    return this.slots[this.selected].root.position.z <= Z_MOUTH + 30;
  }

  private computePose(out: Pose) {
    const x = this.slots[this.selected].x;
    const t = this.clock;
    if (this.view === 'title') {
      // Low, behind the row, looking down the hall at the light.
      out.pos.set(-29.5 + Math.sin(t * 0.05) * 2.2, 1.9 + Math.sin(t * 0.07) * 0.2, 21.5);
      out.target.set(8, 8.5, -240);
      out.fov = 38;
    } else if (this.view === 'select') {
      // Three-quarter front view of the chosen aircraft, drifting slowly around it.
      const a = -0.52 + Math.sin(t * 0.11) * 0.09;
      const r = 31;
      out.pos.set(x + Math.sin(a) * r, 5.4 + Math.sin(t * 0.09) * 0.3, -Math.cos(a) * r);
      out.target.set(x + 1.5, REST_Y + 0.6, 1);
      out.fov = 34;
    } else {
      const s = this.slots[this.selected].root.position.z;
      const run = smooth(0, 1.2, this.launchT - CATAPULT_AT);
      out.pos.set(x, 4.4 - run * 0.5, s + 25 + run * 9);
      out.target.set(x, REST_Y + 0.4, s - 60);
      out.fov = 56 + run * 30;
    }
  }

  update(ctx: GameContext, dt: number) {
    if (!this.saved) return;
    this.clock += dt;
    const { scene, camera } = ctx;
    // Re-assert every frame: the world may animate its own fog or sky.
    scene.fog = this.fog;
    scene.background = this.background;
    scene.environment = this.env?.texture ?? null;
    // Aircraft models may finish loading after the hangar was built.
    if ((this.layerSweep -= dt) <= 0) {
      this.layerSweep = 0.5;
      for (const s of this.slots) s.model.traverse((o) => o.layers.set(HANGAR_LAYER));
    }

    const slot = this.slots[this.selected];
    let power = 0;
    let burn = 0;
    if (this.launchT >= 0) {
      this.launchT = Math.max(0, this.launchT + dt); // the first frame after a reload can report a slightly negative dt
      const t = this.launchT;
      power = smooth(0.2, 2.2, t);
      burn = smooth(1.3, CATAPULT_AT, t);
      if (t >= 1.3 && !this.cued.ignite) { this.cued.ignite = true; this.onCue('ignite'); }
      if (t >= CATAPULT_AT) {
        if (!this.cued.catapult) { this.cued.catapult = true; this.onCue('catapult'); }
        const run = t - CATAPULT_AT;
        slot.root.position.z = -0.5 * CATAPULT_ACCEL * run * run;
      }
    }

    // Selection key light follows the chosen lane and dims as the hall goes to launch state.
    this.keyX += (slot.x - this.keyX) * (1 - Math.exp(-3.5 * dt));
    this.key.position.x = this.keyX + 6;
    this.key.position.z = slot.root.position.z - 14;
    this.key.target.position.set(this.keyX, REST_Y, slot.root.position.z);
    this.key.intensity = 15000 * (this.view === 'title' ? 0.35 : 1) * (1 - power * 0.6);

    for (const s of this.slots) {
      const on = s === slot ? (this.view === 'title' ? 0 : 1) : 0;
      const c = s.edge.color;
      const target = on * (0.9 + power * 1.6);
      c.r += (target * 1.0 - c.r) * (1 - Math.exp(-6 * dt));
      c.g += (target * 0.36 - c.g) * (1 - Math.exp(-6 * dt));
      c.b += (target * 0.1 - c.b) * (1 - Math.exp(-6 * dt));
      const lit = s === slot ? burn : 0;
      const flicker = 0.9 + 0.1 * Math.sin(this.clock * 61) * Math.sin(this.clock * 37);
      (s.glow.material as THREE.MeshBasicMaterial).color.setRGB(0.7 * lit * flicker, 1.15 * lit * flicker, 2.1 * lit * flicker); // cool exhaust (#7FB8FF), the player's own light
      const len = 1 + lit * (9 + 12 * smooth(0, 0.5, this.launchT - CATAPULT_AT));
      s.glow.scale.set(1, len, 1);
      s.glow.position.z = s.tail + len / 2 - 0.3;
    }
    this.engineLight.intensity = burn * 2600 * (0.9 + 0.1 * Math.sin(this.clock * 53));
    this.engineLight.position.set(slot.x, REST_Y, slot.root.position.z + slot.tail + 4);

    // Guide lights: a faint standing glow on the chosen lane, then a pulse racing to the mouth.
    const color = new THREE.Color();
    const sel = this.selected;
    let i = 0;
    for (let lane = 0; lane < ROSTER.length; lane++) {
      for (let k = 0; k < this.guideCount; k++) {
        let v = 0;
        if (lane === sel && this.view !== 'title') {
          v = 0.5;
          if (this.launchT >= 0) {
            const head = (this.launchT * 46) % (this.guideCount + 20);
            const d = head - k;
            v = 0.35 + (d > 0 && d < 9 ? (1 - d / 9) * 3.2 : 0) * power;
          }
        }
        color.setRGB(v * 1.0, v * 0.42, v * 0.12);
        this.guides.setColorAt(i++, color);
        this.guides.setColorAt(i++, color);
      }
    }
    this.guides.instanceColor!.needsUpdate = true;

    // Camera.
    this.computePose(this.want);
    const running = this.launchT >= CATAPULT_AT;
    const k = this.snap ? 1 : 1 - Math.exp(-(running ? 14 : this.view === 'launch' ? 2.6 : 1.9) * dt);
    this.snap = false;
    this.pose.pos.lerp(this.want.pos, k);
    this.pose.target.lerp(this.want.target, k);
    this.pose.fov += (this.want.fov - this.pose.fov) * k;
    camera.position.copy(this.pose.pos);
    if (running) {
      // Catapult rattle, dying away as the aircraft comes off the rail.
      const amp = 0.09 * (1 - this.whiteout);
      camera.position.x += Math.sin(this.clock * 71) * amp;
      camera.position.y += Math.sin(this.clock * 97 + 1.3) * amp;
    }
    camera.up.set(0, 1, 0);
    camera.lookAt(this.pose.target);
    camera.near = 0.3;
    if (Math.abs(camera.fov - this.pose.fov) > 0.005) camera.fov = this.pose.fov;
    camera.updateProjectionMatrix();
  }

  dispose() {
    this.group.removeFromParent();
    this.disposables.forEach((d) => d.dispose());
    this.env?.dispose();
    this.group.traverse((o) => {
      if (o instanceof THREE.InstancedMesh) o.dispose();
    });
  }
}
