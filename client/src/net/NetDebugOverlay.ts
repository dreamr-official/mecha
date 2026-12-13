import type { NetClient } from './NetClient';

/** Small network read-out for testing: toggle with F3 or `?netdebug`. */
export class NetDebugOverlay {
  private el = document.createElement('pre');
  private next = 0;

  constructor(private net: NetClient) {
    Object.assign(this.el.style, {
      position: 'fixed', top: '12px', right: '12px', margin: '0', padding: '10px 12px', zIndex: '50', pointerEvents: 'none',
      font: '11px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', color: '#cfe9ff', whiteSpace: 'pre',
      background: 'rgba(6, 12, 20, 0.62)', border: '1px solid rgba(140, 200, 255, 0.25)', borderRadius: '4px',
    });
    document.body.appendChild(this.el);
  }

  update() {
    const now = performance.now();
    if (now < this.next) return;
    this.next = now + 200;
    const n = this.net;
    const s = n.stats;
    const l = n.lag.settings;
    const lines = [
      `NET   ${n.state.toUpperCase()}${n.roomCode ? `  room ${n.roomCode}` : ''}${n.error ? `  (${n.error})` : ''}`,
      `ping  ${n.ping} ms   interp ${s.interpolationDelay} ms`,
      `sim   ${n.lag.active ? `+${l.latency} ms  ±${l.jitter} ms  ${l.loss}% loss` : 'off'}`,
      `pred  ${s.pendingInputs} unacked   ${s.corrections} corrections (last ${s.lastError.toFixed(2)} m)`,
      `rate  ${s.snapshotsPerSecond}/s   in ${(s.bytesIn / 1024).toFixed(1)} kB/s   out ${(s.bytesOut / 1024).toFixed(1)} kB/s`,
      ...n.players.map((p) => `${p.id === n.selfId ? '>' : ' '} ${p.name.padEnd(10)} ${p.aircraft.padEnd(8)}${p.ai ? 'AI' : p.connected ? '' : 'LOST'}`),
    ];
    this.el.textContent = lines.join('\n');
  }

  dispose() {
    this.el.remove();
  }
}
