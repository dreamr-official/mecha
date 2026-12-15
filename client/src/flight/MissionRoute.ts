import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  BEACONS, LAKE_LEVEL, rescueBeacon, CROSSINGS, RELAYS, ROTOR_RADIUS, ROTOR_X, ROTOR_Y, UPLINK, VIADUCT,
  RECOVERY, SIGNAL_LANES, signalWidth, courseDistance, crossingPose, trainX, trenchLine,
} from '@mach/shared';
import { fx, style } from '../combat/Particles';

const ivory = 0xe7ddca, rust = 0xb34423, gold = 0xf7a72b, steel = 0x434954, glass = 0x132939;
const paint = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .73, metalness: .2 });
const lights = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
const mist = style({ life: 1.6, size0: 2, size1: 16, drag: .6, alpha: .34, lift: 3 });
const smoke = style({ life:4.5, size0:3, size1:32, drag:.18, alpha:.53, r:1, g:.14, b:.035, lift:4 });
const flash = style({ life:.22, size0:4, size1:12, r:1, g:.54, b:.17, glow:1 });
const ripple = style({ life:3, size0:3, size1:16, alpha:.32, shape:1 });

// Bake each independently moving assembly to a single draw, plus its running lights.
class Assembly {
  private solid: THREE.BufferGeometry[] = [];
  private glow: THREE.BufferGeometry[] = [];

  add(geo: THREE.BufferGeometry, color: number, light = false) {
    const c = new THREE.Color(color).multiplyScalar(light ? 5 : 1);
    const rgb = new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3);
    for (let i=0; i<rgb.count; i++) rgb.setXYZ(i,c.r,c.g,c.b);
    geo.setAttribute('color',rgb);
    (light ? this.glow : this.solid).push(geo);
  }

  box(x:number, y:number, z:number, w:number, h:number, depth:number, color:number, tilt=0, glow=false) {
    this.add(new THREE.BoxGeometry(w,h,depth).rotateZ(tilt).translate(x,y,z),color,glow);
  }

  mesh() {
    const group = new THREE.Group();
    for (const batch of [this.solid,this.glow]) {
      if (!batch.length) continue;
      group.add(new THREE.Mesh(mergeGeometries(batch), batch === this.glow ? lights : paint));
      batch.forEach(g => g.dispose());
    }
    return group;
  }
}

function lifeRaft() {
  const a = new Assembly();
  a.add(new THREE.CylinderGeometry(3.4,3.4,.44,10),steel);
  for (let i=0;i<2;i++) {
    a.add(new THREE.TorusGeometry(3.35,.48,8,10).rotateX(-Math.PI/2).translate(0,.28+i*.66,0),i?gold:rust);
  }
  a.add(new THREE.CylinderGeometry(1.1,3.2,2,10).translate(0,2,0),0xef4b0a);
  a.box(0,1.86,2.3,1.7,1.6,1.42,glass);
  for (const s of [-1,1]) {
    a.box(0,3.03,0,s<0?1.9:.52,.1,s<0?.52:1.9,ivory);
    a.box(s*2.93,.72,0,.48,.34,3.6,ivory);
  }
  a.box(2.9,2,0,.13,4.3,.13,steel);
  a.box(2.9,4.2,0,.38,.52,.38,gold,0,true);
  return a.mesh();
}

function relay(finish: boolean) {
  const a = new Assembly();
  const light = finish ? 0xff9133 : 0x3fffe5;
  for (const side of [-1,1]) {
    const x = side * 175;
    a.add(new THREE.CylinderGeometry(9,23,330,8).translate(x,127,0),steel);
    a.box(x,138,0,18,278,24,ivory);
    a.box(x,257,0,26,40,31,rust);
    for (let i=0; i<7; i++) {
      a.box(x,38+i*32,0,32,4,33,steel);
      a.box(x-side*16,57+i*32,16,4,22,3,light,0,true);
    }
    a.box(x,305,0,2,42,2,steel);
    a.box(x,328,0,5,5,5,light,0,true);
    if (finish) {
      a.box(x+side*54,180,0,50,460,86,steel);
      a.box(x+side*54,277,0,53,93,89,rust);
      for (let i=0; i<5; i++) {
        a.box(x+side*54,180+i*30,46,41,3,2,light,0,true);
        a.box(x+side*54,416+i*23,0,8,24,8,ivory);
      }
      // Concave dish and feed on each flanking tower.
      a.add(new THREE.SphereGeometry(68,24,10,0,Math.PI*2,0,.98)
        .rotateX(-.86).rotateZ(side*.48).translate(x+side*54,426,0),ivory);
      a.box(x+side*54,531,0,6,6,6,light,0,true);
    }
  }
  if (finish) {
    a.box(0,294,0,410,30,38,steel);
    for (let i=-10; i<=10; i++) {
      a.box(i*16,294,20,4,32,3,ivory,i%2 ? .46 : -.46);
      a.box(i*16,278,20,13,4,4,light,0,true);
    }
  }
  return a.mesh();
}

