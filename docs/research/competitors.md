# Competitor research: six browser air-combat games

Scope: section 2 (first half) of the MACH brief. Each game was opened in desktop Chrome and played where it let us in.

## How to read this

- **[V]** verified first-hand: seen in the running game, measured in the browser, or read in the code/text the site serves publicly.
- **[I]** inferred: a conclusion drawn from the verified facts, not directly observed.
- **Test machine:** Linux VM, Chrome, 8 cores. WebGL ran on **SwiftShader (software rendering)**; no GPU driver was available. **Every FPS number below is software-rendered and says nothing about real hardware.** They are only useful relative to each other. Load sizes, request counts, tech stack, controls and netcode are unaffected.
- Load figures come from the browser's Resource Timing API (transfer = compressed bytes over the wire) on a data-centre connection, so times are best-case.
- Licences are only stated where the licence text was read.

## Summary

| | Skyknife | XETODUS | Air Wars 3 | Sky Warriors 2 | Orbit Wars | MACHFURY |
|---|---|---|---|---|---|---|
| Played in this study | Yes (free flight, dogfight) | No (terms not accepted) | Yes (one CTF match) | Yes (vs bots) | No (account wall) | Partly (mission ran, 3D view blank on software GL) |
| Engine [V] | three.js r160, WebGL2 | three.js r186, WebGL2 (+WebGPU beta) | Unity WebGL (wasm) | three.js r128 | Not determined | three.js (obfuscated bundle) |
| Multiplayer | None found | Persistent online world | Team CTF with other pilots | Global room over WebSocket | Rooms of 1-10 by code | None found |
| Account needed | No | Guest allowed, must accept terms | No | No | **Yes** | No |
| Transfer to first flight | 0.5 MB | 4.5 MB (to login screen) | **44.7 MB** + 2 ads | 0.6 MB decoded | 1.0 MB (landing only) | **36 MB** |
| Flight model | Rigid body, 120 Hz fixed step | 6-DOF space flight (guide) | Arcade | Kinematic, per-frame | Unknown | Arcade, auto-level |
| Software-GL FPS | 1.4-1.7 | not run | 0.5 | 4.1 | not run | 17.6 (scene not drawn) |

The strongest two are Skyknife (rendering and flight feel) and MACHFURY (presentation, mission structure, onboarding). Neither has multiplayer. The multiplayer ones are either visually crude (Sky Warriors 2), heavy and ad-gated (Air Wars 3), or gated behind an account (Orbit Wars, XETODUS). **No game here combines Skyknife-level visuals with link-and-play multiplayer; that is the gap MACH should occupy.**

---

## 1. Skyknife

<https://www.yuzool.com/skyknife/>

![Skyknife dogfight](img/competitors/skyknife-dogfight.jpg)
![Skyknife free flight](img/competitors/skyknife-freeflight.jpg)

**Availability and load [V].** No account, no ads. First document 37 KB in 0.74 s. About 60 requests, 0.52 MB transferred, 2.1 MB decoded: the game is almost entirely procedural code, with few binary assets. World generation ("Building the coast…") adds a visible wait before a mission starts.

**Flight model [V, from the served `flight.js`].** A rigid body stepped at a fixed 120 Hz, written with no three.js or DOM dependency so it also runs headless in Node for tests. Lift and drag are functions of angle of attack and Mach; thrust has afterburner and altitude lapse. Rotation goes through a fly-by-wire layer: pitch commands a load factor within an angle-of-attack limit and G limit, roll is about the velocity vector, yaw is auto-coordinated. Response time stretches at low dynamic pressure, so the jet is "crisp fast and mushy slow". Three assist levels: Easy (holds attitude, pulls up from the ground), Normal, Real (limiter can be switched off, jet can depart).

**Controls [V].** Mouse-aim by default: the mouse moves an aim direction under pointer lock and the assist flies the jet to it. Left click guns, right click or Space missile, W/S throttle, X flares, T target, V camera. Any stick key overrides mouse-aim until released. Full keyboard-only layout, gamepad and touch are also implemented.

