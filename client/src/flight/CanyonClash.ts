import { Client, type Room } from '@colyseus/sdk';
import * as THREE from 'three';
import {
  AIRCRAFT, ARENA_ROOM, CLASH_ROOM, RESCUE_BONUS, arenaSpeed, forward, Clash, COUNTDOWN_SECONDS, HEAT_SECONDS, PACE, clamp, clashPos, createFlightState, damp, heightAt, idle,
  rival, v3, CROSSINGS, OUTCROPS, THREAD_BONUS, RELAY_BONUS, RELAYS, EXTRACTION_BONUS, ROLL_SECONDS, PASS_BONUS, SKIM_LIMIT, type ClashEvent, type ClashFrame, type Stick,
} from '@mach/shared';
import { createAircraftObject, viewOf } from '../aircraft/createAircraft';
import { CombatEffects } from '../combat/Effects';
import type { AircraftEntity, GameContext } from '../core/types';
import { controls } from '../core/Input';
import { serverUrl, waitForServer } from '../net/server';
import { OFFLINE } from '../ui/session';
import { BattleScene } from './BattleScene';
import { ClashPlayback } from './ClashPlayback';
import { FlightCues } from './FlightCues';
import { Warmup } from './Warmup';
import { duelBest, nextPin, recordFinish } from './BreakawayLog';
import { DOWN_BONUS, PASSAGES, passageAward } from '@mach/shared';

export class CanyonClash {
  private sim = new Clash();
  private input = new Map<number, Stick>();
  private remote = new ClashPlayback();
  private room?: Room;
  private planes: AircraftEntity[] = [];
  get arena() { return this.scene.arena; }
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private rotation = new THREE.Quaternion();
  private previous = this.sim.pack.map(() => ({ pos:new THREE.Vector3(), quat:new THREE.Quaternion(), body:new THREE.Quaternion() }));
  private offline = OFFLINE;
  private joining = false;
  lobby?: ClashFrame['lobby'];
  frame = this.sim.frame();
  slot = 0;
  paused = false;
  status = OFFLINE ? 'SOLO' : 'LOADING';
  heading = 0;
  bank = 0;
  pitch = 0;
  message = '';
  flash = 0;
  hurt = 0;
  readonly cues = new FlightCues();
  pin = -1;
  records?: ReturnType<typeof recordFinish>;
  bestDuel?: number;
  selectPin(index:number) {
    if (!this.arena || this.paused || this.frame.time<0 || this.finished) return;
    if (index===-1 || (PASSAGES[index] && !(this.me.passages & (1<<index)))) this.pin=index;
  }
  cyclePin(direction:1|-1) {
    this.selectPin(nextPin(this.pin,this.me.passages,direction));
  }
  get me() { return this.frame.pack[this.slot]; }
  get target() { return rival(this.me, this.frame.pack, this.planes.map(p => p.flight.pos),this.frame.time,this.frame.round,this.cues.chasing); }
  get warmup() { return this.sim instanceof Warmup ? this.sim : undefined; }
  get finished() { return this.warmup?.finished ?? this.frame.time >= HEAT_SECONDS; }
  get solo() { return this.offline; }
  get canSkip() {
    return this.frame.time < -COUNTDOWN_SECONDS && (this.solo || this.frame.director===this.slot);
  }
  skip() {
    if (!this.canSkip) return;
    if (this.solo) this.sim.skipBriefing();
    else this.room?.send('skip',{});
  }
  get invite() {
    return this.room ? `${location.origin}${location.pathname}?clash=${encodeURIComponent(this.room.roomId)}${this.arena ? '&arena=1' : ''}` : '';
  }

  constructor(private ctx: GameContext, private scene: BattleScene, private friends = false, warmup=false) {
    this.begin(warmup);
  }

