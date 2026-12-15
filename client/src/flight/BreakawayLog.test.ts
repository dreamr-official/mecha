import { afterEach, expect, it, vi } from 'vitest';
import { Clash, PASSAGES, passagePoint, standings } from '@mach/shared';
import { approach, duelBest, heatStanding, nextPin, recordFinish, rematchTip } from './BreakawayLog';

afterEach(()=>vi.unstubAllGlobals());

it('marks a unique leader without inventing a rival on ties or when ahead',()=>{
  const pack=new Clash(true).pack;
  const [ember,halo,me]=pack;
  const standing=()=>heatStanding(me,[...pack].sort(standings));
  expect(standing()).toMatchObject({leader:undefined,label:'MOST POINTS WINS'});
  ember.points=halo.points=100;
  expect(standing()).toMatchObject({leader:undefined,label:'100 PTS BEHIND LEADERS'});
  me.points=100;
  expect(standing()).toMatchObject({gap:0,leader:undefined,label:'TIED FOR FIRST'});
  me.points=105;
  expect(standing()).toMatchObject({gap:-5,leader:undefined,label:`5 PTS AHEAD OF ${ember.name}`});
  halo.points=130;
  expect(standing()).toMatchObject({gap:25,leader:halo,label:`25 PTS BEHIND ${halo.name}`,hint:'3 HITS TO LEAD  /  ANY RIVAL'});
});

it('counts hits to beat rather than match a score and adapts the next heat tip',()=>{
  const pack=new Clash(true).pack;
  const [top,me]=pack;
  for (const [gap,hits] of [[5,1],[10,2],[90,10]]) {
    top.points=gap;
    expect(heatStanding(me,pack).hint).toBe(`${hits} HIT${hits>1?'S':''} TO LEAD  /  ANY RIVAL`);
    expect(rematchTip(me,gap,false)).toContain(`${hits} more hit`);
  }
  expect(rematchTip(me,0,false)).toContain('Tied for first');
  expect(rematchTip(me,-20,false)).toContain('Won by 20');
  expect(rematchTip(me,155,true)).toContain('Hold L3');
  me.kills=1;
  expect(rematchTip(me,155,false)).toContain('SOS');
  expect(rematchTip(me,180,false)).toContain('+375 total');
  me.signals=1;
  expect(rematchTip(me,155,true)).toContain('Hold View');
});

it('records only faster duel wins in a separate key and tolerates blocked storage',()=>{
  const saved=new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:(k:string)=>saved.get(k),setItem:(k:string,v:string)=>saved.set(k,v)});
  expect(duelBest(0)).toBeUndefined();
  expect(duelBest(8.125)).toBe(8.125);
  expect(duelBest(0)).toBe(8.125);
  expect(duelBest(12)).toBe(8.125);
  expect(duelBest(6)).toBe(6);
  expect([...saved.keys()]).toEqual(['mach.breakaway.duelMs']);
  vi.stubGlobal('localStorage',undefined);
  expect(duelBest(5)).toBeUndefined();
});

it('cycles in either direction through uncleared routes and off',()=>{
  const last=PASSAGES.length-1;
  expect(nextPin(-1,3,1)).toBe(2);
  expect(nextPin(-1,0,-1)).toBe(last);
  expect(nextPin(last,0,1)).toBe(-1);
  expect(nextPin(2,3,-1)).toBe(-1);
  expect(nextPin(-1,(1<<PASSAGES.length)-1,-1)).toBe(-1);
});

it('marks the near mouth then the far exit in either direction, even across the heading wrap',()=>{
  const me=new Clash(true).pack[0];
  for (const [i,p] of PASSAGES.entries()) for (const side of [-1,1]) {
    const [x,y,z]=passagePoint(p,0,0,side*(p.depth+100));
    Object.assign(me,{x,y,z,az:Math.atan2(p.sin,p.cos)+(side>0 ? Math.PI : 0)+4*Math.PI,entrance:0});
    expect(approach(me,i).range).toBeCloseTo(100);
    expect(approach(me,i).turn).toBeCloseTo(0);
    me.entrance=side*(i+1);
    for (const fraction of [-.5,.5]) {
      [me.x,me.y,me.z]=passagePoint(p,0,0,side*fraction*p.depth);
      expect(approach(me,i).range).toBeCloseTo(p.depth*(1+fraction));
      expect(approach(me,i).turn).toBeCloseTo(0);
    }
  }
  const start=new Clash(true).pack[0];
  expect(approach(start,0).turn).toBeLessThan(0);
  expect(approach(start,1).turn).toBeGreaterThan(0);
});

it('separates stage records and only records a Cup at the final finish',()=>{
  const values=new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v)});
  const me=new Clash(true).pack[0];
  Object.assign(me,{points:425,cup:3});
  const first=recordFinish(1,me);
  expect(first).toMatchObject({heat:{score:425,improved:true},cup:undefined});
  const second=recordFinish(2,me,first);
  Object.assign(me,{points:125,cup:7});
  const third=recordFinish(3,me,second);
  expect(third).toMatchObject({heat:{score:125,improved:true},cup:{score:7,improved:true}});
  const fourth=recordFinish(4,me,third);
  expect(fourth.heat).toEqual({score:425,improved:false});
  me.cup=5;
  expect(recordFinish(6,me,recordFinish(5,me,fourth)).cup).toEqual({score:7,improved:false});
  vi.stubGlobal('localStorage',{getItem(){throw Error('Unavailable');}});
  expect(recordFinish(9,me)).toMatchObject({round:9,heat:undefined,cup:undefined});
});

it('preserves stage bests but never writes a Cup best for late joins or missed results',()=>{
  const setItem=vi.fn();
  vi.stubGlobal('localStorage',{getItem:()=>null,setItem});
  const me=new Clash(true).pack[0];
  Object.assign(me,{points:200,cup:3});
  expect(recordFinish(3,me)).toMatchObject({heat:{score:200},cup:undefined});
  expect(recordFinish(3,me,recordFinish(2,me)).cup).toBeUndefined();
  expect(recordFinish(3,me,recordFinish(1,me)).cup).toBeUndefined();
  expect(setItem).not.toHaveBeenCalledWith('mach.breakaway.cup',expect.anything());
});