**Camera [V].** Chase, tactical, missile, cockpit and carrier-landing (LSO) cameras. Chase field of view widens with afterburner and Mach (`62 + ab*4 + up to 4 above Mach 0.8`).

**Graphics [V, from served source; visual result seen in play].** Ray-marched volumetric clouds with temporal accumulation at half resolution or lower; physically based sky with transmittance and sky-view lookup tables; FFT ocean; GPU particles for explosions, smoke, tracers and trail ribbons; post chain of composite → bloom → tone map and grade → god rays, lens effects, heat haze, G-force effects, vignette, grain → FXAA. Quality is a ladder (render scale 1.0 → 0.6, cloud steps 128 → 40) driven by measured frame time.

**Combat [V].** Guns, lock-on missiles, flares, target cycling, AI bandits, missions, daily sortie, dogfight, carrier landings.

**Multiplayer [V].** None found: no WebSocket, WebRTC or socket.io reference in the main module.

**Performance [V].** 1.4-1.7 FPS at reduced size on software GL. Not representative; its adaptive ladder is clearly built for real GPUs.

**Licences read [V]** (`assets/CREDITS.md`): carrier model CC BY 4.0; Ultra-Water ocean code MIT; Ultra Elements particles MIT; Kokoro-82M voice weights Apache-2.0; CC0 sound recordings. The game's own code licence was not found, so treat it as all-rights-reserved: learn from the techniques, do not copy code.

**Does well:** best-in-class sky, clouds and lighting for half a megabyte; a flight model with real energy and angle-of-attack behaviour that still flies with one hand on the mouse; scales itself to the machine.
**Weak:** single-player only; long procedural build before play; HUD is small and busy; software or very weak GPUs are unplayable.

---

## 2. XETODUS

<https://xetodus.com/>

![XETODUS login](img/competitors/xetodus-login.jpg)

**Not playtested.** Guest play ("2 hours, no account") requires ticking acceptance of the terms, which prohibit automated play and using the game to recruit for competing projects. An automated research session for a competing game should not accept that, so everything below is from the public pages and guide, not from flying.

**Availability and load [V].** Login screen reachable; sign-in by account, Apple, Google, Steam or guest. 250 requests, 4.5 MB transferred, 25.9 MB decoded before you are in the game. three.js r186.

**Flight and controls [V, public guide].** Space flight, not atmospheric. Persistent throttle on W/S, X all-stop, A/D roll, Q/E and R/F strafe, Z toggles flight assist, Shift boost, G cruise drive. Two mouse schemes (mouse-flight and mouse-aim). Gamepad supported.

**Graphics and performance [V, public guide].** WebGL2 baseline, WebGPU as an opt-in beta, renderer chosen from measured performance, dynamic resolution, adaptive quality, frame-rate cap, presets down to phones and integrated graphics. No FPS measured.

**Combat [V, public guide].** Shield / armour / hull layers, four damage types, missiles, point defence, weapon families trading tracking against range, PvP.

**Multiplayer [I].** A persistent shared world with accounts, so a server-authoritative MMO-style backend; transport not inspected.

**Does well:** depth; proper settings and device scaling; guest entry without registration.
**Weak (for our purposes):** heavy first load; login and terms before any gameplay; not a pick-up dogfight; space rather than air combat.

---

## 3. Air Wars 3

<https://www.pacogames.com/multiplayer/air-wars-3> (embeds the CrazyGames build)

![Air Wars 3 spawn](img/competitors/air-wars-3-spawn.jpg)
![Air Wars 3 flight](img/competitors/air-wars-3-flight.jpg)

**Availability and load [V].** No account. Two full-screen ads had to be closed: one before the game loaded, one after choosing a team. Unity WebGL: 162 requests, **44.7 MB transferred, 104.5 MB decoded** (15.4 MB data, 12.5 MB map bundle, 9.7 MB wasm). Roughly 45 s from "Play" to the team screen on a fast connection, ad time included.

