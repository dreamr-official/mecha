import {
  AIRCRAFT, CombatSim, RESPAWN_DELAY, createAiBrain, createFlightState, heightAt, hitsWorld, neutralInput, stepFlight, thinkAiInSim,
  type AiBrain, type AircraftId, type FlightState,
} from '@mach/shared';
import { createAircraftObject, viewOf } from '../aircraft/createAircraft';
import { controls } from '../core/Input';
import type { AircraftEntity, GameContext, System } from '../core/types';
import { NetClient } from '../net';
import { CombatEffects } from './Effects';

interface Bot {
  entity: AircraftEntity;
  brain: AiBrain;
}

const ROSTER: { id: string; name: string; aircraft: AircraftId; team: number; skill: number }[] = [
  { id: 'solo-wing', name: 'HALO', aircraft: 'ghost', team: 1, skill: 0.7 },
  { id: 'solo-0', name: 'WRAITH', aircraft: 'viper', team: 2, skill: 0.45 },
  { id: 'solo-1', name: 'ORION', aircraft: 'titan', team: 2, skill: 0.55 },
  { id: 'solo-2', name: 'VANTA', aircraft: 'phantom', team: 2, skill: 0.65 },
];

const cloneFlight = (f: FlightState): FlightState => ({ ...f, pos: [...f.pos], quat: [...f.quat], vel: [...f.vel], angVel: [...f.angVel], surfaces: { ...f.surfaces } });

/**
 * Single-player combat: runs the shared `CombatSim` and AI pilots in the browser whenever
 * there is no server connection, and feeds the same `GameEvent`s the server would send.
 * `?bots=N` sets the number of hostile AI (0-3, default 3); `?wingman=0` flies alone.
 */
export class OfflineCombat implements System {
  static current: OfflineCombat | null = null;
  sim: CombatSim | null = null;
  private bots: Bot[] = [];
  private emitting = false;
  private flying = false;
  /** Where the camera waits while the player is destroyed. */
  private wreck: FlightState | null = null;
  private hostiles: number;
  private wingman: boolean;

  constructor() {
    const params = new URLSearchParams(location.search);
    const n = Number(params.get('bots') ?? 3);
    this.hostiles = Number.isFinite(n) ? Math.max(0, Math.min(3, Math.floor(n))) : 3;
    this.wingman = params.get('wingman') !== '0';
    OfflineCombat.current = this;
  }

  init(ctx: GameContext) {
    ctx.events.on('pilot', ({ bots }) => { this.hostiles = bots; });
    ctx.events.on('phase', (e) => (this.flying = e.phase === 'flight' && !ctx.canyon && !ctx.clash));
    ctx.events.on('game', (e) => {
      // LocalFlight reports the player's own terrain crash and respawns at once; hold the respawn back like any other death.
      if (this.emitting || !this.sim || e.type !== 'destroyed' || e.id !== ctx.player?.id) return;
      const c = this.sim.combatants.get(e.id);
      if (!c?.alive) return;
      c.alive = false;
      c.hp = 0;
      c.respawn = RESPAWN_DELAY;
      const heading = Math.atan2(-(e.vel?.[0] ?? 0), -(e.vel?.[2] ?? -1));
      this.wreck = createFlightState([e.pos[0], Math.max(e.pos[1], heightAt(e.pos[0], e.pos[2])) + 40, e.pos[2]], heading, 1);
    });
  }

  private get offline(): boolean {
    // The hangar and the launch run in front of a live world: no fight until the pilot is flying.
    if (!this.flying) return false;
    // While the server is unreachable or still waking, the pilot is already flying: give them a fight.
    const state = NetClient.current?.state ?? 'offline';
    return state === 'offline' || state === 'waking';
  }

