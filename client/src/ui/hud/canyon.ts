import { Vector3, type PerspectiveCamera } from 'three';
import { clamp } from '@mach/shared';
import { controls } from '../../core/Input';
import { GATES, RADIUS, START, gatePos, type CanyonRun } from '../../flight/CanyonRun';

const mint = '#86ffdb';
const ivory = '#fff6de';
const orange = '#ffb255';
const point = new Vector3();
const centres = GATES.map(gatePos);
const two = (n: number) => String(n).padStart(2, '0');

function ring(g: CanvasRenderingContext2D, camera: PerspectiveCamera, run: CanyonRun, w: number, h: number, colour: string) {
  const [x, y, z] = centres[run.next];
  // Project the actual scoring circle; the canyon cuts across its plane at some bends.
  const arc = new Path2D();
  for (let i = 0; i <= 96; i++) {
    const theta = i * Math.PI / 48;
    point.set(x + RADIUS * Math.cos(theta), y + RADIUS * Math.sin(theta), z).project(camera);
    if (point.z > 1 || point.z < -1) return;
    const px = (1 + point.x) * w / 2;
    const py = (1 - point.y) * h / 2;
    if (i % 24 === 0) arc.moveTo(px, py);
    else arc.lineTo(px, py);
  }
  g.save();
  g.globalAlpha = clamp((-z - run.distance) / 45, 0, 1);
  g.lineWidth = clamp(1250 / (-z - run.distance + 50), 3, 9) + 3;
  g.strokeStyle = '#091f24bd';
  g.stroke(arc);
  g.lineWidth -= 3;
  g.strokeStyle = g.shadowColor = colour;
  g.shadowBlur = 9;
  g.stroke(arc);
  g.restore();
}

export function drawCanyon(g: CanvasRenderingContext2D, w: number, h: number, camera: PerspectiveCamera,
  run: CanyonRun, altitude: number, speed: string) {
  if (run.paused) return;
  const scale = clamp(Math.min(w / 1100, h / 720), 0.75, 1.45);
  const cx = w / 2;
  const clock = `${two(Math.floor(run.time / 60))}:${(run.time % 60).toFixed(1).padStart(4, '0')}`;
  g.save();
  g.textBaseline = 'middle';
  g.shadowColor = '#070d10';
  g.shadowBlur = 4;
  g.shadowOffsetY = 1;
  function text(label: string, x: number, y: number, size: number, colour = ivory, align: CanvasTextAlign = 'center') {
    g.font = `600 ${size * scale}px ${size > 20 ? 'Saira, Archivo, sans-serif' : '"B612 Mono", monospace'}`;
    g.textAlign = align;
    g.fillStyle = colour;
    g.fillText(label, x, y, w * 0.94);
  }

  if (run.finished) {
    g.fillStyle = '#061017bf';
    g.fillRect(0, 0, w, h);
    text('DUST    /    CANYON RUN', cx, h / 2 - 104 * scale, 15, mint);
    text(run.cleared === GATES.length ? 'PERFECT RUN' : 'FINISH LINE', cx, h / 2 - 40 * scale, 56);
    text(`${run.cleared} / ${GATES.length} RINGS     ${clock}     ${run.crashes} RETRIES`, cx, h / 2 + 20 * scale, 18);
    text('ENTER  Fly again      ESC  Main menu', cx, h / 2 + 94 * scale, 16, mint);
    g.restore();
    return;
  }

  const [station, , , name] = GATES[run.next];
  const { aligned, horizontal, vertical } = run.guidance(altitude);
  const colour = aligned ? mint : orange;
  ring(g, camera, run, w, h, colour);

  const shade = g.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(0, '#040d16ba');
  shade.addColorStop(0.23, '#040d1600');
  shade.addColorStop(0.77, '#040d1600');
  shade.addColorStop(1, '#040d16ba');
  g.fillStyle = shade;
  g.fillRect(0, 0, w, h);
  const margin = 32 * scale;
  text('CANYON RUN', margin, margin, 14, mint, 'left');
  text(`${two(run.cleared)} / ${GATES.length} RINGS`, margin, margin * 1.85, 17, ivory, 'left');
  text(clock, w - margin, margin, 18, ivory, 'right');
  text(speed, w - margin, margin * 1.85, 14, mint, 'right');
  text(`${two(run.next + 1)}   ${name.toUpperCase()}`, cx, margin, 15);
  const moves = [vertical ? vertical > 0 ? 'CLIMB' : 'DIVE' : '', horizontal ? horizontal > 0 ? 'RIGHT' : 'LEFT' : ''];
  const command = aligned ? (run.next === 0 ? 'FLY THROUGH THE RING' : 'ON LINE') : moves.filter(Boolean).join('  +  ');
  text(command, cx, margin * 2, 23, colour);
  const span = Math.min(300 * scale, w * 0.35);
  g.fillStyle = '#0c1824a6';
  g.fillRect(cx - span / 2, margin * 2.7, span, 4);
  const previous = run.next ? GATES[run.next - 1][0] : START;
  g.fillStyle = colour;
  g.fillRect(cx - span / 2, margin * 2.7, span * (run.distance - previous) / (station - previous), 4);
  if (run.flash > 0) text(run.message.toUpperCase(), cx, h * 0.78, 24, run.message === 'Gate clear' ? mint : orange);
  text(controls.device === 'gamepad' ? 'LEFT STICK  Steer     RT  Boost     LT  Brake' :
    'ARROWS / WASD  Steer     SHIFT  Boost     X  Brake     ESC  Pause', cx, h - margin, 15);
  g.restore();
}