function signal(index: number) {
  const a = new Assembly();
  const width = signalWidth(index);
  const color = index===RELAYS.length ? 0xff8e26 : 0x4dffdd;
  for (const s of [-1,1]) {
    a.box(s*width,155,0,1.2,310,1.2,color,0,true);
    for (let i=0; i<9; i++) a.box(s*width,35+i*30,0,3,9,3,color,0,true);
  }
  const group = a.mesh();
  const beam = new THREE.Mesh(new THREE.PlaneGeometry(width*2,320),
    new THREE.MeshBasicMaterial({ color, transparent:true, opacity:.115, depthWrite:false, blending:THREE.AdditiveBlending }));
  beam.position.y = 160;
  group.add(beam);
  return group;
}

function freighter() {
  const a = new Assembly();
  a.box(0,2,0,158,13,34,steel);
  a.box(0,9,0,162,4,36,rust);
  for (const s of [-1,1]) {
    a.box(s*75,8,0,10,12,35,ivory,-s*.32);
    for (let i=0; i<3; i++) for (let j=0; j<2; j++) {
      const x = s*(31+i*16);
      a.box(x,16+j*10,0,15,9.6,29,[gold,rust,glass,ivory][(i+j+(s+1))%4]);
      for (let k=-2; k<=2; k++) a.box(x+k*2.8,16+j*10,14.6,.5,9,.3,steel);
    }
    a.box(s*17,30,0,7,42,18,rust);
    a.box(s*17,52,0,8,4,19,glass);
    a.box(s*17,56,0,3,3,3,gold,0,true);
  }
  a.box(0,27,0,26,33,27,ivory);
  a.box(0,44,0,28,7,29,glass);
  a.box(0,49,0,31,3,32,ivory);
  a.box(0,54,0,2,13,2,steel);
  for (let i=-3; i<=3; i++) a.box(i*4,44,15,.7,8,1,ivory);
  return a.mesh();
}

function tram() {
  const a = new Assembly();
  a.box(0,0,0,55,33,20,rust);
  a.box(0,4,0,56,15,21,glass);
  for (let i=-3; i<=3; i++) {
    a.box(i*8,4,11,1.3,15,1,steel);
    a.box(i*8,-6,11,5,1,1,gold,0,true);
  }
  a.box(0,16,0,54,3,21,ivory);
  a.box(0,55,0,6,80,4,steel);
  a.box(0,96,0,24,6,8,gold);
  for (const s of [-1,1]) {
    a.box(14*s,25,0,2,35,3,steel,s*.92);
    a.box(s*24,-14,11,4,2,1,0xff4823,0,true);
  }
  return a.mesh();
}

function windmill() {
  const a = new Assembly();
  a.add(new THREE.CylinderGeometry(6,14,ROTOR_Y+40,10).translate(0,ROTOR_Y/2-20,-18),ivory);
  a.box(0,ROTOR_Y,-19,20,22,46,steel);
  a.box(0,ROTOR_Y+13,-22,4,4,4,rust,0,true);
  const mast = a.mesh();
  const b = new Assembly();
  b.add(new THREE.SphereGeometry(13,12,8),gold);
  for (let j=0; j<3; j++) {
    const angle = j*Math.PI*2/3;
    b.add(new THREE.CylinderGeometry(2.5,8,ROTOR_RADIUS,6).scale(1,1,.55)
      .translate(0,ROTOR_RADIUS/2,0).rotateZ(angle-Math.PI/2),ivory);
    for (const r of [148,165]) b.box(r*Math.cos(angle),r*Math.sin(angle),0,10,8,5,rust,angle);
    b.box(174*Math.cos(angle),174*Math.sin(angle),0,4,6,5,gold,angle,true);
  }
  const rotor = b.mesh();
  rotor.position.y = ROTOR_Y;
  mast.add(rotor);
  return { mast, rotor };
}

