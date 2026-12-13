import {
  CombatSim, NO_SLOT, RESPAWN_DELAY, TICK_RATE, createAiBrain, thinkAiInSim,
  type AiBrain, type FireRecord, type MissileRecord, type PilotInput,
} from '@mach/shared';
import type { Pilot, World, WorldSystem } from './World';

/**
 * Authoritative weapons and AI: runs the shared `CombatSim` over the room's pilots.
 * The sim decides shots, locks, missile flight and hits; `World` stays the owner of hit points,
 * destruction, score and respawn, so sim hits are applied through `world.damage`.
 */
/** Server bots fly as one side against the humans instead of fighting each other. */
const BOT_TEAM = 2;

export class CombatSystem implements WorldSystem {
  readonly sim: CombatSim;
  /** Cannon rounds fired since the room last flushed them (sent packed, not as events). */
  shots: FireRecord[] = [];
  private brains = new Map<string, AiBrain>();
  private world: World | null = null;
  private hadMissiles = false;

  constructor() {
    this.sim = new CombatSim({
      // A human aims at aircraft where their screen showed them: test their rounds against that past.
      lagOf: (id) => {
        const w = this.world, p = w?.pilots.get(id);
        return w && p && !p.ai ? Math.max(0, w.tick - p.viewTick) : 0;
      },
      rewind: (c, lag) => {
        const w = this.world, p = w?.pilots.get(c.id);
        // Called inside the tick, after this tick's poses were recorded: history is one ahead of `rewind`'s clock.
        return w && p ? w.rewind(w.tick - lag - 1).get(p.slot)?.pos : null;
      },
    });
  }

  onPilotAdded(world: World, p: Pilot): void {
    this.world = world;
    world.respawnDelay = RESPAWN_DELAY;
    this.sim.add({ id: p.id, aircraft: p.aircraft, flight: p.flight, input: p.input, team: p.ai ? BOT_TEAM : 0 });
    if (p.ai) this.brains.set(p.id, createAiBrain({ seed: 131 * (p.slot + 1), skill: 0.45 + 0.1 * (p.slot % 3) }));
  }

  onPilotRemoved(_world: World, p: Pilot): void {
    this.sim.remove(p.id);
    this.brains.delete(p.id);
  }

  botInput(_world: World, p: Pilot): PilotInput | null {
    const brain = this.brains.get(p.id);
    const c = this.sim.combatants.get(p.id);
    if (!brain || !c) return null;
    c.flight = p.flight;
    return thinkAiInSim(brain, this.sim, p.id, 1 / TICK_RATE);
  }

  step(world: World, dt: number): void {
    this.world = world;
    const sim = this.sim;
    for (const p of world.pilots.values()) {
      const c = sim.combatants.get(p.id);
      if (!c) continue;
      // World replaces the flight object on respawn and the input object every tick.
      c.flight = p.flight;
      c.input = p.input;
      if (p.alive && !c.alive) sim.restore(p.id);
      else if (!p.alive && c.alive) sim.kill(p.id, 'ground');
      // World schedules respawns, not the sim.
      if (!c.alive) c.respawn = 1e9;
    }
    for (const e of sim.step(dt)) {
      if (e.type === 'spawn') continue;
      if (e.type === 'destroyed') {
        // Collisions and anything else the sim ended without a hit event.
        const p = world.pilots.get(e.id);
        if (p?.alive) world.damage(e.id, p.hp + 1, e.by);
        continue;
      }
      if (e.type === 'fire') {
        const p = world.pilots.get(e.id);
        if (p) this.shots.push({ slot: p.slot, shot: e.shot, tick: world.tick, seed: e.seed, origin: e.origin, vel: e.vel });
        continue;
      }
      world.emit(e);
      if (e.type === 'hit') world.damage(e.id, e.damage, e.by);
    }
    for (const p of world.pilots.values()) {
      const c = sim.combatants.get(p.id);
      if (c?.alive) c.hp = p.hp;
    }
  }

  drainShots(): FireRecord[] {
    const out = this.shots;
    this.shots = [];
    return out;
  }

  /** Missiles for the wire, or null when there is nothing to send (none in flight and the empty list already went out). */
  missileRecords(): MissileRecord[] | null {
    const w = this.world;
    const list = this.sim.missiles;
    if (!w || (list.length === 0 && !this.hadMissiles)) return null;
    this.hadMissiles = list.length > 0;
    const slot = (id: string) => w.pilots.get(id)?.slot ?? NO_SLOT;
    return list.map((m) => ({ mid: m.mid, owner: slot(m.owner), target: m.target && m.decoy < 0 ? slot(m.target) : NO_SLOT, pos: m.pos, vel: m.vel }));
  }
}
