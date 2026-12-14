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
  g.fillStyle = finished ? '#06111ee6' : shade;
  g.fillRect(0, 0, w, h);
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
  text(battle.status === 'LIVE' ? `LIVE  ${humans}/3 PILOTS` : battle.status,w-26,31,13,mint,'right');

  const target = battle.target;
  const hazards = rockfall(time);
  const danger = hazards.find(r => {
    const gap = -r.pos[2] - station(time, me);
    return gap > 0 && gap < 255 && r.pos[1] > 75;
  });
  const alert = me.dead ? `REJOINING  ${me.dead.toFixed(1)}`
    : me.incoming ? me.flare ? 'INCOMING' : `${pad ? 'X' : 'G'}   FLARES NOW`
    : danger ? `ROCKFALL   /   BREAK ${danger.side < 0 ? 'RIGHT' : 'LEFT'}`
    : me.hot ? 'COOLING' : '';
  if (alert) text(alert,cx,69,19,me.incoming || danger ? amber : mint);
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