function express() {
  const a = new Assembly();
  for (let i=-4; i<=4; i++) {
    const x = i*40;
    a.box(x,6,0,39,12,14,ivory);
    a.box(x,7,0,39.2,5,14.2,glass);
    a.box(x,2,0,39.4,2,14.4,rust);
    for (let j=-3; j<=3; j++) a.box(x+j*5,7,7.2,3.6,2,.5,0xffbc73,0,true);
  }
  return a.mesh();
}

export class MissionRoute {
  private raft?: THREE.Group;
  private cargo = freighter();
  private cabin = tram();
  private train = express();
  private mills = windmill();
  private farms: THREE.Group[] = [];
  private sections: { d: number; object: THREE.Group }[] = [];

  constructor(scene: THREE.Scene,private arena=false) {
    const place = (object: THREE.Group, d: number, x=0, y=0) => {
      object.position.set(trenchLine(d)+x,y,-d);
      this.sections.push({d,object});
      scene.add(object);
    };
    if (arena) {
      this.raft=lifeRaft();
      scene.add(this.raft);
    } else {
      const tower = relay(false);
      RELAYS.forEach(d => place(tower.clone(),d));
      [...RELAYS,RECOVERY].forEach((d,i) => place(signal(i),d,SIGNAL_LANES[i]));
      place(relay(true),UPLINK);
    }
    place(this.train,-VIADUCT.z,0,VIADUCT.y+6);
    place(this.cargo,CROSSINGS[0].d);
    place(this.cabin,CROSSINGS[1].d);
    const line = new Assembly();
    for (const s of [-1,1]) {
      line.box(0,220,s*3,1200,1.6,1.6,steel);
      line.box(s*353,102,0,14,260,18,steel);
      line.box(s*353,222,0,34,6,30,gold);
    }
    place(line.mesh(),CROSSINGS[1].d);
    place(this.mills.mast,CROSSINGS[2].d,ROTOR_X);
    for (let i=0; i<7; i++) {
      const mill = this.mills.mast.clone();
      place(mill,19400 + i*300, i%2 ? -420 : 430);
      this.farms.push(mill.children.at(-1) as THREE.Group);
    }
  }

  update(time: number, round: number, distance:number, claimed:number) {
    if (this.raft) {
      const beacon=time<0 ? BEACONS[(round-1)%BEACONS.length] : rescueBeacon(time,round,claimed);
      this.raft.visible=!!beacon;
      if (beacon) {
        const { x,z }=beacon;
        const y=LAKE_LEVEL+.18+.2*Math.sin(time*2.1);
        this.raft.position.set(x,y,z);
        this.raft.rotation.set(.045*Math.sin(time*3),.3*Math.cos(time*.7),.063*Math.sin(time*1.7));
        const phase=THREE.MathUtils.euclideanModulo(time,3);
        const lit=phase<.18 || (phase>.42 && phase<.6) || (phase>.84 && phase<1.65);
        this.raft.children[1].visible=lit;
        if (lit) fx.particles?.spawn(x+2.9,y+4.2,z,0,0,0,flash);
        if (time>=0) fx.particles?.spawn(x,y+2,z,9+6*Math.sin(time*5),30,2,smoke);
        if (phase<1/60) fx.particles?.spawn(x,y+.12,z,0,0,0,ripple);
      }
    }
    const d = courseDistance(time);
    for (const section of this.sections) section.object.visible = section.d-distance < 2400 && section.d-distance > (this.arena ? -2400 : -380);
    if (this.train.visible) this.train.position.x = trainX(d);
    for (const [index,object] of [this.cargo,this.cabin].entries()) {
      if (!object.visible) continue;
      const { x,y } = crossingPose(index,d,round);
      object.position.x = trenchLine(CROSSINGS[index].d) + x;
      object.position.y = y;
      if (!index && Math.abs(CROSSINGS[index].d-d)<850) {
        const s = round%2 ? -1 : 1;
        fx.particles?.spawn(object.position.x+s*77,y+1,object.position.z+16,s*8,3,5,mist);
      }
    }
    const spin = crossingPose(2,d,round).angle;
    this.mills.rotor.rotation.z = spin;
    this.farms.forEach((rotor,i) => rotor.rotation.z = spin*(.5+.04*i)+i);
  }
}
