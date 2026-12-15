import { chain, clamp01, filter, gain, glide, loop, saturator, type Shared } from './synth';

/** What the engine voice is driven by; all of it comes from FlightState and the aircraft spec. */
export interface EngineDrive {
  /** 0..1 engine output. */
  thrust: number;
  /** 0..1 afterburner level. */
  boost: number;
  /** Airspeed as a fraction of the aircraft's boosted top speed. */
  speed: number;
  /** Mach number. */
  mach: number;
  /** Longitudinal acceleration, m/s². */
  accel: number;
  /** Load factor in g. */
  g: number;
  /** 0 on the ground or idle in the hangar, 1 when the engine is running. */
  running: number;
}

/**
 * The player's own aircraft: turbine whine, core roar, low rumble, afterburner, airframe wind and
 * high-g buffet. Each layer is a noise bed or oscillator pair shaped by filters that follow the drive.
 */
export class EngineVoice {
  readonly out: GainNode;
  private rumbleF: BiquadFilterNode;
  private rumbleG: GainNode;
  private coreF: BiquadFilterNode;
  private coreG: GainNode;
  private whine: OscillatorNode[] = [];
  private whineF: BiquadFilterNode;
  private whineG: GainNode;
  private whistle: OscillatorNode;
  private whistleG: GainNode;
  private burnF: BiquadFilterNode;
  private burnG: GainNode;
  private crackleG: GainNode;
  private windF: BiquadFilterNode;
  private windG: GainNode;
  private hissG: GainNode;
  private buffetG: GainNode;
  private cabinG: GainNode;
  private sources: AudioScheduledSourceNode[] = [];

  constructor(private sh: Shared, windOut: AudioNode) {
    const ac = sh.ac;
    this.out = gain(ac, 1);

    // Low rumble: the mass of air moving through the engine.
    this.rumbleF = filter(ac, 'lowpass', 90, 0.9);
    this.rumbleG = gain(ac, 0);
    chain(this.track(loop(ac, sh.brown, 0.8)), this.rumbleF, this.rumbleG, this.out);

    // Core roar: broadband jet noise.
    this.coreF = filter(ac, 'bandpass', 420, 0.7);
    this.coreG = gain(ac, 0);
    chain(this.track(loop(ac, sh.pink)), this.coreF, this.coreG, this.out);

    // Turbine whine: two saws a fifth apart through a narrow band, so it reads as a tone inside the noise.
    this.whineF = filter(ac, 'bandpass', 600, 5);
    this.whineG = gain(ac, 0);
    for (const detune of [0, 702, 7]) {
      const o = ac.createOscillator();
      o.type = 'sawtooth';
      o.detune.value = detune;
      o.start();
      o.connect(this.whineF);
      this.whine.push(o);
      this.sources.push(o);
    }
    chain(this.whineF, this.whineG, this.out);

    // Compressor whistle, far above everything else.
    this.whistle = ac.createOscillator();
    this.whistle.type = 'sine';
    this.whistle.start();
    this.sources.push(this.whistle);
    this.whistleG = gain(ac, 0);
    chain(this.whistle, this.whistleG, this.out);

    // Cockpit tone: the 400 Hz electrical supply and the air system, which carry on small speakers
    // where the rumble does not.
    this.cabinG = gain(ac, 0);
    for (const [mult, level] of [[1, 0.5], [2, 0.3], [3, 0.2], [5, 0.08]]) {
      const o = ac.createOscillator();
      o.frequency.value = 400 * mult;
      o.start();
      this.sources.push(o);
      chain(o, gain(ac, level * 0.05), this.cabinG);
    }
    chain(this.track(loop(ac, sh.pink, 1.3)), filter(ac, 'bandpass', 2400, 0.5), gain(ac, 0.3), this.cabinG);
    this.cabinG.connect(this.out);

    // Afterburner: overdriven low noise with an unstable crackle riding on it.
    this.burnF = filter(ac, 'lowpass', 500, 0.6);
    this.burnG = gain(ac, 0);
    this.crackleG = gain(ac, 1);
    chain(this.track(loop(ac, sh.brown, 1.4)), saturator(ac, 6), this.burnF, this.crackleG, this.burnG, this.out);
    // Very slow noise as a control signal: irregular amplitude flutter.
    const flutter = this.track(loop(ac, sh.white, 0.004));
    chain(flutter, filter(ac, 'lowpass', 40), gain(ac, 0.9)).connect(this.crackleG.gain);

    // Airframe wind goes to its own bus so it is not muffled with the engine in canyons.
    this.windF = filter(ac, 'bandpass', 500, 0.6);
    this.windG = gain(ac, 0);
    chain(this.track(loop(ac, sh.pink, 1.1)), this.windF, this.windG, windOut);
    this.hissG = gain(ac, 0);
    chain(this.track(loop(ac, sh.white)), filter(ac, 'highpass', 3200), this.hissG, windOut);

    // Buffet under load: a low shudder gated by a 12 Hz tremolo.
    this.buffetG = gain(ac, 0);
    const trem = gain(ac, 0.5);
    const lfo = ac.createOscillator();
    lfo.frequency.value = 12;
    lfo.start();
    this.sources.push(lfo);
    chain(lfo, gain(ac, 0.5)).connect(trem.gain);
    chain(this.track(loop(ac, sh.brown, 0.6)), filter(ac, 'lowpass', 140), trem, this.buffetG, windOut);
  }

