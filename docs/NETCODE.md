# Netcode

How multiplayer works, and what other workstreams can build on.

## Model

- The server (`server/src/World.ts`) is authoritative and steps at 60 Hz. `MachRoom.ts` is only transport.
- Each client sends one 23-byte input per tick, numbered. The server applies every input exactly once, in order, from a small per-pilot queue; if inputs are late it holds that aircraft for up to 12 ticks rather than guess, then coasts.
- 30 times a second each client gets a binary snapshot: its own aircraft at full precision with the number of the last input applied, and every other aircraft in 30 bytes (position, smallest-three quaternion, quantised velocity and turn rates, engine, hit points).
- **Local aircraft:** predicted with the shared `stepFlight`. `Reconciler` compares the server state with what was predicted for the same input; on a mismatch it rewinds, replays unacknowledged inputs and blends the visual jump out over roughly a quarter of a second. Because inputs are quantised identically on both sides, a healthy link needs no corrections after the first snapshot.
- **Remote aircraft:** drawn `interp` ms in the past from `RemoteBuffer` on a cubic Hermite curve through snapshot positions and velocities; past the newest snapshot they are dead-reckoned for at most 0.25 s. The delay adapts to measured snapshot lateness (about 50 ms on a good link).
- **Clock:** `ClockSync` estimates the server tick clock from ping/pong, trusting the fastest round trips.
- **Join, leave, reconnect:** closing the tab frees the slot at once. A dropped connection keeps the aircraft flying on autopilot for 30 s while the Colyseus SDK reconnects into the same slot.

### Colyseus 0.18 helpers versus hand-rolled

Evaluated in a spike (`defineInput`, `setFixedTimestep`, `Predict.reconciler`, `allowRewindState`). They work with our flight model, but they tie the wire format to schema state patches, have no remote interpolation buffer tuned for 250 m/s aircraft, and hide the input queue policy. The hand-rolled path keeps the snapshot at 30 bytes per aircraft, makes the queue policy explicit and is covered by deterministic tests (`server/src/netcode.test.ts`). Colyseus is still used for rooms, matchmaking, transport and reconnection.

## Client API (for menus and HUD)

```ts
import { NetClient } from './net';
const net = NetClient.current!;      // also window.machNet

net.state        // 'offline' | 'connecting' | 'waking' | 'connected' | 'reconnecting'
net.error        // 'Room is full' | 'Room not found' | 'Server unreachable' | ''
net.roomCode     // invite code
net.inviteLink   // URL that joins this room
net.ping         // ms
net.players      // PlayerInfo[]: id, slot, name, aircraft, ai, connected, kills, deaths
net.selfId
net.onChange(() => render())          // state, roomCode, players or error changed; returns unsubscribe

await net.createRoom({ bots: 2 })     // private room, resolves with its code
await net.joinRoom('ALPHA')           // rejects with a readable message
await net.leave()                     // back to offline solo flight
net.setBots(0..3)
NetClient.prewarm()                   // wake a sleeping server early
```

Remote aircraft appear in `ctx.entities` (with `entityAdded` / `entityRemoved` events); their `flight` is the interpolated state with telemetry from `deriveTelemetry`. Gameplay events arrive on `ctx.events` as `'game'`.

## Testing a bad connection

- `F3` or `?netdebug` shows the network overlay.
- `?lag=150&jitter=40&loss=2` or `machNet.simulate({ latency: 150, jitter: 40, loss: 2 })`: added round-trip ms, jitter ms each way, and percent of messages that stall. WebSockets run over TCP, so loss is modelled as it really appears: a stall that holds back everything behind it.

## Plugging in combat and AI

`World.systems` takes objects implementing `WorldSystem`:

```ts
interface WorldSystem {
  step(world: World, dt: number): void;              // after aircraft have moved, every tick
  botInput?(world: World, pilot: Pilot): PilotInput | null;  // replaces the built-in patrol AI
  onPilotAdded?(world, pilot): void;
  onPilotRemoved?(world, pilot): void;
}
```

- `pilot.input` holds the buttons (`fire`, `missile`, `flare`) of the input applied this tick.
- `world.rewind(pilot.viewTick)` returns every aircraft's pose at the tick the shooter was looking at, kept for one second, for lag-compensated hit tests.
- `world.damage(id, amount, by)` applies damage, handles destruction, score and respawn.
- `world.emit(event)` broadcasts a `GameEvent` to every client. Projectiles should be an event carrying `origin, velocity, seed, tick` that each peer simulates for visuals; missiles are server-owned and belong in the snapshot.

## Combat on the wire

`server/src/CombatSystem.ts` is the `WorldSystem` that runs the shared `CombatSim` (weapons, locks, missiles, flares) and the shared AI (`botInput`). `World` remains the owner of hit points, score and respawn: every sim hit goes through `world.damage`.

- **Cannon rounds** (`S2C.fire`, binary, reliable): `count u8 | count × (slot u8 | shot u32 | tick u32 | seed u16 | origin 3 × f32 | vel 3 × f32)`, 35 bytes a round, batched per server flush. The client turns each record back into a `fire` `GameEvent` and simulates the tracer with `stepBullet`; only the server decides hits.
- **Lag compensation:** each round remembers how far behind the shooter's view was when it left the gun (`world.tick - pilot.viewTick`) and is tested against `world.rewind()` poses that far in the past for its whole flight. AI rounds are tested against the present.
- **Rewind trust:** `viewTick` is the client's claim, so the server bounds it. Each clock pong is echoed straight back (`C2S.echo`) and timed on the server; a pilot's view may trail the server by that smoothed round trip plus twice its jitter, plus 12 ticks (minimum interpolation delay, input queue, 100 ms slack), and never more than the one second of history. A client can only make its round trip look longer by delaying echoes, which is bounded by the same one second.
- **Crash credit:** an aircraft that hits the ground, or is otherwise lost with no attacker named, within 8 s of taking damage counts as a kill for whoever damaged it last (`CRASH_CREDIT` in `server/src/World.ts`).
- **Missiles** (`S2C.missiles`, binary): `tick u32 | count u8 | count × (mid u32 | owner u8 | target u8 | pos 3 × f32 | vel 3 × i16 at 1/16 m/s)`, 24 bytes a missile, sent with each aircraft snapshot while any are in flight and once, empty, after the last ends. `target` is 255 when unguided. Launch and end also arrive as reliable `missile` / `missileEnd` events; between snapshots the client advances its copy with `stepMissile` and is pulled onto each snapshot.
- Everything else (`lock`, `hit`, `flare`, `decoyed`, `missileEnd`, `destroyed`, `spawn`) is a JSON `GameEvent` on `S2C.event`.
- Offline (server unreachable or waking) the client runs the same `CombatSim` and AI itself in `client/src/combat/OfflineCombat.ts` and emits the same events.
