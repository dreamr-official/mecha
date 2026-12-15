# MACH architecture

npm workspaces, TypeScript everywhere.

## Design decisions

- [Technology and hosting research](research/tech.md): WebGL 2 with three.js `WebGLRenderer`, GLSL and `postprocessing`. The client and authoritative WebSocket server ship together to avoid protocol drift. The offline build reuses the flight model and AI without joining a server.
- [DUST art direction](research/visual-board.md): pale terrain, blue-grey haze and warm sunlight contrast with blue exhaust and mint instruments. Haze also applies to transparent effects. The renderer adapts resolution before reducing the graphics tier.
- [Asset research](research/assets.md): original aircraft from `tools/aircraft`, CC0 terrain and recorded audio, and locally hosted OFL fonts. The offline build embeds assets and ships the licence notices alongside the game.

| Package | Role |
| --- | --- |
| `shared/` | Deterministic, render-free code used by both sides: math, aircraft specs, `stepFlight`, `heightAt` terrain, network protocol. No three.js, no DOM, no Node APIs. |
| `client/` | Vite + three.js game. `core/Game.ts` owns the renderer and loop; everything else is a `System` registered in `main.ts`. |
| `server/` | Colyseus room (`MachRoom`) running the same `stepFlight` at 60 Hz, broadcasting binary snapshots at 30 Hz. In production it also serves `client/dist`, so one process is the whole game. |

## Conventions

- Units: metres, seconds, radians. Aircraft body frame: -Z forward, +Y up, +X right.
- Simulation is a fixed 60 Hz step (`fixedUpdate`); rendering interpolates (`update`).
- Systems communicate through `GameContext` and its `EventBus` (`client/src/core/types.ts`), never by importing each other's internals.
- Anything the server must agree on (flight, terrain surface, weapons, damage) lives in `shared/` and stays deterministic.
- Assets go under `client/public/assets/` and are listed in `manifest.json` with source and licence.
- Free and open-source only. No paid services.

## Ownership

Each workstream edits only its own directories. Changes to `shared/src/protocol.ts`, `client/src/core/` and `client/src/main.ts` are shared seams: keep them additive and small.

| Workstream | Owns |
| --- | --- |
| Flight and camera | `shared/src/flight.ts`, `shared/src/aircraft.ts`, `client/src/flight/`, `client/src/core/Input.ts` |
| World and graphics | `shared/src/terrain.ts`, `client/src/world/`, `client/src/fx/` (post-processing, quality settings) |
| Aircraft and combat | `client/src/aircraft/`, `client/src/combat/`, `shared/src/combat.ts`, `shared/src/ai.ts` |
| Multiplayer | `server/`, `client/src/net/`, `shared/src/protocol.ts`, deployment |
| Audio and interface | `client/src/audio/`, `client/src/ui/`, `client/index.html` |

## Commands

```
npm install
npm run dev        # server on :2567, client on :5173
npm run typecheck
npm test
npm run build && npm start   # production: everything on :2567
```

URL parameters: `?room=CODE&name=NAME&aircraft=phantom|viper|titan|ghost`. `window.mach` exposes the running `Game` for debugging.

Multiplayer internals and the client API for menus are in [NETCODE.md](NETCODE.md); hosting steps are in [DEPLOY.md](DEPLOY.md). Extra URL parameters: `bots=0..3`, `netdebug`, `lag`, `jitter`, `loss`.
