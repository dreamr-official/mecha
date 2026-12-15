import { DOWN_BONUS, HIT_POINTS, PASSAGES, RESCUE_BONUS, STAGES, passageAward, passagePoint, stageIndex, type Fighter } from '@mach/shared';

export function heatStanding(me:Fighter, rank:readonly Fighter[]) {
  const rival=rank[0]===me ? rank[1] : rank[0];
  const gap=rival.points-me.points;
  const tied=rank[0].points===rank[1].points;
  const leader=tied || rank[0]===me ? undefined : rank[0];
  const label=gap<0 ? `${-gap} PTS AHEAD OF ${rival.name}`
    : gap>0 ? `${gap} PTS BEHIND ${leader?.name ?? 'LEADERS'}`
    : !me.points ? 'MOST POINTS WINS' : 'TIED FOR FIRST';
  const hits=Math.floor(gap/HIT_POINTS)+1;
  const hint=gap>0 && hits<=10 ? `${hits} HIT${hits===1?'':'S'} TO LEAD  /  ANY RIVAL`
    : me.kills ? `${me.kills} DOWN   /   +${DOWN_BONUS} EACH`
    : `HIT +${HIT_POINTS}   /   DOWN +${DOWN_BONUS}`;
  return {leader, gap, label, hint};
}

export function rematchTip(me:Fighter, gap:number, pad:boolean) {
  if (gap<0) return `Won by ${-gap} points   /   ECHO: Mara, I’ve got him. He wants to know how the dog is.`;
  const margin=gap ? `${gap} points back` : 'Tied for first';
  const hits=Math.floor(gap/HIT_POINTS)+1;
  const tip=hits<=10 ? `${hits} more hit${hits===1?'':'s'} on any rival would have won it.`
    : !me.kills ? `Hold ${pad?'L3':'F'} to chase. Hold ${pad?'A':'Space'} on amber for a +${DOWN_BONUS} takedown bonus.`
    : !me.signals && gap<RESCUE_BONUS ? `Fly low through red SOS smoke first for +${RESCUE_BONUS} and full boost.`
    : `Hold ${pad?'View':'T'} for the map. Chain two different passages in one life for +${passageAward(1)+passageAward(2)} total.`;
  return `${margin}   /   ${tip}`;
}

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
