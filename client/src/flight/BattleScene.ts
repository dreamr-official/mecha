import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { heightAt, PACE, rockfall, trenchLine, type Vec3 } from '@mach/shared';
import { CombatEffects } from '../combat/Effects';
import { fx, style } from '../combat/Particles';
import type { GameContext } from '../core/types';

const dust = style({ life: 2.3, size0: 4, size1: 22, r: 0.69, g: 0.52, b: 0.35, alpha: 0.38, drag: 2, lift: 5 });
const ash = style({ life: 2.8, size0: 3, size1: 17, r: 0.15, g: 0.13, b: 0.12, alpha: 0.55, drag: 1.5, lift: 6 });
const fire = style({ life: 0.45, size0: 6, size1: 1, r: 1, g: 0.28, b: 0.06, alpha: 0.94, glow: 1 });
const wake = style({ life: 0.8, size0: 0.8, size1: 2.8, r: 0.76, g: 0.8, b: 0.88, alpha: 0.42 });

function material(name: string, repeats: number, metalness: number) {
  const load = (kind: string) => {
    const map = new THREE.TextureLoader().load(`/assets/textures/${name}/${name}_${kind}_1k.webp`);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.repeat.setScalar(repeats);
    map.anisotropy = 4;
    return map;
  };
  const map = load('color');
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({ map, normalMap: load('normal_gl'), metalness, roughness: 0.9 - metalness, vertexColors: true });
}

function paint(piece: THREE.BufferGeometry, color: number, value = 1) {
  const rgb = new THREE.Color(color).multiplyScalar(value);
  const colors = new Float32Array(piece.attributes.position.count * 3);
  for (let i = 0; i < colors.length; i += 3) rgb.toArray(colors, i);
  piece.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return piece;
}

// Twin-hulled ore lifter, with an open centre dock and rings of recessed drive lights.
function fleetGeometry(carrier: boolean) {
  const hull: THREE.BufferGeometry[] = [], lights: THREE.BufferGeometry[] = [];
  const piece = (pos: Vec3, size: Vec3, color: number, roll = 0, yaw = 0, glow = false, round = false) => {
    const shape = round ? new THREE.CylinderGeometry(0.45,0.5,1,10).rotateX(Math.PI/2) : new THREE.BoxGeometry();
    const geo = shape.scale(...size).rotateZ(roll).rotateY(yaw).translate(...pos);
    (glow ? lights : hull).push(paint(geo, color, glow ? 9 : 1.7));
  };
  const slate = 0x848b94, ivory = 0xffebc8, dark = 0x41434a, copper = 0xcc5a29;
  if (carrier) {
    piece([0,13,-30],[89,14,180],slate);
    piece([0,23,16],[38,16,135],dark);
    piece([0,35,48],[24,19,52],ivory);
    piece([0,38,75],[22,2,2],0xffb650,0,0,true);
    for (let i = 0; i < 12; i++) piece([0,3,i*14-103],[72,6,5],i%3 ? dark : copper);
    for (const s of [-1,1]) {
      piece([s*39,0,-6],[48,50,312],dark,0,0,false,true);
      piece([s*35,-8,-14],[36,36,255],slate,0,0,false,true);
      piece([s*23,-15,0],[8,12,173],dark);
      piece([s*40,-8,-159],[30,26,68],ivory,0,s*0.08,false,true);
      for (let i=0; i<15; i++) {
        const z = i*17-124;
        const color = i === 11 || i === 12 ? copper : i%4 ? ivory : slate;
        piece([s*55,-9,z],[17,26,15],color,s*0.52);
        piece([s*43,-23,z],[24,6,15.5],color,s*0.12);
        piece([s*28,-20,z],[10,8,12],dark);
        piece([s*60,4,z],[6,8,14],slate);
        piece([s*64,3,z],[1,1.2,7],0xffad59,0,0,true);
        piece([s*28,-24.2,z],[1.4,1,5],0xffc373,0,0,true);
      }
      for (let i=0;i<3;i++) {
        const x = s*(30+20*(i%2)), y = i===2 ? 11 : -8;
        piece([x,y,142],[19,19,41],slate,0,0,false,true);
        piece([x,y,163],[16,16,6],dark,0,0,false,true);
        piece([x,y,166],[12,12,2],0x5dd7ff,0,0,true,true);
        piece([x,y,168],[7,7,3],0xd6fbff,0,0,true,true);
      }
    }
  } else {
    piece([0,0,0],[3.3,2.8,18],ivory,0,0,false,true);
    for (const s of [-1,1]) {
      piece([s*5,0,2],[11,0.8,4],slate,s*0.24,-s*0.49);
      piece([s*6,1.4,3],[2,2,10],copper,0,0,false,true);
      piece([s*6,1.4,8],[1.6,1.6,2],0xff8624,0,0,true,true);
    }
  }
  return [mergeGeometries(hull),mergeGeometries(lights)];
}

function stone() {
  const geo = new THREE.IcosahedronGeometry(1, 3);
  const p = geo.attributes.position;
  for (let i=0;i<p.count;i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const a = 0.94 + 0.12 * Math.sin(x*7+y*5)*Math.cos(z*8) + 0.04 * Math.cos(x*18-y*15);
    p.setXYZ(i,x*a,Math.min(0.72,y*a),z*a);
  }
  geo.computeVertexNormals();
  return paint(geo,0xffd7ae,1.6);
}

