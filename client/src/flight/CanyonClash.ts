import { Client, type Room } from '@colyseus/sdk';
import * as THREE from 'three';
import {
  AIRCRAFT, CLASH_ROOM, Clash, HEAT_SECONDS, PACE, clamp, clashPos, createFlightState, heightAt, idle,
  lerp, rival, v3, type ClashEvent, type ClashFrame, type Stick,
} from '@mach/shared';
import { createAircraftObject, viewOf } from '../aircraft/createAircraft';
import { CombatEffects } from '../combat/Effects';
import type { AircraftEntity, GameContext } from '../core/types';
import { serverUrl, waitForServer } from '../net/server';
import { OFFLINE } from '../ui/session';
import { BattleScene } from './BattleScene';

export class CanyonClash {
  private sim = new Clash();
  private input = new Map<number, Stick>();
  private remote: ClashFrame[] = [];
  private room?: Room;
  private sendIn = 0;
  private planes: AircraftEntity[] = [];
  private scene: BattleScene;
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private rotation = new THREE.Quaternion();
  private offline = OFFLINE;
  private joining = false;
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
  get me() { return this.frame.pack[this.slot]; }
  get target() { return rival(this.me, this.frame.pack, this.planes.map(p => p.flight.pos)); }
  get finished() { return this.frame.time >= HEAT_SECONDS; }
  get solo() { return this.offline; }
  get invite() {
    return this.room ? `${location.origin}${location.pathname}?clash=${encodeURIComponent(this.room.roomId)}` : '';
  }

  constructor(private ctx: GameContext) {
    this.scene = new BattleScene(ctx);
    this.sim.seat(0, ctx.player!.name);
    this.frame = this.sim.frame();
    this.seat(0);
    this.pose();
  }

