import type { UiCue } from '../core/types';
import { chain, envelope, filter, gain, saturator, type Shared } from './synth';

type Out = AudioNode;

function noise(sh: Shared, buffer: AudioBuffer, t: number, dur: number, rate = 1): AudioBufferSourceNode {
  const src = sh.ac.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  src.playbackRate.value = rate;
  src.start(t, Math.random() * buffer.duration);
  src.stop(t + dur);
  return src;
}

function osc(sh: Shared, type: OscillatorType, freq: number, t: number, dur: number): OscillatorNode {
  const o = sh.ac.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  o.start(t);
  o.stop(t + dur);
  return o;
}

/** A short pitched blip with a fast decay. */
function tone(sh: Shared, out: Out, t: number, freq: number, dur: number, level: number, type: OscillatorType = 'sine', to?: number) {
  const o = osc(sh, type, freq, t, dur + 0.02);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = gain(sh.ac, 0);
  envelope(g.gain, t, [[0, 0.0001], [0.004, level], [dur, 0.0001]]);
  chain(o, g, out);
}

// ---------------------------------------------------------------- weapons and damage

/** One cannon round. `own` is the player's gun: dry, close and heavy; others are thinner. */
export function cannon(sh: Shared, out: Out, t: number, own: boolean) {
  const ac = sh.ac;
  const crack = gain(ac, 0);
  envelope(crack.gain, t, [[0, own ? 0.5 : 0.9], [0.05, 0.08], [0.14, 0.0001]]);
  const band = filter(ac, 'bandpass', own ? 1500 + Math.random() * 300 : 2100, 0.8);
  chain(noise(sh, sh.white, t, 0.16), band, crack, out);
  const thump = osc(sh, 'triangle', own ? 150 : 190, t, 0.12);
  thump.frequency.exponentialRampToValueAtTime(48, t + 0.09);
  const tg = gain(ac, 0);
  envelope(tg.gain, t, [[0, own ? 0.55 : 0.5], [0.1, 0.0001]]);
  chain(thump, tg, out);
}

export function missileLaunch(sh: Shared, out: Out, t: number) {
  const ac = sh.ac;
  // Release clunk, then the motor: a rising band of noise that trails off.
  tone(sh, out, t, 120, 0.12, 0.6, 'triangle', 50);
  const band = filter(ac, 'bandpass', 500, 1.1);
  band.frequency.setValueAtTime(500, t + 0.04);
  band.frequency.exponentialRampToValueAtTime(2600, t + 0.5);
  band.frequency.exponentialRampToValueAtTime(900, t + 2.2);
  const g = gain(ac, 0);
  envelope(g.gain, t, [[0.03, 0.0001], [0.12, 0.9], [0.7, 0.4], [2.4, 0.0001]]);
  chain(noise(sh, sh.pink, t, 2.5), saturator(ac, 3), band, g, out);
  g.connect(sh.reverb);
}

export function flare(sh: Shared, out: Out, t: number) {
  const g = gain(sh.ac, 0);
  envelope(g.gain, t, [[0, 0.5], [0.06, 0.2], [0.5, 0.0001]]);
  const f = filter(sh.ac, 'highpass', 1800);
  f.frequency.exponentialRampToValueAtTime(5200, t + 0.45);
  chain(noise(sh, sh.white, t, 0.55), f, g, out);
  tone(sh, out, t, 320, 0.07, 0.35, 'triangle', 120);
}

/** Explosion sized 0..1: crack, body and a sub-bass drop, with a tail into the reverb. */
export function explosion(sh: Shared, out: Out, t: number, size = 1) {
  const ac = sh.ac;
  const dur = 1.4 + 1.6 * size;
  const body = filter(ac, 'lowpass', 2600);
  body.frequency.setValueAtTime(2600, t);
  body.frequency.exponentialRampToValueAtTime(70, t + dur);
  const g = gain(ac, 0);
  envelope(g.gain, t, [[0, 0.0001], [0.012, 1.3], [0.2, 0.6], [dur, 0.0001]]);
  chain(noise(sh, sh.brown, t, dur + 0.1, 1.5), saturator(ac, 5), body, g, out);
  const send = gain(ac, 0.5);
  g.connect(send).connect(sh.reverb);

  const crack = gain(ac, 0);
  envelope(crack.gain, t, [[0, 0.9], [0.09, 0.0001]]);
  chain(noise(sh, sh.white, t, 0.1), filter(ac, 'highpass', 900), crack, out);

  const sub = osc(sh, 'sine', 82, t, dur * 0.7);
  sub.frequency.exponentialRampToValueAtTime(26, t + dur * 0.6);
  const sg = gain(ac, 0);
  envelope(sg.gain, t, [[0, 0.0001], [0.02, 0.9 * size + 0.3], [dur * 0.65, 0.0001]]);
  chain(sub, sg, out);

  // Debris: a few late crackles.
  for (let i = 0; i < 5; i++) {
    const at = t + 0.25 + Math.random() * dur * 0.7;
    const cg = gain(ac, 0);
    envelope(cg.gain, at, [[0, 0.16 * Math.random() + 0.04], [0.05, 0.0001]]);
    chain(noise(sh, sh.white, at, 0.06), filter(ac, 'bandpass', 1200 + Math.random() * 2500, 2), cg, out);
  }
}