**Flight and controls [V].** WASD or arrows to fly, mouse to aim, left click to shoot, Esc to pause; a one-line control hint is shown at spawn and dismissed by the first input. You spawn already rolling on a runway and are airborne in seconds. No throttle management was needed; speed is shown on a dial. Arcade handling with no visible stall or energy behaviour [I, from a short session at 0.5 FPS].

**Camera [V].** Fixed third-person chase. No other mode found.

**Graphics [V].** Textured mountain terrain, runway and base props, distance haze, billboard clouds, a sprite exhaust flame. Dated (published 2020) but readable.

**Combat [V].** Team red vs blue capture-the-flag with a match timer, team score, radar and kill feed ("Noob 5248 grabbed blue flag!"). The store page lists upgrades and leaderboards.

**Multiplayer [V/I].** Joined a live match with other named pilots within a minute and no room setup [V]. A ping readout is shown [V]. Whether the others were humans or bots, and the transport, were not determined.

**Performance [V].** 0.5 FPS on software GL. Not representative.

**Does well:** instant matchmaking into a mode with an objective; zero onboarding friction once loaded; team colours and radar make the fight legible.
**Weak:** 45 MB download and two interstitial ads before flying; flat visuals; one camera; shallow flight.

---

## 4. Sky Warriors 2

<https://sky-warriors-2.onrender.com/index.html>

![Sky Warriors 2](img/competitors/sky-warriors-2-chase.jpg)

**Availability and load [V].** No account; a callsign is pre-filled. One 251 KB HTML file plus three.js r128 from a CDN; page load event at 2.5 s. Hosted on Render's free tier, and the client has an explicit fallback: if the WebSocket server has not answered in time ("Render spin-up"), it launches offline bots instead. At test time the menu showed "0 pilots online".

**Flight model [V, from served source].** Purely kinematic: position advances by `speed` along the nose every rendered frame, pitch and roll ease towards input by a fixed fraction per frame, and "stall" subtracts a constant from altitude. There is no time step anywhere, so **the aircraft flies faster on a 144 Hz monitor than on a 60 Hz one**.

**Controls [V].** Mouse or arrows to steer (I toggles pitch inversion), W/S throttle, Shift afterburner, hold left click or Space to fire, C to switch view. Holding fire on a locked target charges a homing special over one second. Touch joystick and buttons exist for phones. A control card is shown before the first sortie and stays on screen as a "flight manual".

**Camera [V].** Chase and cockpit. Chase camera eases to its target at 10% per frame.

**Graphics [V].** Flat-shaded low-poly jet, box skyscrapers, cone trees, blocky hills, exponential fog, a gradient sky shader, shadow maps, antialiasing. No post-processing found.

**Combat [V].** Auto-lock reticle, spray fire plus charged homing shot, health with regeneration, score, coins, shop, daily quests, bot opponents.

**Multiplayer [V, from served source].** One global room over a raw WebSocket with JSON messages. Each client sends its own position, orientation, speed and health at 20 Hz, and reports its own hits (`missileHit` with target id and damage). Remote jets are eased towards the last received pose at 15% per frame. So the client is trusted for movement and damage [V for what the client sends; whether the server checks any of it is unknown].

**Performance [V].** 4.1 FPS on software GL at 1272×837, device pixel ratio 2: the lightest scene of the six.

**Does well:** in the air within seconds of landing on the page; tiny download; works on phones; controls explained before the first click.
**Weak:** looks like a prototype; frame-rate-dependent physics; client-trusted netcode (cheatable, and remote jets visibly lag and rubber-band by design); free-tier cold start can leave a "multiplayer" session silently offline.

---

## 5. Orbit Wars

<https://bunpav.com/play/orbit-wars>

![Orbit Wars landing](img/competitors/orbit-wars-landing.jpg)

**Not playtested.** Play, Practice, Create and Code all lead to "Make your free account" (Google, GitHub or email). No account was created for this study.

**Availability and load [V].** Landing page: 55 requests, 1.0 MB transferred. Game payload not measured.