  private begin(warmup:boolean,duel=false) {
    this.sim=warmup ? new Warmup(duel) : new Clash(this.arena);
    this.offline=warmup || OFFLINE;
    this.status=duel ? 'ACE DUEL' : warmup ? 'WARM-UP' : this.solo ? 'SOLO' : 'LOADING';
    if (!warmup) this.sim.beginBriefing();
    this.sim.seat(0, this.ctx.player!.name, this.ctx.player!.aircraft);
    this.frame = this.sim.frame();
    this.seat(0);
    this.pose();
  }

  leaveWarmup(action:'retry'|'toggle'|'play') {
    if (!this.warmup) return;
    this.resetEffects();
    controls.cursor.active=false;
    const duel=action==='toggle' ? !this.warmup.duel : this.warmup.duel;
    this.begin(action!=='play',action!=='play' && duel);
  }

  startHeat() {
    if (this.lobby?.host === this.slot && !this.lobby.countdown) this.room?.send('start', {});
  }

  // Let the first scene compile before reserving a seat. Keep the last canvas
  // frame during the handshake so rendering can't starve the socket callbacks.
  holdFrame() {
    if (this.status === 'RECONNECTING') return true;
    if (this.status === 'LIVE' && !this.lobby) return this.remote.deferDraw(performance.now());
    if (this.status === 'LOADING') {
      this.status = 'JOINING';
      return false;
    }
    if (this.status !== 'JOINING' && this.status !== 'WAKING SERVER') return false;
    if (!this.joining) {
      this.joining = true;
      void this.connect();
    }
    return true;
  }

  private seat(slot: number) {
    if (this.planes.length===this.frame.pack.length && this.slot === slot) return;
    const ctx = this.ctx;
    for (const p of this.planes) {
      if (p.local) continue;
      ctx.scene.remove(p.object);
      ctx.entities.delete(p.id);
      ctx.events.emit('entityRemoved', p);
    }
    this.slot = slot;
    this.planes = this.frame.pack.map(f => {
      if (f.slot === slot) return ctx.player!;
      const aircraft = f.aircraft;
      const object = createAircraftObject(aircraft);
      const p: AircraftEntity = {
        id: `clash-${f.slot}`, aircraft, object, local: false, ai: !f.human, name: f.name,
        hp: AIRCRAFT[aircraft].hp, flight: createFlightState(clashPos(this.frame.time, f)),
      };
      viewOf(object)?.setHostile(true);
      ctx.scene.add(object);
      ctx.entities.set(p.id, p);
      ctx.events.emit('entityAdded', p);
      return p;
    });
  }

  private async connect(retry = true) {
    if (import.meta.env.VITE_SERVER_URL) {
      const awake = await waitForServer(() => { this.status = 'WAKING SERVER'; });
      if (!awake) return this.fallback('SERVER UNREACHABLE');
      this.status = 'JOINING';
    }
    const id = new URLSearchParams(location.search).get('clash');
    const client = new Client(serverUrl());
    const options = { name: this.ctx.player!.name, aircraft: this.ctx.player!.aircraft };
    const timeout = window.setTimeout(() => this.fallback('JOIN TIMED OUT'), 15000);
    try {
      const mode = this.arena ? ARENA_ROOM : CLASH_ROOM;
      const room = this.friends ? await client.create(mode, { ...options, friends: true })
        : id ? await client.joinById(id, options) : await client.joinOrCreate(mode, options);
      if (this.offline) {
        void room.leave();
        return;
      }
      if (room.name !== mode) {
        void room.leave();
        throw new Error('Wrong room');
      }
      this.room = room;
      room.reconnection.minUptime = 0;
      room.onMessage<number>('seat', slot => this.seat(slot));
      room.onMessage<ClashFrame>('frame', frame => {
        this.status = 'LIVE';
        this.lobby = frame.lobby;
        if (this.lobby) {
          this.frame = frame;
          this.pose();
          return;
        }
        this.remote.push(frame);
      });
      room.onDrop(() => {
        this.remote.reset();
        this.status = 'RECONNECTING';
      });
      room.onLeave(() => this.fallback('DISCONNECTED'));
      window.addEventListener('pagehide', () => void room.leave(true), { once: true });
    } catch (err) {
      if (this.offline) return;
      const expired = (err as { code?: number })?.code === 524;
      if (expired && retry) void this.connect(false);
      else this.fallback(expired ? 'JOIN TIMED OUT' : id ? 'ROOM FULL OR CLOSED' : 'JOIN FAILED');
    } finally {
      clearTimeout(timeout);
    }
  }

