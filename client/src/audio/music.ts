import { chain, clamp01, envelope, filter, gain, glide, midi, type Shared } from './synth';

const BPM = 76;
const BEAT = 60 / BPM;
const BEATS_PER_CHORD = 16;

interface Chord { root: number; notes: number[]; lead: [number, number] }

// D minor. Voicings are spread wide: one low root, a close middle, one colour note on top.
const MENU: Chord[] = [
  { root: 38, notes: [57, 62, 65, 69, 76], lead: [74, 77] },
  { root: 34, notes: [53, 58, 62, 65, 69], lead: [77, 74] },
  { root: 41, notes: [60, 65, 69, 72, 76], lead: [81, 79] },
  { root: 36, notes: [55, 60, 64, 67, 74], lead: [79, 76] },
];
const FLIGHT: Chord[] = [
  { root: 38, notes: [57, 62, 65, 69, 76], lead: [74, 77] },
  { root: 34, notes: [53, 58, 62, 65, 69], lead: [77, 74] },
  { root: 43, notes: [55, 58, 62, 67, 70], lead: [74, 70] },
  { root: 33, notes: [52, 57, 61, 64, 69], lead: [73, 76] },
];

export type MusicMode = 'menu' | 'flight';

/**
 * Generative score: a slow four-chord pad with a sub bass, sparse bell notes, and a pulse, low drum and
 * horn line that come in as intensity rises. Notes are scheduled a little ahead of the audio clock.
 */
export class Music {
  private padFilter: BiquadFilterNode;
  private bus: GainNode;
  private wet: GainNode;
  private nextBeat = 0;
  private beat = 0;
  private intensity = 0.1;
  private mode: MusicMode = 'menu';
  private started = false;

  constructor(private sh: Shared, out: AudioNode) {
    const ac = sh.ac;
    this.bus = gain(ac, 1);
    this.bus.connect(out);
    this.wet = gain(ac, 0.55);
    this.wet.connect(sh.reverb);
    this.padFilter = filter(ac, 'lowpass', 900, 0.5);
    this.padFilter.connect(this.bus);
    this.padFilter.connect(this.wet);
  }

  /** Call every frame once the context is running. */
  update(intensity: number, mode: MusicMode) {
    const ac = this.sh.ac;
    const now = ac.currentTime;
    this.intensity = clamp01(intensity);
    if (mode !== this.mode) {
      // Change key centre of gravity on the next chord boundary rather than mid-phrase.
      this.mode = mode;
    }
    glide(this.padFilter.frequency, 900 + 2100 * this.intensity * this.intensity, now, 0.8);
    if (!this.started || this.nextBeat < now - 1) {
      this.started = true;
      this.nextBeat = now + 0.1;
      this.beat = 0;
    }
    while (this.nextBeat < now + 0.35) {
      this.schedule(this.beat, this.nextBeat);
      this.beat++;
      this.nextBeat += BEAT;
    }
  }

  vista() {
    const t = this.sh.ac.currentTime + .02;
    const chord = FLIGHT[Math.floor(Math.max(0,this.beat-1)/BEATS_PER_CHORD) % FLIGHT.length];
    this.horn(chord.root + 24, t, 3.8, .68);
    this.horn(chord.root + 31, t+.64, 3.4, .57);
    this.drum(t+.66,.33);
  }

  discovery() {
    const t=this.sh.ac.currentTime+.015;
    const chord=FLIGHT[Math.floor(Math.max(0,this.beat-1)/BEATS_PER_CHORD)%FLIGHT.length];
    for (const [i,note] of chord.notes.slice(1,4).entries()) this.bell(note+12,t+i*.105,.055);
    this.drum(t+.21,.21);
  }

  finish(won:boolean) {
    const t=this.sh.ac.currentTime+.04;
    this.drum(t,.36);
    for (const [i,n] of (won ? [62,69,74,77,81] : [69,65,62]).entries())
      this.bell(n,t+i*.19,.052);
    if (won) this.horn(62,t+.35,2.7,.54);
  }

  private schedule(beat: number, t: number) {
    const chords = this.mode === 'menu' ? MENU : FLIGHT;
    const index = Math.floor(beat / BEATS_PER_CHORD) % chords.length;
    const chord = chords[index];
    const inChord = beat % BEATS_PER_CHORD;
    const i = this.intensity;
    const len = BEATS_PER_CHORD * BEAT;

    if (inChord === 0) {
      for (const n of chord.notes) this.pad(n, t, len);
      this.sub(chord.root, t, len);
      if (i > 0.5) {
        this.horn(chord.lead[0], t + BEAT * 4, BEAT * 5.5, i);
        this.horn(chord.lead[1], t + BEAT * 10, BEAT * 5.5, i);
      }
    }
    // Pulse: eighth notes on the root, with the fifth on the off-bar.
    if (i > 0.3) {
      const level = 0.11 * clamp01((i - 0.3) / 0.5);
      const accents = [1, 0.45, 0.7, 0.5];
      for (let k = 0; k < 2; k++) {
        const note = chord.root + 12 + (inChord % 8 === 6 && k === 1 ? 7 : 0);
        this.pulse(note, t + k * BEAT * 0.5, level * accents[(inChord * 2 + k) % 4]);
      }
    }
    // Low drum: bar downbeats, plus a pickup when things are busy.
    if (i > 0.55) {
      const level = clamp01((i - 0.55) / 0.35);
      if (inChord % 4 === 0) this.drum(t, 0.5 * level);
      if (inChord % 8 === 6 && i > 0.75) this.drum(t + BEAT * 0.5, 0.3 * level);
    }
    // Bells: sparse, more of them when it is quiet.
    const chance = this.mode === 'menu' ? 0.3 : 0.14 * (1.2 - i);
    if (inChord % 2 === 1 && Math.random() < chance) {
      const pool = chord.notes.slice(2);
      const n = pool[Math.floor(Math.random() * pool.length)] + (Math.random() < 0.5 ? 12 : 24);
      this.bell(n, t + (Math.random() < 0.3 ? BEAT * 0.5 : 0), 0.05 + 0.03 * Math.random());
    }
  }