**From the landing page [V].** 1-10 players, red vs blue fleet battle over a planet, objective is the enemy flagship's reactor. Lasers at close range, lock-on missiles at long range, flares that turn a missile back on its sender. Rooms by share code, bots to fill empty slots, a practice mode. "Your face is in the cockpit" (webcam).

**Flight, camera, graphics, netcode, performance:** not observed.

**Does well [I]:** the clearest pitch of the six (one sentence says what you do and how you win); rooms by code with bot fill is exactly MACH's social model; an objective beyond kill count.
**Weak [V]:** a forced account before a single second of play. This is the largest avoidable drop-off seen in the study.

---

## 6. MACHFURY

<https://mavagames.com/game/machfury> (game at `machfury.mavagames.com/play/`)

![MACHFURY menu](img/competitors/machfury-menu.jpg)
![MACHFURY HUD on software GL](img/competitors/machfury-hud-swiftshader.jpg)

**Availability and load [V].** No account, no ads. The menu is light (1.2 MB, interactive in about 1.2 s) and the heavy download is deferred until you press Play: first mission pulled 52 requests and **36 MB** (packed model kits of 1.5-3.2 MB each, 3-4 MB explosion flipbooks, a 3 MB music track), with a staged progress screen (assets → environment → combat) that repeats the three core controls. A "preparing effects and shaders" step precompiles before the mission.

**Playtest limits [V].** The mission ran (timer, objectives, incoming fire, hull damage, missile lock all live) but the 3D scene rendered white on software GL, so visuals could not be judged. HUD, flow and controls are first-hand; look of the world is not.

**Flight and controls [V].** Mouse to fly, or WASD/arrows; **release and the jet levels itself**. Left click or Z cannon, right click or Space one missile per press, 1/2/3 select missile type, Tab cycles target, C dodge with flares, F heavy cruise missile, Shift boost, Ctrl brake, V "Fury" mode, Esc pauses and releases the mouse. Arcade and Expert flight modes, mouse sensitivity, missile lock assist toggle, graphics Automatic/High/Low. Gamepad code is present in the bundle.

**Camera:** not observable in this run.

**Graphics [V, from the bundle; not seen].** three.js WebGL renderer with shadow maps, environment prefiltering, instancing, a sky model, exponential fog, filmic tone mapping, mesh-compressed geometry and compressed textures, terrain generated in a web worker.

**Combat [V].** Mission of three sectors with counted objectives (destroy 20 facilities, sink 8 ships, shoot down 14 fighters, then a boss fortress), 2:30 timer, three missile types with ammo, directional threat banner ("FIRE FROM THE RIGHT · EVADE"), target panel with range and lock state, hull and Fury meters, dodge cooldown. 100 missions across 7 worlds.

**Multiplayer [V].** None found: no WebSocket or WebRTC reference in the bundles.

**Performance [V].** 17.6 FPS on software GL at a 2544×1674 backing canvas, but with the scene not drawing this number is meaningless.

**Does well:** the most polished shell and HUD of the six; teaches controls three times without a tutorial level; auto-level makes it flyable by anyone; missions are 2-3 minutes with explicit counted goals; deferred, staged loading.
**Weak:** 36 MB before the first mission; single-player; HUD panels cover roughly a third of the screen; did not render on a software/fallback GL path.

---

## What MACH must do to clearly surpass them

### Control scheme (recommendation)

All four games that were flown default to the same thing, and MACH should too:

| Input | Action | Seen in |
|---|---|---|
| Mouse (pointer lock) | Aim point; the jet flies to it | Skyknife, MACHFURY, Sky Warriors 2, Air Wars 3 |
| Left click | Guns | all four |
| Right click / Space | Missile | Skyknife, MACHFURY |
| W / S | Throttle up / down (persistent) | Skyknife, Sky Warriors 2, XETODUS |
| Shift | Afterburner / boost | MACHFURY, Sky Warriors 2, XETODUS |
| A / D | Roll (overrides mouse-aim while held) | Skyknife |
| Q / E | Rudder | recommendation (not copied from a specific game) |
| Tab or T | Cycle target | MACHFURY / Skyknife |
| C or X | Flares | MACHFURY / Skyknife |
| V | Camera | Skyknife |
| Esc | Pause, release mouse | MACHFURY |