/** The player's hull takes a round: a dull metallic strike. */
export function hullHit(sh: Shared, out: Out, t: number) {
  for (const [f, l] of [[212, 0.5], [557, 0.28], [893, 0.2], [1361, 0.12]]) tone(sh, out, t, f * (0.97 + Math.random() * 0.06), 0.22, l, 'sine');
  const g = gain(sh.ac, 0);
  envelope(g.gain, t, [[0, 0.7], [0.05, 0.0001]]);
  chain(noise(sh, sh.white, t, 0.06), filter(sh.ac, 'bandpass', 2400, 1.2), g, out);
}

/** The player's rounds connect. */
export function hitConfirm(sh: Shared, out: Out, t: number, streak=1) {
  const pitch=1900*2**(Math.min(6,Math.max(0,streak-1))/12);
  tone(sh, out, t, pitch, 0.045, 0.22, 'triangle');
  tone(sh, out, t + 0.012, pitch*1.5, 0.04, 0.12, 'sine');
}

export function takedown(sh: Shared, out: Out, t: number) {
  tone(sh,out,t+.05,659,.18,.24,'triangle');
  tone(sh,out,t+.12,988,.24,.2,'triangle');
  tone(sh,out,t+.18,1318,.36,.18);
}

/** A fast aircraft going past: a band of noise that sweeps down through the ear. */
export function flyby(sh: Shared, out: Out, t: number) {
  const ac = sh.ac;
  const band = filter(ac, 'bandpass', 2400, 0.9);
  band.frequency.setValueAtTime(2400, t);
  band.frequency.exponentialRampToValueAtTime(260, t + 1.3);
  const g = gain(ac, 0);
  envelope(g.gain, t, [[0, 0.0001], [0.16, 4], [0.5, 1.6], [1.6, 0.0001]]);
  chain(noise(sh, sh.pink, t, 1.7), band, g, out);
  g.connect(sh.reverb);
}

/** Passing through Mach 1: a soft double pressure thump. */
export function machThump(sh: Shared, out: Out, t: number) {
  for (const d of [0, 0.085]) {
    const o = osc(sh, 'sine', 64, t + d, 0.4);
    o.frequency.exponentialRampToValueAtTime(30, t + d + 0.3);
    const g = gain(sh.ac, 0);
    envelope(g.gain, t + d, [[0, 0.0001], [0.012, 0.75], [0.34, 0.0001]]);
    chain(o, g, out);
  }
  const g = gain(sh.ac, 0);
  envelope(g.gain, t, [[0, 0.0001], [0.05, 0.25], [0.8, 0.0001]]);
  chain(noise(sh, sh.pink, t, 0.9), filter(sh.ac, 'lowpass', 900), g, out);
}

/** Afterburner light-off. */
export function ignition(sh: Shared, out: Out, t: number) {
  const o = osc(sh, 'sine', 120, t, 0.6);
  o.frequency.exponentialRampToValueAtTime(34, t + 0.45);
  const g = gain(sh.ac, 0);
  envelope(g.gain, t, [[0, 0.0001], [0.015, 0.9], [0.5, 0.0001]]);
  chain(o, g, out);
  const ng = gain(sh.ac, 0);
  envelope(ng.gain, t, [[0, 0.0001], [0.03, 0.55], [0.45, 0.0001]]);
  const f = filter(sh.ac, 'bandpass', 300, 0.7);
  f.frequency.exponentialRampToValueAtTime(1400, t + 0.3);
  chain(noise(sh, sh.brown, t, 0.5, 1.6), saturator(sh.ac, 5), f, ng, out);
}

// ---------------------------------------------------------------- warnings

