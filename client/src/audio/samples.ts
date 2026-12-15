/**
 * Optional recorded layers from client/public/assets/audio (CC0, see assets/manifest.json).
 * Every sound in the game has a synthesised version; a sample, when its file is present, is
 * layered over or used instead of it. A missing or undecodable file is simply skipped.
 */
import { DefaultLoadingManager } from 'three';

export const SAMPLE_PATHS = {
  dispatch: 'dispatch.ogg',
  breakaway: 'breakaway.ogg',
  afterburner: 'engine/afterburner_loop.ogg',
  thrust: 'engine/engine_thrust_loop.ogg',
  windStrong: 'wind/wind_strong_loop.ogg',
  windDesert: 'wind/wind_desert_loop.ogg',
  explosionA: 'explosions/explosion_large_1.ogg',
  explosionB: 'explosions/explosion_large_2.ogg',
  explosionFar: 'explosions/explosion_far.ogg',
  missileA: 'weapons/missile_launch_2.ogg',
  missileB: 'weapons/missile_launch_3.ogg',
  flyby: 'engine/flyby_whoosh.ogg',
  sonicBoom: 'engine/sonic_boom.ogg',
  impact: 'explosions/impact_metal.ogg',
} as const;

export type SampleId = keyof typeof SAMPLE_PATHS;

const LOOPS = new Set<SampleId>(['afterburner', 'thrust', 'windStrong', 'windDesert']);
/** Engine beds must hold a constant level; wind keeps its recorded gusts. */
const STEADY = new Set<SampleId>(['afterburner', 'thrust']);

/** Evens out slow level drift in a loop so it does not pulse once per repeat. */
function steady(b: AudioBuffer) {
  const win = Math.floor(b.sampleRate * 0.25);
  const count = Math.floor(b.length / win);
  if (count < 2) return;
  const rms = new Float32Array(count);
  let total = 0;
  for (let w = 0; w < count; w++) {
    let sum = 0;
    for (let c = 0; c < b.numberOfChannels; c++) {
      const d = b.getChannelData(c);
      for (let i = w * win; i < (w + 1) * win; i++) sum += d[i] * d[i];
    }
    rms[w] = Math.sqrt(sum / (win * b.numberOfChannels));
    total += sum;
  }
  const mean = Math.sqrt(total / (count * win * b.numberOfChannels));
  // Gain per window, limited to 6 dB either way, interpolated between window centres.
  const gains = rms.map((r) => Math.min(2, Math.max(0.5, mean / Math.max(r, 1e-6))));
  for (let c = 0; c < b.numberOfChannels; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < d.length; i++) {
      const x = Math.min(count - 1, Math.max(0, i / win - 0.5));
      const w = Math.min(count - 2, Math.floor(x));
      d[i] *= gains[w] + (gains[w + 1] - gains[w]) * (x - w);
    }
  }
}

/** Crossfades the last 50 ms of a loop into its first 50 ms and drops the tail, so the wrap is continuous. */
function blendSeam(ac: BaseAudioContext, b: AudioBuffer): AudioBuffer {
  const n = Math.min(b.length >> 2, Math.floor(b.sampleRate * 0.05));
  const out = ac.createBuffer(b.numberOfChannels, b.length - n, b.sampleRate);
  for (let c = 0; c < b.numberOfChannels; c++) {
    const d = b.getChannelData(c);
    const o = out.getChannelData(c);
    o.set(d.subarray(0, o.length));
    // Equal-power, because the two ends of a noise recording are uncorrelated.
    for (let i = 0; i < n; i++) {
      const t = (i / n) * Math.PI / 2;
      o[i] = d[i] * Math.sin(t) + d[o.length + i] * Math.cos(t);
    }
  }
  return out;
}

export class SampleBank {
  private buffers = new Map<SampleId, AudioBuffer>();
  private waiting = new Map<SampleId, ((b: AudioBuffer) => void)[]>();

  constructor(private ac: AudioContext, private base = `${import.meta.env.BASE_URL}assets/audio/`) {}

  /** Starts loading everything in the background; never rejects. */
  load(): Promise<void> {
    return Promise.all((Object.keys(SAMPLE_PATHS) as SampleId[]).map((id) => this.fetch(id))).then(() => undefined);
  }

  private async fetch(id: SampleId) {
    try {
      const res = await fetch(DefaultLoadingManager.resolveURL(this.base + SAMPLE_PATHS[id]));
      // A dev server answers unknown paths with index.html; only accept audio.
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('audio')) return;
      const decoded = await this.ac.decodeAudioData(await res.arrayBuffer());
      if (STEADY.has(id)) steady(decoded);
      const buffer = LOOPS.has(id) ? blendSeam(this.ac, decoded) : decoded;
      this.buffers.set(id, buffer);
      this.waiting.get(id)?.forEach((fn) => fn(buffer));
      this.waiting.delete(id);
    } catch {
      // Synthesis covers it.
    }
  }

  get(id: SampleId): AudioBuffer | undefined {
    return this.buffers.get(id);
  }

  /** Runs `fn` now if the sample is loaded, or later when it arrives. */
  when(id: SampleId, fn: (b: AudioBuffer) => void) {
    const b = this.buffers.get(id);
    if (b) fn(b);
    else this.waiting.set(id, [...(this.waiting.get(id) ?? []), fn]);
  }

  /** Plays a one-shot; returns false when the sample is not available. */
  play(id: SampleId, out: AudioNode, t: number, level = 1, rate = 1, offset = 0): boolean {
    const b = this.buffers.get(id);
    if (!b) return false;
    const src = this.ac.createBufferSource();
    src.buffer = b;
    src.playbackRate.value = rate;
    const g = this.ac.createGain();
    g.gain.value = level;
    src.connect(g).connect(out);
    src.start(t, offset);
    return true;
  }
}