- **A must roll left and D must roll right, mouse-right must turn right**; ship a test that asserts the sign of every axis. Offer an invert-pitch toggle (Sky Warriors 2 uses I).
- Mouse-aim with fly-by-wire is the default; a direct-stick keyboard/gamepad mode is the expert option. Hands off the controls should return to level flight in the default mode (MACHFURY).
- Three assist levels as in Skyknife (easy / normal / real), chosen in settings, not at first launch.
- Show the six core bindings on the loading screen and as a dismiss-on-first-input overlay at spawn. No tutorial level.

### Targets

1. **Time to flying:** under 10 s from opening a room link to controlling a jet on broadband, with no account, no terms tick-box and no ad. Beats every multiplayer competitor here (Air Wars 3 about 45 s and two ads; Orbit Wars and XETODUS need sign-in).
2. **Download:** at most 5 MB transferred before first flight, 15 MB total for the DUST slice. Skyknife proves 0.5 MB is possible with procedural content; MACHFURY and Air Wars 3 pay 36-45 MB.
3. **Flight model:** fixed-step simulation (60 or 120 Hz) independent of frame rate, in a module with no rendering dependency so the server runs the same code. Must have speed-dependent turn rate and an energy cost for hard turns. Skyknife is the bar; Sky Warriors 2's per-frame kinematics is the anti-pattern.
4. **Netcode:** server-authoritative movement and hit detection, client prediction for the local jet, buffered interpolation for remote jets. Sky Warriors 2 trusts the client for both position and damage and eases remotes towards the last packet; MACH should be visibly smoother and not cheatable by editing a message.
5. **Rooms:** share-a-link rooms for up to 3 humans with AI fill, the Orbit Wars model minus the account. The client must show connection state honestly; never fall back silently to bots as Sky Warriors 2 does.
6. **Free hosting reality:** Sky Warriors 2 runs on the same kind of free tier MACH will use and had to code around cold starts. Plan a "waking server" state with progress, and keep a solo-vs-AI mode that needs no server.
7. **Visuals:** the bar is Skyknife: volumetric or convincingly layered clouds, atmospheric scattering, bloom and filmic tone mapping, heat haze, speed-dependent field of view, particle trails. MACH's differentiator is doing this *in a multiplayer match*.
8. **Scaling:** automatic quality ladder driven by measured frame time (Skyknife, XETODUS), plus a manual Low/High override (MACHFURY). Target 60 FPS on a mid-range laptop GPU and a playable lowest rung on integrated graphics. The lowest rung must still draw the scene on a fallback GL path; MACHFURY did not.
9. **Camera:** chase (default, FOV and shake tied to speed and G), cockpit, and a kill/missile camera. Air Wars 3 has one; Skyknife has five.
10. **HUD:** MACHFURY's clarity (directional threat warning, target range and lock state, counted objective) at a fraction of its screen coverage; keep the centre and lower third of the view clear.
11. **Match shape:** rounds of 2-4 minutes with an explicit win condition, like MACHFURY's missions and Air Wars 3's timed CTF, rather than an endless free-for-all.
12. **Loading:** light menu first, heavy assets deferred behind a staged progress bar that teaches controls, shaders precompiled before spawn (MACHFURY).

## Gaps in this study

- No hardware-GPU frame rates. The VM's T4 had no driver; a driver install step has been proposed for the repo environment so a later session can re-measure.
- XETODUS and Orbit Wars were not flown (terms and account wall respectively).
- MACHFURY's 3D scene did not draw on software GL, so its visual quality is unverified.
- Air Wars 3's network transport and whether its other pilots were human were not determined.
- All sessions were short and single-client; no latency or packet-loss testing was done on competitors.
