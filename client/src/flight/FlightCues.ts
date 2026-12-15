import { clamp, clashPos, passageSteering, rival, SKIM_STEP, type ClashEvent, type ClashFrame, type Fighter, type Stick } from '@mach/shared';

const directions = ['AHEAD','FRONT RIGHT','RIGHT','REAR RIGHT','BEHIND','REAR LEFT','LEFT','FRONT LEFT'];

export function bearing(me:Fighter, other:Fighter, time:number, heading:number) {
  const [x,y,z]=clashPos(time,me);
  const [ox,oy,oz]=clashPos(time,other);
  const angle=Math.atan2(ox-x,z-oz)-heading;
  const turn=Math.atan2(Math.sin(angle),Math.cos(angle));
  const sector=(Math.round(turn*4/Math.PI)+8)%8;
  const altitude=Math.atan2(oy-y,Math.hypot(ox-x,oz-z));
  const label=directions[sector]+(altitude>.32 ? ' HIGH' : altitude<-.32 ? ' LOW' : '');
  return {turn,label};
}

export class FlightCues {
  private hits=new Map<number,{time:number;name:string}>();
  private held=false;
  loss='';
  chasing=-1;
  streak=0;
  lastHit=-Infinity;
  private lakeMiss?: {until:number; label:string};

  lakeHint(time:number) {
    return this.lakeMiss && time<this.lakeMiss.until ? this.lakeMiss.label : '';
  }

  reset(held=false) {
    this.hits.clear();
    this.loss='';
    this.chasing=-1;
    this.held=held;
    this.streak=0;
    this.lastHit=-Infinity;
    this.lakeMiss=undefined;
  }

  event(e:ClashEvent,frame:ClashFrame,slot:number) {
    if (e.type==='skimMiss' && e.slot===slot) {
      const label={
        shore:'SHORE  /  PULL UP EARLIER', short:`TOO SHORT  /  SKIM ${SKIM_STEP} M`,
        level:'KEEP CLIMBING TO BANK', shield:'SHIELD  /  RUN CANCELLED',
      }[e.reason];
      this.lakeMiss={until:frame.time+1.8,label};
    } else if (e.type==='skim' && e.slot===slot) {
      this.lakeMiss=undefined;
    } else if (e.type==='down' || e.type==='return') {
      this.hits.delete(e.slot);
      if (this.chasing===e.slot) this.chasing=-1;
      if (e.slot===slot) {
        this.reset(this.held);
        if (e.type==='down') this.loss=e.by<0 ? 'CRASH' : `DOWNED BY ${frame.pack[e.by].name}`;
      }
    } else if (e.type==='pulse' || e.type==='burst') {
      if (e.target===slot) this.hits.set(e.slot,{time:frame.time,name:frame.pack[e.slot].name});
      if (e.slot===slot && e.target>=0 && !frame.pack[slot].extracted) {
        this.streak=frame.time-this.lastHit<.55 ? this.streak+1 : 1;
        this.lastHit=frame.time;
      }
    }
  }

  get releaseChase() { return this.held && this.chasing<0; }

  attacker(frame:ClashFrame,me:Fighter) {
    if (me.dead || me.extracted) return;
    if (me.incoming) return frame.pack[me.source];
    let latest=frame.time-1.65;
    let source:Fighter|undefined;
    for (const [slot,hit] of this.hits) {
      const f=frame.pack[slot];
      if (hit.time>=latest && !f.dead && !f.extracted && f.name===hit.name) {
        source=f;
        latest=hit.time;
      }
    }
    return source;
  }

  candidate(frame:ClashFrame,me:Fighter,target?:number) {
    const attacker=this.attacker(frame,me);
    if (attacker && !attacker.dead && !attacker.shield) return attacker;
    const linedUp=target ?? rival(me,frame.pack,frame.pack.map(f=>clashPos(frame.time,f)),frame.time,frame.round);
    if (linedUp>=0) return frame.pack[linedUp];
    let best=Infinity;
    let choice:Fighter|undefined;
    for (const f of frame.pack) {
      if (f===me || f.dead || f.shield) continue;
      const range=Math.hypot(f.x-me.x,f.y-me.y,f.z-me.z);
      const score=range+420*Math.abs(bearing(me,f,frame.time,me.az).turn);
      if (score<best) {
        choice=f;
        best=score;
      }
    }
    return choice;
  }

  // Choose once per hold. A new hit shouldn't pull the player out of a turn.
  assist(frame:ClashFrame,me:Fighter,stick:Stick,held:boolean,override=false) {
    if (stick.focus!==undefined) delete stick.focus;
    if (!held || !me.arena || frame.time<0) {
      this.chasing=-1;
      this.held=false;
      return;
    }
    if (override) {
      this.held=true;
      this.chasing=-1;
      return;
    }
    if (!this.held && !me.dead) {
      this.chasing=this.candidate(frame,me)?.slot ?? -1;
      this.held=this.chasing>=0;
    }
    const f=frame.pack[this.chasing];
    if (!f || f.dead || me.dead) {
      this.chasing=-1;
      return;
    }
    const wall=passageSteering(me);
    const {turn}=bearing(me,f,frame.time,me.az);
    const range=Math.hypot(f.x-me.x,f.z-me.z);
    stick.cursor=false;
    stick.focus=f.slot;
    stick.roll=wall?.roll ?? clamp(turn*2.3,-1,1);
    stick.pitch=wall?.pitch ?? clamp(Math.atan2(f.y-me.y,Math.max(80,range)),-.85,.85);
    stick.brake ||= !!wall || (!stick.boost && (Math.abs(turn)>.95 || range<120));
  }
}