  private fallback(reason: string) {
    this.room = undefined;
    this.lobby = undefined;
    this.remote.reset();
    this.status = `${reason} · SOLO`;
    this.offline = true;
    if (this.frame.pack[this.slot].human) this.sim.continueSolo(this.frame, this.slot);
    else this.seat(0);
    this.frame = this.sim.frame();
    CombatEffects.current?.clear();
    this.pose();
  }

  restart() {
    if (!this.solo) return;
    if (this.warmup) return this.leaveWarmup('retry');
    this.sim.restart();
    this.frame = this.sim.frame();
    this.resetEffects();
    this.pose();
  }

  private resetEffects() {
    this.cues.reset();
    this.pin=-1;
    this.flash = this.hurt = 0;
    CombatEffects.current?.clear();
  }

  step(dt: number) {
    if (this.paused && this.solo) return;
    const { roll, pitch, boost, brake, fire, missile, flare } = this.ctx.input;
    if (this.warmup && (this.finished || (!this.frame.time && !controls.chase && !fire && !missile &&
      !boost && !brake && (controls.cursor.active || (!roll && !pitch))))) return;
    const stick = this.paused ? idle() : { roll, pitch, boost, brake, fire, missile, flare, cursor:controls.cursor.active, dodge:this.ctx.input.yaw };
    if (this.arena) this.cues.assist(this.frame,this.me,stick,controls.chase,
      !!(this.paused || this.finished || this.lobby || controls.routeMap || roll || pitch));
    if (controls.chase && stick.fire && this.cues.chasing<0 && this.target<0) stick.fire=false;
    this.flash = Math.max(0, this.flash - dt);
    this.hurt = Math.max(0, this.hurt - dt);
    if (this.offline) {
      this.input.set(this.slot, stick);
      this.sim.step(this.input, dt);
      this.frame = this.sim.frame();
      if (this.warmup?.duel && this.finished) this.bestDuel=duelBest(this.warmup.finishTime);
      this.pose();
      this.frame.events.forEach(e => this.effect(e));
    } else if (this.room && this.status === 'LIVE' && !this.lobby) {
      const frame = this.remote.advance(this.slot, stick, dt, inputTick => this.room!.send('stick', { ...stick, inputTick }));
      if (!frame) return;
      if (frame.round !== this.frame.round) this.resetEffects();
      this.frame = frame;
      this.pose();
      frame.events.forEach(e => this.effect(e));
    }
  }

  interpolate(alpha: number) {
    for (const [i,p] of this.planes.entries()) {
      if (p.local) continue;
      const prev = this.previous[i];
      p.object.position.fromArray(p.flight.pos).lerp(prev.pos,1-alpha);
      p.object.quaternion.fromArray(p.flight.quat).slerp(prev.quat,1-alpha);
    }
  }

