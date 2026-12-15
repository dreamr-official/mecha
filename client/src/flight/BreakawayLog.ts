import { PASSAGES, STAGES, passagePoint, stageIndex, type Fighter } from '@mach/shared';

export function nextPin(current:number, cleared:number, step:1|-1) {
  const count=PASSAGES.length+1;
  do {
    current=(current+1+step+count)%count-1;
  } while (current>=0 && (cleared & (1<<current)));
  return current;
}

export function approach(me:Fighter,index:number) {
  const p=PASSAGES[index];
  const along=(me.x-p.x)*p.sin-(me.z-p.z)*p.cos;
  const inside=Math.abs(me.entrance)===index+1;
  const end=inside ? -Math.sign(me.entrance) : along>=0 ? 1 : -1;
  const [x,y,z]=passagePoint(p,0,0,end*p.depth);
  const angle=Math.atan2(x-me.x,me.z-z)-me.az;
  const turn=Math.atan2(Math.sin(angle),Math.cos(angle));
  return {x,y,z,turn,inside,range:Math.hypot(x-me.x,y-me.y,z-me.z)};
}

function best(key:string,value:number) {
  try {
    const id=`mach.breakaway.${key}`;
    const previous=Number(localStorage.getItem(id));
    if (Number.isSafeInteger(previous) && previous>=value) return {score:previous,improved:false};
    localStorage.setItem(id,String(value));
    return {score:value,improved:true};
  } catch {
    return undefined;
  }
}

export function recordFinish(round:number,me:Fighter,previous?:{round:number; consecutive:number}) {
  const stage=stageIndex(round);
  const consecutive=stage>0 && previous?.round===round-1 ? previous.consecutive+1 : 1;
  return {
    round,consecutive,
    heat:best(STAGES[stage],me.points),
    cup:consecutive===STAGES.length ? best('cup',me.cup) : undefined,
  };
}

export function duelBest(seconds:number) {
  try {
    const key='mach.breakaway.duelMs';
    const previous=Number(localStorage.getItem(key));
    const elapsed=Math.round(seconds*1000);
    if (Number.isSafeInteger(previous) && previous>0 && (!elapsed || previous<=elapsed)) return previous/1000;
    if (elapsed>0) {
      localStorage.setItem(key,String(elapsed));
      return elapsed/1000;
    }
  } catch {
    return undefined;
  }
}
