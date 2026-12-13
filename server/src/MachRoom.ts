import { Room, type Client } from 'colyseus';
import {
  AIRCRAFT, C2S, MAX_PLAYERS, S2C, SNAPSHOT_RATE, TICK_RATE,
  createFlightState, heightAt, neutralInput, stepFlight,
  type AircraftId, type EntitySnapshot, type FlightState, type GameEvent, type InputMsg, type JoinOptions,
  type PilotInput, type SnapshotMsg, type WelcomeMsg,
} from '@mach/shared';

interface Entity {
  id: string;
  name: string;
  aircraft: AircraftId;
  ai: boolean;
  flight: FlightState;
  input: PilotInput;
  hp: number;
  ack: number;
}

const DT = 1 / TICK_RATE;

/** Authoritative simulation for one shared sky. */
export class MachRoom extends Room {
  override maxClients = MAX_PLAYERS;
  private entities = new Map<string, Entity>();
  private tick = 0;
  private acc = 0;
  private code = '';

  override onCreate(options: JoinOptions) {
    this.code = options.code ?? '';
    this.setMetadata({ code: this.code });
    this.onMessage(C2S.input, (client: Client, msg: InputMsg) => {
      const e = this.entities.get(client.sessionId);
      if (!e || !msg?.input) return;
      e.input = sanitize(msg.input);
      e.ack = msg.seq | 0;
    });
    this.setSimulationInterval((ms) => this.update(ms), 1000 / TICK_RATE);
  }

  override onJoin(client: Client, options: JoinOptions) {
    const aircraft = options.aircraft in AIRCRAFT ? options.aircraft : 'phantom';
    const e: Entity = {
      id: client.sessionId,
      name: String(options.name ?? 'PILOT').slice(0, 16),
      aircraft,
      ai: false,
      flight: this.spawnState(),
      input: neutralInput(),
      hp: AIRCRAFT[aircraft].hp,
      ack: 0,
    };
    this.entities.set(e.id, e);
    client.send(S2C.welcome, { id: e.id, code: this.code, tickRate: TICK_RATE } satisfies WelcomeMsg);
    this.event({ type: 'spawn', id: e.id });
  }

  override onLeave(client: Client) {
    this.entities.delete(client.sessionId);
    this.event({ type: 'left', id: client.sessionId });
  }

  private spawnState(): FlightState {
    const a = Math.random() * Math.PI * 2;
    const x = Math.cos(a) * 1500;
    const z = Math.sin(a) * 1500;
    return createFlightState([x, heightAt(x, z) + 1200, z], a + Math.PI / 2);
  }

  private event(e: GameEvent) {
    this.broadcast(S2C.event, e);
  }

  private update(ms: number) {
    this.acc = Math.min(this.acc + ms / 1000, 0.25);
    while (this.acc >= DT) {
      this.acc -= DT;
      this.step();
    }
  }

  private step() {
    this.tick++;
    for (const e of this.entities.values()) {
      stepFlight(e.flight, e.input, AIRCRAFT[e.aircraft], DT);
      const [x, y, z] = e.flight.pos;
      if (y < heightAt(x, z) + 3) {
        this.event({ type: 'destroyed', id: e.id, pos: [x, y, z] });
        e.flight = this.spawnState();
        e.hp = AIRCRAFT[e.aircraft].hp;
        this.event({ type: 'spawn', id: e.id });
      }
    }
    if (this.tick % Math.round(TICK_RATE / SNAPSHOT_RATE) === 0) {
      const entities: EntitySnapshot[] = [];
      for (const e of this.entities.values()) {
        const f = e.flight;
        entities.push({
          id: e.id, name: e.name, aircraft: e.aircraft, ai: e.ai,
          pos: f.pos, quat: f.quat, vel: f.vel, angVel: f.angVel, thrust: f.thrust, boost: f.boost, hp: e.hp, ack: e.ack,
        });
      }
      this.broadcast(S2C.snapshot, { tick: this.tick, time: Date.now(), entities } satisfies SnapshotMsg);
    }
  }
}

const axis = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);

function sanitize(i: PilotInput): PilotInput {
  return {
    pitch: axis(i.pitch), roll: axis(i.roll), yaw: axis(i.yaw), throttle: Math.max(0, axis(i.throttle)),
    boost: !!i.boost, brake: !!i.brake, fire: !!i.fire, missile: !!i.missile, flare: !!i.flare,
  };
}
