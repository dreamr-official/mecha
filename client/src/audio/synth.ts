/** Small Web Audio building blocks shared by every voice. Everything here is synthesised: no sample files. */

export type NoiseKind = 'white' | 'pink' | 'brown';

/** Deterministic PRNG so every session gets the same noise beds and reverb tail. */
function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function noiseBuffer(ac: BaseAudioContext, kind: NoiseKind, seconds = 4, seed = 1): AudioBuffer {
  const n = Math.floor(ac.sampleRate * seconds);
  const buf = ac.createBuffer(1, n, ac.sampleRate);
  const d = buf.getChannelData(0);
  const rnd = mulberry(seed);
  if (kind === 'white') {
    for (let i = 0; i < n; i++) d[i] = rnd() * 2 - 1;
  } else if (kind === 'pink') {
    // Paul Kellet's filter.
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n; i++) {
      const w = rnd() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
  } else {
    let last = 0;
    for (let i = 0; i < n; i++) {
      last = (last + 0.02 * (rnd() * 2 - 1)) / 1.02;
      d[i] = last * 3.5;
    }
  }
  // Crossfade the ends so the loop has no click.
  const fade = Math.min(n >> 2, Math.floor(ac.sampleRate * 0.05));
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    d[i] = d[i] * t + d[n - fade + i] * (1 - t);
  }
  return trim(ac, buf, n - fade);
}

function trim(ac: BaseAudioContext, src: AudioBuffer, length: number): AudioBuffer {
  const out = ac.createBuffer(1, length, ac.sampleRate);
  out.getChannelData(0).set(src.getChannelData(0).subarray(0, length));
  return out;
}

/** Stereo impulse response: exponentially decaying noise, darker toward the tail. */
export function reverbImpulse(ac: BaseAudioContext, seconds = 3.2, seed = 7): AudioBuffer {
  const n = Math.floor(ac.sampleRate * seconds);
  const buf = ac.createBuffer(2, n, ac.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    const rnd = mulberry(seed + c * 101);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const w = rnd() * 2 - 1;
      // One-pole low-pass whose cutoff falls with time.
      const k = 0.75 - 0.6 * t;
      lp += (w - lp) * k;
      d[i] = lp * Math.pow(1 - t, 2.6) * (i < 400 ? i / 400 : 1);
    }
  }
  return buf;
}

export function saturator(ac: BaseAudioContext, drive = 3): WaveShaperNode {
  const ws = ac.createWaveShaper();
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * drive) / Math.tanh(drive);
  }
  ws.curve = curve;
  ws.oversample = '2x';
  return ws;
}

export interface Shared {
  ac: AudioContext;
  white: AudioBuffer;
  pink: AudioBuffer;
  brown: AudioBuffer;
  /** Wet-only reverb input; anything connected here gets the long tail. */
  reverb: AudioNode;
}

/**
 * Output ceiling: transparent below -2.5 dBFS, then bends so nothing leaves above -0.5 dBFS.
 * The curve spans four times full scale because a shaper clamps anything outside its table.
 */
export function ceiling(ac: BaseAudioContext): [GainNode, WaveShaperNode] {
  const RANGE = 4, KNEE = 0.75, TOP = 0.94;
  const curve = new Float32Array(8193);
  for (let i = 0; i < curve.length; i++) {
    const x = ((i / (curve.length - 1)) * 2 - 1) * RANGE;
    const a = Math.abs(x);
    curve[i] = Math.sign(x) * (a <= KNEE ? a : KNEE + (TOP - KNEE) * Math.tanh((a - KNEE) / (TOP - KNEE)));
  }
  const shaper = ac.createWaveShaper();
  shaper.curve = curve;
  shaper.oversample = '4x';
  return [gain(ac, 1 / RANGE), shaper];
}

export function loop(ac: BaseAudioContext, buffer: AudioBuffer, rate = 1): AudioBufferSourceNode {
  const src = ac.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  src.playbackRate.value = rate;
  // Start at a different point each time so layered loops of one buffer do not phase.
  src.start(0, Math.random() * buffer.duration);
  return src;
}

export function gain(ac: BaseAudioContext, value = 1): GainNode {
  const g = ac.createGain();
  g.gain.value = value;
  return g;
}

export function filter(ac: BaseAudioContext, type: BiquadFilterType, freq: number, q = 0.707): BiquadFilterNode {
  const f = ac.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  return f;
}

/** Connects nodes in series and returns the last. */
export function chain<T extends AudioNode>(...nodes: [...AudioNode[], T]): T {
  for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
  return nodes[nodes.length - 1] as T;
}

/** Glides a parameter toward a value; safe to call every frame. */
export function glide(p: AudioParam, value: number, now: number, tau = 0.06) {
  p.setTargetAtTime(value, now, tau);
}

/** Schedules a breakpoint envelope. Points are [seconds after t0, value]; values ramp exponentially where possible. */
export function envelope(p: AudioParam, t0: number, points: [number, number][]) {
  p.cancelScheduledValues(t0);
  p.setValueAtTime(Math.max(1e-4, points[0][1]), t0 + points[0][0]);
  for (let i = 1; i < points.length; i++) {
    const [t, v] = points[i];
    p.exponentialRampToValueAtTime(Math.max(1e-4, v), t0 + t);
  }
}

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const midi = (note: number) => 440 * Math.pow(2, (note - 69) / 12);
