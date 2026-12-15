import { PASSAGES, passageAward, LAKE_LEVEL, clamp, heightAt, rescueBeacon, type ClashFrame, type Fighter } from '@mach/shared';

const width=320, height=380, scale=.046;
const centerX=300, centerZ=-15000;
const xAt=(x:number)=>width/2+scale*(x-centerX);
const yAt=(z:number)=>height/2+scale*(z-centerZ);
const mint='#98ffe6', gold='#ffbd60', blue='#75edff';
let relief:HTMLCanvasElement | undefined;
let row=0;

// Sample a few rows of the installed terrain grid per frame, never a whole map on keydown.
export function prepareRelief() {
  if (!relief) {
    relief=document.createElement('canvas');
    relief.width=width/2;
    relief.height=height/2;
  }
  const count=Math.min(5,relief.height-row);
  if (!count) return;
  const g=relief.getContext('2d')!;
  const strip=g.createImageData(relief.width,count);
  for (let j=0;j<count;j++) {
    const z=centerZ+((row+j)*2+1-height/2)/scale;
    let previous=heightAt(centerX-width/2/scale,z);
    for (let i=0;i<relief.width;i++) {
      const h=heightAt(centerX+(i*2+1-width/2)/scale,z);
      const light=clamp(.045*h+.62*(h-previous),-14,105);
      const lake=Math.abs(h-LAKE_LEVEL)<.35;
      const k=4*(j*relief.width+i);
      strip.data[k]=lake ? 12 : 27+light;
      strip.data[k+1]=lake ? 95 : 48+.92*light;
      strip.data[k+2]=lake ? 124 : 51+.8*light;
      strip.data[k+3]=255;
      previous=h;
    }
  }
  g.putImageData(strip,0,row);
  row+=count;
}

export function drawRouteMap(g:CanvasRenderingContext2D,h:number,frame:ClashFrame,me:Fighter,pin:number,pad:boolean) {
  g.save();
  g.translate(26,(h-height)/2);
  g.fillStyle='#05141ff5';
  g.fillRect(-6,-23,width+12,height+47);
  if (relief) g.drawImage(relief,0,0,width,height);
  g.lineWidth=1;
  g.strokeStyle='#dbf9fa29';
  g.beginPath();
  for (let i=-4;i<=4;i++) {
    const x=xAt(i*1000),y=yAt(centerZ+1000*i);
    if (x>=0 && x<=width) { g.moveTo(x,0); g.lineTo(x,height); }
    g.moveTo(0,y); g.lineTo(width,y);
  }
  g.stroke();
  g.font='bold 11px "B612 Mono", monospace';
  function label(text:string,x:number,y:number,color:string,right=false) {
    g.textAlign=right ? 'right' : 'left';
    g.fillStyle='#03101b';
    g.fillText(text,x+1,y+1);
    g.fillStyle=color;
    g.fillText(text,x,y);
  }
  label(pad ? 'D-PAD ‹ ›   PIN' : '1–8 PIN   /   0 CLEAR',0,-11,mint);
  label('1 KM GRID   N ↑',width,-11,'#fff6df',true);
  label(me.brushes===PASSAGES.length ? 'ALL CLEARED' : `CHAIN ${me.chain}   /   NEXT +${passageAward(me.chain+1)}`,0,height+12,mint);
  label(`ALT ${Math.round(me.y)} M`,width,height+12,gold,true);
  for (const [i,p] of PASSAGES.entries()) {
    const x=xAt(p.x),y=yAt(p.z);
    const done=me.passages & (1<<i);
    const color=done ? '#a1acaa' : pin===i ? gold : mint;
    if (pin===i) {
      g.beginPath();
      g.arc(x,y,10,0,2*Math.PI);
      g.strokeStyle=gold;
      g.stroke();
    }
    const left=x<width/2;
    const length=Math.max(8,p.depth*scale);
    g.strokeStyle=color;
    g.lineWidth=2;
    g.beginPath();
    g.moveTo(x-length*p.sin,y+length*p.cos);
    g.lineTo(x+length*p.sin,y-length*p.cos);
    g.stroke();
    const tx=x+(left ? -11 : 11);
    label(`${i+1} ${p.name}`,tx,y-6,color,left);
    label(done ? 'CLEARED' : `${p.y} M`,tx,y+7,done ? color : '#fff6df',left);
  }
  const beacon=rescueBeacon(frame.time,frame.round,frame.claimed);
  if (beacon) {
    const x=xAt(beacon.x),y=yAt(beacon.z);
    g.fillStyle=blue;
    g.beginPath();
    g.arc(x,y,5,0,Math.PI*2);
    g.fill();
    label('◆ SOS',0,height-11,blue);
  }
  for (const f of [...frame.pack.filter(p=>p!==me),me]) {
    if (f.dead) continue;
    const x=xAt(f.x),y=yAt(f.z);
    const outside=x<8 || x>width-8 || y<8 || y>height-8;
    if (outside && f!==me) continue;
    if (outside) label('YOU OFF MAP',width-7,height-11,gold,true);
    g.save();
    g.translate(clamp(x,8,width-8),clamp(y,8,height-8));
    g.rotate(f.az);
    g.scale(f===me ? 1 : .7,f===me ? 1 : .7);
    g.fillStyle=f===me ? gold : '#ff7350';
    g.strokeStyle='#04111a';
    g.lineWidth=2;
    g.beginPath();
    g.moveTo(0,-10);
    g.lineTo(-7,7);
    g.lineTo(0,4);
    g.lineTo(7,7);
    g.closePath();
    g.stroke();
    g.fill();
    g.restore();
  }
  g.restore();
}
