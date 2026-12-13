import { Client, type Room } from '@colyseus/sdk';
import {
  AIRCRAFT, C2S, ROOM_NAME, S2C, createFlightState,
  type GameEvent, type InputMsg, type JoinOptions, type SnapshotMsg, type WelcomeMsg,
} from '@mach/shared';
import { createAircraftObject } from '../aircraft/createAircraft';
import type { AircraftEntity, GameContext, System } from '../core/types';

function serverUrl(): string {
  const configured = import.meta.env.VITE_SERVER_URL;
  if (configured) return configured;
  return import.meta.env.DEV ? `${location.protocol}//${location.hostname}:2567` : location.origin;
}

/**
 * Baseline networking: sends local input, shows remote aircraft at their latest snapshot.
 * The game stays fully playable offline if the server is unreachable.
 * The multiplayer workstream owns interpolation, reconciliation and combat sync.
 */
export class NetClient implements System {
  private room: Room | null = null;
  private selfId = '';
  private seq = 0;
  private latest: SnapshotMsg | null = null;

  constructor(private options: JoinOptions) {}

  async init(ctx: GameContext) {
    try {
      this.room = await new Client(serverUrl()).joinOrCreate(ROOM_NAME, this.options);
    } catch (err) {
      console.warn('[net] offline:', err);
      return;
    }
    this.room.onMessage(S2C.welcome, (m: WelcomeMsg) => (this.selfId = m.id));
    this.room.onMessage(S2C.snapshot, (m: SnapshotMsg) => (this.latest = m));
    this.room.onMessage(S2C.event, (e: GameEvent) => {
      if (e.id !== this.selfId) ctx.events.emit('game', e);
    });
  }

  fixedUpdate(ctx: GameContext) {
    this.room?.send(C2S.input, { seq: ++this.seq, input: ctx.input } satisfies InputMsg);
  }

  update(ctx: GameContext) {
    const snap = this.latest;
    if (!snap) return;
    const seen = new Set<string>();
    for (const s of snap.entities) {
      if (s.id === this.selfId) continue;
      seen.add(s.id);
      let e = ctx.entities.get(s.id);
      if (!e) {
        const object = createAircraftObject(s.aircraft);
        ctx.scene.add(object);
        e = { id: s.id, name: s.name, aircraft: s.aircraft, local: false, ai: s.ai, flight: createFlightState(s.pos), hp: AIRCRAFT[s.aircraft].hp, object } satisfies AircraftEntity;
        ctx.entities.set(s.id, e);
        ctx.events.emit('entityAdded', e);
      }
      e.snapshot = s;
      e.hp = s.hp;
      Object.assign(e.flight, { pos: s.pos, quat: s.quat, vel: s.vel, angVel: s.angVel, thrust: s.thrust, boost: s.boost });
      e.object.position.fromArray(s.pos);
      e.object.quaternion.fromArray(s.quat);
    }
    for (const e of ctx.entities.values()) {
      if (e.local || seen.has(e.id)) continue;
      ctx.scene.remove(e.object);
      ctx.entities.delete(e.id);
      ctx.events.emit('entityRemoved', e);
    }
  }
}