  private start(ctx: GameContext) {
    const p = ctx.player!;
    const sim = (this.sim = new CombatSim({ seed: (Math.random() * 1e9) | 0 }));
    sim.add({ id: p.id, aircraft: p.aircraft, flight: p.flight, input: ctx.input, team: 1 });
    viewOf(p.object)?.setHostile(false);
    const picks = ROSTER.filter((r) => (r.team === 1 ? this.wingman && this.hostiles > 0 : Number(r.id.slice('solo-'.length)) < this.hostiles));
    picks.forEach((r, i) => {
      const a = (i / picks.length) * Math.PI * 2 + 0.6;
      const range = r.team === 1 ? 120 : 4200;
      const x = p.flight.pos[0] + Math.sin(a) * range;
      const z = p.flight.pos[2] + Math.cos(a) * range;
      // Hostiles start far out, heading in; the wingman starts on the player's wing.
      const flight = r.team === 1
        ? createFlightState([x, p.flight.pos[1], z], 0, AIRCRAFT[r.aircraft].cruiseSpeed)
        : createFlightState([x, heightAt(x, z) + 1400, z], a, AIRCRAFT[r.aircraft].cruiseSpeed);
      const object = createAircraftObject(r.aircraft);
      viewOf(object)?.setHostile(r.team !== 1);
      ctx.scene.add(object);
      const entity: AircraftEntity = { id: r.id, name: r.name, aircraft: r.aircraft, local: false, ai: true, flight, hp: AIRCRAFT[r.aircraft].hp, object };
      ctx.entities.set(r.id, entity);
      ctx.events.emit('entityAdded', entity);
      sim.add({ id: r.id, aircraft: r.aircraft, flight, input: neutralInput(), team: r.team });
      this.bots.push({ entity, brain: createAiBrain({ seed: 97 * (i + 1), skill: r.skill, leader: r.team === 1 ? p.id : '', slot: [38, -3, 42] }) });
    });
    if (CombatEffects.current) CombatEffects.current.authority = sim;
  }

  private stop(ctx: GameContext) {
    for (const b of this.bots) {
      ctx.scene.remove(b.entity.object);
      // The room's roster may already have put its own aircraft under this id.
      if (ctx.entities.get(b.entity.id) !== b.entity) continue;
      ctx.entities.delete(b.entity.id);
      ctx.events.emit('entityRemoved', b.entity);
    }
    this.bots = [];
    this.sim = null;
    this.wreck = null;
    if (ctx.player) viewOf(ctx.player.object)?.setDestroyed(false);
    if (CombatEffects.current) {
      CombatEffects.current.authority = null;
      CombatEffects.current.clear();
    }
  }

  fixedUpdate(ctx: GameContext, dt: number) {
    const p = ctx.player;
    if (!p) return;
    if (!this.offline) {
      if (this.sim) this.stop(ctx);
      return;
    }
    if (!this.sim) this.start(ctx);
    const sim = this.sim!;

    const me = sim.combatants.get(p.id)!;
    // LocalFlight may have swapped in a new state object (terrain crash).
    me.flight = p.flight;
    me.input = ctx.input;
    if (!me.alive && this.wreck) Object.assign(p.flight, cloneFlight(this.wreck));

    for (const b of this.bots) {
      const c = sim.combatants.get(b.entity.id)!;
      if (!c.alive) continue;
      c.input = thinkAiInSim(b.brain, sim, c.id, dt);
      stepFlight(c.flight, c.input, AIRCRAFT[c.aircraft], dt);
      const [x, y, z] = c.flight.pos;
      if (hitsWorld(x, y, z)) sim.kill(c.id, 'ground');
    }

    this.emitting = true;
    for (const e of sim.step(dt)) {
      if (e.type === 'destroyed' && e.id === p.id) this.wreck = cloneFlight(p.flight);
      if (e.type === 'spawn' && e.id === p.id) {
        this.wreck = null;
        // Mouse-aim must not steer the new aircraft back to where the old one was pointing.
        controls.aim.fromArray(p.flight.quat);
      }
      ctx.events.emit('game', e);
    }
    this.emitting = false;

    for (const c of sim.combatants.values()) {
      const e = ctx.entities.get(c.id);
      if (e) e.hp = c.hp;
    }
  }

  update(_ctx: GameContext, _dt: number, alpha: number) {
    // Bots are drawn one step ahead of the player's interpolation at most: extrapolate from velocity for smooth motion.
    for (const b of this.bots) {
      const f = b.entity.flight;
      const back = (alpha - 1) / 60;
      b.entity.object.position.set(f.pos[0] + f.vel[0] * back, f.pos[1] + f.vel[1] * back, f.pos[2] + f.vel[2] * back);
      b.entity.object.quaternion.fromArray(f.quat);
    }
  }
}
