import * as THREE from 'three';
import { AIRCRAFT, BRIEFING_SECONDS, CASCADES, HEAT_SECONDS, PASSAGES, heightAt, overWater, passageSection, standings, trenchX, VIADUCT } from '@mach/shared';
import type { AircraftEntity, ClientEvents, GameContext, GamePhase, System, UiCue } from '../core/types';
import { combatOf, readEvent, type CombatEvent } from '../ui/combat';
import { isStalling, terrainAhead } from '../ui/cues';
import { SPEED_OF_SOUND } from '../ui/format';
import { getSettings, type Settings } from '../ui/settings';
import { EngineVoice, RemoteEngine, type EngineDrive } from './engine';
import { bearing } from '../flight/FlightCues';
import { Music } from './music';
import * as shots from './oneshots';
import { SampleBank } from './samples';
import { ceiling, chain, clamp01, envelope, filter, gain, glide, loop, noiseBuffer, reverbImpulse, type Shared } from './synth';

const fwd = new THREE.Vector3();
const up = new THREE.Vector3();
const tmp = new THREE.Vector3();
const smooth = (lo: number, hi: number, v: number) => {
  const t = clamp01((v - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
};

/**
 * All sound. Driven only by the game context: the player's FlightState, entity positions, and the
 * `game`, `ui`, `phase` and `settings` events. Synthesised with the Web Audio API, with CC0
 * recordings layered in when their files are present (see samples.ts).
 *
 * Browsers keep audio suspended until the first key or pointer press, so the title screen is silent.
 */
export class AudioSystem implements System {
  private sh: Shared | null = null;
  private ctx!: GameContext;
  private samples!: SampleBank;
  private master!: GainNode;
  private analyser!: AnalyserNode;
  private bus!: { engine: GainNode; fx: GainNode; music: GainNode; ui: GainNode };
  private send!: { engine: GainNode; fx: GainNode; music: GainNode; ui: GainNode };
  private shEngine!: Shared;
  private shUi!: Shared;
  /** Low-pass over engine and effects: closes under sustained high g. */
  private strain!: BiquadFilterNode;
  private engine!: EngineVoice;
  private engineReverb!: GainNode;
  private echo!: { delay: DelayNode; wet: GainNode };
  private hangar!: GainNode;
  private desert!: GainNode;
  private falls!: GainNode;
  private current!: GainNode;
  private canopy!: GainNode;
  private nextImpact = 0;
  private lastStation = 0;
  private lastBolt = -1;
  private nextRumble = 0;
  private lastPassages = 0;
  private lastRescues = 0;
  private resultRound = 0;
  private radio?: { source:AudioBufferSourceNode; start:number; ending:boolean };
  private layers: { burn?: GainNode; thrust?: GainNode; wind?: GainNode } = {};
  private music!: Music;
  private remotes = new Map<string, RemoteEngine>();
  private settings: Settings = getSettings();
  private phase: GamePhase = 'menu';
  private unlocked = false;
  private failed = false;
  private faded = false;

  private launch = { stage: 0, t: 0 };
  private drive: EngineDrive = { thrust: 0, boost: 0, speed: 0, mach: 0, accel: 0, g: 1, running: 0 };
  private lastSpeed = 0;
  private lastBoost = 0;
  private wasSupersonic = false;
  private flightT = 0;
  private combatT = 0;
  private intensity = 0.1;
  private warn = { kind: '' as shots.WarningKind | '', next: 0 };
  private hadLock = false;

  init(ctx: GameContext) {
    this.ctx = ctx;
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    // The graph is built on the first key or pointer press: browsers refuse to start audio before one.
    const unlock = () => {
      if (!this.sh && !this.failed) {
        try {
          this.build(new AC({ latencyHint: 'interactive' }));
          for (const e of ctx.entities.values()) this.addRemote(e);
        } catch (err) {
          console.warn('[audio] unavailable', err);
          this.failed = true;
          this.sh = null;
          return;
        }
      }
      const ac = this.sh?.ac;
      if (!ac) return;
      if (ac.state !== 'running') void ac.resume();
      this.unlocked = true;
    };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
    document.addEventListener('visibilitychange', () => {
      const ac = this.sh?.ac;
      if (!ac || !this.unlocked) return;
      if (document.hidden) void ac.suspend();
      else void ac.resume();
    });

    ctx.events.on('settings', (s) => this.applySettings(s));
    ctx.events.on('phase', ({ phase }) => this.setPhase(phase));
    ctx.events.on('ui', ({ cue }) => this.onCue(cue));
    ctx.events.on('game', (e) => this.onGame(readEvent(e)));
    ctx.events.on('surface', e => this.surface(e));
    ctx.events.on('entityAdded', (e) => this.addRemote(e));
    ctx.events.on('entityRemoved', (e) => {
      this.remotes.get(e.id)?.dispose();
      this.remotes.delete(e.id);
    });
  }

  private build(ac: AudioContext) {
    const limiter = ac.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 12;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.22;
    this.master = gain(ac, 0);
    this.analyser = ac.createAnalyser();
    this.analyser.fftSize = 2048;
    // The compressor's attack lets explosion transients through; the ceiling keeps them under full scale.
    chain(this.master, limiter, ...ceiling(ac), ac.destination);
    limiter.connect(this.analyser);

    const convolver = ac.createConvolver();
    convolver.buffer = reverbImpulse(ac);
    chain(convolver, gain(ac, 0.5), this.master);
    // One reverb, one send per category, so a category's volume also governs its tail.
    this.send = { engine: gain(ac, 1), fx: gain(ac, 1), music: gain(ac, 1), ui: gain(ac, 1) };
    for (const g of Object.values(this.send)) g.connect(convolver);

    const sh: Shared = {
      ac,
      white: noiseBuffer(ac, 'white', 3, 11),
      pink: noiseBuffer(ac, 'pink', 5, 23),
      brown: noiseBuffer(ac, 'brown', 6, 37),
      reverb: this.send.fx,
    };
    this.sh = sh;
    this.shEngine = { ...sh, reverb: this.send.engine };
    this.shUi = { ...sh, reverb: this.send.ui };

    this.strain = filter(ac, 'lowpass', 20000, 0.5);
    this.strain.connect(this.master);
    this.bus = { engine: gain(ac, 1), fx: gain(ac, 1), music: gain(ac, 1), ui: gain(ac, 1) };
    this.bus.engine.connect(this.strain);
    this.bus.fx.connect(this.strain);
    this.bus.music.connect(this.master);
    this.bus.ui.connect(this.master);

    // Player engine. Wind bypasses the canyon echo; the engine feeds it.
    this.engine = new EngineVoice(this.shEngine, this.bus.engine);
    this.engine.out.connect(this.bus.engine);
    this.engineReverb = gain(ac, 0);
    chain(this.engine.out, this.engineReverb, this.send.engine);
    // Ground and canyon-wall reflection: one filtered slap whose delay follows height above terrain.
    const delay = ac.createDelay(1.2);
    delay.delayTime.value = 0.3;
    const wet = gain(ac, 0);
    const feedback = gain(ac, 0.32);
    chain(this.engine.out, delay, filter(ac, 'lowpass', 1500), wet, this.bus.engine);
    chain(wet, feedback, delay);
    this.echo = { delay, wet };

    // Hangar room tone: mains hum and air handling, mostly reverb.
    this.hangar = gain(ac, 0);
    this.hangar.connect(this.bus.fx);
    chain(this.hangar, gain(ac, 0.8), this.send.fx);
    for (const [f, l] of [[50, 0.02], [100.4, 0.016], [149.7, 0.012], [400, 0.004], [800.6, 0.002]]) {
      const o = ac.createOscillator();
      o.frequency.value = f;
      o.start();
      chain(o, gain(ac, l), this.hangar);
    }
    chain(loop(ac, sh.pink, 0.7), filter(ac, 'lowpass', 420), gain(ac, 0.07), this.hangar);
    chain(loop(ac, sh.brown, 0.5), filter(ac, 'lowpass', 90), gain(ac, 0.07), this.hangar);
    // Ventilation: the part of the room tone that small speakers can reproduce.
    chain(loop(ac, sh.pink, 0.9), filter(ac, 'bandpass', 1100, 0.4), gain(ac, 0.2), this.hangar);
    chain(loop(ac, sh.white, 0.8), filter(ac, 'highpass', 3500), gain(ac, 0.006), this.hangar);

    // Open desert: slow gusting wind, heard when low and slow.
    this.desert = gain(ac, 0);
    this.desert.connect(this.bus.fx);
    const gust = gain(ac, 0.6);
    chain(loop(ac, sh.white, 0.0008), filter(ac, 'lowpass', 6), gain(ac, 2.5)).connect(gust.gain);
    chain(loop(ac, sh.pink, 0.6), filter(ac, 'bandpass', 420, 0.5), gust, gain(ac, 0.3), this.desert);

    this.falls = gain(ac, 0);
    this.current = gain(ac, 0);
    this.canopy = gain(ac, 0);
    for (const out of [this.falls, this.current, this.canopy]) out.connect(this.bus.fx);
    chain(loop(ac, sh.pink, .8), filter(ac, 'bandpass', 320, .55), gain(ac, .68), this.falls);
    chain(loop(ac, sh.white), filter(ac, 'bandpass', 1250, .64), gain(ac, .21), this.falls);
    chain(loop(ac, sh.white, .86), filter(ac, 'bandpass', 2900, .55), gain(ac, .13), this.current);
    const rustle = gain(ac, .24);
    chain(loop(ac, sh.pink, .004), filter(ac, 'lowpass', 4), gain(ac, .5)).connect(rustle.gain);
    chain(loop(ac, sh.pink, 1.35), filter(ac, 'bandpass', 2150, .92), rustle, this.canopy);

    this.music = new Music({ ...sh, reverb: this.send.music }, this.bus.music);

    // Recorded layers join the synthesised beds when (and if) they load.
    this.samples = new SampleBank(ac);
    void this.samples.load();
    const layer = (buffer: AudioBuffer, out: AudioNode) => {
      const g = gain(ac, 0);
      chain(loop(ac, buffer), g, out);
      return g;
    };
    this.samples.when('afterburner', (b) => { this.layers.burn = layer(b, this.engine.out); });
    this.samples.when('thrust', (b) => { this.layers.thrust = layer(b, this.engine.out); });
    this.samples.when('windStrong', (b) => { this.layers.wind = layer(b, this.bus.engine); });
    this.samples.when('windDesert', (b) => chain(loop(ac, b), gain(ac, 0.9), this.desert));
  }

  // ---------------------------------------------------------------- state

  private applySettings(s: Settings) {
    this.settings = s;
    const sh = this.sh;
    if (!sh) return;
    const now = sh.ac.currentTime;
    const a = s.audio;
    glide(this.master.gain, a.master * a.master * 1.1, now, 0.05);
    const levels = { engine: a.engine * a.engine * 1.15, fx: a.effects * a.effects, music: a.music * a.music * 3, ui: a.interface * a.interface * 2.8 };
    for (const k of ['engine', 'fx', 'music', 'ui'] as const) {
      glide(this.bus[k].gain, levels[k], now, 0.05);
      glide(this.send[k].gain, levels[k], now, 0.05);
    }
    for (const r of this.remotes.values()) r.setModel(a.spatial);
  }

  private setPhase(phase: GamePhase) {
    this.phase = phase;
    if (phase === 'launch') {
      this.launch = { stage: 0, t: 0 };
    }
    if (phase === 'flight') {
      this.flightT = 0;
      this.lastSpeed = 0;
      this.wasSupersonic = true; // no boom for the launch itself
    }
  }

  private addRemote(e: AircraftEntity) {
    if (!this.sh || e.local || this.remotes.has(e.id)) return;
    this.remotes.set(e.id, new RemoteEngine(this.sh, this.bus.fx, this.settings.audio.spatial));
  }

  private onCue(cue: UiCue) {
    const sh = this.sh;
    if (!sh || sh.ac.state !== 'running') return;
    shots.uiCue(this.shUi, this.bus.ui, sh.ac.currentTime + 0.005, cue);
    if (cue === 'power') this.launch = { stage: 1, t: 0 };
    else if (cue === 'ignite') this.launch = { stage: 2, t: 0 };
    else if (cue === 'catapult') this.launch = { stage: 3, t: 0 };
  }

  /** A panner at a world position for one-shots; released after `life` seconds. */
  private at(pos: ArrayLike<number> | undefined, ref: number, life: number): AudioNode {
    const sh = this.sh!;
    if (!pos) return this.bus.fx;
    const p = sh.ac.createPanner();
    p.panningModel = this.settings.audio.spatial ? 'HRTF' : 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = ref;
    p.rolloffFactor = 1;
    p.maxDistance = 20000;
    p.positionX.value = pos[0];
    p.positionY.value = pos[1];
    p.positionZ.value = pos[2];
    p.connect(this.bus.fx);
    window.setTimeout(() => p.disconnect(), life * 1000);
    return p;
  }

  private where(e: CombatEvent): [number, number, number] | undefined {
    if (e.pos) return [e.pos[0], e.pos[1], e.pos[2]];
    const o = e.id ? this.ctx.entities.get(e.id)?.object.position : undefined;
    return o ? [o.x, o.y, o.z] : undefined;
  }

  private surface({pos, kind, scale}: ClientEvents['surface']) {
    const sh = this.sh;
    if (!sh || sh.ac.state !== 'running' || this.phase !== 'flight') return;
    const ac = sh.ac, now = ac.currentTime;
    const dist = this.ctx.camera.position.distanceTo(tmp.fromArray(pos));
    if (dist > 640 || (scale < 1 && now < this.nextImpact)) return;
    this.nextImpact = now + .11;
    const out = this.at(pos, 165, 3);
    const t = now + dist / (SPEED_OF_SOUND + this.drive.mach * SPEED_OF_SOUND);
    if (kind === 'metal') {
      this.samples.play('impact', out, t, .48 * scale, 1.14);
      return;
    }
    const water = kind === 'water';
    const src = ac.createBufferSource();
    src.buffer = water ? sh.white : sh.pink;
    const tone = filter(ac, 'bandpass', 800, .62);
    const g = gain(ac, 0);
    envelope(tone.frequency, t, [[0, water ? 370 : 2650], [.08, water ? 2400 : 760], [.48, 290]]);
    envelope(g.gain, t, [[0, .0001], [.011, scale * (water ? .49 : 1.3)], [.125, .14], [water ? .65 : .35, .0001]]);
    chain(src, tone, g, out);
    src.start(t);
    src.stop(t+.7);
    if (kind==='stone' && now>=this.nextRumble) {
      this.nextRumble=now+.39;
      for (let i=0;i<5;i++) {
        const at=t+.065+i*.09+Math.random()*.065;
        const chunk=ac.createBufferSource(), volume=gain(ac,0);
        chunk.buffer=sh.pink;
        envelope(volume.gain,at,[[0,.0001],[.006,scale*(.49-.07*i)],[.18,.0001]]);
        chain(chunk,filter(ac,'bandpass',260+Math.random()*800,1.5),volume,out);
        chunk.start(at,i*.4,.19);
      }
    }
  }

  private threatOutput(out:GainNode,by?:string) {
    const battle=this.ctx.clash;
    if (!battle) return out;
    let turn:number;
    if (by) {
      const source=this.ctx.entities.get(by);
      if (!source || !this.ctx.player) return out;
      const [x,,z]=this.ctx.player.flight.pos;
      const [sx,,sz]=source.flight.pos;
      turn=Math.atan2(sx-x,z-sz)+battle.heading;
    } else {
      const source=battle.cues.attacker(battle.frame,battle.me);
      if (!source) return out;
      turn=bearing(battle.me,source,battle.frame.time,-battle.heading).turn;
    }
    const node=this.sh!.ac.createStereoPanner();
    node.pan.value=.82*Math.sin(turn);
    node.connect(out);
    return node;
  }

  private onGame(e: CombatEvent) {
    const sh = this.sh;
    if (!sh || sh.ac.state !== 'running' || this.phase !== 'flight') return;
    const me = this.ctx.player?.id;
    const t = sh.ac.currentTime + 0.005;
    const pos = this.where(e);
    const own = e.id !== undefined && e.id === me;
    const dist = pos ? this.ctx.camera.position.distanceTo(tmp.set(pos[0], pos[1], pos[2])) : 0;
    // Sound takes time to arrive: distant events are heard late, as they would be.
    const late = Math.min(3, dist / SPEED_OF_SOUND);
    switch (e.type) {
      case 'fire':
        if (own || dist<650) this.combatT = Math.max(this.combatT,own ? 6 : 3);
        if (own) shots.cannon(sh, this.bus.fx, t, true);
        else shots.cannon(sh, this.at(pos, 70, 2), t + late, false);
        break;
      case 'missile': {
        this.combatT = 14;
        const out = own ? this.bus.fx : this.at(pos, 120, 6);
        const at = own ? t : t + late;
        shots.missileLaunch(sh, out, at);
        this.samples.play(Math.random() < 0.5 ? 'missileA' : 'missileB', out, at, own ? 0.5 : 0.8);
        break;
      }
      case 'flare':
        shots.flare(sh, own ? this.bus.fx : this.at(pos, 60, 2), own ? t : t + late);
        break;
      case 'hit':
        this.combatT = 14;
        if (own) {
          const out=this.threatOutput(this.bus.fx,e.by);
          shots.hullHit(sh, out, t);
          this.samples.play('impact', out, t, 0.7, 0.9 + Math.random() * 0.2);
        } else if (e.by === me) shots.hitConfirm(this.shUi, this.bus.ui, t, this.ctx.clash?.cues.streak);
        break;
      case 'destroyed':
      case 'explosion': {
        this.combatT = 14;
        if (e.type==='destroyed' && !own && e.by===me && me && this.ctx.clash)
          shots.takedown(this.shUi,this.bus.ui,t);
        const out = own ? this.bus.fx : this.at(pos, 350, 16);
        const at = own ? t : t + late;
        const far = dist > 2500;
        shots.explosion(sh, out, at, far ? 0.6 : 1);
        this.samples.play(far ? 'explosionFar' : Math.random() < 0.5 ? 'explosionA' : 'explosionB', out, at, 0.9);
        break;
      }
    }
  }

  // ---------------------------------------------------------------- frame

  private transmission(ctx: GameContext, ac: AudioContext, flying: boolean) {
    const battle = ctx.clash;
    const time = battle?.frame.time ?? 0;
    const ending = !!battle?.finished && (battle.arena || battle.me.extracted) &&
      battle.frame.pack.every(p => p===battle.me || standings(battle.me,p)<0);
    const story = flying && battle && !battle.warmup && !battle.lobby && !battle.paused &&
      (battle.solo || battle.status==='LIVE') && (time<0 || ending);
    const offset = BRIEFING_SECONDS + (ending ? 0 : time);
    if (this.radio && (!story || this.radio.ending!==ending ||
      (!ending && Math.abs(ac.currentTime-this.radio.start-offset)>.45))) {
      this.radio.source.stop();
      this.radio = undefined;
    }
    const track = this.samples.get(battle?.arena ? 'breakaway' : 'dispatch');
    if (story && track && !this.radio) {
      const source = ac.createBufferSource();
      source.buffer = track;
      source.connect(this.bus.ui);
      source.start(ac.currentTime,offset,ending ? track.duration-offset : -time);
      this.radio = { source, start:ac.currentTime-offset, ending };
    }
    return story && !ending;
  }

  update(ctx: GameContext, dt: number) {
    const sh = this.sh;
    if (!sh || sh.ac.state !== 'running') return;
    const ac = sh.ac;
    const now = ac.currentTime;
    const p = ctx.player;
    const flying = this.phase === 'flight' && !!p;
    const briefing = this.transmission(ctx,ac,flying);
    this.combatT = Math.max(0, this.combatT - dt);

    // Listener rides the camera.
    const cam = ctx.camera;
    cam.getWorldDirection(fwd);
    up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    const l = ac.listener;
    if (l.positionX) {
      l.positionX.setTargetAtTime(cam.position.x, now, 0.03);
      l.positionY.setTargetAtTime(cam.position.y, now, 0.03);
      l.positionZ.setTargetAtTime(cam.position.z, now, 0.03);
      l.forwardX.setTargetAtTime(fwd.x, now, 0.03);
      l.forwardY.setTargetAtTime(fwd.y, now, 0.03);
      l.forwardZ.setTargetAtTime(fwd.z, now, 0.03);
      l.upX.setTargetAtTime(up.x, now, 0.03);
      l.upY.setTargetAtTime(up.y, now, 0.03);
      l.upZ.setTargetAtTime(up.z, now, 0.03);
    } else {
      l.setPosition(cam.position.x, cam.position.y, cam.position.z);
      l.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
    }

    const d = this.drive;
    let agl = 1e5;
    let alt = 0;
    if (flying && p) {
      const f = p.flight;
      const spec = AIRCRAFT[p.aircraft];
      const speed = Math.hypot(f.vel[0], f.vel[1], f.vel[2]);
      this.flightT += dt;
      const accel = this.lastSpeed > 0 && dt > 0 ? (speed - this.lastSpeed) / dt : 0;
      this.lastSpeed = speed;
      d.accel += (accel - d.accel) * Math.min(1, dt * 4);
      d.thrust = f.thrust;
      d.boost = f.boost;
      d.speed = speed / spec.boostSpeed;
      d.mach = speed / SPEED_OF_SOUND;
      d.g = f.g;
      d.running = 1;

      // Afterburner light-off on the rising edge.
      if (f.boost > 0.12 && this.lastBoost <= 0.12 && this.flightT > 1) shots.ignition(this.shEngine, this.bus.engine, now);
      this.lastBoost = f.boost;
      const supersonic = d.mach >= 1;
      if (supersonic !== this.wasSupersonic && this.flightT > 2) {
        shots.machThump(sh, this.bus.fx, now);
        if (supersonic) this.samples.play('sonicBoom', this.bus.fx, now, 0.35);
      }
      this.wasSupersonic = supersonic;

      alt = f.pos[1];
      agl = Math.max(0, f.pos[1] - heightAt(f.pos[0], f.pos[2]));
      if (!ctx.canyon) this.updateWarnings(p, isStalling(f, spec.minSpeed, speed), now);
    } else {
      this.updateLaunchDrive(dt);
      this.warn.kind = '';
    }
    this.engine.update(d);

    // Recorded layers follow the same drive as the synthesised ones.
    const run = d.running;
    if (this.layers.burn) glide(this.layers.burn.gain, 0.5 * d.boost * d.boost * run, now, 0.1);
    if (this.layers.thrust) glide(this.layers.thrust.gain, 0.22 * d.thrust * run * (1 - 0.5 * d.boost), now, 0.1);
    if (this.layers.wind) glide(this.layers.wind.gain, flying ? 0.5 * d.speed * d.speed : 0, now, 0.15);

    // Environment. Close to the ground the engine comes back off the rock a moment later;
    // thin air at altitude takes the top off everything.
    const near = flying ? 1 - smooth(60, 520, agl) : 0;
    const battle=ctx.clash;
    const me=battle?.me;
    const active=battle?.arena && me && !battle.finished && !briefing && !battle.paused && !me.dead;
    let tunnel=0;
    if (active) {
      for (const pass of PASSAGES) {
        if (Math.abs(pass.z-me.z)>550 || Math.abs(pass.x-me.x)>550) continue;
        const {along,gap}=passageSection(pass,me.x,me.y,me.z);
        if (gap>0) tunnel=Math.max(tunnel,1-smooth(pass.depth*.5,pass.depth+80,Math.abs(along)));
      }
      if (this.lastPassages<me.brushes || this.lastRescues<me.signals) this.music.discovery();
      const time=battle.frame.time, bolt=Math.floor(time/7);
      if (bolt!==this.lastBolt && bolt>=3 && bolt<=6 && time%7<.5) {
        this.lastBolt=bolt;
        const thunder=ac.createBufferSource(),volume=gain(ac,0);
        thunder.buffer=sh.brown;
        const t=now+.65+.19*(bolt%3);
        envelope(volume.gain,t,[[0,.0001],[.04,.73],[.38,.24],[.55,.47],[2.9,.0001]]);
        chain(thunder,filter(ac,'lowpass',290),volume,this.bus.fx);
        volume.connect(this.send.fx);
        thunder.start(t,bolt%3,3);
      }
    }
    this.lastPassages=me?.brushes ?? 0;
    this.lastRescues=me?.signals ?? 0;
    if (!battle?.finished) this.resultRound=0;
    else if (this.resultRound!==battle.frame.round) {
      this.resultRound=battle.frame.round;
      this.lastBolt=-1;
      const won=battle.warmup ? battle.warmup.finishTime>0 :
        (battle.arena || battle.me.extracted) && battle.frame.pack.every(f=>f===battle.me || standings(battle.me,f)<0);
      this.music.finish(won);
    }
    glide(this.echo.wet.gain, Math.max(0.5 * near,.74*tunnel), now, 0.15);
    const delay=Math.min(1.1,Math.max(.05,2*agl/SPEED_OF_SOUND));
    glide(this.echo.delay.delayTime, delay*(1-tunnel)+.11*tunnel, now, .3);
    const thin = flying ? smooth(4000, 9000, alt) : 0;
    const load = flying ? smooth(6, 9.5, Math.abs(d.g)) : 0;
    glide(this.strain.frequency, 20000 * Math.pow(0.07, Math.max(load, thin * 0.45)), now, 0.25);
    const [x,,z] = p?.flight.pos ?? [0,0,0];
    const valley = near * (1 - smooth(600,1600,Math.abs(x - trenchX(z)))) * smooth(11000,12000,-z) * (1-smooth(21200,22600,-z));
    const water = valley && overWater(x,z) ? valley : 0;
    const falls = CASCADES.reduce((v,f) => Math.max(v, 1-smooth(100,670,Math.hypot(x-f.x,z+f.d))),0);
    const span = 1-smooth(0,135,Math.hypot(z-VIADUCT.z,alt-VIADUCT.y));
    glide(this.falls.gain, near * falls, now, .19);
    glide(this.current.gain, water * (1 - smooth(10,145,agl)), now, .12);
    glide(this.canopy.gain, valley * smooth(13900,15700,-z) * (1 - .63*water), now, .32);
    glide(this.desert.gain, flying ? (1 - valley) * (1 - smooth(300, 2500, agl)) * Math.max(0,1 - 0.7 * d.speed) * 0.8 : 0, now, 0.5);
    glide(this.hangar.gain, flying ? 0 : 1, now, 0.4);
    glide(this.engineReverb.gain, flying ? .04 + .19 * near * (1-valley) + Math.max(.42 * span,.63*tunnel) : .5, now, .12);

    if (flying && p) this.updateRemotes(ctx, p, now);

    // Score: quiet in the hangar, lifts through the launch, follows afterburner and combat in the air.
    let target = 0.14;
    if (this.phase === 'launch') target = 0.35 + 0.2 * this.launch.stage;
    else if (briefing) target = .12 + .62*smooth(-42,-1,ctx.clash!.frame.time);
    else if (battle?.finished) target=.18;
    else if (flying) {
      const duration=battle?.warmup?.duration ?? HEAT_SECONDS;
      const finale=battle ? smooth(duration-18,duration-4,battle.frame.time) : 0;
      target = .38 + .16*d.boost + .34*clamp01(this.combatT/6) + .32*finale + .17*tunnel;
    }
    this.intensity += (target - this.intensity) * Math.min(1, dt * (target > this.intensity ? 1.2 : 0.25));
    this.music.update(this.intensity, this.phase === 'menu' ? 'menu' : 'flight');
    if (flying && (ctx.clash || ctx.canyon)) {
      const reveals = ctx.clash ? [7700,11200,20150,21900] : [11200,20150];
      if (-z - this.lastStation < 500 && reveals.some(d => this.lastStation < d && -z >= d)) this.music.vista();
      this.lastStation = -z;
    }

    // Fade in from silence once unlocked; avoids a click on the first frame.
    if (!this.faded) {
      this.faded = true;
      this.applySettings(this.settings);
    }
  }

  /** The aircraft on the catapult: there is no FlightState yet, so the launch cues stand in for it. */
  private updateLaunchDrive(dt: number) {
    const d = this.drive;
    const L = this.launch;
    L.t += dt;
    const k = Math.min(1, dt * 2);
    const stage = this.phase === 'launch' ? L.stage : 0;
    const want = stage === 0
      ? { running: 0, thrust: 0, boost: 0, speed: 0 }
      : stage === 1
        ? { running: 1, thrust: 0.1 + 0.3 * smooth(0, 2.5, L.t), boost: 0, speed: 0 }
        : stage === 2
          ? { running: 1, thrust: 1, boost: 1, speed: 0 }
          : { running: 1, thrust: 1, boost: 1, speed: 0.6 * smooth(0, 2, L.t) };
    d.running += (want.running - d.running) * k;
    d.thrust += (want.thrust - d.thrust) * k;
    d.boost += (want.boost - d.boost) * Math.min(1, dt * 5);
    d.speed += (want.speed - d.speed) * Math.min(1, dt * 4);
    d.mach = d.speed * 1.5;
    d.accel = stage === 3 ? 90 : stage === 1 ? 40 : 0;
    d.g = 1;
  }

  private updateWarnings(p: AircraftEntity, stalling: boolean, now: number) {
    const battle=this.ctx.clash;
    if (battle && (battle.paused || battle.lobby || battle.frame.time<0 || battle.finished)) {
      this.warn.kind='';
      return;
    }
    const c = combatOf(p);
    const f = p.flight;
    const lock = c?.lock ?? 0;
    let kind: shots.WarningKind | '' = '';
    if (battle?.me.incoming) kind = 'incoming';
    else if (c?.incoming?.length) kind = 'missile';
    else if (terrainAhead(f.pos[0], f.pos[1], f.pos[2], f.vel)) kind = 'terrain';
    else if (c?.lockedBy) kind = 'locked';
    else if (stalling) kind = 'stall';
    else if (lock > 0.02 && lock < 1) kind = 'acquire';
    if (p.hp <= 0) kind = ''; // a wreck has nothing left to warn
    if (kind !== this.warn.kind) {
      this.warn.kind = kind;
      this.warn.next = now;
    }
    if (kind && now >= this.warn.next) {
      const out=kind==='incoming' ? this.threatOutput(this.bus.ui) : this.bus.ui;
      this.warn.next = now + shots.warning(this.shUi, out, now + 0.01, kind, lock);
    }
    const locked = lock >= 1;
    if (locked && !this.hadLock) shots.warning(this.shUi, this.bus.ui, now + 0.01, 'lock');
    this.hadLock = locked;
  }

  private updateRemotes(ctx: GameContext, p: AircraftEntity, now: number) {
    const sh = this.sh!;
    const cam = ctx.camera.position;
    const pv = p.flight.vel;
    for (const [id, voice] of this.remotes) {
      const e = ctx.entities.get(id);
      if (!e || e.hp <= 0) {
        voice.update(0, -1e5, 0, 1e5, 0, 0, 0);
        continue;
      }
      const o = e.object.position;
      const dx = o.x - cam.x, dy = o.y - cam.y, dz = o.z - cam.z;
      const dist = Math.hypot(dx, dy, dz) || 1;
      const ev = e.flight.vel;
      const closing = -((ev[0] - pv[0]) * dx + (ev[1] - pv[1]) * dy + (ev[2] - pv[2]) * dz) / dist;
      if (voice.update(o.x, o.y, o.z, dist, closing, e.flight.thrust, e.flight.boost)) {
        // Keep the pass attached to the moving jet rather than its entry point.
        shots.flyby(sh, voice.panner, now);
        this.samples.play('flyby', voice.panner, now, .84, 1+clamp01(closing/500)*.31, 1.6);
      }
    }
  }

  /** RMS of the master output, 0..1. For automated checks. */
  level(): number {
    if (!this.sh) return 0;
    const data = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += v * v;
    return Math.sqrt(sum / data.length);
  }

  get state(): string {
    return this.sh?.ac.state ?? 'unavailable';
  }

  dispose() {
    for (const r of this.remotes.values()) r.dispose();
    this.engine?.dispose();
    void this.sh?.ac.close();
    this.sh = null;
  }
}