  private pose() {
    const { time, pack, round } = this.frame;
    if (this.arena) {
      if (this.pin>=0 && (this.me.passages & (1<<this.pin))) this.pin=-1;
      if (!this.warmup && this.finished && this.records?.round!==round) this.records=recordFinish(round,this.me,this.records);
    }
    for (const f of pack) {
      const p = this.planes[f.slot];
      if (!p.local && p.aircraft !== f.aircraft) {
        this.ctx.scene.remove(p.object);
        this.ctx.events.emit('entityRemoved', p);
        p.aircraft = f.aircraft;
        p.object = createAircraftObject(f.aircraft);
        viewOf(p.object)?.setHostile(true);
        this.ctx.scene.add(p.object);
        this.ctx.events.emit('entityAdded', p);
      }
      p.ai = !f.human;
      p.name = f.name;
      p.hp = AIRCRAFT[p.aircraft].hp * f.hp / 100;
      const view = viewOf(p.object);
      if (view && view.destroyed !== !!f.dead) view.setDestroyed(!!f.dead);
      const flight = p.flight;
      const prev = this.previous[f.slot];
      prev.pos.fromArray(flight.pos);
      prev.quat.fromArray(flight.quat);
      const pos = flight.pos = clashPos(time, f);
      const path = f.arena ? forward(f) : v3.add(clashPos(time + 0.36, f), pos, -1);
      const heading = f.arena ? -f.az : -Math.atan2(path[0], -path[2]);
      const pitch = f.arena ? f.el : Math.atan2(path[1], -path[2]);
      const next = f.arena ? path : v3.add(clashPos(time + 0.96, f), pos, -1);
      const turn = f.arena ? 0 : heading + Math.atan2(next[0], -next[2]);
      const bank = clamp(f.dx * 0.007 + turn * 1.65, -0.95, 0.95);
      const cut = Math.hypot(pos[0]-prev.pos.x,pos[1]-prev.pos.y,pos[2]-prev.pos.z)>55 || this.lobby || this.status === 'LOADING';
      this.rotation.setFromEuler(this.euler.set(f.arena ? pitch : pitch + f.dy * 0.003, f.arena ? heading : heading - f.dx * 0.002, -bank, 'YXZ'));
      if (!cut) this.rotation.slerp(prev.body,1-damp(16,1/60));
      prev.body.copy(this.rotation);
      if (f.spin) {
        const t=1-f.spin/ROLL_SECONDS;
        this.rotation.multiply(this.eulerQuat.setFromEuler(this.euler.set(0,0,-f.spinDir*Math.PI*2*t*t*(3-2*t))));
      }
      if (cut) {
        prev.pos.fromArray(pos);
        prev.quat.copy(this.rotation);
      }
      this.rotation.toArray(flight.quat);
      const speed = PACE + f.thrust * 81 - f.ahead * 0.42;
      flight.vel = f.arena ? v3.scale(path,arenaSpeed(f)) : v3.add(v3.scale(path, speed / -path[2]), [f.dx, f.dy, 0]);
      flight.speed = v3.len(flight.vel);
      flight.mach = flight.speed / 340;
      flight.agl = pos[1] - heightAt(pos[0], pos[2]);
      flight.boost = Math.max(0, f.thrust);
      flight.thrust = 0.6 + f.thrust * 0.4;
      flight.g = 1 + Math.abs(bank) * (f.arena ? 5.5 : 3) + (f.spin ? 1.2 : 0);
      flight.surfaces.airbrake = Math.max(0, -f.thrust);
      flight.surfaces.aileron = f.dx / 100;
      flight.surfaces.elevator = f.dy / 80;
      if (p.local) {
        this.heading = heading;
        this.bank = bank;
        this.pitch = pitch;
      } else {
        p.object.position.fromArray(pos);
        p.object.quaternion.copy(this.rotation);
      }
    }
    this.scene.update(time,this.frame.round,this.frame.claimed);
  }

  private eulerQuat = new THREE.Quaternion();

