import { it,expect } from 'vitest';
import { BEACONS, Clash, heightAt, idle, PASSAGES, PASSAGE_BONUS, passageAt, passageBlocked, passagePoint, passageSection, hitsWorld, TICK_RATE } from './index';

const dt=1/TICK_RATE;
for (const [i,p] of PASSAGES.entries()) {
  it(`${p.name} reaches the ground at both mouths and midway through`,()=>{
    for (const d of [-p.depth,0,p.depth]) {
      const [x,,z]=passagePoint(p,0,0,d);
      // At a water arch the ground can be inside the bore. Check the outer
      // profile and the two actual feet rather than requiring a solid floor.
      expect(passageSection(p,x,heightAt(x,z)-15,z).outside).toBeLessThan(0);
      for (const sign of [-1,1]) {
        const [sx,,sz]=passagePoint(p,sign*p.rx,0,d);
        expect(passageSection(p,sx,heightAt(sx,sz),sz).outside).toBeLessThan(0);
      }
    }
  });

  it(`${p.name} leaves room for both wings and two clear approaches`,()=>{
    for (let d=-p.depth-220;d<=p.depth+220;d+=5) for (const side of [-30,0,30]) {
      const pos=passagePoint(p,side,0,d);
      if (hitsWorld(...pos,18) || passageAt(...pos,18)) throw Error(`obstructed at ${pos}`);
    }
    const a=passagePoint(p,0,0,-p.depth-10), b=passagePoint(p,0,0,p.depth+10);
    expect(passageBlocked(a,b)).toBe(false);
    expect(passageBlocked(a,passagePoint(p,1.5*p.rx,0,0))).toBe(true);
  });

  for (const dir of [-1,1]) it(`${p.name} rewards a complete traversal (${dir}) once per pilot`,()=>{
    let m=new Clash(true);
    for (let j=0;j<4;j++) m.seat(j,'ACE');
    const [x,y,z]=passagePoint(p,0,0,-dir*(p.depth+22));
    Object.assign(m.pack[0],{x,y,z,az:Math.atan2(p.sin,p.cos)+(dir<0?Math.PI:0),reserve:0});
    const fly=(seconds:number)=>{
      for(let j=0;j<seconds*TICK_RATE;j++)m.step(new Map([[0,idle()]]),dt);
    };
    fly((p.depth+22)/188);
    expect(m.pack[0].entrance).toBe(-dir*(i+1));
    expect(m.pack[0].points).toBe(0);
    const copy=new Clash(true);
    copy.continueSolo(m.frame(),0);
    m=copy;
    for (let j=1;j<4;j++)m.seat(j,'GUEST');
    fly((p.depth+22)/188);
    expect(m.pack[0].points).toBe(PASSAGE_BONUS);
    expect(m.events.filter(e=>e.type==='passage' && e.slot===0)).toHaveLength(1);
    expect(m.pack[0].reserve).toBeGreaterThan(.5);
    m.pack[0].az+=Math.PI;
    fly(2*(p.depth+22)/188);
    expect(m.pack[0].points).toBe(PASSAGE_BONUS);
    m.restart();
    expect(m.pack[0].passages).toBe(0);
  });
}

it('chains unique passages through solo fallback, caps at triple and loses the streak on a crash',()=>{
  let match=new Clash(true);
  const inputs=new Map([[0,idle()]]);
  function cross(index:number) {
    for (let i=1;i<4;i++) match.seat(i,'GUEST');
    const p=PASSAGES[index];
    const [x,y,z]=passagePoint(p,0,0,-p.depth-22);
    const me=match.pack[0];
    Object.assign(me,{x,y,z,az:Math.atan2(p.sin,p.cos),el:0,dx:0,dy:0});
    const start=me.points;
    match.events=[];
    for (let j=0;j<2*(p.depth+22)*TICK_RATE/188;j++) match.step(inputs,dt);
    return me.points-start;
  }
  match.seat(0,'ACE');
  expect(cross(0)).toBe(125);
  const copy=new Clash(true);
  copy.continueSolo(match.frame(),0);
  match=copy;
  expect(cross(1)).toBe(250);
  expect(cross(0)).toBe(0);
  expect(cross(2)).toBe(375);
  expect(cross(3)).toBe(375);
  expect(match.events).toContainEqual({type:'passage',slot:0,index:3,chain:4});
  const me=match.pack[0];
  const [x,y,z]=passagePoint(PASSAGES[0],-200,0,0);
  Object.assign(me,{x,y,z});
  match.step(inputs,dt);
  expect(me.dead).toBeGreaterThan(0);
  expect(me.chain).toBe(0);
  for (let i=0;i<4*TICK_RATE && (me.dead || me.shield);i++) match.step(inputs,dt);
  expect(me.dead+me.shield).toBe(0);
  expect(cross(1)).toBe(0);
  expect(cross(4)).toBe(125);
  match.restart();
  expect(match.pack[0].chain).toBe(0);
});

it('keeps the rescue centres clear at low altitude',()=>{
  for (const b of BEACONS) for (let y=38;y<=167;y+=10)
    expect(passageAt(b.x,y,b.z,20)).toBeUndefined();
});