export type WarningKind = 'incoming' | 'missile' | 'locked' | 'terrain' | 'stall' | 'acquire' | 'lock';

/** One beep of a warning pattern; the caller decides the repeat rate. Returns seconds until the next. */
export function warning(sh: Shared, out: Out, t: number, kind: WarningKind, progress = 0): number {
  switch (kind) {
    case 'incoming':
      tone(sh,out,t,1175,.09,.24,'triangle');
      tone(sh,out,t+.09,880,.1,.22,'triangle');
      return .36;
    case 'missile':
      tone(sh, out, t, 1480, 0.055, 0.3, 'square');
      return 0.11;
    case 'locked':
      tone(sh, out, t, 980, 0.09, 0.2, 'square');
      return 0.3;
    case 'terrain':
      tone(sh, out, t, 520, 0.2, 0.26, 'sawtooth', 880);
      return 0.42;
    case 'stall':
      tone(sh, out, t, 330, 0.12, 0.2, 'square');
      tone(sh, out, t + 0.14, 262, 0.12, 0.2, 'square');
      return 0.6;
    case 'acquire':
      tone(sh, out, t, 1180, 0.04, 0.14, 'sine');
      return 0.42 - 0.3 * progress;
    case 'lock':
      tone(sh, out, t, 1570, 0.5, 0.16, 'sine');
      return 9999;
  }
}

// ---------------------------------------------------------------- interface

/** Menu and launch-sequence sounds. Quiet, dry and short: instrument clicks, not game bleeps. */
export function uiCue(sh: Shared, out: Out, t: number, cue: UiCue) {
  const ac = sh.ac;
  const air = (dur: number, from: number, to: number, level: number) => {
    const f = filter(ac, 'bandpass', from, 1.4);
    f.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = gain(ac, 0);
    envelope(g.gain, t, [[0, 0.0001], [dur * 0.3, level], [dur, 0.0001]]);
    chain(noise(sh, sh.pink, t, dur + 0.05), f, g, out);
    g.connect(sh.reverb);
  };
  switch (cue) {
    case 'hover':
      tone(sh, out, t, 2600, 0.018, 0.07, 'sine');
      break;
    case 'toggle':
    case 'adjust':
      tone(sh, out, t, 1560, 0.03, 0.09, 'triangle');
      break;
    case 'select':
      tone(sh, out, t, 587, 0.09, 0.16, 'triangle');
      tone(sh, out, t + 0.07, 880, 0.16, 0.14, 'sine');
      break;
    case 'back':
      tone(sh, out, t, 660, 0.08, 0.12, 'triangle', 440);
      break;
    case 'deny':
      tone(sh, out, t, 147, 0.14, 0.2, 'square');
      break;
    case 'open':
      air(0.3, 500, 2400, 0.6);
      break;
    case 'close':
      air(0.26, 2200, 500, 0.52);
      break;
    case 'aircraft':
      // Camera slides to the next bay: a pass of air and a soft locating tone.
      air(0.7, 300, 1300, 0.5);
      tone(sh, out, t + 0.28, 440, 0.3, 0.07, 'sine');
      break;
    case 'power':
      // Electrical bus coming alive: relay, then a rising hum.
      tone(sh, out, t, 90, 0.08, 0.5, 'square', 60);
      for (const [f0, f1, l] of [[55, 110, 0.2], [110.6, 221, 0.1]]) {
        const o = osc(sh, 'sawtooth', f0, t, 3);
        o.frequency.exponentialRampToValueAtTime(f1, t + 2.6);
        const g = gain(ac, 0);
        envelope(g.gain, t, [[0, 0.0001], [0.8, l], [2.2, l * 0.6], [3, 0.0001]]);
        chain(o, filter(ac, 'lowpass', 500), g, out);
        g.connect(sh.reverb);
      }
      break;
    case 'ignite':
      ignition(sh, out, t);
      break;
    case 'catapult': {
      // Shuttle release: a steel clunk, then the rush down the rail.
      for (const f of [96, 143, 331]) tone(sh, out, t, f, 0.3, 0.4, 'triangle');
      air(2.2, 200, 3200, 1.1);
      const o = osc(sh, 'sine', 70, t, 0.5);
      o.frequency.exponentialRampToValueAtTime(30, t + 0.4);
      const g = gain(ac, 0);
      envelope(g.gain, t, [[0, 0.0001], [0.01, 0.9], [0.45, 0.0001]]);
      chain(o, g, out);
      break;
    }
    case 'airborne':
      air(2.4, 3000, 300, 0.8);
      break;
  }
}