export class BattleScene {
  private rocks = new THREE.InstancedMesh(stone(),material('cliff_side',3,0),12);
  private pose = new THREE.Object3D();
  private carriers: THREE.InstancedMesh[];
  private interceptors: THREE.InstancedMesh[];
  private streaks = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 24);
  private last = -1;
  private lastWave = -1;
  private impacted = new Set<number>();

  constructor(private ctx: GameContext) {
    const metal = material('metal_plate_02',5,0.35);
    const glow = new THREE.MeshBasicMaterial({ vertexColors: true });
    const group = (carrier: boolean, count: number) => fleetGeometry(carrier).map((geo,i) =>
      new THREE.InstancedMesh(geo,i ? glow : metal,count));
    this.carriers = group(true, 9);
    this.interceptors = group(false, 12);
    for (const mesh of [this.rocks,this.streaks,...this.carriers,...this.interceptors]) {
      mesh.count = 0;
      mesh.frustumCulled = false;
      ctx.scene.add(mesh);
    }
  }

  update(time: number) {
    if (time === this.last) return;
    if (time < this.last) {
      this.impacted.clear();
      this.lastWave = -1;
    }
    const emit = Math.abs(time - this.last) >= 0.045;
    if (emit) this.last = time;
    const p = this.pose;
    let n = 0;
    for (const rock of rockfall(time)) {
      const { id, pos: [x,y,z], size } = rock;
      if (this.impacted.has(id)) continue;
      const floor = heightAt(x,z);
      if (y <= floor + size*0.7 && floor < 70) {
        this.impacted.add(id);
        for (let i=0;i<8;i++) fx.particles?.spawn(x,floor+4,z,Math.cos(i)*39,14,Math.sin(i)*39,dust,1.6);
        continue;
      }
      p.position.set(x,y,z);
      p.rotation.set(id+time*1.8, time+id*3, time*1.6);
      p.scale.set(size,size*0.91,size*1.08);
      p.updateMatrix();
      this.rocks.setMatrixAt(n++,p.matrix);
      if (emit) fx.particles?.spawn(x,y,z,0,-14,0,dust,0.48);
    }
    this.rocks.count = n;
    this.rocks.instanceMatrix.needsUpdate = true;

    n = 0;
    const centre = 8510 + PACE*time;
    p.scale.setScalar(1);
    for (const [i,d] of [9160,10400,11800,13480,15420,16910,18420,19830,21830].entries()) {
      if (d < centre-700 || d > centre+1700) continue;
      const sign = i%2 ? -1 : 1;
      const age = (centre-d)/PACE;
      const z = -d - age*36;
      const yaw = Math.atan2(trenchLine(-z-100)-trenchLine(-z+100),200);
      p.position.set(trenchLine(-z)+sign*12, 314 + (i%3)*24, z);
      p.rotation.set(0.04,yaw,sign*0.1,'YXZ');
      p.updateMatrix();
      for (const m of this.carriers) m.setMatrixAt(n,p.matrix);
      n++;
      if (emit && age > -4 && age < 1) {
        const x = p.position.x - sign*43, y = p.position.y-22;
        fx.particles?.spawn(x,y,z,0,0,30,fire,2);
        fx.particles?.spawn(x,y,z,0,4,26,ash,2.2);
      }
    }
    for (const m of this.carriers) { m.count = n; m.instanceMatrix.needsUpdate = true; }

    // Staggered banks of outriders sweep past the pack. The last ship breaks up in the dive.
    n = 0;
    for (let wave = Math.floor(time/2.7)-1; wave <= Math.floor(time/2.7)+1; wave++) {
      const sign = wave%2 ? -1 : 1;
      for (let i=0;i<4;i++) {
        const a = time - wave*2.7 - i*0.17;
        if (a < -1.4 || a > 2.4) continue;
        const z = -centre-470+a*314;
        const x = trenchLine(-z) + sign * (89-67*a-i*12);
        const y = 186+40*(a-0.95)**2 + i*12;
        if (i===3 && a>0.6) {
          const fall = a-0.6;
          if (emit && fall < 1.45) {
            const impact: Vec3 = [x,y-fall*fall*105,z];
            if (wave > this.lastWave && fall < 0.35) {
              this.lastWave = wave;
              CombatEffects.current?.explode(impact,[0,-20,80],1.3,false,true);
              this.ctx.events.emit('game',{ type:'explosion',id:'escort',pos:impact });
            }
            fx.particles?.spawn(...impact,0,0,6,ash,1.4);
            fx.particles?.spawn(...impact,0,-20,0,fire,1.3);
          }
          continue;
        }
        p.position.set(x,y,z);
        p.rotation.set(Math.atan((a-0.95)*0.65),Math.PI-sign*0.42,sign*0.83,'YXZ');
        p.updateMatrix();
        for (const m of this.interceptors) m.setMatrixAt(n,p.matrix);
        n++;
        if (emit) fx.particles?.spawn(x,y,z,0,0,0,wake);
      }
    }
    for (const m of this.interceptors) { m.count = n; m.instanceMatrix.needsUpdate = true; }

    for (let i=0;i<24;i++) {
      const sign = i%2 ? -1 : 1;
      const phase = (time*1.45+i*0.383)%1;
      const z = -centre-120-(i%6)*91+phase*170;
      p.position.set(trenchLine(-z)+sign*(phase-0.5)*370,255+Math.sin(i*39)*82-126*phase,z);
      p.scale.set(0.52,0.52,18+(i%3)*6);
      p.rotation.set(0.3,sign*1.14,0,'YXZ');
      p.updateMatrix();
      this.streaks.setMatrixAt(i,p.matrix);
      this.streaks.setColorAt(i,sign>0 ? new THREE.Color(15,2.3,0.18) : new THREE.Color(0.7,6,12));
    }
    this.streaks.count = 24;
    this.streaks.instanceMatrix.needsUpdate = true;
    this.streaks.instanceColor!.needsUpdate = true;
  }
}