  // Let the first scene compile before reserving a seat. Keep the last canvas
  // frame during the handshake so rendering can't starve the socket callbacks.
  holdFrame() {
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
    if (this.planes.length && this.slot === slot) return;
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
      const aircraft = (['phantom', 'viper', 'ghost', 'titan'] as const)[f.slot];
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
    const options = { name: this.ctx.player!.name };
    const timeout = window.setTimeout(() => this.fallback('JOIN TIMED OUT'), 15000);
    try {
      const room = id ? await client.joinById(id, options) : await client.joinOrCreate(CLASH_ROOM, options);
      if (this.offline) {
        void room.leave();
        return;
      }
      if (room.name !== CLASH_ROOM) {
        void room.leave();
        throw new Error('Wrong room');
      }
      this.room = room;
      room.onMessage<number>('seat', slot => this.seat(slot));
      room.onMessage<ClashFrame>('frame', frame => {
        this.status = 'LIVE';
        this.remote.push(frame);
        if (this.remote.length > 5) this.remote.shift();
      });
      room.onDrop(() => {
        this.remote = [];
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
    this.remote = [];
    this.status = `${reason} · SOLO`;
    this.offline = true;
    this.seat(0);
    this.frame = this.sim.frame();
    CombatEffects.current?.clear();
    this.pose();
  }

  restart() {
    if (!this.solo) return;
    this.sim.restart();
    this.frame = this.sim.frame();
    this.resetEffects();
    this.pose();
  }

  private resetEffects() {
    this.flash = this.hurt = 0;
    CombatEffects.current?.clear();
  }

  step(dt: number) {
    if (this.paused && this.solo) return;
    const { roll, pitch, boost, brake, fire, missile, flare } = this.ctx.input;
    const stick = this.paused ? idle() : { roll, pitch, boost, brake, fire, missile, flare };
    this.flash = Math.max(0, this.flash - dt);
    this.hurt = Math.max(0, this.hurt - dt);
    if (this.offline) {
      this.input.set(0, stick);
      this.sim.step(this.input, dt);
      this.frame = this.sim.frame();
      this.pose();
      this.frame.events.forEach(e => this.effect(e));
    } else if (this.room && this.status === 'LIVE') {
      this.sendIn -= dt;
      if (this.sendIn <= 0) {
        this.room.send('stick', stick);
        this.sendIn = 1 / 30;
      }
      this.playback(dt);
    }
  }

  // Keep one snapshot in hand for interpolation. Snap instead of flying across a respawn or a new heat.
  private playback(dt: number) {
    const latest = this.remote.at(-1);
    if (!latest) return;
    let time = clamp(this.frame.time + dt, latest.time - 0.1, latest.time);
    if (latest.round !== this.frame.round) {
      this.resetEffects();
      this.remote = this.remote.filter(f => f.round === latest.round);
      time = this.remote[0].time;
    }
    while (this.remote.length && this.remote[0].time <= time + 0.0001) {
      this.frame = this.remote.shift()!;
      this.frame.events.forEach(e => this.effect(e));
    }
    const next = this.remote[0];
    if (next && next.time > this.frame.time) {
      const t = clamp((time - this.frame.time) / (next.time - this.frame.time), 0, 1);
      for (const f of this.frame.pack) {
        const b = next.pack[f.slot];
        if (!!f.dead !== !!b.dead) continue;
        for (const k of ['side', 'lift', 'ahead', 'dx', 'dy', 'thrust'] as const) f[k] = lerp(f[k], b[k], t);
      }
      this.frame.time = time;
    }
    this.pose();
  }

  private pose() {
    const { time, pack } = this.frame;
    for (const f of pack) {
      const p = this.planes[f.slot];
      p.ai = !f.human;
      p.name = f.name;
      p.hp = AIRCRAFT[p.aircraft].hp * f.hp / 100;
      const view = viewOf(p.object);
      if (view && view.destroyed !== !!f.dead) view.setDestroyed(!!f.dead);
      const flight = p.flight;
      const pos = flight.pos = clashPos(time, f);
      const path = v3.add(clashPos(time + 0.36, f), pos, -1);
      const heading = -Math.atan2(path[0], -path[2]);
      const pitch = Math.atan2(path[1], -path[2]);
      const next = v3.add(clashPos(time + 0.96, f), pos, -1);
      const turn = heading + Math.atan2(next[0], -next[2]);
      const bank = clamp(f.dx * 0.008 + turn * 2, -0.95, 0.95);
      this.rotation.setFromEuler(this.euler.set(pitch + f.dy * 0.004, heading - f.dx * 0.003, -bank, 'YXZ'));
      this.rotation.toArray(flight.quat);
      const speed = PACE + f.thrust * 81 - f.ahead * 0.42;
      flight.vel = v3.add(v3.scale(path, speed / -path[2]), [f.dx, f.dy, 0]);
      flight.speed = v3.len(flight.vel);
      flight.mach = flight.speed / 340;
      flight.agl = pos[1] - heightAt(pos[0], pos[2]);
      flight.boost = Math.max(0, f.thrust);
      flight.thrust = 0.6 + f.thrust * 0.4;
      flight.g = 1 + Math.abs(bank) * 3;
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
    this.scene.update(time);
  }

  private effect(e: ClashEvent) {
    const { events } = this.ctx;
    const p = this.planes[e.slot];
    const id = p.id;
    const tick = Math.floor(this.frame.time * 60);
    if (e.type === 'pulse') {
      const vel = v3.add(v3.scale(v3.add(e.end, e.origin, -1), 6), p.flight.vel);
      events.emit('game', { type: 'fire', id, shot: e.shot, tick, origin: e.origin, vel, seed: e.shot });
      if (e.target < 0) return;
      const victim = this.planes[e.target];
      events.emit('game', { type: 'hit', id: victim.id, by: id, weapon: 'cannon', damage: p.ai ? 5 : 8, hp: this.frame.pack[e.target].hp, pos: e.end });
      if (victim.local) this.hurt = 0.18;
    } else if (e.type === 'down') {
      events.emit('game', { type: 'destroyed', id, by: this.planes[e.by]?.id, pos: e.pos, vel: p.flight.vel });
      if (e.by === this.slot) this.notice(`${this.frame.pack[e.slot].name} DOWN   +100`, 1.3);
    } else if (e.type === 'return') {
      events.emit('game', { type: 'spawn', id });
    } else if (e.type === 'rock') {
      CombatEffects.current?.explode(e.pos, [0, -30, 0], 0.48, true);
      if (p.local) { this.hurt = 0.6; this.notice('ROCK IMPACT', 1); }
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