  private effect(e: ClashEvent) {
    this.cues.event(e,this.frame,this.slot);
    if (e.type==='skimMiss') return;
    const { events } = this.ctx;
    const p = this.planes[e.slot];
    const id = p.id;
    const tick = Math.floor(this.frame.time * 60);
    if (e.type === 'rescue') {
      if (p.local) events.emit('ui',{cue:'select'});
      this.notice(`${p.local ? 'YOU' : p.name}   /   SOS +${RESCUE_BONUS}${p.local ? '   /   FULL BOOST' : ''}`,1.4);
    } else if (e.type === 'skim') {
      if (p.local) {
        events.emit('ui',{cue:'ignite'});
        const boost=this.me.reserve>=.999 ? 'BOOST FULL' : '+1 BOOST BAR';
        this.notice(`LAKE RUN ${this.me.skims}/${SKIM_LIMIT}   +${e.points}   /   ${boost}`,1.4);
      }
    } else if (e.type === 'relay') {
      const finish = e.index === RELAYS.length;
      if (p.local) events.emit('ui', { cue: 'select' });
      this.notice(`${p.local ? 'YOU' : p.name}   /   ${finish ? 'UPLINK' : `RELAY 0${e.index+1}`}   +${finish ? EXTRACTION_BONUS : RELAY_BONUS}`, 1.4);
    } else if (e.type === 'pass') {
      if (p.local) {
        events.emit('ui',{cue:'ignite'});
        this.notice(`FLYBY   +${PASS_BONUS}   /   BOOST REFILL`,1.15);
      }
    } else if (e.type === 'signal') {
      if (p.local) {
        events.emit('ui',{ cue:e.secured ? 'select' : 'deny' });
        this.notice(e.secured ? 'SIGNAL CAPTURED' : 'SIGNAL MISSED',1);
      }
    } else if (e.type === 'passage') {
      if (p.local) {
        events.emit('ui',{cue:'select'});
        const chain=e.chain>1 ? `CHAIN ${e.chain}   /   ` : '';
        this.notice(`${chain}${PASSAGES[e.index].name}   +${passageAward(e.chain)}   /   +2 BOOST`,1.4);
      }
    } else if (e.type === 'thread') {
      if (p.local) {
        events.emit('ui', { cue: 'select' });
        this.notice(`CLOSE PASS   +${THREAD_BONUS}   /   BOOST REFILL`,1);
      }
    } else if (e.type === 'pulse') {
      const vel = v3.add(v3.scale(v3.add(e.end, e.origin, -1), 6), p.flight.vel);
      events.emit('game', { type: 'fire', id, shot: e.shot, tick, origin: e.origin, vel, seed: e.shot });
      if (e.target < 0) return;
      const victim = this.planes[e.target];
      events.emit('game', { type: 'hit', id: victim.id, by: id, weapon: 'cannon', damage: p.ai ? 5 : 8, hp: this.frame.pack[e.target].hp, pos: e.end });
      if (victim.local) this.hurt = 0.18;
    } else if (e.type === 'down') {
      if (p.local) this.flash=0;
      events.emit('game', { type: 'destroyed', id, by: this.planes[e.by]?.id, pos: e.pos, vel: p.flight.vel });
      if (e.by === this.slot) this.notice(`${this.frame.pack[e.slot].name} DOWN   +${DOWN_BONUS}`, 1.3);
    } else if (e.type === 'return') {
      events.emit('game', { type: 'spawn', id });
    } else if (e.type === 'rock' || e.type === 'collision' || e.type === 'cliff') {
      CombatEffects.current?.explode(e.pos, [0, -30, 0], 0.48);
      if (p.local) {
        this.hurt = 0.6;
        const name = e.type === 'rock' ? 'ROCK' : e.type === 'cliff' ? OUTCROPS[e.index].name : CROSSINGS[e.index].name;
        this.notice(`${name} IMPACT`, 1);
      }
    } else if (e.type === 'launch') {
      events.emit('game', { type: 'missile', mid: e.mid, id, pos: e.pos, vel: p.flight.vel, target: this.planes[e.target].id });
    } else {
      const victim = this.planes[e.target];
      const evade = e.type === 'evade';
      events.emit('game', { type: 'missileEnd', id, mid: e.mid, reason: evade ? 'expired' : 'hit', pos: e.pos });
      if (evade && this.frame.pack[e.target].flare > 3.8) {
        events.emit('game', { type: 'flare', id: victim.id, fid: e.mid, seed: tick, pos: e.pos, vel: victim.flight.vel });
        if (victim.local) this.notice('EVADED', 0.8);
      }
      if (!evade && victim.local) this.hurt = 0.6;
    }
  }

  private notice(message: string, duration: number) {
    this.message = message;
    this.flash = duration;
  }
}