  private track<T extends AudioScheduledSourceNode>(n: T): T {
    this.sources.push(n);
    return n;
  }

  update(d: EngineDrive) {
    const now = this.sh.ac.currentTime;
    const run = clamp01(d.running);
    const thrust = clamp01(d.thrust);
    const boost = clamp01(d.boost);
    const speed = clamp01(d.speed);
    // Spooling up sounds brighter and fuller than holding the same power; slowing down sounds hollow.
    const surge = Math.max(-1, Math.min(1, d.accel / 120));
    const power = clamp01(0.18 + 0.82 * thrust + 0.12 * surge) * run;

    glide(this.rumbleF.frequency, 70 + 150 * power + 90 * boost, now);
    glide(this.rumbleG.gain, (0.09 + 0.27 * power) * run, now);

    glide(this.coreF.frequency, 420 + 1100 * power + 500 * boost + 260 * Math.max(0, surge), now);
    glide(this.coreG.gain, (0.1 + 0.42 * power * power) * run, now);

    const pitch = 150 + 520 * power + 160 * speed + 70 * surge;
    for (const o of this.whine) glide(o.frequency, pitch, now, 0.12);
    glide(this.whineF.frequency, pitch * 2.6, now, 0.12);
    glide(this.whineG.gain, (0.07 + 0.15 * power) * run * (1 - 0.5 * boost), now);
    glide(this.whistle.frequency, 2300 + 3600 * power, now, 0.15);
    glide(this.whistleG.gain, 0.03 * power * run * (1 - 0.6 * boost), now);

    glide(this.burnF.frequency, 240 + 900 * boost + 300 * Math.max(0, surge), now);
    glide(this.burnG.gain, 0.38 * boost * boost * run, now, 0.09);

    // Wind grows with the square of airspeed and brightens toward Mach 1.
    const q = speed * speed;
    glide(this.windF.frequency, 260 + 1900 * speed + 500 * clamp01(d.mach - 0.8), now, 0.1);
    glide(this.windG.gain, 0.42 * q + 0.05 * speed, now, 0.1);
    glide(this.hissG.gain, 0.05 * clamp01((d.mach - 0.75) / 0.6) + 0.05 * q + 0.012 * speed, now, 0.1);
    glide(this.cabinG.gain, 0.5 * run, now, 0.3);

    const load = clamp01((Math.abs(d.g) - 3) / 5);
    glide(this.buffetG.gain, 0.55 * load * (0.4 + 0.6 * speed), now, 0.08);
  }

  dispose() {
    for (const s of this.sources) {
      try { s.stop(); } catch { /* already stopped */ }
    }
    this.out.disconnect();
  }
}

/**
 * Another aircraft heard from outside: one noise bed through a panner, pitched by Doppler shift.
 */
export class RemoteEngine {
  readonly panner: PannerNode;
  private src: AudioBufferSourceNode;
  private band: BiquadFilterNode;
  private level: GainNode;
  private lastDist = Infinity;

  constructor(private sh: Shared, out: AudioNode, hrtf: boolean) {
    const ac = sh.ac;
    this.src = loop(ac, sh.pink);
    this.band = filter(ac, 'bandpass', 500, 0.5);
    this.level = gain(ac, 0);
    this.panner = ac.createPanner();
    this.panner.panningModel = hrtf ? 'HRTF' : 'equalpower';
    this.panner.distanceModel = 'inverse';
    this.panner.refDistance = 60;
    this.panner.rolloffFactor = 1.1;
    this.panner.maxDistance = 9000;
    chain(this.src, this.band, this.level, this.panner, out);
  }

  setModel(hrtf: boolean) {
    this.panner.panningModel = hrtf ? 'HRTF' : 'equalpower';
  }

  /**
   * @param closing radial speed toward the listener in m/s (negative when receding)
   * @returns true on the frame the aircraft passes close by at speed
   */
  update(x: number, y: number, z: number, dist: number, closing: number, thrust: number, boost: number): boolean {
    const now = this.sh.ac.currentTime;
    const p = this.panner;
    p.positionX.setTargetAtTime(x, now, 0.03);
    p.positionY.setTargetAtTime(y, now, 0.03);
    p.positionZ.setTargetAtTime(z, now, 0.03);
    const doppler = Math.max(0.55, Math.min(1.8, 340 / (340 - Math.max(-300, Math.min(300, closing)))));
    glide(this.src.playbackRate, doppler, now, 0.05);
    glide(this.band.frequency, (380 + 700 * thrust + 500 * boost) * doppler, now, 0.05);
    glide(this.level.gain, 0.9 + 1.4 * thrust + 1.6 * boost, now, 0.1);
    const pass = dist < 220 && this.lastDist >= 220 && closing > 90;
    this.lastDist = dist;
    return pass;
  }

  dispose() {
    try { this.src.stop(); } catch { /* already stopped */ }
    this.panner.disconnect();
  }
}
