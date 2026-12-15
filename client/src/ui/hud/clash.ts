import { Vector3, type PerspectiveCamera } from 'three';
import {
  BRIEFING_SECONDS, CROSSINGS, EXTRACTION_BONUS, HEAT_SECONDS, HIT_POINTS, RELAYS, RELAY_BONUS, UPLINK,
  LAKE_LEVEL, RESCUE_BONUS, RESCUE_HEIGHT, rescueBeacon, PASSAGES, passageAward, stageIndex, STAGES,
  SKIM_STEP, SKIM_HEIGHT, SKIM_LIMIT, skimAward, overWater, arenaSpeed,
  OUTCROPS, RECOVERY, SIGNAL_LANES, SIGNALS_REQUIRED, signalWidth, clamp, clashPos, courseDistance, rockfall, standings, station,
} from '@mach/shared';
import type { CanyonClash } from '../../flight/CanyonClash';
import { approach, heatStanding, rematchTip } from '../../flight/BreakawayLog';
import { bearing } from '../../flight/FlightCues';
import { shot } from '../../flight/Prologue';
import { controls } from '../../core/Input';
import type { Settings } from '../settings';
import { drawRouteMap, prepareRelief } from './routeMap';

const mint = '#98ffe6', amber = '#ffbd60', red = '#ff7350', white = '#fff6df';
const point = new Vector3();
const cooldown = (t: number) => t > 0 ? `${Math.ceil(t)}s` : 'RDY';
const sectors = [
  [0,'RUST NARROWS'], [11300,'MIRROR LAKE'], [13900,'RED SPAN'], [15350,'AMBER WOOD'],
  [16600,'CABLE PASS'], [17800,'BRAID RIVER'], [19300,'ICEFIELD'], [21200,'SUMMIT STATION'],
] as const;
const gates = [...RELAYS,UPLINK];

let edgeShade: HTMLCanvasElement | undefined;
function threatArc(g:CanvasRenderingContext2D,x:number,y:number,turn:number) {
  g.save();
  g.translate(x,y);
  g.rotate(turn);
  // Rear threats sit below the tail, not across the aircraft.
  g.translate(0,-18-Math.max(0,-Math.cos(turn))*(y*.59-99));
  g.beginPath();
  g.arc(0,0,81,-Math.PI/2-.33,-Math.PI/2+.33);
  g.lineWidth=8;
  g.strokeStyle='#270b0dcc';
  g.stroke();
  g.lineWidth=5;
  g.strokeStyle='#ff5235';
  g.stroke();
  g.beginPath();
  g.moveTo(0,-94);
  g.lineTo(-8,-82);
  g.lineTo(8,-82);
  g.closePath();
  g.fillStyle=red;
  g.fill();
  g.restore();
}

function shadeEdges(g:CanvasRenderingContext2D,w:number,h:number) {
  if (!edgeShade) {
    edgeShade=document.createElement('canvas');
    edgeShade.width=1;
    edgeShade.height=512;
    const strip=edgeShade.getContext('2d')!;
    const gradient=strip.createLinearGradient(0,0,0,512);
    gradient.addColorStop(0,'#060d16db');
    gradient.addColorStop(.5,'#060d1600');
    gradient.addColorStop(1,'#060d16ea');
    strip.fillStyle=gradient;
    strip.fillRect(0,0,1,512);
  }
  g.drawImage(edgeShade,0,0,1,256,0,0,w,h*.17);
  g.drawImage(edgeShade,0,256,1,256,0,h*.86,w,h*.14);
}