  private pad(note: number, t: number, len: number) {
    const ac = this.sh.ac;
    const g = gain(ac, 0);
    const level = 0.036;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 3.2);
    g.gain.setValueAtTime(level, t + len - 0.5);
    g.gain.linearRampToValueAtTime(0, t + len + 3.8);
    // The third voice sits an octave up, so the chord still reads where there is no bass.
    for (const [cents, octave] of [[-7, 1], [6, 1], [3, 2]]) {
      const o = ac.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = midi(note) * octave;
      o.detune.value = cents;
      o.start(t);
      o.stop(t + len + 4);
      o.connect(g);
    }
    g.connect(this.padFilter);
  }

  private sub(note: number, t: number, len: number) {
    const ac = this.sh.ac;
    const o = ac.createOscillator();
    o.type = 'sine';
    o.frequency.value = midi(note);
    const g = gain(ac, 0);
    const level = 0.075;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 1.5);
    g.gain.setValueAtTime(level, t + len - 0.6);
    g.gain.linearRampToValueAtTime(0, t + len + 1.2);
    o.start(t);
    o.stop(t + len + 1.4);
    chain(o, g, this.bus);
  }

  private pulse(note: number, t: number, level: number) {
    const ac = this.sh.ac;
    const o = ac.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = midi(note);
    const f = filter(ac, 'lowpass', 900, 2);
    f.frequency.setValueAtTime(260 + 1400 * this.intensity, t);
    f.frequency.exponentialRampToValueAtTime(160, t + 0.2);
    const g = gain(ac, 0);
    envelope(g.gain, t, [[0, 0.0001], [0.008, level], [0.24, 0.0001]]);
    o.start(t);
    o.stop(t + 0.3);
    chain(o, f, g, this.bus);
    g.connect(this.wet);
  }

  private drum(t: number, level: number) {
    const ac = this.sh.ac;
    const o = ac.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(92, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.28);
    const g = gain(ac, 0);
    envelope(g.gain, t, [[0, 0.0001], [0.006, level], [0.9, 0.0001]]);
    o.start(t);
    o.stop(t + 1);
    chain(o, g, this.bus);
    g.connect(this.wet);
    const n = ac.createBufferSource();
    n.buffer = this.sh.brown;
    n.start(t, Math.random() * 2, 0.3);
    const ng = gain(ac, 0);
    envelope(ng.gain, t, [[0, level * 0.7], [0.22, 0.0001]]);
    chain(n, filter(ac, 'lowpass', 500), ng, this.bus);
  }

  private bell(note: number, t: number, level: number) {
    const ac = this.sh.ac;
    const g = gain(ac, 0);
    envelope(g.gain, t, [[0, 0.0001], [0.01, level], [3.2, 0.0001]]);
    for (const [mult, l] of [[1, 1], [2.01, 0.25], [3.02, 0.08]]) {
      const o = ac.createOscillator();
      o.type = 'sine';
      o.frequency.value = midi(note) * mult;
      const og = gain(ac, l);
      o.start(t);
      o.stop(t + 3.3);
      chain(o, og, g);
    }
    g.connect(this.bus);
    const send = gain(ac, 1.6);
    g.connect(send).connect(this.sh.reverb);
  }

  private horn(note: number, t: number, len: number, intensity: number) {
    const ac = this.sh.ac;
    const g = gain(ac, 0);
    const level = 0.03 + 0.035 * clamp01((intensity - 0.5) * 2);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.7);
    g.gain.setValueAtTime(level, t + len - 0.8);
    g.gain.linearRampToValueAtTime(0, t + len + 0.8);
    const f = filter(ac, 'lowpass', 500, 0.8);
    f.frequency.setValueAtTime(380, t);
    f.frequency.linearRampToValueAtTime(1300, t + 1.1);
    f.frequency.linearRampToValueAtTime(700, t + len);
    for (const [semi, cents] of [[-12, -4], [-12, 5], [0, 3]]) {
      const o = ac.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = midi(note + semi);
      o.detune.value = cents;
      o.start(t);
      o.stop(t + len + 1);
      o.connect(f);
    }
    chain(f, g, this.bus);
    g.connect(this.wet);
  }
}
