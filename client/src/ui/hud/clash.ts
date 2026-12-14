import { Vector3, type PerspectiveCamera } from 'three';
import { clamp, clashPos, HEAT_SECONDS, rockfall, station } from '@mach/shared';
import type { CanyonClash } from '../../flight/CanyonClash';
import { controls } from '../../core/Input';

const mint = '#98ffe6', amber = '#ffbd60', red = '#ff7350', white = '#fff6df';
const point = new Vector3();
const ready = (t: number) => t > 0 ? `${Math.ceil(t)}s` : 'RDY';

export function drawClash(g: CanvasRenderingContext2D, width: number, height: number, camera: PerspectiveCamera, battle: CanyonClash) {
  if (battle.paused) return;
  const { time, pack, round } = battle.frame;
  const { me, finished } = battle;
  const rank = [...pack].sort((a,b) => b.points - a.points);
  const humans = pack.filter(p => p.human).length;
  const s = Math.min(width / 920, height / 610, 1.65);
  const w = width / s, h = height / s, cx = w / 2;
  const pad = controls.device === 'gamepad';
  g.save();
  g.scale(s, s);
  g.textBaseline = 'middle';
  const shade = g.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(0, '#060d16db');
  shade.addColorStop(0.17, '#060d1600');
  shade.addColorStop(0.86, '#060d1600');
  shade.addColorStop(1, '#060d16ea');
  g.fillStyle = finished ? '#06111ee6' : battle.lobby ? '#06111ebd' : shade;
  if (finished || battle.lobby) g.fillRect(0, 0, w, h);
  else {
    g.fillRect(0, 0, w, h*.17);
    g.fillRect(0, h*.86, w, h*.14);
  }
  if (battle.hurt && !finished) {
    const glow = g.createRadialGradient(cx,h/2,h*0.3,cx,h/2,w*0.52);
    glow.addColorStop(0,'#fc3e0900');
    glow.addColorStop(1,`rgba(245,52,6,${battle.hurt})`);
    g.fillStyle = glow;
    g.fillRect(0,0,w,h);
  }
  g.shadowBlur = 4;
  g.shadowColor = '#02070b';
  function text(label: string, x: number, y: number, size = 13, color = white, align: CanvasTextAlign = 'center', max = w * 0.94) {
    g.textAlign = align;
    g.font = size >= 19 ? `600 ${size}px Saira, Archivo, sans-serif` : `bold ${size}px "B612 Mono", monospace`;
    g.fillStyle = color;
    g.fillText(label,x,y,max);
  }
  if (battle.lobby) {
    const { host, countdown } = battle.lobby;
    text('PRIVATE CLASH   /   ' + (battle.status === 'LIVE' ? `${humans} OF 3 PILOTS` : battle.status), cx, h/2-174, 15, mint);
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
  if (finished) {
    const tie = rank[0].points === rank[1].points;
    text(`CANYON CLASH    /    HEAT ${round}`, cx, h/2-180, 15, mint);
    text(tie ? 'DEAD HEAT' : rank[0] === me ? 'VICTORY' : `${rank[0].name} WINS`, cx, h/2-125, 48);
    rank.forEach((p,i) => text(`${p === me ? 'YOU' : p.name}    ${p.kills} DOWN    ${p.points} PTS`, cx,h/2-46+i*34,17,p === me ? mint : white));
    text(battle.solo ? 'ENTER   Race again' : 'Next heat starts automatically',cx,h/2+144,16,mint);
    g.restore();
    return;
  }
  const place = rank.findIndex(p => p.points === me.points) + 1;
  text(`${place} / ${pack.length}    ${me.points} PTS`,26,31,21,white,'left');
  text(`${Math.ceil(HEAT_SECONDS-time)}s`,cx,31,23);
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
  const distance = station(time, me);
  if (!me.dead && distance >= 11800 && distance < 15000) {
    const exit = distance > 14760 && me.lift < -36;
    const hint = exit ? (pad ? 'STICK UP   /   CLIMB' : 'W   /   CLIMB') :
      me.skim > 0 ? 'SKIMMING   +15 / s' : `${pad ? 'STICK DOWN' : 'S'}   SKIM   +15 / s`;
    text(hint,w-26,55,11,exit ? amber : me.skim > 0 ? mint : white,'right');
  }

  const target = battle.target;
  const leader = pack.filter(p => !p.dead).sort((a,b) => b.ahead - a.ahead)[0];
  if (!me.dead && leader) {
    const gap = Math.ceil(leader.ahead - me.ahead);
    text(gap ? `${gap} M TO LEAD` : 'LEADING   +45 / 2s',26,55,11,gap ? white : mint,'left');
  }
  const hazards = rockfall(time);
  const danger = hazards.find(r => {
    const gap = -r.pos[2] - station(time, me);
    return gap > 0 && gap < 255 && r.pos[1] > 75;
  });
  const alert = me.dead ? `REJOINING  ${me.dead.toFixed(1)}`
    : me.incoming ? me.flare ? 'INCOMING' : `${pad ? 'X' : 'G'}   FLARES NOW`
    : danger ? `ROCKFALL   /   BREAK ${danger.side < 0 ? 'RIGHT' : 'LEFT'}`
    : me.hot ? me.heat === 1 ? `RELEASE ${pad ? 'A' : 'SPACE'} TO COOL` : 'COOLING'
    : me.reserve === 0 ? `RELEASE ${pad ? 'RT' : 'SHIFT'} TO RECHARGE` : '';
  if (alert) text(alert,cx,80,19,me.incoming || danger ? amber : mint);
  else if (!me.dead && me.reserve < .7 && !draft && leader && leader.ahead > me.ahead + 24 && time < 16)
    text('Line up behind a rival for 2× recharge',cx,80,12,white);
  if (target < 0 && !me.dead) {
    // One small cue for where to steer when no rival is in the firing lane.
    const chase = pack.filter(f => !f.dead && !f.shield && f.ahead > me.ahead + 12)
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
    const r = clamp(2200 / (f.ahead-me.ahead+38),15,41);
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
    text(f.name,x,y-r-13,11,color,'center',110);
    g.fillStyle = '#11191dcc';
    g.fillRect(x-23,y-r-3,46,4);
    g.fillStyle = color;
    g.fillRect(x-23,y-r-3,46*f.hp/100,4);
  }
  if (battle.flash) text(battle.message,cx,h*0.76,22,white);
  const hp = me.hp <= 35 ? red : mint;
  text(`HULL   ${me.hp}`,26,h-40,13,hp,'left');
  text(`HEAT   ${Math.round(me.heat*100)}%`,w-26,h-40,13,me.hot ? red : white,'right');
  g.fillStyle = hp;
  g.fillRect(26,h-25,1.25*me.hp,3);
  g.fillStyle = me.hot ? red : amber;
  g.fillRect(w-26-125*me.heat,h-25,125*me.heat,3);
  text(`${pad ? 'B' : 'M'}  MISSILE ${ready(me.seeker)}     ${pad ? 'X' : 'G'}  FLARES ${ready(me.flare)}`,cx,h-32,12,mint);
  if (time < 7) text(pad ? 'STICK  Steer      A  Fire      RT  Boost      LT  Brake' :
    `WASD  Steer     SPACE  Fire     SHIFT  Boost     X  Brake     ESC  ${battle.solo ? 'Pause' : 'Invite'}`,cx,h-63,13);
  g.restore();
}