export function drawClash(g: CanvasRenderingContext2D, width: number, height: number, camera: PerspectiveCamera, battle: CanyonClash, hud:Settings['hud']) {
  if (battle.paused) return;
  const { time, pack, round } = battle.frame;
  const { me, finished, arena, warmup } = battle;
  if (arena) prepareRelief();
  const rank = [...pack].sort(standings);
  const stage=stageIndex(round);
  const humans = pack.filter(p => p.human).length;
  const s = Math.min(width / 920, height / 610, 1.65);
  const w = width / s, h = height / s, cx = w / 2;
  const pad = controls.device === 'gamepad';
  const standing=arena && !warmup ? heatStanding(me,rank) : undefined;
  const frontRunner=standing?.leader;
  const mouse = controls.cursor.active;
  const duration=warmup?.duration ?? HEAT_SECONDS;
  const toggle=warmup?.duel ? 'H   Back to warm-up' : 'H   Ace Duel   /   One life';
  g.save();
  g.scale(s, s);
  g.textBaseline = 'middle';
  if (finished || battle.lobby) {
    g.fillStyle = finished ? '#06111ee6' : '#06111ebd';
    g.fillRect(0, 0, w, h);
  } else if (time>=0) shadeEdges(g,w,h);
  if (battle.hurt && !finished) {
    const glow = g.createRadialGradient(cx,h/2,h*0.3,cx,h/2,w*0.52);
    glow.addColorStop(0,'#fc3e0900');
    glow.addColorStop(1,`rgba(245,52,6,${battle.hurt})`);
    g.fillStyle = glow;
    g.fillRect(0,0,w,h);
  }
  function text(label: string, x: number, y: number, size = 13, color = white, align: CanvasTextAlign = 'center', max = w * 0.94) {
    g.textAlign = align;
    g.font = size >= 19 ? `600 ${size}px Saira, Archivo, sans-serif` : `bold ${size}px "B612 Mono", monospace`;
    g.fillStyle = '#02070bcc';
    g.fillText(label,x+1,y+1,max);
    g.fillStyle = color;
    g.fillText(label,x,y,max);
  }
  if (battle.lobby) {
    const { host, countdown } = battle.lobby;
    text(`${arena ? 'BREAKAWAY CUP' : 'LAST LIGHT'}   /   ` + (battle.status === 'LIVE' ? `${humans} OF 3 PILOTS` : battle.status), cx, h/2-174, 15, mint);
    text(countdown ? `START IN   ${countdown}` : 'FLIGHT LINE', cx, h/2-124, 46);
    pack.filter(p => p.human).forEach((p,i) => text(
      `${p.name}${p === me ? '   / YOU' : ''}${p.slot === host ? '   / HOST' : ''}`,
      cx,h/2-38+i*34,17,p === me ? mint : white));
    if (!countdown) {
      text('ESC   →   Copy invite link', cx,h/2+110,16,white);
      text(host === me.slot ? 'ENTER   Start heat' : 'Waiting for host to start', cx,h/2+151,20,mint);
    }
    g.restore();
    return;
  }
  if (finished && warmup) {
    const won=warmup.finishTime>0;
    const result=me.dead ? battle.cues.loss : pack[1].dead ? 'EMBER CRASHED' : 'TIME UP';
    const best=warmup.duel && battle.bestDuel ? `    /    BEST ${battle.bestDuel.toFixed(2)}s` : '';
    text(warmup.duel ? 'ACE DUEL   /   ONE LIFE' : 'BREAKAWAY   /   SOLO WARM-UP',cx,h/2-130,14,mint);
    text(won ? 'EMBER DOWN' : result,cx,h/2-74,48);
    text(`${warmup.hits} HITS    /    ${me.points} PTS    /    ${(warmup.finishTime || time).toFixed(2)}s${best}`,cx,h/2-15,16,amber);
    text(won ? 'The full fight adds two rivals. Most points wins.' :
      warmup.duel ? `Turn with ${pad?'L3':'F'}. Press ${pad?'X':'G'} on the missile warning. Take down Ember before time runs out.` :
      `Hold ${pad?'L3':'F'} to turn toward Ember. Fire while the amber brackets are visible.`,cx,h/2+28,14);
    text('ENTER   Play Breakaway',cx,h/2+98,21,mint);
    text(`R   Retry       ${toggle}`,cx,h/2+139,14);
    g.restore();
    return;
  }
  if (finished) {
    const tie = !standings(rank[0],rank[1]);
    text(arena ? `BREAKAWAY CUP    /    ${STAGES[stage]}    /    HEAT ${stage+1} OF ${STAGES.length}` : `LAST LIGHT    /    HEAT ${round}    /    UPLINK CLOSED`, cx, h/2-193, 15, mint);
    text(!arena && !rank[0].extracted ? 'SIGNAL LOST' : tie ? 'DEAD HEAT' : rank[0] === me ? 'VICTORY' : `${rank[0].name} WINS`, cx, h/2-140, 48);
    const col = [cx-348,cx-171,cx-96,cx-16,cx+85,cx+185,cx+348];
    ['PILOT','DOWNS',arena?'SKIMS':'RELAYS',arena?'RESCUES':'SIGNALS',arena?'PASSAGES':'CLOSE PASSES',arena?'CUP PTS':'UPLINK','SCORE'].forEach((label,i) =>
      text(label,col[i],h/2-77,12,amber,i===0 ? 'left' : i===6 ? 'right' : 'center'));
    rank.forEach((p,i) => {
      const color = p === me ? mint : white;
      const y = h/2-43+i*34;
      text(p === me ? 'YOU' : p.name,col[0],y,16,color,'left',143);
      text(String(p.kills),col[1],y,16,color);
      text(String(arena ? p.skims : p.relays),col[2],y,16,color);
      text(String(p.signals),col[3],y,16,color);
      text(String(p.brushes),col[4],y,16,color);
      if (arena) text(String(p.cup),col[5],y,16,amber);
      else {
        text(p.firstOut ? `+${EXTRACTION_BONUS}` : p.extracted ? 'IN' : 'DNF',col[5],y,16,p.extracted ? color : red);
      }
      text(String(p.points),col[6],y,16,color,'right');
    });
    text(standing ? rematchTip(me,standing.gap,pad) : me.extracted && rank[0]===me && !tie ? 'DISPATCH   /   I just heard the train pull in. You brought her home. Thank you.' :
      me.extracted ? 'Highest score across the line wins' : me.signals<SIGNALS_REQUIRED ?
      'Uplink locked. Fly between the glowing columns at two relays.' : 'You missed the uplink. Cross alive to qualify.',cx,h/2+112,14,me.extracted ? white : amber);
    if (arena) {
      const top=Math.max(...pack.map(f=>f.cup));
      const winners=pack.filter(f=>f.cup===top);
      const title=winners.length>1 ? 'CUP TIED' : `${winners[0]===me?'YOU':winners[0].name}   /   CUP CHAMPION`;
      text(stage===STAGES.length-1 ? `${title}    ·    ${top} PTS` : 'CUP   /   +1 POINT PER RIVAL BEATEN',cx,h/2+149,15,amber);
      const records=battle.records;
      if (records?.heat) {
        const {heat,cup}=records;
        const stageBest=`${heat.improved?'NEW ':''}${STAGES[stage]} BEST   ${heat.score}`;
        const cupBest=cup ? `     /     ${cup.improved?'NEW ':''}CUP BEST   ${cup.score}` : '';
        text(stageBest+cupBest,cx,h/2+226,13,heat.improved || cup?.improved ? mint : white);
      }
    }
    const next=arena ? `   /   ${STAGES[stageIndex(round+1)]}` : '';
    text((battle.solo ? 'ENTER   Play again' : 'Next heat starts automatically')+next,cx,h/2+189,16,mint);
    g.restore();
    return;
  }
  if (time < 0) {
    const t = time+BRIEFING_SECONDS;
    const cut = shot(time,arena);
    const slide = clamp(cut.u*12,0,1);
    const x = 42+24*(1-slide)**2;
    const bottom = h*.88;
    g.fillStyle = '#040910';
    g.fillRect(0,0,w,h*.083);
    g.fillRect(0,bottom,w,h-bottom);
    const vignette = g.createLinearGradient(0,bottom-168,0,bottom);
    vignette.addColorStop(0,'#03071000');
    vignette.addColorStop(1,'#030710eb');
    g.fillStyle = vignette;
    g.fillRect(0,bottom-168,w,168);
    text(arena ? (cut.index%2 ? 'ECHO    /    07.4' : 'MARA    /    TOWER') : 'D U S T     /     DISPATCH   07.4',42,h*.041,12,mint,'left');
    if (battle.canSkip) text('ENTER   /   SKIP STORY',cx,h*.041,12,amber);
    text(battle.status === 'LOADING' || battle.status === 'JOINING' ? battle.status : `LAUNCH   T−${Math.ceil(-time)}`,w-42,h*.041,13,white,'right');
    text(cut.title,x,bottom-53,cut.index===0 ? 57 : 32,white,'left');
    text(cut.line,42,bottom+h*.057,17,mint,'left',w-84);
    if (time>-6) text(arena ? '78 SECONDS   /   MOST POINTS WINS' : 'MOUSE / WASD   STEER      CLICK   FIRE      SHIFT   BOOST',w-42,bottom-53,14,white,'right');
    g.fillStyle = amber;
    g.fillRect(0,bottom-3,w*t/BRIEFING_SECONDS,3);
    g.restore();
    return;
  }
  const place = rank.findIndex(p => !standings(p,me)) + 1;
  g.globalAlpha=hud.brightness;
  text(warmup ? 'TAKE DOWN EMBER' : `${place} / ${pack.length}    ${me.points} PTS`,26,31,21,white,'left');
  text(`${Math.ceil(duration-time)}s`,cx,31,23);
  const draft = me.drafting && me.reserve < 1 && !me.dead;
  const boostColor = draft ? '#79dfff' : me.reserve < .2 ? amber : mint;
  text(draft ? 'DRAFT ×2' : 'BOOST',cx-47,52,11,boostColor,'right');
  for (let i = 0; i < 4; i++) {
    const x = cx-40 + 21*i;
    g.fillStyle = '#14212b';
    g.fillRect(x,50,18,4);
    g.fillStyle = boostColor;
    g.fillRect(x,50,18*clamp(me.reserve*4-i,0,1),4);
  }
  text(`${Math.round(me.reserve * 100)}%`,cx+47,52,11,boostColor,'left');
  text(battle.status === 'LIVE' ? `LIVE  ${humans}/3 PILOTS` : battle.status,w-26,31,13,mint,'right');
  const distance = arena ? -me.z : station(time, me);
  if (standing) {
    text(standing.label,26,55,12,standing.gap>0 ? amber : mint,'left',232);
    text(standing.hint,26,75,11,white,'left',214);
  } else if (!arena) {
    const rival = rank[0] === me ? rank[1] : rank[0];
    const delta = me.points-rival.points;
    const score=me.extracted!==rival.extracted ? `${me.extracted?'YOU':rival.name} AT UPLINK`
      : delta ? `${Math.abs(delta)} PTS ${delta>0?'AHEAD OF':'BEHIND'} ${rival.name}` : 'TIED ON POINTS';
    text(score,26,75,11,standings(me,rival)<=0 ? mint : amber,'left',232);
  }
  const gate = arena ? -1 : gates.findIndex(d => distance < d);
  const ready = me.signals>=SIGNALS_REQUIRED;
  const recovery = !ready && gate===RELAYS.length && distance<RECOVERY;
  const finish = gate===RELAYS.length && !recovery;
  const gap = (recovery ? RECOVERY : gates[gate]) - distance;
  const close = gate >= 0 && gap < 860;
  const label = recovery ? 'LAST CHANCE' : finish ? 'UPLINK' : `RELAY 0${gate+1}`;
  const sector = sectors.filter(([d]) => distance >= d).at(-1)?.[1] ?? 'DUST SEA';
  text(standing ? `SECTOR  /  ${sector}` : sector,w-26,76,11,white,'right');
  if (warmup) {
    text('R   RETRY    /    ENTER   PLAY',w-26,54,11,amber,'right');
    text(toggle.toUpperCase(),w-26,99,11,mint,'right');
  }
  else if (arena) text(`HEAT ${stage+1}/${STAGES.length}  ${STAGES[stage]}   /   ${me.cup} CUP PTS`,w-26,54,11,amber,'right',260);
  if (gate >= 0) {
    const meters = gap < 1000 ? `${Math.ceil(gap)} M` : `${(gap/1000).toFixed(1)} KM`;
    const prize = recovery ? 'RESTORE LINK' : finish && !ready ? 'LOCKED' :
      battle.frame.claimed & (1<<gate) ? finish ? 'CROSS ALIVE' : 'TAKE SIGNAL' :
      `FIRST +${finish ? EXTRACTION_BONUS : RELAY_BONUS}`;
    text(`${label}   /   ${meters}   /   ${prize}`,cx,h-(time<7 ? 90 : 63),close ? 16 : 12,close ? amber : white);
  }
  if (!arena) text(`SIGNAL   ${Math.min(me.signals,2)} / 2`,w-26,97,12,ready ? mint : amber,'right');
  g.fillStyle = '#152133';
  g.fillRect(0,0,w,3);
  const progress = (d:number) => w*clamp((d-courseDistance(0))/(UPLINK-courseDistance(0)),0,1);
  g.fillStyle = mint;
  g.fillRect(0,0,arena ? w*time/duration : progress(distance),3);
  g.fillStyle = amber;
  if (!arena) for (const d of RELAYS) g.fillRect(progress(d)-2,0,4,7);
  const crossing = arena ? undefined : CROSSINGS.find(({d}) => d > distance && d-distance < 430);
  const cliff = arena ? undefined : OUTCROPS.find(({d}) => d > distance && d-distance < 540 && (gate<0 || finish || d-distance < gap));
  if (!arena && !me.dead && !cliff && !crossing && distance >= 11800 && distance < 15000) {
    const exit = distance > 14760 && me.lift < -36;
    const hint = exit ? (pad ? 'STICK UP   /   CLIMB' : 'W   /   CLIMB') :
      me.skim > 0 ? 'SKIMMING   +15 / s' : `${pad ? 'STICK DOWN' : 'S'}   SKIM   +15 / s`;
    text(hint,w-26,55,11,exit ? amber : me.skim > 0 ? mint : white,'right');
  }

  const target = battle.target;
  const attacker=battle.cues.attacker(battle.frame,me);
  const chase=pack[battle.cues.chasing];
  const chaseEnded=battle.cues.releaseChase;
  const chaseKey=pad ? 'L3' : 'F';
  const hitAge=time-battle.cues.lastHit;
  const leader = pack.filter(p => !p.dead && !p.extracted).sort((a,b) => b.ahead - a.ahead)[0];
  if (arena) {
    if (warmup) text(`${warmup.hits} HITS   /   EMBER HULL ${pack[1].hp}`,26,55,11,mint,'left');
    const rx=w-82, ry=h-153;
    if (hud.radar) {
      g.fillStyle='#041521aa';
      g.strokeStyle='#98ffe68c';
      g.lineWidth=1;
      g.beginPath();
      g.arc(rx,ry,54,0,2*Math.PI);
      g.fill();
      g.stroke();
      g.beginPath();
      g.moveTo(rx-28,ry-46);
      g.lineTo(rx,ry);
      g.lineTo(rx+28,ry-46);
      g.stroke();
      text('▲',rx,ry,12,mint);
    }
    text(`${pad ? 'VIEW' : 'T'}   HOLD MAP`,rx,h-84,11,mint);
    g.strokeStyle='#98ffe68c';
    g.beginPath();
    g.arc(cx,h/2,4,0,Math.PI*2);
    g.stroke();
    const beacon=rescueBeacon(time,round,battle.frame.claimed);
    let closest=1250;
    let route:string|undefined;
    for (const [i,p] of PASSAGES.entries()) {
      if (me.dead || me.passages & (1<<i)) continue;
      const dx=p.x-me.x,dz=p.z-me.z;
      const range=Math.hypot(dx,dz,p.y-me.y);
      if (hud.radar && range<1400) {
        const angle=Math.atan2(dx,-dz)-me.az;
        const r=clamp(Math.hypot(dx,dz)/28,8,50);
        const x=rx+r*Math.sin(angle),y=ry-r*Math.cos(angle);
        g.beginPath();
        g.arc(x,y,4,Math.PI,2*Math.PI);
        g.strokeStyle=mint;
        g.lineWidth=1.4;
        g.stroke();
      }
      if (range>=closest || Math.abs(dx*p.sin-dz*p.cos)<.76*range) continue;
      point.set(p.x,p.y,p.z).project(camera);
      if (point.z<=0 || point.z>=1 || Math.abs(point.x)>.74 || Math.abs(point.y)>.56) continue;
      closest=range;
      route=`${p.name}   /   FLY THROUGH +${passageAward(me.chain+1)}`;
    }
    if (battle.pin>=0 && !me.dead && !me.incoming) {
      const p=PASSAGES[battle.pin];
      const {x,y,z,turn,inside,range}=approach(me,battle.pin);
      const bearing=Math.abs(turn)<.08 ? 'AHEAD' : turn<0 ? '‹ LEFT' : 'RIGHT ›';
      const distance=range<1000 ? `${Math.ceil(range)} M` : `${(range/1000).toFixed(1)} KM`;
      const award=me.shield ? 'SHIELDED' : `+${passageAward(me.chain+1)}`;
      text(`${p.name}   /   ${inside?'EXIT':'ENTRY'}   ${award}`,w-26,98,12,amber,'right');
      text(`${bearing}   ${distance}   ALT ${p.y} M`,w-26,116,11,white,'right');
      point.set(x,y,z).project(camera);
      if (point.z>0 && point.z<1 && Math.abs(point.x)<.92 && Math.abs(point.y)<.58) {
        const px=(1+point.x)*cx,py=(1-point.y)*h/2;
        g.beginPath();
        g.arc(px,py,10,Math.PI,2*Math.PI);
        g.lineWidth=2;
        g.strokeStyle=amber;
        g.stroke();
      }
    } else if (route && !warmup && !me.incoming && !me.shield) text(route,w-26,98,11,mint,'right');
    if (beacon && !me.dead) {
      const angle=Math.atan2(beacon.x-me.x,me.z-beacon.z)-me.az;
      const range=Math.hypot(beacon.x-me.x,me.z-beacon.z);
      const radius=clamp(range/28,7,50);
      const color='#75edff';
      if (hud.radar) text('◆',rx+radius*Math.sin(angle),ry-radius*Math.cos(angle),14,color);
      const direction=Math.cos(angle)>.94 ? me.y>RESCUE_HEIGHT ? 'DIVE' : 'AHEAD' : Math.sin(angle)>0 ? 'RIGHT  ›' : '‹  LEFT';
      const meters=range>999 ? `${(range/1000).toFixed(1)} KM` : `${Math.ceil(range)} M`;
      if (!attacker && !chase && !chaseEnded) {
        text(`SOS   /   ${beacon.name}    ${meters}    ${direction}    ${Math.ceil(beacon.end-time)}s`,cx,h-76,13,color);
        text(`FLY LOW OVER RED SMOKE   +${RESCUE_BONUS}   /   FULL BOOST`,cx,h-56,11);
      }
      point.set(beacon.x,LAKE_LEVEL+45,beacon.z).project(camera);
      if (point.z>0 && point.z<1 && Math.abs(point.x)<.96 && Math.abs(point.y)<.62) {
        text('◆ SOS',(1+point.x)*cx,(1-point.y)*h/2,12,color);
      }
    }
    const guide=chase ?? battle.cues.candidate(battle.frame,me,target);
    // Draw the leader above ordinary blips, but never cover the incoming threat.
    const priority=(f:typeof me)=>f===attacker ? 2 : f===frontRunner ? 1 : 0;
    for (const f of rank.sort((a,b)=>priority(a)-priority(b))) {
      if (f===me || f.dead) continue;
      const angle=Math.atan2(f.x-me.x,me.z-f.z)-me.az;
      const range=Math.hypot(f.x-me.x,f.z-me.z);
      const r=clamp(range/28,7,50);
      const color=f===attacker ? red : f.slot===target ? amber : f===chase ? mint : white;
      if (hud.radar) {
        g.fillStyle=color;
        g.beginPath();
        const x=rx+r*Math.sin(angle), y=ry-r*Math.cos(angle);
        if (f===frontRunner) {
          g.fillStyle='#081422';
          g.fillRect(x-6.5,y-6.5,13,13);
          g.strokeStyle=color;
          g.lineWidth=1.6;
          g.strokeRect(x-5,y-5,10,10);
          g.fillStyle=color;
          g.rect(x-2,y-2,4,4);
        } else g.arc(x,y,3.3,0,Math.PI*2);
        g.fill();
        if (f===attacker) {
          g.beginPath();
          g.arc(x,y,f===frontRunner ? 9 : 6,0,Math.PI*2);
          g.strokeStyle=red;
          g.lineWidth=1.7;
          g.stroke();
        }
      }
      if (f.slot===target) continue;
      point.set(f.x,f.y,f.z).project(camera);
      if (point.z>=0 && point.z<1 && Math.abs(point.x)<.94 && Math.abs(point.y)<.69) {
        const mark=f===frontRunner ? '■ #1' : f===attacker ? '▼' : '◇';
        text(`${mark}  ${Math.round(Math.hypot(range,f.y-me.y))} M`,(1+point.x)*cx,(1-point.y)*h/2-16,11,color);
      }
    }
    if (warmup && time===0 && !controls.routeMap) {
      g.fillStyle='#06111edb';
      g.fillRect(cx-202,h-105,404,61);
      text(`HOLD ${chaseKey} TO CHASE EMBER`,cx,h-85,19,mint);
      text(warmup.duel ? `One life. Press ${pad?'X':'G'} on the missile warning.` :
        pad ? 'Or steer with the left stick to start' : 'Or steer with WASD to start',cx,h-60,12);
    } else if (!me.dead && !controls.routeMap && (!(beacon || me.skim) || attacker || chase || chaseEnded) && !warmup?.finishTime) {
      const readyToFire=target>=0 && hitAge>.55 && !me.hot && !me.incoming;
      const prompt=chaseEnded ? `RELEASE, THEN HOLD ${chaseKey} TO CHASE AGAIN`
        : chase ? `CHASING   ${chase.name}   /   RELEASE ${chaseKey} TO STEER`
        : me.incoming || me.hot ? ''
        : attacker && attacker===guide ? `HOLD ${chaseKey}   /   CHASE ATTACKER`
        : readyToFire && (warmup || time<9) ? `AMBER BRACKETS   /   HOLD ${pad?'A':'CLICK OR SPACE'}`
        : target<0 && battle.pin<0 && guide ? `HOLD ${chaseKey}   /   CHASE A RIVAL`
        : '';
      if (chase && readyToFire) text(`HOLD ${pad?'A':'CLICK OR SPACE'}   /   SCORE HITS`,cx,h-83,13,amber);
      if (chase && target<0 && !me.hot && !me.incoming) text('WAIT FOR AMBER BRACKETS',cx,h-83,12,white);
      if (prompt) text(prompt,cx,h-62,14,chase || attacker || target<0 ? mint : amber);
    }
    const blue='#75edff';
    const lakeHint=battle.cues.lakeHint(time);
    const lakeHUD=!warmup && !me.dead && !controls.routeMap;
    if (lakeHUD && me.skim>0) {
      const award=skimAward(me.skim);
      const up=pad ? 'STICK UP' : mouse ? controls.settings.invertMouseY ? 'MOUSE DOWN' : 'MOUSE UP' : 'W';
      const look=arenaSpeed(me)*1.25;
      const shore=!overWater(me.x+Math.sin(me.az)*look,me.z-Math.cos(me.az)*look);
      const action=me.y>SKIM_HEIGHT ? 'KEEP CLIMBING' : shore ? 'PULL UP NOW' : 'PULL UP';
      const hint=award ? `${up}  ${action} +${award}` : `SKIM  ${Math.floor(me.skim)} / ${SKIM_STEP} M`;
      text(hint,26,100,12,shore && award ? amber : blue,'left',212);
      for (let i=0;i<3;i++) {
        g.fillStyle='#152133';
        g.fillRect(26+i*58,112,54,4);
        g.fillStyle=blue;
        g.fillRect(26+i*58,112,54*clamp(me.skim/SKIM_STEP-i,0,1),4);
      }
    } else if (lakeHUD && lakeHint) {
      text(lakeHint,26,100,12,amber,'left',212);
    } else if (lakeHUD && !attacker && !chase && !me.shield && battle.pin<0) {
      if (me.skims===SKIM_LIMIT && me.y<=SKIM_HEIGHT && overWater(me.x,me.z))
        text('LAKE RUNS COMPLETE',26,100,12,blue,'left');
      else if (stage===0 && time<3 && !me.skims && overWater(me.x+300*Math.sin(me.az),me.z-300*Math.cos(me.az))) {
        const dive=pad ? 'STICK DOWN' : mouse ? controls.settings.invertMouseY ? 'MOUSE UP' : 'MOUSE DOWN' : 'S';
        text(`${dive}   DIVE TO SKIM`,26,100,12,blue,'left',212);
      }
    }
    if (!attacker && !me.dead && target<0 && guide) {
      const {turn}=bearing(me,guide,time,me.az);
      const elevation=Math.atan2(guide.y-me.y,Math.hypot(guide.x-me.x,guide.z-me.z))-me.el;
      const name=chase?.name ?? 'RIVAL';
      if (Math.abs(turn)>.85) text(turn<0 ? `‹  ${name}` : `${name}  ›`,turn<0 ? 24 : w-24,h*.48,13,white,turn<0?'left':'right',145);
      else if (Math.abs(elevation)>.54) text(`${elevation>0?'▲':'▼'}  ${name}`,cx,elevation>0 ? 121 : h-148,13,white);
    }
  } else if (!me.dead && !me.extracted && leader) {
    const gap = Math.ceil(leader.ahead - me.ahead);
    text(gap ? `${gap} M TO LEAD` : 'LEADING   +45 / 2s',26,55,11,gap ? white : mint,'left');
  }
  const hazards = arena ? [] : rockfall(time);
  const danger = hazards.find(r => {
    const gap = -r.pos[2] - station(time, me);
    return gap > 0 && gap < 255 && r.pos[1] > 75;
  });
  const dx = (cliff?.lane ?? 0)-me.side, dy = (cliff?.lift ?? 0)-me.lift;
  const move = crossing?.move ?? (Math.abs(dx)>Math.abs(dy) ? dx>0 ? 'RIGHT' : 'LEFT' : dy>0 ? 'CLIMB' : 'DIVE');
  const key = pad || mouse ? '' : { CLIMB:'W  ', DIVE:'S  ', RIGHT:'D  ', LEFT:'A  ' }[move];
  const safe = cliff ? Math.max(Math.abs(dx),Math.abs(dy)) < 16 :
    move === 'CLIMB' ? me.lift > 21 : move === 'DIVE' ? me.lift < -28 : me.side > 48;
  const obstacle = cliff ?? crossing;
  const steer = !finish && gate>=0 && gap<550;
  const offset = SIGNAL_LANES[gate]-me.side;
  const linedUp = Math.abs(offset)<signalWidth(gate)-4;
  const direction = offset>0 ? (pad || mouse ? 'RIGHT' : 'D   RIGHT') : (pad || mouse ? 'LEFT' : 'A   LEFT');
  if (mouse && !me.dead && !me.extracted) {
    const x = controls.cursor.x*w, y=controls.cursor.y*h;
    const scale = .0022/controls.settings.mouseSensitivity/2.6;
    const goalX = cliff?.lane ?? (crossing ? crossing.move==='RIGHT' ? 64 : 0 : steer ? SIGNAL_LANES[gate] : undefined);
    const goalY = cliff?.lift ?? (crossing?.move==='CLIMB' ? 39 : crossing?.move==='DIVE' ? -40 : 0);
    if (goalX!==undefined) {
      const gx = clamp(cx+w*scale*goalX/126,24,w-24);
      const gy = clamp(h*(.5+(controls.settings.invertMouseY ? 1 : -1)*scale*goalY/106),110,h-100);
      g.lineWidth=2;
      g.strokeStyle=(obstacle ? safe : linedUp) ? mint : amber;
      g.beginPath();
      g.arc(gx,gy,19,0,2*Math.PI);
      g.stroke();
      text('STEER',gx,gy+31,10,g.strokeStyle);
    }
    g.strokeStyle=white;
    g.lineWidth=1.5;
    g.beginPath();
    g.arc(x,y,8,0,2*Math.PI);
    g.stroke();
  }
  const alert = me.extracted ? 'UPLINK SECURED' : !arena && distance >= UPLINK ? 'UPLINK MISSED' :
    me.dead ? `${battle.cues.loss || 'DOWN'}   /   REJOINING  ${me.dead.toFixed(1)}`
    : me.incoming ? me.flare ? me.reserve>=.25 ? `${pad ? 'LB / RB' : 'Q / E'}   ROLL` : 'INCOMING' : `${pad ? 'X' : 'G'}   FLARES NOW`
    : danger ? `ROCKFALL   /   BREAK ${danger.side < 0 ? 'RIGHT' : 'LEFT'}`
    : obstacle ? `${obstacle.name}   /   ${safe ? 'ON COURSE' : key+move}`
    : steer ? `${recovery ? 'RECOVERY' : 'SIGNAL'}   /   ${linedUp ? 'HOLD LINE' : direction}`
    : me.hot ? arena ? 'COOLING   /   RELEASE FIRE TO COOL FASTER' : me.heat === 1 ? `RELEASE ${pad ? 'A' : 'SPACE'} TO COOL` : 'COOLING'
    : me.reserve === 0 ? `RELEASE ${pad ? 'RT' : 'SHIFT'} TO RECHARGE` : '';
  if (alert) text(alert,cx,80,19,me.incoming || danger || (obstacle ? !safe : steer && !linedUp) ? amber : mint);
  else if (!arena && !me.dead && me.reserve < .7 && !draft && leader && leader.ahead > me.ahead + 24 && time < 16)
    text('Line up behind a rival for 2× recharge',cx,80,12,white);
  if (!arena && target < 0 && !me.dead) {
    // One small cue for where to steer when no rival is in the firing lane.
    const chase = pack.filter(f => !f.dead && !f.shield && !f.extracted && f.ahead > me.ahead + 12)
      .sort((a,b) => a.ahead - b.ahead)[0];
    if (chase) {
      point.fromArray(clashPos(time, chase)).project(camera);
      const x = clamp((1 + point.x) * cx, 35, w-35);
      const y = clamp((1 - point.y) * h/2 - 22, 94, h-102);
      g.beginPath();
      g.moveTo(x-6,y-4);
      g.lineTo(x,y);
      g.lineTo(x+6,y-4);
      g.lineWidth = 2;
      g.strokeStyle = white;
      g.stroke();
    }
  }
  for (const f of pack) {
    if (f.slot !== target || me.dead) continue;
    point.fromArray(clashPos(time, f)).project(camera);
    if (point.z < -1 || point.z > 1 || Math.abs(point.x)>1 || Math.abs(point.y)>0.86) continue;
    const x = (1 + point.x) * cx, y = (1 - point.y) * h/2;
    const r = arena ? clamp(7200/Math.hypot(f.x-me.x,f.y-me.y,f.z-me.z),16,41) : clamp(2200 / (f.ahead-me.ahead+38),15,41);
    const color = amber;
    g.lineWidth = 2;
    g.strokeStyle = color;
    g.beginPath();
    for (const sx of [-1,1]) for (const sy of [-1,1]) {
      g.moveTo(x+sx*r*0.5, y+sy*r*0.74);
      g.lineTo(x+sx*r, y+sy*r*0.74);
      g.lineTo(x+sx*r, y+sy*r*0.34);
    }
    g.stroke();
    if (hud.names) text(f===frontRunner ? `■ #1  ${f.name}` : f.name,x,y-r-13,11,color,'center',135);
    g.fillStyle = '#11191dcc';
    g.fillRect(x-23,y-r-3,46,4);
    g.fillStyle = color;
    g.fillRect(x-23,y-r-3,46*f.hp/100,4);
  }
  if (!me.dead && hitAge<.55) {
    g.save();
    g.translate(cx,h/2);
    g.globalAlpha*=clamp((.55-hitAge)*5,0,1);
    if (hitAge<.15) {
      g.beginPath();
      for (const sign of [-1,1]) for (const up of [-1,1]) {
        g.moveTo(sign*8,up*8);
        g.lineTo(sign*14,up*14);
      }
      g.strokeStyle=white;
      g.lineWidth=2;
      g.stroke();
    }
    text(`+${battle.cues.streak*HIT_POINTS}`,25,-16-12*hitAge,16,mint,'left');
    g.restore();
  }
  if (attacker) {
    const {turn,label}=bearing(me,attacker,time,-battle.heading);
    threatArc(g,cx,h/2,turn);
    const y=alert ? 110 : 83;
    g.fillStyle='#210c11e6';
    g.fillRect(cx-148,y-13,296,26);
    text(`${me.incoming?'MISSILE':'HIT'}   /   ${attacker.name}   ·   ${label}`,cx,y,14,red,'center',280);
  }
  if (battle.flash && !me.dead) text(battle.message,cx,attacker ? 144 : h*0.76,22,white);
  const hp = me.hp <= 35 ? red : mint;
  text(`HULL   ${me.hp}`,26,h-40,13,hp,'left');
  text(`${pad ? 'LB / RB' : 'Q / E'}   ROLL`,26,h-61,11,me.reserve>=.25 && !me.spin ? mint : amber,'left');
  text(`HEAT   ${Math.round(me.heat*100)}%`,w-26,h-40,13,me.hot ? red : white,'right');
  g.fillStyle = hp;
  g.fillRect(26,h-25,1.25*me.hp,3);
  g.fillStyle = me.hot ? red : amber;
  g.fillRect(w-26-125*me.heat,h-25,125*me.heat,3);
  text(`${pad ? 'B' : 'M'}  MISSILE ${cooldown(me.seeker)}     ${pad ? 'X' : 'G'}  FLARES ${cooldown(me.flare)}`,cx,h-32,12,mint);
  if (!arena && time < 7) text(pad ? 'STICK  Steer      A  Fire      RT  Boost      LT  Brake' :
    `MOUSE / WASD  Steer     CLICK / SPACE  Fire     SHIFT  Boost     X  Brake     ESC  ${battle.solo ? 'Pause' : 'Invite'}`,cx,h-63,13);
  if (arena && controls.routeMap) {
    g.globalAlpha=1;
    drawRouteMap(g,h,battle.frame,me,battle.pin,pad);
  }
  g.restore();
}
