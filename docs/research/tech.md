# MACH technical research: reusable implementations and free hosting

Scope: brief section 2 (technical implementations) and section 9 (multiplayer hosting).
Researched 2026-12-12. Target stack: TypeScript + Vite + three.js client, Colyseus authoritative server.

## How to read this document

- **Verified** means I cloned the repository (or fetched the provider's own page) and read the file or text myself on the research date.
- **Inferred** means my own judgement or estimate. Every inference is labelled.
- Licences are stated only where I read the `LICENSE` file. "No LICENSE file" means default copyright applies: read it for ideas, do not copy code.
- Nothing here was run or benchmarked. Code-quality notes come from reading source, not from profiling.
- File paths are relative to each repository's default branch at the research date.

## 1. Findings that most change how MACH should be built

1. Colyseus 0.18 now ships prediction, reconciliation, interpolation and lag-compensated rewind (`PREDICTION.md` in `colyseus/colyseus`). Do not hand-roll netcode; share one `stepAircraft()` function between client and server.
2. Three of the five listed flight games (`a7ul/skyfall`, `Paseru/ciws`, `markdavidjamesbonner/flight-sim`) have no LICENSE file, and 0SFS is AGPL-3.0. Only `webgl-games/flight-sim` (MIT) is copyable. Treat the rest as design references.
3. Skyfall's flight model design (quaternion rate control, speed-scaled authority, energy bleed in turns, stall timer) is the best fit for the brief's arcade handling. Re-implement it from its design document, not its code.
4. three.js r187 `SkyMesh` already includes a cheap cloud layer and Preetham-style scattering. Start there; `@takram/three-atmosphere` (MIT, Bruneton LUTs) is the upgrade for aerial perspective.
5. Ray-marched volumetric clouds are the single most expensive effect. Takram's own table shows 4K needs temporal upscaling even on an M3 Max. Budget them as an optional "high" tier, with billboard/impostor clouds as the default.
6. Terrain: `nickyvanurk/cdlod` (MIT, TypeScript, about 1,200 lines) is a complete CDLOD renderer with GPU-generated height, one draw call. It is the shortest path to a 16 km map.
7. Pick the renderer once. `WebGPURenderer` with TSL falls back to WebGL 2 (`forceWebGL`), and the best current examples (compute particles, bloom, motion blur, volumetrics) are TSL. pmndrs `postprocessing` and Takram's stable API are WebGL-only.
8. Projectiles must be events, not synced state: send `{origin, velocity, seed, tick}`, simulate deterministically on every peer, and let only the server decide hits (0SFS `ballistics.ts` documents this pattern).
9. Hosting: Render free web service (no card) for Colyseus, Cloudflare Pages for the client. The server sleeps after 15 minutes idle and takes about one minute to wake, so the client needs a "waking server" screen and a pre-warm request from the menu.
10. Fallback host is Railway Free (no card, same Node code). Koyeb, Northflank and Fly.io now need a card; Colyseus Cloud has no free tier.

## 2. Listed implementations

### 2.1 Summary

| Project | Exists | Licence (file read) | Stack | Verdict |
| --- | --- | --- | --- | --- |
| [a7ul/skyfall](https://github.com/a7ul/skyfall) | Yes | No LICENSE file. Assets: mixed, aircraft models non-commercial | Vanilla JS, three.js WebGPU | Best flight and missile design reference. Do not copy code or assets |
| [Paseru/ciws](https://github.com/Paseru/ciws) | Yes | No LICENSE file (README says MIT) | React Three Fiber, WebGPU/TSL, JSBSim WASM, `ws` | Best VFX reference (TSL ray-marched exhaust and explosions) |
| [webgl-games/flight-sim](https://github.com/webgl-games/flight-sim) | Yes | MIT | Next.js, three.js, TypeScript | Only copyable flight code. Simple force model |
| [0sfs.github.io](https://0sfs.github.io) | Yes (HTTP 200) | AGPL-3.0 (`0SFS/fly`, `0SFS/multiplayer`, `0SFS/multiplayer-server`) | WebGPU, JSBSim, WebTransport/PeerJS | Best netcode design reference. AGPL: ideas only |
| [markdavidjamesbonner/flight-sim](https://github.com/markdavidjamesbonner/flight-sim) | Yes | No LICENSE file | Vite, three.js, TypeScript | Good folder layout; little else |
| [Ahmet-Dedeler/awesome-gta6-reverse-engineering](https://github.com/Ahmet-Dedeler/awesome-gta6-reverse-engineering) | Yes | CC0-1.0 | Markdown list | Not useful for MACH (see 2.7) |
| [mrdoob/three.js](https://github.com/mrdoob/three.js) examples | Yes | MIT | JS, WebGL 2 and WebGPU/TSL | Primary source for sky, particles, post-processing |
| [colyseus/colyseus](https://github.com/colyseus/colyseus) | Yes | MIT | TypeScript, Node 22+ | Use it, including the 0.18 prediction layer |

### 2.2 a7ul/skyfall

- **Verified:** no top-level LICENSE. `public/assets/aircraft/ATTRIBUTION.md` lists the aircraft models as CC BY-NC-SA 4.0. `public/assets/audio/CREDITS.md` lists CC BY audio. The README credits French Open Licence 2.0 city data, OpenStreetMap and a Poly Haven CC0 HDR.
- **Code quality (inferred from reading):** small pure functions, flight maths separated from rendering, a written design document. The cleanest of the listed games.
- **Worth studying:**

| Path | Technique |
| --- | --- |
| `docs/design/flight-model.md` | Aircraft roles, speed compression, stall behaviour, energy retention, high-alpha, airbrake |
| `src/gameplay/flight/flightMath.js` | `applyFlightInput()`, `stepFlightAttitude()`, `stepFlightPath()`: quaternion attitude with separate pitch/roll/yaw rates and airspeed-scaled authority |
| `src/gameplay/flight/flightPerformance.js` | `targetAirspeed()`, `advanceAirspeed()`: throttle target, climb/dive energy exchange, turn bleed. `stallSeverity()`, `advanceStallTimer()` |
| `src/gameplay/aircraft/flightProfiles.js` | Per-aircraft handling table (seven jets) |
| `src/gameplay/combat/missileFlight.js` | `advanceMissile()`: acceleration, top speed, capped turn rate |
| `src/gameplay/combat/targeting.js` | Angle-and-distance lock selection |
| `src/gameplay/combat/missileTrail.js` | Smoke trail as one `InstancedMesh`, 72 puffs, sampled every 30 ms |
| `src/app/main.js` | `WebGPURenderer` init, ACES tone mapping, pixel ratio capped at 1.5 |

- **Integration:** write `packages/shared/src/flight/stepAircraft.ts` from the design document: state `{pos, quat, speed, throttle, stallT}`, input `{pitch, roll, yaw, throttle, brake}`, fixed `dt`. Keep it free of three.js scene objects so the server can run it.

### 2.3 Paseru/ciws

- **Verified:** no LICENSE file; the README claims MIT. `public/` is about 91 MB of models, audio, textures, HDRI and JSBSim data with no per-asset provenance that I found.
- **Code quality (inferred):** capable shader work, but very large React components and a hand-written `ws` protocol. Hard to lift pieces out.
- **Worth studying:**

| Path | Technique |
| --- | --- |
| `src/components/ExhaustEffect.tsx` | TSL ray-marched exhaust using `RaymarchingBox` and a 3D noise texture |
| `src/components/BombExplosionEffect.tsx` | TSL ray-marched volumetric explosion |
| `src/components/BloomEffect.tsx` | TSL `bloom` node wiring |
| `src/components/ProceduralSky.tsx` | Gradient sky with sun disc and halo in TSL |
| `src/components/DesertTerrain.tsx`, `src/world/desertHeight.ts` | CPU height function mirrored in a TSL material |
| `src/sim/jsbsimFlightModel.ts` | JSBSim through `@0x62/jsbsim-wasm` |
| `src/components/MultiplayerSystem.tsx`, `server.js` | 33 ms tick, full-state broadcast, `lerp`/`slerp` on remotes |

- **Do not adopt JSBSim.** It is a study-level simulator (LGPL-2.1 upstream), needs aircraft XML and a WASM payload, and cannot run cheaply inside a shared prediction step. This is my inference from the brief's arcade goal.
- **Integration:** the same ray-marching helper is MIT in three.js (`examples/jsm/tsl/utils/Raymarching.js`). Build MACH's afterburner and explosions from that file and `examples/webgpu_volume_fire.html`, using CIWS only as a look reference.

### 2.4 webgl-games/flight-sim

- **Verified:** `LICENSE` is MIT, copyright 2026 Charan Raj Kandula. No downloaded models, textures or audio.
- **Code quality (inferred):** one very large component, `src/app/components/FlightSimulator.tsx`, mixing physics, rendering, HUD and audio. Readable, not modular.
- **Worth reusing:** the force block in `FlightSimulator.tsx` (thrust, quadratic drag, lift from speed squared and angle of attack, scaled gravity). Example lines:

```ts
const dragMagnitude = 0.5 * Math.pow(state.speed, 2) * aircraft.dragCoeff * 0.005;
const liftMagnitude = 0.5 * Math.pow(state.speed, 2) * aircraft.liftCoeff * Math.max(0, angleOfAttack) * 0.05;
const gravityAcceleration = 9.8 * 0.15;
```

- **Integration:** copy the force formulas with the MIT notice into a comment or `THIRD_PARTY_NOTICES.md`. Drop the Next.js layer. Its synthesized Web Audio engine sound is also a usable starting point.

### 2.5 0sfs.github.io (0SFS)

- **Verified:** the site is live and links to `0SFS/fly`. `LICENSE` in `0SFS/fly`, `0SFS/multiplayer` and `0SFS/multiplayer-server` is AGPL-3.0; `0SFS/fly` also has `COMMERCIAL_LICENSE.md`.
- **Consequence:** copying any of it makes MACH's client and server AGPL. Use the ideas only.
- **Code quality (inferred):** the strongest engineering of the set. Small, documented modules with explicit bounds and anti-cheat reasoning.
- **Worth studying (in `0SFS/multiplayer/src/`):**

| Path | Technique |
| --- | --- |
| `protocol.ts` | Poses on unreliable datagrams; weapons and settings on reliable streams |
| `posePlayout.ts` | Remote aircraft extrapolated by at most 100 ms, marked stale after 250 ms |
| `ballistics.ts` | Bullets are never sent as positions. Each peer steps them at a fixed 1/60 s from the burst event with a seeded spread cone |
| `guidance.ts` | Missile guidance shared by all peers |
| `serverRelay.ts` | Bounded relay, membership checks |

- It simulates a real globe with JSBSim, which MACH does not need.

### 2.6 markdavidjamesbonner/flight-sim (Sky Dodger)

- **Verified:** no LICENSE file. Vanilla Vite + three.js + TypeScript, no external assets.
- **Code quality (inferred):** tidy and small, but an on-rails dodger rather than free flight.
- **Worth studying:** the folder split (`src/entities`, `src/scene`, `src/systems`, `src/ui`, `src/utils`), `src/systems/audio.ts` (Web Audio synthesis), and `src/scene/clouds.ts` (clouds as a few flattened `DodecahedronGeometry` meshes, the cheapest possible approach).
- Its `AGENTS.md` records two control lessons worth keeping: keyboard axes should ease toward their target instead of snapping, and chase-camera left/right must be checked for inversion.

### 2.7 Ahmet-Dedeler/awesome-gta6-reverse-engineering

- **Verified:** `LICENSE` is CC0-1.0. The README is a curated list of tools for opening leaked GTA VI archives (RPF9 explorers, texture and audio decoders, recompilation shims).
- **Verdict:** nothing in it helps a three.js game, and the linked tools exist to extract Rockstar's copyrighted assets. MACH should not use it or anything extracted with it.

### 2.8 three.js examples

- **Verified:** MIT. npm `three` latest is 0.187.0. Every path below exists at tag `r187`.

| Need | Path in `mrdoob/three.js` | Note |
| --- | --- | --- |
| Sky and scattering | `examples/jsm/objects/SkyMesh.js` (WebGPU), `examples/jsm/objects/Sky.js` (WebGL) | Preetham-style Rayleigh/Mie. r187 adds a noise cloud layer: `cloudCoverage`, `cloudDensity`, `cloudElevation`, `cloudScale`, `cloudSpeed` |
| Volumetric clouds | `examples/webgpu_volume_cloud.html`, `examples/webgl_volume_cloud.html`, `examples/jsm/tsl/utils/Raymarching.js` | Ray-marched 3D noise in a box. Good for a few hero clouds |
| Fire, exhaust | `examples/webgpu_volume_fire.html` | |
| Height fog | `examples/webgpu_fog_height.html` | |
| Procedural terrain | `examples/webgpu_tsl_procedural_terrain.html`, `examples/webgl_geometry_terrain_raycast.html` | Single mesh, no LOD |
| GPU particles | `examples/webgpu_compute_particles.html`, `examples/webgpu_tsl_vfx_linkedparticles.html` | Compute shader over `instancedArray` |
| GPU particles, WebGL | `examples/jsm/misc/GPUComputationRenderer.js` | Texture ping-pong |
| Bloom | `examples/jsm/tsl/display/BloomNode.js`, `examples/webgpu_postprocessing_bloom.html` | |
| Motion blur | `examples/jsm/tsl/display/MotionBlur.js`, `examples/webgpu_postprocessing_motion_blur.html` | Uses a velocity buffer |
| God rays | `examples/jsm/tsl/display/GodraysNode.js` | |
| Anti-aliasing | `examples/jsm/tsl/display/TRAANode.js` | Temporal |
| Colour grading | `examples/jsm/tsl/display/Lut3DNode.js` | |
| Cascaded shadows | `examples/jsm/csm/CSMShadowNode.js` (WebGPU), `examples/jsm/csm/CSM.js` (WebGL) | |
| Many objects | `examples/webgpu_mesh_batch.html`, `examples/webgl_batch_lod_bvh.html` | `BatchedMesh` |

- **Integration:** these are importable as `three/addons/...` (for example `import { SkyMesh } from 'three/addons/objects/SkyMesh.js'`). Copy only the setup code from the `.html` examples into typed modules. Pin the `three` version, since TSL addons change between releases.
- **Version caveat (verified):** the `main` branch of three.js is already `188dev` and deprecates the `turbidity` uniform on `Sky`.

### 2.9 Colyseus

- **Verified:** MIT. npm `colyseus` latest is 0.18.12, `@colyseus/sdk` 0.18.10, `@colyseus/schema` 5.0.53. `packages/core/package.json` requires Node 22 or newer.
- **Verified:** `PREDICTION.md` at the repository root documents a full prediction stack, described there as new in 0.18 with some surfaces still experimental:

| API | Side | Purpose |
| --- | --- | --- |
| `defineInput(Schema, { sanitize, idle, bufferMaxSize })` | Server | Typed per-client input buffer with range clamps |
| `setFixedTimestep(step, hz)` | Server | Fixed-step loop; rate advertised to clients |
| `allowRewindState({ maxRewindMs })`, `rewind.attachAll()`, `rewind.lastSeenBy(sessionId)` | Server | Lag-compensated hit checks |
| `Predict.get(room, { mode: 'lerp', delay })`, `predict.attachAll()` | Client (`@colyseus/sdk/predict`) | Remote interpolation |
| `predict.reconciler(self, { input, step })` | Client | Local prediction with rollback and replay |

- **Verified:** transports in the repo are `ws-transport`, `uwebsockets-transport`, `bun-websockets` and `h3-transport`. Unreliable fields ride WebTransport datagrams; plain WebSocket is reliable and ordered.
- **Verified:** Colyseus Cloud starts at $15/month with no free tier ([pricing](https://colyseus.io/pricing/)). Self-hosting is free.
- **Risk (inferred):** the prediction API is recent and its changelog lists breaking renames within 0.18. Pin exact versions of `colyseus`, `@colyseus/sdk` and `@colyseus/schema` together.

## 3. Better or additional sources

Licences below were read from each repository's LICENSE file.

| Area | Repo | Licence | Why |
| --- | --- | --- | --- |
| Atmosphere | [takram-design-engineering/three-geospatial](https://github.com/takram-design-engineering/three-geospatial) `packages/atmosphere` | MIT | Bruneton precomputed scattering: sky, sun light, sky light probe, aerial perspective |
| Clouds | same repo, `packages/clouds` | MIT | Ray-marched cloud layers with quality presets and temporal upscaling |
| Atmosphere reference | [ebruneton/precomputed_atmospheric_scattering](https://github.com/ebruneton/precomputed_atmospheric_scattering) | BSD-3-Clause | The original method |
| Small sky shader | [wwwtyro/glsl-atmosphere](https://github.com/wwwtyro/glsl-atmosphere) | Unlicense | One-function Rayleigh/Mie ray march; easy to port to TSL |
| Terrain CDLOD | [nickyvanurk/cdlod](https://github.com/nickyvanurk/cdlod) | MIT | TypeScript + three.js + Vite; 16 km map, 8 LOD levels, vertex morphing, one instanced draw call |
| Terrain CDLOD | [felixpalmer/lod-terrain](https://github.com/felixpalmer/lod-terrain) | MIT | Older, well explained |
| Terrain clipmaps | [tschie/geo-clipmap](https://github.com/tschie/geo-clipmap) | MIT | Geometry clipmaps with instanced rings |
| Terrain quadtree | [simondevyoutube/ProceduralTerrain_Part10](https://github.com/simondevyoutube/ProceduralTerrain_Part10) | MIT | Quadtree chunks built in workers |
| Heightmap tools | [IceCreamYou/THREE.Terrain](https://github.com/IceCreamYou/THREE.Terrain) | MIT | Generators and erosion filters |
| Collision | [gkjohnson/three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) | MIT | Fast raycasts against static meshes |
| Particles | [Alchemist0823/three.quarks](https://github.com/Alchemist0823/three.quarks) | MIT | Batched CPU particle and trail system |
| Trails | [pmndrs/meshline](https://github.com/pmndrs/meshline) | MIT | Screen-space ribbons for wingtip and missile trails |
| Post-processing, WebGL | [pmndrs/postprocessing](https://github.com/pmndrs/postprocessing) | Zlib | Merged effect passes |
| Ambient occlusion | [N8python/n8ao](https://github.com/N8python/n8ao) | Repo LICENSE is CC0-1.0; npm metadata for 2.1.1 says ISC | |
| Interpolation | [geckosio/snapshot-interpolation](https://github.com/geckosio/snapshot-interpolation) | BSD-3-Clause | Only if Colyseus `Predict` is not used |
| Flight feel | [brihernandez/ArcadeJetFlightExample](https://github.com/brihernandez/ArcadeJetFlightExample), [brihernandez/MouseFlight](https://github.com/brihernandez/MouseFlight) | MIT | Unity C#. I read only the LICENSE files, not the code. Known references for arcade jets and War Thunder style mouse aim |

Notes on Takram (verified from its READMEs):

- The stable API targets `WebGLRenderer` with pmndrs `postprocessing`. `packages/atmosphere/WEBGPU.md` describes the WebGPU/TSL nodes as work in progress.
- npm lists React Three Fiber as a peer dependency of `@takram/three-atmosphere` 0.19.1 and `@takram/three-clouds` 0.7.6, although a vanilla path exists (`storybook/src/atmosphere/Atmosphere-Vanilla.tsx`).
- The reference frame is fixed to Earth-centred coordinates (their issue #11). MACH would place its world origin on the globe surface and convert.
- Cloud cost from their own table: an M3 Max at 4K reaches 92 to 95 fps on "high" with temporal upscaling and 31 fps without it.

## 4. Recommendations by subsystem

All of section 4 is inference built on the verified sources above.

### 4.1 Arcade flight physics

- Model: quaternion attitude driven by rate commands, scalar airspeed, no rigid-body solver.
- Per fixed step: ease control inputs; scale pitch/roll/yaw rates by a speed curve; rotate the quaternion; move airspeed toward the throttle target; subtract turn bleed and climb cost; add dive gain; apply stall when below the profile's stall speed.
- Sources: Skyfall `docs/design/flight-model.md` for behaviour, `webgl-games/flight-sim` for copyable force formulas.
- Put it in a shared package with no DOM or renderer imports. Use only deterministic maths on plain numbers so client replay matches the server.

### 4.2 Sky and atmosphere

| Tier | Source | Cost |
| --- | --- | --- |
| Default | three.js `SkyMesh` + height fog | One draw of a sky box |
| High | `@takram/three-atmosphere` aerial perspective | LUT precompute at load, one post pass |

Bake the sky into a `PMREMGenerator` environment map only when the sun moves.

### 4.3 Clouds

| Tier | Technique | Source |
| --- | --- | --- |
| Low | Cloud layer inside `SkyMesh`; no parallax | three.js r187 |
| Default | Instanced camera-facing impostors with soft-particle depth fade | `examples/jsm/tsl/utils/SoftParticles.js`; needs writing |
| High | Ray-marched layer at quarter resolution with temporal reprojection | `@takram/three-clouds`, or `webgpu_volume_cloud.html` for a few hero volumes |

Flying through a cloud should be a full-screen fog fade, not a real volume.

### 4.4 Terrain

- Start from `nickyvanurk/cdlod`: `src/quad_tree.ts` (LOD selection), `src/terrain.vs` (morphing), `src/terrain_common.glsl` (height function), `src/terrain_bounds.ts` (culling bounds).
- It uses raw GLSL `ShaderMaterial` on three 0.155, so it runs only on `WebGLRenderer`. For `WebGPURenderer` the shaders need porting to TSL.
- The server needs the same height function in TypeScript for ground collision. Keep the noise simple enough to mirror exactly, as CIWS does with `desertHeight.ts`.
- Clipmaps (`tschie/geo-clipmap`) are the alternative if the height comes from a texture.

### 4.5 GPU particles and trails

- Missile smoke, flares, debris: one compute-particle pool modelled on `webgpu_compute_particles.html`.
- Tracers: one `InstancedMesh` of stretched quads.
- Contrails and wingtip vapour: `meshline` ribbons or Skyfall's instanced-puff method.
- If the project stays on `WebGLRenderer`, use `three.quarks` instead.

### 4.6 Post-processing

Suggested order: scene (half-float) → bloom → motion blur → god rays (optional) → tone mapping (ACES or AgX) → LUT → TRAA or FXAA.

| Renderer choice | Post stack | Atmosphere | Particles |
| --- | --- | --- | --- |
| `WebGPURenderer` (WebGL 2 fallback) | TSL nodes from three.js | `SkyMesh`; Takram nodes are WIP | Compute |
| `WebGLRenderer` | pmndrs `postprocessing` + `n8ao` | Takram stable API | `three.quarks` or `GPUComputationRenderer` |

The two columns do not mix: pmndrs `postprocessing` does not run on `WebGPURenderer`. My recommendation is `WebGPURenderer`, because the listed showcase games (Skyfall, CIWS, 0SFS) and the newest three.js examples all use it. Compute shaders do not run on the WebGL 2 fallback path in the same way, so test the fallback early.

### 4.7 Netcode

- Server: one Colyseus room, `maxClients = 3`, `setFixedTimestep(step, 30)`, `defineInput` with `sanitize` clamps on every axis.
- Local aircraft: `predict.reconciler` with the shared `stepAircraft`.
- Remote aircraft and AI: `Predict` in `lerp` mode with about 100 ms delay.
- Guns: client sends a fire input; server spawns the burst, broadcasts `{shooter, tick, origin, velocity, seed}`; every peer simulates tracers locally; the server alone tests hits, using `rewind.lastSeenBy()` for fairness.
- Missiles: server-owned entities in room state, since there are few of them and they live for seconds.
- Keep state small: position, quaternion, speed, health and flags per aircraft.
- Transport: stay on WebSocket (`ws-transport`). Free hosts in section 5 expose HTTPS/WSS only, not UDP or WebTransport.

## 5. Free hosting with no credit card

### 5.1 Game server

Terms below were read on each provider's own page on 2026-12-12.

| Provider | Card needed | Free allowance | Idle behaviour | Runs Colyseus as is | Source |
| --- | --- | --- | --- | --- | --- |
| Render (free web service) | No | 512 MB RAM, 750 instance hours per workspace per month | Spins down after 15 minutes with no inbound HTTP or WebSocket messages; wake takes about one minute | Yes | [docs](https://render.com/docs/free), [pricing](https://render.com/pricing) |
| Railway (Free plan) | No | $5 of usage per month; 1 project, 3 services, up to 1 vCPU and 0.5 GB each | Sleeps after 5 to 10 minutes without outbound traffic; wakes on next request. Services stop when the $5 is used | Yes | [docs](https://docs.railway.com/reference/pricing/free-trial) |
| Back4app Containers | No (their FAQ) | 0.25 CPU, 256 MB RAM, 100 GB transfer | Not stated on the pricing page | Probably (Docker); not verified | [pricing](https://www.back4app.com/pricing/container-as-a-service) |
| Cloudflare Durable Objects (Workers Free) | No | 100,000 requests/day, 13,000 GB-s/day; incoming WebSocket messages billed 20:1 | Hibernates between messages; wakes automatically | No. Needs a custom room server | [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| Koyeb | Yes, with a $29 authorization hold | 512 MB, 0.1 vCPU | n/a | Disqualified | [FAQ](https://www.koyeb.com/docs/faqs/pricing) |
| Northflank | Yes ("valid payment method is required") | n/a | n/a | Disqualified | [pricing](https://northflank.com/pricing) |
| Fly.io | Yes for the $5/month allowance; $1 credit without | n/a | n/a | Disqualified | [pricing](https://fly.io/docs/about/pricing/) |
| Colyseus Cloud | Paid, from $15/month | none | n/a | Disqualified | [pricing](https://colyseus.io/pricing/) |
| Hugging Face Spaces | n/a | Static Spaces only are free to create | n/a | No | [docs](https://huggingface.co/docs/hub/spaces-overview) |
| Deno Deploy | Not checked | 1M requests/month, 20 GiB egress | Not checked | Not verified | [pricing](https://deno.com/deploy/pricing) |

### 5.2 Static client

| Provider | Card needed | Limits | Source |
| --- | --- | --- | --- |
| Cloudflare Pages | No | 500 builds/month, 20,000 files per site, 25 MiB per file | [limits](https://developers.cloudflare.com/pages/platform/limits/) |
| GitHub Pages | No | Public repo on GitHub Free; 1 GB site, 100 GB/month soft bandwidth, 10-minute deploy timeout | [limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) |

### 5.3 Recommendation

**Primary: Render free web service for Colyseus, Cloudflare Pages for the client.**

- Render runs the Node server unchanged and counts WebSocket messages as activity, so a match in progress never sleeps.
- 750 hours covers one service running all month.
- Without a payment method Render suspends free services when a limit is exceeded; it does not bill.
- Render's pricing page lists 5 GB of included bandwidth on the $0 plan. Keep the client off Render so game assets do not consume it.
- Estimate (inferred): 3 players at 30 Hz with about 300 bytes per patch is roughly 100 MB per hour of play, so about 50 hours of matches per month fit in 5 GB.
- The free filesystem is ephemeral. Keep no state on disk.

**Fallback: Railway Free plan** with the same Dockerfile or Node start command.

- No code changes. Sleep is triggered by outbound inactivity, so an active room stays awake.
- Risk: the $5 allowance is metered across RAM, CPU and egress, and services stop when it runs out. Railway's wake time is not stated on the page I read.
- `dreamr-official/mecha` is public, so GitHub Pages is the fallback for the client.

**Last resort: Cloudflare Durable Objects.** No cold start worth noting and no card, but it means replacing Colyseus with a hand-written WebSocket room and fitting each invocation in the Workers Free 10 ms CPU limit.

### 5.4 Cold-start handling the client must implement

- On page load, send `GET https://<server>/health` immediately; this starts the wake while the player is in the menu.
- Show "Waking server, up to 60 s" and retry `joinOrCreate` with backoff for 90 seconds.
- The server sends a small heartbeat message exchange while a room is open. Normal input traffic already satisfies this on Render.
- Do not add an external pinger to keep the server awake all month. It is unnecessary for three players and conflicts with the intent of both free plans (inferred).
- Allow solo play against AI with a local simulation while the server wakes, since the flight step is shared code.

### 5.5 Deployment facts from the Colyseus docs (verified)

- Build TypeScript and run the compiled JavaScript with `NODE_ENV=production`.
- Default port is 2567; on Render and Railway bind to `process.env.PORT`.
- Expose a health route and serve over HTTPS/WSS (both hosts terminate TLS).
- Handle `SIGTERM` for graceful shutdown.

## 6. Licence checklist for anything copied into MACH

| Licence | Obligation |
| --- | --- |
| MIT, BSD-3-Clause, Zlib, ISC | Keep the copyright notice. Add it to `THIRD_PARTY_NOTICES.md` |
| CC0, Unlicense | None |
| MPL-2.0 (`felixpalmer/procedural-gl-js`) | Modified files stay MPL. Avoid unless needed |
| LGPL-2.1 (JSBSim) | Avoid |
| AGPL-3.0 (0SFS, `foss-earth/sky`) | Do not copy |
| No LICENSE (Skyfall, CIWS, Sky Dodger) | Do not copy |
| CC BY-NC-SA (Skyfall aircraft models) | Do not use |

## 7. Not verified

- Nothing was built, run or profiled. All performance statements come from upstream READMEs.
- Railway wake time, Back4app idle policy and Deno Deploy's suitability for Colyseus.
- Whether Colyseus 0.18 `Predict` handles quaternion fields well; its examples use scalar `x`/`y` fields. Test with four scalar quaternion components and renormalize.
- The Unity references in section 3 beyond their licences.
- Whether signing up for Render or Railway asks for a card in practice; only their published terms were read.
