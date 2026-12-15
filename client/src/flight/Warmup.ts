import { BEACONS, Clash, idle, type Fighter, type Stick } from '@mach/shared';

/** A local sparring partner. The room and Cup never use these rules. */
export class Warmup extends Clash {
  hits=0;
  finishTime=0;

  constructor() {
    super(true);
    this.pack.length=2;
    this.claimed=(1<<BEACONS.length)-1;
    Object.assign(this.pack[1],{x:55,y:345,z:-12420});
  }

  protected override botInput(f:Fighter) {
    if (this.time<4) return {...idle(),roll:.045,pitch:.04};
    const stick=super.botInput(f);
    stick.missile=false;
    stick.fire &&= this.time>10 && this.time%5<1.2;
    return stick;
  }

  protected override lakeRun() {}

  override step(inputs:Map<number,Stick>,dt:number) {
    if (this.finished) return;
    const before=this.events.length;
    super.step(inputs,dt);
    for (let i=before;i<this.events.length;i++) {
      const e=this.events[i];
      if ((e.type==='pulse' || e.type==='burst') && e.slot===0 && e.target===1) this.hits++;
      if (e.type==='down' && e.by===0) this.finishTime=this.time;
    }
  }

  override get finished() {
    return super.finished || (this.finishTime>0 && this.time>=this.finishTime+1.2);
  }
}
