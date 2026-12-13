# MACH visual reference board and art direction (brief section 3)

Status: research only. No game code. Every number in sections 3 to 9 is a starting value for implementation, not a value tested in the MACH engine (which did not exist when this was written).

## 0. How to read this

Each claim carries one of three labels.

| Label | Meaning |
|---|---|
| **[V]** verified first-hand | I looked at the frame/image myself, measured it with a script, or read the source text. |
| **[I]** inferred | My interpretation or a design decision for MACH derived from [V] items. Not a fact about the reference. |
| **[U]** unverified | I could not check it. Do not rely on it. |

Sections 1 and 2 are evidence. Sections 3 to 9 are the art direction and are **[I]** throughout unless marked otherwise. Section 10 lists sources, licences actually read, and gaps.

## 1. Method and coverage

- Film trailers and gameplay videos were fetched with `yt-dlp` at 360p/480p, sampled with FFmpeg (`select='gt(scene,0.25)'` scene-change frames plus fixed-interval contact sheets), and viewed as contact sheets. Steam store screenshots and store trailers came from the public Steam `appdetails` endpoint. Artist pages were opened in a browser. **[V]**
- Palettes: each chosen frame was resized to 320x180, letterbox-cropped, split into 8 horizontal bands (top to bottom) and clustered with k-means (k=5). Luminance percentiles are 8-bit Rec.709 luma of the sRGB frame. These are colours of **graded, compressed trailer frames**, not scene-referred values. **[V]** for the numbers, **[I]** for anything I conclude from them.
- Framing measurements (aircraft span as % of screen width, vertical position) were read off 640 px wide frames by eye, accuracy about ±3 % of width. **[V]**, coarse.
- No video and no full-size third-party image is committed. The `ref-*.jpg` sheets are 320x180 px tiles for internal reference only; all rights stay with their owners. I did not read any licence that permits redistributing them, so treat them as reference thumbnails that should be removed before any public release of the repo. **[V]** that no such licence was read.

Coverage of the brief's list:

| Reference | What I actually looked at | Gap |
|---|---|---|
| Ace Combat 7 | Third-person gameplay, multiplayer gameplay, Steam shots, the NVIDIA press screenshot named in the brief | none |
| Project Wingman | Third-person gameplay, Steam trailer + shots | none |
| Star Wars: Squadrons | Cockpit dogfight gameplay, Steam trailers + shots | no audio analysis (out of scope here) |
| Redout 2 | Gameplay, Steam trailers + shots | none |
| GTA V aircraft | Two jet gameplay videos (P-996 Lazer, Hydra) | no Steam material fetched |
| Battlefield 4 | Third-person jet dogfight video, Steam trailer + shots | none |
| Battlefield 3 | Steam trailer + 7 shots | the trailer is infantry-only; only 3 stills show jets. Weak evidence. |
| Strike Vector | Steam trailer + shots | no long gameplay video |
| Everspace 2 | Steam trailer + shots | no long gameplay video |
| Microsoft Flight Simulator | Steam trailer + shots | none |
| Dune, Dune: Part Two | Official trailers (1 and 2 for Part Two) | trailers only, not the films |
| Oblivion, Blade Runner 2049, Interstellar, The Creator, Top Gun: Maverick | Official trailers | trailers only |
| Paul Chadeisson, Solstice 5 | Project page stills, the two Solstice 5 films on his channel | none |
| Steve Burg | The ArtStation project in the brief (Dune vehicle studies) | only that one project |
| Territory Studio, Dune | Project page text and images | none |
| Pushing Pixels, Patrice Vermette interview | Full article text and images | none |
| ADG ornithopter image | The image in the brief | none |

## 2. Evidence

### 2.1 Reference sheets

Tiles are lettered A, B, C... left to right, top to bottom.

![Chase cameras](img/board/ref-01-chase-cameras.jpg)
![Combat effects](img/board/ref-02-combat-fx.jpg)
![Film deserts and haze](img/board/ref-03-film-desert.jpg)
![Megastructures](img/board/ref-04-megastructures.jpg)
![Interfaces](img/board/ref-05-interface.jpg)
![Aircraft](img/board/ref-06-aircraft.jpg)

### 2.2 What the frames show **[V]**

Games

- **Ace Combat 7** (ref-01 A-D). Aircraft sits below screen centre (centre of mass at roughly 65-70 % of screen height) and spans roughly 25-45 % of screen width depending on camera zoom. Twin orange afterburner discs are the brightest warm element in a cool frame. Clouds are large separated cumulus with cirrus streaks above; the horizon is visibly tilted in turns while the aircraft stays near-level on screen. HUD is thin green line work with a square radar panel bottom-left and stacked text top-left/right.
- **Project Wingman** (ref-01 E-F, ref-02 A-D). Same below-centre framing, span roughly 30-35 % of width. HUD is white/grey, sparse, with a dark square radar bottom-left and numeric speed/altitude beside the aircraft. Explosions are large orange fireballs that go to dense black smoke; tracers at dusk read as pink-orange streaks; missile launches leave thick white trails.
- **Battlefield 4** (ref-01 G-H, ref-02 E-F). Jet is small (roughly 15-20 % of width) and the terrain dominates. A storm frame measured top-to-bottom `#D4BF93` to `#635334`: warm tan haze with a dark ground. Missile trails are long thin white lines that persist across the frame; flak is small dark puffs.
- **Battlefield 3**. The three jet stills show a jet banking low over terrain with flares, a cockpit view with green MFDs, and jets as dots over a pale desert with tanks. Not enough for camera conclusions.
- **Redout 2** (ref-01 I-J). Craft at about 70-75 % of screen height, very wide FOV, strong radial blur at the frame edges, magenta/cyan boost trails, speed number top-right, energy bars directly under the craft.
- **GTA V** (ref-01 K). Free orbit camera: jet at roughly 25 % of width, offset from centre, no flight HUD, small minimap bottom-left. Atmosphere is heavy grey-brown haze.
- **Star Wars: Squadrons** (ref-01 L, ref-05 I-J). Everything is in-cockpit: two circular instruments left and right of a central panel, red and green status lights, target bracket with a lead circle, laser bolts as long red/green streaks converging on the reticle.
- **Strike Vector** (ref-02 G, ref-05 K). Dense grey-blue industrial structures hanging in a pale blue sky; the only warm colour in frame is explosions. HUD is thin white line work with a curved central arc.
- **Everspace 2** (ref-02 H, ref-05 L). Saturated blue/orange nebula lighting, explosions with a white core and orange shell, cockpit frame around the HUD.
- **Microsoft Flight Simulator** (ref-01 M-P). Volumetric cumulus with flat bases and bright tops, aircraft frequently shot against cloud for scale, distant terrain fading to pale blue haze, low-sun shots with the aircraft as a near-silhouette.

Films (trailers)

- **Dune** (ref-03 A-D). Noon is bleached, not orange: bands run `#D8DAD0` (sky) to `#8C7B67` (sand), luma p5/p50/p95 = 78/158/236. Dusk dunes are `#6C4E38` / `#503829` with a `#C5B297` highlight. The saturated state is a full-frame yellow haze (`#FAD868` dominant, 61 % of pixels). Arrakeen is pale stone (`#C7BBAE`) against near-black shadow (`#252320`).
- **Dune: Part Two** (ref-03 E-H). Rim-lit dune crests against dark slopes (`#D9C1A8` over `#211C1A`). Sandstorm frames are nearly monochrome tan with compressed contrast (128/175/220). One sequence is fully orange-red (`#BC4805`, `#6A1C03`). Backlit dust goes from near-black foreground to `#F4DEB8`.
- **Oblivion** (ref-03 I-L). Sky is desaturated teal-grey (`#7B9294` to `#ADBFB5`), ground is dark grey-green (`#2F312A`, `#4F534C`), structures and aircraft are white. Large empty frames with one object.
- **Blade Runner 2049** (ref-03 M-O). Orange haze frames are almost one hue: `#B64E0B`, `#711006`, `#CA680D`; luma 30/47/124. Giant forms appear only as darker silhouettes in the haze.
- **Interstellar** (ref-03 Q-R). A dust wall hiding the horizon; a spacecraft hull as a hard dark edge against a bright curved horizon.
- **The Creator** (ref-03 S-T, ref-02 M-N). Towers fading into pale haze, sun as a soft disc through haze; missile trails as thin arcs, ground impacts as bright flashes with low, wide dust.
- **Top Gun: Maverick** (ref-03 P, ref-02 J, ref-06 L). Low-sun frames: `#CFB66C` sky, `#34230D` ground, sun highlight `#EDEE9F`, luma 24/132/229. Aircraft are frequently dark silhouettes with a bright rim; flares are white-hot points with smoke tails.

Artists and production sources

- **Paul Chadeisson, Solstice 5** (ref-04 A-H, ref-06 K). Megastructures are assemblies of repeated modules (cylinders, ribs, decks) in off-white paint with rust streaks; measured dominant colours `#9B8D74`, `#756951`, `#3A3427`. Plan-view shots show hundreds of identical aircraft parked in a grid. Structures are wider than tall, sit in red-orange dust (`#9B562E`, `#B37E4F`), and carry very small bright details that give scale. Smoke is black and oily.
- **Steve Burg** (ref-04 I, ref-06 C-D). Vehicles are simple primary volumes (lozenges, slabs) with long thin wings or rotors, undersides carrying visible machinery, shown small against dunes.
- **Territory Studio, Dune** (ref-05 A-D). The page text says they built the ornithopter gyro controls and the sonic probe, drawing on "real-world references of old flight controls", "dirt, scratches, general wear and tear", and that "WWII Fighter Planes used lights projected through a lens onto glass". The images show circular engraved gauges lit white or amber-orange (one pale-green lens), ringed by fine tick marks, with almost no text.
- **Pushing Pixels, Patrice Vermette**. Text read: Arrakeen's builders "had to deal with the wind that goes at 550 miles per hour"; "You'd build everything at an angle, so the wind sweeps over the buildings"; "Those blocks are very thick to contain humidity and coolness"; "you would never have direct sun because the sunlight is heat"; influences named are "Ziggurat, Egyptian, Brazilian brutalism, Mayan, Aztec" and Carlo Scarpa.
- **ADG ornithopter image / NVIDIA AC7 image** (ref-06 A-B). Ornithopter: dark bronze-grey insect body, glazed nose, measured `#988974`, `#574735`, `#2A2218`. AC7 press shot: grey jet in grey-blue overcast, `#626B72`, `#2A323A`.

### 2.3 What I conclude from it **[I]**

1. Every flight reference keeps the aircraft below centre and leaves the upper-middle of the frame empty for targets. That empty zone is where MACH's reticle and targets must live.
2. The film deserts are low-saturation in daylight. Orange is a special state (storm, eclipse, dusk), not the default. A permanently orange DUST would read as a filter and would hide tracers and explosions, which are also orange.
3. Scale in every megastructure reference comes from three things: haze between layers, repetition of a small known module, and a horizon that the structure breaks. Texture detail is not what sells it.
4. Readable combat uses warm effects on a cool or neutral field (AC7, Wingman). DUST is warm, so MACH needs the opposite accent for the player's own systems: cool exhaust and a cool HUD.
5. Diegetic, instrument-like UI (Territory, Squadrons) needs fewer glyphs than text panels and, in my judgement, looks more considered.

## 3. MACH identity **[I]**

One sentence: **bone-white machines and black ancient stone in pale dust, lit by a low hard sun, with cold light reserved for things that fly.**

Rules that make it MACH and not a copy:

1. **Temperature split.** The world is warm and low-saturation. Only aircraft systems are cool: exhaust, HUD, navigation lights. Hostile and damage states are the only saturated warm colours.
2. **Three material eras.** Geology (sandstone), Industry (ivory-painted steel, rusting), Ancient (black basalt, sharp, unweathered). Never blend two eras in one object.
3. **Module, then mass.** Every megastructure is a huge primary shape made of one repeated 20-40 m module. No greebles without a grid.
4. **Wind-raked.** The prevailing wind runs along world +X. Industrial and natural forms lean or streamline with it (5-12 degrees); ancient forms ignore it. This gives the map a readable compass.
5. **Instruments, not panels.** HUD is rings, tapes and ticks with numerals. No filled rectangles larger than 2 % of the screen, no rounded cards.
6. **Do not use:** ornithopter wings, Arrakeen stepped ziggurats, the Oblivion bubble cockpit, real-world aircraft shapes or liveries, Star Wars cockpit layouts, the AC7 green HUD and square radar, any reference's logo type. These are the recognisable signatures of the sources.

Aircraft names used below (PHANTOM, VIPER, TITAN, GHOST) are placeholders I chose for four silhouettes; rename freely.

## 4. DUST environment

### 4.1 Palette

![MACH palette](img/board/mach-01-palette.webp)

All values sRGB hex; convert to linear before use as albedo or light colour.

| Group | Name | Hex | Use |
|---|---|---|---|
| Sky | Zenith | `#5F86A6` | top of sky dome |
| Sky | Upper sky | `#8FAEC2` | 35 % above horizon |
| Sky | Low sky | `#C9D2D0` | 8 % above horizon |
| Sky | Horizon haze | `#E6DAC4` | horizon band and far fog colour |
| Sky | Sun glow | `#FFE6BC` | fog colour toward the sun |
| Sky | Sun disc | `#FFF6E2` | sun, HDR |
| Sky | Near dust | `#C9A983` | low-altitude dust layer |
| Sky | Cirrus | `#F3EEE4` | cloud lit side |
| Ground | Sand lit / mid / shadow | `#D2BFA4` / `#A88E70` / `#5C4B40` | dunes |
| Ground | Salt pan | `#E4DCCB` | flats, brightest ground |
| Ground | Strata pale / red / dark | `#B98E6B` / `#8E5E48` / `#5E3F33` | canyon wall bands |
| Ground | Deep shadow | `#2C2622` | floor of crevices, never pure black |
| Industry | Ivory paint / aged | `#CFC6B0` / `#9B8D74` | megastructure skin |
| Industry | Bare steel / rust / oxide | `#6F6A63` / `#8A4B2C` / `#6A2E22` | structure, streaks, tanks |
| Industry | Soot / hazard ochre | `#26211E` / `#C8962E` | stacks, markings (max 2 % of a surface) |
| Ancient | Basalt | `#2E2A28` | monoliths, roughness 0.35, no rust |
| Aircraft | Graphite / bone / titanium | `#2B2A2C` / `#CFC6B6` / `#8C8A86` | hull, panels, engine |
| Aircraft | Canopy tint | `#3A2A14` | glass, metalness 1, roughness 0.05 |
| Aircraft | P1 / P2 / P3 / AI | `#E8452C` / `#F2B233` / `#2FB7A6` / `#6E6A86` | identity stripe |
| HUD | Signal mint / core | `#BFF3EA` / `#3FE0C5` | own-ship symbology / friendly |
| HUD | Hostile / caution | `#FF5A36` / `#FFB020` | enemy, lock / warnings |
| HUD | Bone text / ink / hairline | `#F2EBDD` / `#14110E` / `#6B655C` | labels, halo, dividers |
| FX | Exhaust core / sheath | `#EAF6FF` / `#7FB8FF` | all player engines |
| FX | Reheat | `#FF8A3C` | afterburner outer cone only |
| FX | Tracer core / halo | `#FFF4D6` / `#FFB347` | cannon |
| FX | Fireball / ember / oil smoke | `#FF7A1F` / `#8A2A0A` / `#1E1A17` | explosions |

Where it comes from: sky and horizon are between the Dune noon bands (`#D8DAD0`) and the Oblivion sky (`#7B9294`), pushed bluer so that mint HUD and bone hulls separate from it; sand and strata sit close to the measured Dune and Wadi Rum frames; ivory/aged/soot are close to the Solstice 5 clusters. HUD, identity and exhaust colours are my own choices and match no reference.

Saturation budget: with HUD and effects hidden, no more than 5 % of screen pixels should exceed HSV saturation 0.45. Check this with a debug histogram.

### 4.2 Sun, sky and exposure

Key lighting state "late afternoon" (the only state needed for the vertical slice):

| Parameter | Value |
|---|---|
| Sun elevation | 22 degrees |
| Sun azimuth | 35 degrees off the main canyon axis, so one wall is lit and one is in shadow |
| Sun colour | `#FFE2B8` (about 4800 K) |
| Sun : sky illuminance on a ground plane | 5 : 1 |
| Sky/hemisphere fill | sky `#9DB6C8`, ground bounce `#B79A7A`, bounce at 35 % of sky intensity |
| Sun disc angular diameter | 1.2 degrees (larger than real 0.53, reads better through bloom) |
| Tone mapping | ACES filmic (three.js `ACESFilmicToneMapping`) or AgX if highlights look too orange |
| Exposure target | lit sand lands at display luma 165-185 of 255; shadowed canyon wall at 45-70; nothing but sun, exhaust and explosions above 235 |
| Auto exposure | none in open air. Fixed exposure, with one exception: -0.5 EV over 1.5 s when the sun is within 12 degrees of the view centre |
| Bloom | threshold 1.0 (linear, after exposure), strength 0.35, radius 0.6; only HDR emitters should trigger it |
| Shadow | one directional cascade set following the camera; ranges 0-150 m, 150-900 m, 900-5000 m; beyond that bake a static terrain shadow/AO term |
| Shadow colour | shadows are never neutral: ambient makes them `#5C4B40`-like on sand, cooler (`#4A4A52`) on ivory |

Three.js starting numbers (physically-inspired but arbitrary units): `DirectionalLight` intensity 3.2, `HemisphereLight` intensity 0.65, `renderer.toneMappingExposure` 0.85. Tune against the luma targets above rather than trusting these.

Alternate states for later, defined only as deltas: "noon bleach" (elevation 60 degrees, sun `#FFF3E0`, haze +0 %, contrast lower, per Dune noon); "storm" (fog density x4, fog colour `#C9A983`, sun disc only, per Dune Part Two storm); "ember dusk" (elevation 4 degrees, sun `#FF9A4A`, haze `#D98A4A`). Do not build these for the slice.

### 4.3 Haze and fog by distance

![Atmosphere key](img/board/mach-02-atmosphere.webp)

This plate is generated, not painted: each layer is the palette colour mixed with the fog colour by the formula below, viewed from 300 m with a 55 degree vertical FOV. It uses the ground-level density for every layer (no height falloff) and flat shapes, so it shows colour and depth separation only, not final quality.

Model: exponential height fog, evaluated per fragment.

```
f(d)      = 1 - exp(-beta * d * H(y_cam, y_frag))
beta      = 9.0e-5 per metre at ground level
H         = average over the ray of exp(-y / 1200 m)      (scale height 1200 m)
fogColour = mix(#E6DAC4, #FFE6BC, 0.5 * pow(max(dot(viewDir, sunDir), 0), 8))
final     = mix(surface, fogColour, f)
```

Resulting haze at ground level:

| Distance | Fog amount | What should be visible |
|---|---|---|
| 0.6 km | 5 % | full material detail |
| 2 km | 16 % | full colour, slight lift in shadows |
| 5 km | 36 % | colour bands still readable, shadows lifted to mid-grey |
| 10 km | 59 % | two tones only: lit and shadow |
| 20 km | 83 % | silhouette only |
| 40 km | 97 % | merges with horizon; far clip / skybox ridge line |

Additional layers:

- **Ground dust layer.** Second fog term, `beta = 6.0e-4`, scale height 60 m, colour `#C9A983`, only in canyon floors and around refineries (mask by a low-res density texture). Flying below 80 m should visibly warm and soften the view.
- **Do not use** three.js `FogExp2` as-is: it is `exp(-(density*d)^2)`, has no height term and one colour. Patch the fog shader chunk or apply fog in a post pass from depth.
- **Sun shafts.** Not volumetric. Fake with the sun-ward fog tint above plus 3-5 large additive quads behind megastructure edges.

### 4.4 Clouds

- **High cirrus only** over the play space: a single scrolling layer at 9 km, streaks aligned with the wind axis, coverage 25-35 %, opacity max 0.4, colour `#F3EEE4` lit and `#B9C4CC` unlit, scroll 8 m/s. Implement as a noise-warped texture on the sky dome, not volumetric.
- **Dust devils and plumes** provide the "clouds you fly through": 6-10 soft-particle columns, 40-120 m wide, 300-900 m tall, `#C9A983`, opacity 0.35, leaning 10 degrees downwind.
- **One distant storm wall** on the horizon opposite the sun (40 km, 3 km tall, `#B3A794`), static, as a scale and orientation landmark.
- No cumulus. Cumulus is the signature of AC7, Wingman and MSFS skies, and a desert with high cirrus plus ground dust is cheaper and more specific to DUST.

### 4.5 Terrain

- Three terrain types, each occupying a contiguous region so the map reads from altitude: **dune sea** (crests 60-150 m high, 400-900 m apart, crests perpendicular to the wind), **canyon maze** (walls 300-700 m, floor width 120-400 m, at least one route narrower than 150 m), **salt flat** (dead level, cracked, with the largest structure standing on it).
- Canyon walls: horizontal strata bands 8-25 m thick alternating the three strata colours, top 15 % of the wall always the pale band so the rim catches light. Triplanar projection; band colour driven by world Y plus low-frequency noise (±6 m).
- Dunes: slip face (lee side) 32 degrees, windward 10-15 degrees; ripple normal map at 0.6 m wavelength that fades out by 150 m; crest line kept sharp in the mesh.
- Sand roughness 0.9, rock 0.8, salt 0.55 (the only ground that shows a sun glint).
- Rim rule: every dune crest and canyon rim facing the sun gets a thin `#F0E2C8` highlight (use N·L wrap of 0.15 plus fresnel); this is the "rim-lit crest" from the Dune Part Two frames and is the main shape cue at speed.

### 4.6 Megastructures and scale cues

![Silhouettes](img/board/mach-05-silhouettes.webp)

Five families. Dimensions are authoring targets.

| Family | Era | Primary shape | Size | Flight use |
|---|---|---|---|---|
| SPINE | Industry | Pipeline viaduct on piers | 130 m high, 4-12 km long, pier bays 230 m | fly under, chase along |
| COMB | Industry | Row of 7-11 radiator fins on a plinth | fins 600 m tall, 120 m deep, 80 m gaps | slalom, knife-edge gaps |
| ANVIL | Industry | Cantilevered deck on one stem | deck 1.5 km x 0.5 km at 820 m, 670 m clear below | fly under, landmark |
| WELL | Industry | Ring refinery around a shaft | ring 1.2 km across, throat 270 m, shaft 500 m deep | dive through |
| MONOLITH | Ancient | Tilted basalt slab | 700 m tall, 500 m wide, 90 m thick, leaning 8 degrees | orientation, cover |

Silhouette rules:

- Horizontal first. Industrial masses are wider than tall (ANVIL deck, SPINE), per Chadeisson. Only MONOLITHs and COMB fins are vertical, so verticals always mean "obstacle".
- Each structure is readable as two tones at 10 km and as a single silhouette at 20 km (see fog table). Test in greyscale.
- Top edge is flat and lit ivory; underside is in shadow; one face carries rust streaks running straight down from every horizontal joint.
- Industrial structures are raked 5-12 degrees into the wind (their windward faces slope), ancient ones are not.
- Negative space is mandatory: every industrial structure has at least one opening wider than 60 m (3.5 wingspans of the largest aircraft) that a player can fly through.

Scale cues, in order of cost:

1. **Module grid.** A 30 m panel grid (normal map + slight albedo variation) on all industrial surfaces. Constant world-space size on every structure.
2. **Human-scale repeats.** Railings, ladders, 3 m doors as a detail texture that appears under 400 m.
3. **Blinking lights.** Red obstruction lights on every top corner, 1 Hz, visible to 15 km. They are the smallest thing on screen and say "this is far away".
4. **Parked rows.** Grids of identical small craft or containers on decks (instanced, 200-500 instances), from the Solstice 5 plan views.
5. **Ground shadows.** The ANVIL deck's shadow on the salt flat is over 1 km long at 22 degrees sun; keep it inside the far shadow cascade or bake it.
6. **Dust at the base.** Every structure's lowest 60 m is in the ground dust layer, so bases are always softer than tops.
7. **Speed parallax.** At 300 m/s a 230 m SPINE bay passes every 0.77 s. Use that rhythm; avoid featureless stretches longer than 3 s of flight at low level.

## 5. Aircraft

Shared language:

- **Planform is the identity.** Each type must be distinguishable from directly above and directly behind at 40 px wide (see plate). No two types share a wing sweep direction or engine count.
- **Construction.** Flat-sided faceted fuselage, one continuous chine line from nose to wingtip, wings thin and sharp, engine nacelles as separate cylinders or slots. No blended-wing organic curves.
- **Scale.** PHANTOM 17 x 11 m, VIPER 14 x 8 m, TITAN 21 x 17 m, GHOST 15 x 13 m (length x span).
- **Materials.** Graphite hull `#2B2A2C` (metalness 0.6, roughness 0.45), bone panels `#CFC6B6` on the upper wing surfaces and tail (metalness 0.1, roughness 0.55) so the top view is light and the belly is dark, titanium `#8C8A86` around nozzles (metalness 1, roughness 0.3, heat-tint gradient to `#5B4A6A` at the lip). Dust accumulation: lerp albedo 20 % toward `#C9A983` on upward-facing normals.
- **Identity stripe.** One player colour, 6-8 % of the upper surface: a band across the left wing and both tail tips. Asymmetric on purpose, so roll direction is readable from behind.
- **Lights.** Bone-white wingtip lights and one mint tail light, each a 0.2 m emissive sprite always drawn at a minimum of 2 px. Do not use red/orange nav lights; that colour is reserved for hostile cues. This keeps distant aircraft visible when the mesh is sub-pixel.
- **Control surfaces move.** Elevons, rudders and nozzle petals animate from input with 60-90 ms lag; airbrake panels open to 50 degrees. It is the cheapest "flight feel" cue in the AC7 and Wingman footage.
- **Rear signature** (what the chasing player sees): PHANTOM two round nozzles, VIPER one large, TITAN four small in a row, GHOST one flat slot.
- **LOD.** Under 6 px on screen replace the mesh with a 2-tone billboard chevron plus the nav-light sprite.

## 6. Chase camera

![Camera framing](img/board/mach-03-camera.webp)

Rig: the camera is a spring-driven offset from a pivot at the aircraft's centre of gravity, looking at a point ahead of the aircraft. Distances are for the 17 m PHANTOM; scale back/up by `length / 17` for other types.

| Parameter | Slow (airbrake) | Cruise (0.5 Vmax) | Max (afterburner) |
|---|---|---|---|
| Distance behind pivot | 17 m | 21 m | 25 m |
| Height above pivot | 5.0 m | 5.5 m | 6.5 m |
| Look-at point ahead of pivot | 45 m | 45 m | 60 m |
| Vertical FOV | 52 degrees | 58 degrees | 68 degrees |
| Aircraft span on screen | 37 % of width | 27 % | 18 % |
| Aircraft centre, % of screen height | 71 % | 66 % | 63 % |

- FOV changes with speed and with acceleration: add up to +6 degrees for 0.4 s when the afterburner lights, on top of the speed curve. FOV spring 3 rad/s widening, 1.2 rad/s narrowing (fast in, slow out).
- **Position lag.** Critically damped spring, 9 rad/s. On hard acceleration the aircraft pulls away by up to 4 m before the camera catches up; on airbrake it surges toward the camera.
- **Yaw/pitch lag.** Yaw 5 rad/s, pitch 8 rad/s. In a sustained 7 g turn the aircraft slides about 7 % of screen width toward the inside of the turn and the nose points into the frame. Clamp the slide at 12 % of width and 10 % of height so the reticle never leaves the centre third.
- **Bank lag.** Camera roll follows aircraft roll at 0.92 of its angle through a 6 rad/s spring. During a roll input the aircraft is seen rolling against the horizon; in a steady turn the horizon is tilted and the aircraft shows about 8 % residual bank on screen. Never lock the camera to the horizon and never lock it rigidly to the aircraft.
- **Loop/inverted.** Camera up-vector follows the aircraft, not the world, so loops do not flip the view.
- **Collision.** Sphere-cast from pivot to camera (radius 1.5 m); on hit, shorten distance with an 18 rad/s spring, restore at 3 rad/s.
- **Shake.** Rotation only, never translation, 14 Hz filtered noise, amplitudes in degrees: cruise 0.04, proportional to dynamic pressure up to 0.12 at Vmax at low level; afterburner light 0.25 decaying over 0.5 s; cannon firing 0.08; missile launch 0.15 for 0.2 s; explosion within 300 m 0.6 scaled by 1/distance; hard cap 1.0. Provide a settings slider from 0 to 100 %.
- **Speed cues other than FOV.** Radial blur of at most 6 px at the frame corners at Vmax (zero inside the centre 50 %); dust streak particles passing the camera below 150 m altitude; a vapour cone sprite for 0.3 s when crossing Mach 1. No full-screen motion blur: it destroys target readability.
- **Kill/respawn cameras.** Only two cinematic cuts: a 1.2 s fixed ground-level camera watching the wreck pass, and a 2 s orbit on spawn. Everything else stays on the chase rig.

Evidence link: the below-centre framing and 25-35 % span match AC7 and Wingman frames; small-aircraft-at-speed matches BF4; the fast-in/slow-out FOV and edge blur come from Redout 2. The spring constants are my estimates, not measurements.

## 7. HUD and interface

![HUD mock](img/board/mach-04-hud.webp)

The mock above is a generated layout sketch using the palette and the fonts named below, composited on the atmosphere plate.

Layout (percent of screen, 16:9, scale with height; unit `u` = 1 % of height):

| Element | Position | Form |
|---|---|---|
| Flight ring + velocity dot | centre | ring radius 4.5 u, 2 px line, three ticks |
| Throttle arc | above the ring, radius 8 u, 80 degree arc | fills clockwise; last 15 % turns caution amber for reheat |
| Speed / altitude | ±16 % of width from centre, on a hairline | 26 px bold numerals, 11 px unit line below (Mach, G, AGL) |
| Pitch ladder | centre column | 3 rungs only (±10, 0), hidden within 5 degrees of level |
| Heading tape | top centre, 30 % of width, at 6.5 u | ticks every 1 degree, numerals every 10 |
| Radar dial | bottom-left, centre at 8.5 % / 85 %, radius 6.5 u | circle, heading-up, 8 km default range; hostile = triangle, friendly = dot, objective = square |
| Weapons | bottom-right | cannon count as numerals, missiles as 6 pips, flares as 8 dots |
| Hull | bottom centre | 10 segments |
| Target bracket | on target | four corner brackets, min 44 px, name + range + closure rate to the right |
| Lead pip | ahead of target | 12 px ring joined to the bracket by a hairline |
| Off-screen threat | screen edge | chevron pointing to the threat, clamped to an ellipse at 42 % of height |

Colour and contrast:

- Own-ship symbology in mint `#BFF3EA`, labels in bone `#F2EBDD`. Friendlies in core `#3FE0C5`. Hostile and lock in `#FF5A36`. Warnings in `#FFB020`. Nothing else.
- DUST is bright, so every HUD element gets a 1.5 px `#14110E` outline at 75 % opacity (draw the glyph twice or use a distance-field outline). Additive-only HUDs disappear against the salt flat; in the first version of the mock, with only a faint halo, the small labels could not be read.
- Three states only per element: normal, caution (amber, 2 Hz blink), critical (hostile orange, steady).

Typography. Licence status is what I read in each family's `OFL.txt` in the `google/fonts` repository: every file below returned the text "SIL OPEN FONT LICENSE Version 1.1". I read the licence header, not any separate trademark or reserved-font-name notes on the foundries' own sites. **[V]**

| Role | First choice | Alternates read | Why |
|---|---|---|---|
| Numerals, data | [B612 Mono](https://github.com/google/fonts/blob/main/ofl/b612mono/OFL.txt) | [IBM Plex Mono](https://github.com/google/fonts/blob/main/ofl/ibmplexmono/OFL.txt), [JetBrains Mono](https://github.com/google/fonts/blob/main/ofl/jetbrainsmono/OFL.txt), [Share Tech Mono](https://github.com/google/fonts/blob/main/ofl/sharetechmono/OFL.txt) | fixed width so changing numbers do not jitter; open shapes at 11 px |
| Labels, names, menus | [Saira Condensed](https://github.com/google/fonts/blob/main/ofl/sairacondensed/OFL.txt) | [Barlow Condensed](https://github.com/google/fonts/blob/main/ofl/barlowcondensed/OFL.txt), [Saira Semi Condensed](https://github.com/google/fonts/blob/main/ofl/sairasemicondensed/OFL.txt), [Rajdhani](https://github.com/google/fonts/blob/main/ofl/rajdhani/OFL.txt), [Chakra Petch](https://github.com/google/fonts/blob/main/ofl/chakrapetch/OFL.txt) | narrow caps fit beside targets |
| Body text (menus, lobby) | [Inter](https://github.com/google/fonts/blob/main/ofl/inter/OFL.txt) | [IBM Plex Sans](https://github.com/google/fonts/blob/main/ofl/ibmplexsans/OFL.txt), [B612](https://github.com/google/fonts/blob/main/ofl/b612/OFL.txt), [Space Grotesk](https://github.com/google/fonts/blob/main/ofl/spacegrotesk/OFL.txt) | neutral, readable at small sizes |
| Logo/title only | [Michroma](https://github.com/google/fonts/blob/main/ofl/michroma/OFL.txt) or [Saira](https://github.com/google/fonts/blob/main/ofl/saira/OFL.txt) | | wide, used once |

B612 is described by its project as designed for aircraft cockpit screens **[U]** (I did not read the project's own documentation, only the licence file). Self-host the font files with their `OFL.txt`; do not hot-link.

Type rules: all caps for labels with +4 % tracking; numerals 26 px at 1080p for primary values, 11-13 px for secondary; never below 11 px; tabular figures always.

Motion:

- Numbers update at 10 Hz, not every frame; tapes and rings move every frame.
- The whole HUD layer lags the camera by 1-1.5 u through a 20 rad/s spring and tilts 15 % of camera roll, so it feels projected on glass rather than painted on the screen.
- Lock sequence: brackets start at 2x size and contract over 0.6 s while rotating 45 degrees to 0; on lock they snap, switch to hostile orange and the label "LOCK" appears. Losing lock reverses in 0.2 s.
- Appear/disappear: 120 ms opacity plus 6 px slide. No bounces, no overshoot above 5 %.
- Damage: affected element flickers 3 times at 12 Hz, then stays in its new state. Under 30 % hull the ring gains a broken segment.
- Boot on spawn: elements draw on in 0.8 s, ring first, then tapes, then numerals.

Menus and lobby use the same parts: ink background `#14110E`, hairline `#6B655C` rules, bone text, one mint accent per screen, the live DUST scene behind at 40 % brightness. No card grids.

## 8. Effects

Shared: all emissive values are HDR multipliers on the hex colour, chosen relative to the bloom threshold of 1.0. Soft particles (depth fade over 2 m) everywhere. Smoke is lit by sun direction with a simple N·L on a spherical normal; unlit smoke looks pasted on.

### 8.1 Exhaust

- Core: cone mesh inside the nozzle, length 0.6 nozzle diameters at idle to 3.5 at full afterburner, colour `#EAF6FF` x 6.
- Sheath: second cone 1.4x wider, `#7FB8FF` x 2.5, additive, with 4-6 shock-diamond bands (sine along the length, spacing 0.8 nozzle diameters) visible only in afterburner.
- Reheat: outer cone `#FF8A3C` x 1.5 at 30 % opacity, afterburner only. Warm is the minority so the exhaust still reads cool against sand.
- Heat distortion: screen-space refraction behind each nozzle, 12 m long, max offset 4 px at 1080p, noise scrolling at 30 m/s. Disable on the low quality tier.
- Wingtip vapour: two ribbon trails when G exceeds 5, width 0.3 m, life 1.2 s, white at 35 % opacity.
- Low pass (below 40 m): ground dust wake, 12 m wide, `#C9A983`, trailing 150 m.

### 8.2 Cannon tracers

- Every 3rd round is a tracer. Stretched billboard 14 m long, 0.25 m wide, velocity 1100 m/s, life 1.6 s.
- Core `#FFF4D6` x 8 over the centre 40 % of the width; halo `#FFB347` x 2.
- Hostile tracers use the same shape with halo `#FF5A36`, so incoming fire is distinguishable.
- Muzzle flash: 3-frame star sprite, 1.2 m, plus a 40 ms point light.
- Impact: sand = pale dust puff 4 m, 0.8 s; metal = 6-10 white-orange sparks with gravity, 0.4 s, plus a 2 m grey puff.

### 8.3 Missiles

- Motor: `#EAF6FF` x 10 point sprite 1.5 m, with a 6 m flare sprite, visible at any distance (min 3 px).
- Trail: ribbon, 0.8 m widening to 5 m over 3 s, colour `#EDE6DA` lit and `#8C8479` shadow side, opacity 0.7 fading over 9 s, with a slow noise wobble (amplitude 1.5 m). Trails are the main way a player reads a missile fight from a distance, so they must outlive the missile.
- Flares (countermeasures): `#FFF6E2` x 12 points falling with drag, each with a thin 2 s smoke tail; released in a fan of 4.

### 8.4 Explosions

Timeline for an aircraft kill (scale radius by 0.5 for missile airburst, by 3 for structures):

| Time | Layer |
|---|---|
| 0-60 ms | white flash sprite, 25 m, `#FFF6E2` x 20; point light 400 m radius; camera shake by distance |
| 0-350 ms | fireball, 6 to 22 m, 6-8 overlapping flipbook sprites, `#FF7A1F` x 5 cooling to `#8A2A0A` x 1 |
| 80 ms-4 s | oil smoke `#1E1A17`, opacity 0.85, expanding 22 to 45 m, rising 6 m/s, drifting downwind |
| 0-1.5 s | 12-20 debris pieces on ballistic paths, each with a thin smoke trail and an ember glow for 0.8 s |
| 0-250 ms | shock ring: refraction ring expanding to 120 m (no colour) |
| 1-25 s | falling wreck with a black smoke column; ground hit raises a `#C9A983` dust ring 60 m wide |

Rules: the fireball is short and the black smoke is long (Wingman, Solstice 5). Black smoke on pale haze is the highest-contrast thing in DUST and marks a kill for everyone on the map. Cap simultaneous explosion lights at 2.

### 8.5 Ambient

- Refinery flare stacks: 3-5 on the map, 25 m flame `#FF8A3C` x 4 with a 2 km black plume leaning downwind. They show wind direction and give night-free "light sources".
- Dust devils (section 4.4), drifting sand sheets across dune crests (scrolling alpha strips, 1 m above the surface).
- Sun glint: a single sharp specular flash on the canopy and on salt, not lens flare ghosts. One anamorphic-free circular halo around the sun at 5 % opacity is enough.

## 9. Post-processing order and quality tiers

Order: scene (linear HDR) -> fog/haze -> heat distortion -> bloom -> radial edge blur -> ACES tone map -> grade -> vignette -> HUD (never tone mapped, never bloomed by the scene).

Grade: lift shadows toward `#1A1614` (+2 % red), gain highlights toward `#FFF4E4`, global saturation 0.92, contrast 1.06. Vignette 12 % at the corners. Film grain 1.5 % luminance noise, off on the low tier. No chromatic aberration.

| Tier | Keep | Drop |
|---|---|---|
| High | everything above | |
| Medium | fog, bloom, 2 shadow cascades, soft particles | heat distortion at half resolution, edge blur off |
| Low | fog, 1 shadow cascade, tone map, HUD | bloom at quarter resolution, no distortion, no grain, particles halved |

Fog, the tone map and the HUD outline are not optional on any tier: they carry the look and the readability.

## 10. Sources, licences and gaps

Sources viewed (accessed December 2026):

- Film trailers on YouTube: [Dune](https://www.youtube.com/watch?v=8g18jFHCLXk), [Dune: Part Two](https://www.youtube.com/watch?v=Way9Dexny3w), [Dune: Part Two trailer 2](https://www.youtube.com/watch?v=_YUzQa_1RCE), [Blade Runner 2049](https://www.youtube.com/watch?v=gCcx85zbxz4), [Oblivion](https://www.youtube.com/watch?v=tx6_JMDFfWI), [Interstellar](https://www.youtube.com/watch?v=0vxOhd4qlnA), [The Creator](https://www.youtube.com/watch?v=ex3C1-5Dhb8), [Top Gun: Maverick](https://www.youtube.com/watch?v=g4U4BQW9OEk).
- Paul Chadeisson: [SOLSTICE - 5](https://www.youtube.com/watch?v=cntb3wcZdTw), [SOLSTICE - 5: Forgotten archives](https://www.youtube.com/watch?v=Gl2hTmgG18k), [project page](https://paulchadeisson.com/projects/5vl85w).
- Gameplay on YouTube: Ace Combat 7 [third person](https://www.youtube.com/watch?v=sM-tv5d2qu0), [multiplayer](https://www.youtube.com/watch?v=pIbNqBGVBLU), [story playthrough](https://www.youtube.com/watch?v=B33yNFYEWqs); Project Wingman [third person](https://www.youtube.com/watch?v=tZJmdGJ91c0), [campaign](https://www.youtube.com/watch?v=16FXB-y6d6I); [Battlefield 4 jet](https://www.youtube.com/watch?v=b_x-QJUJKMs); [Redout 2](https://www.youtube.com/watch?v=fv4P5KXrgTw); GTA V [Lazer](https://www.youtube.com/watch?v=oPQR8dd4NAs), [Hydra](https://www.youtube.com/watch?v=NDTgAC7WoPM); [Star Wars: Squadrons](https://www.youtube.com/watch?v=6iw73ST0ftc).
- Steam store pages (screenshots and trailers): [Ace Combat 7](https://store.steampowered.com/app/502500), [Project Wingman](https://store.steampowered.com/app/895870), [Squadrons](https://store.steampowered.com/app/1222730), [Redout 2](https://store.steampowered.com/app/1799930), [Strike Vector](https://store.steampowered.com/app/246700), [Everspace 2](https://store.steampowered.com/app/1128920), [Microsoft Flight Simulator](https://store.steampowered.com/app/1250410), [Battlefield 4](https://store.steampowered.com/app/1238860), [Battlefield 3](https://store.steampowered.com/app/1238820).
- [Steve Burg, ArtStation project](https://steveburg.artstation.com/projects/nEYYGK); [Territory Studio, Dune](https://territorystudio.com/project/dune/); [Pushing Pixels interview with Patrice Vermette](https://www.pushing-pixels.org/2024/04/10/production-design-of-dune-interview-with-patrice-vermette.html); [NVIDIA Ace Combat 7 screenshot](https://www.nvidia.cn/content/dam/en-zz/Solutions/geforce/news/ace-combat-7-skies-unknown/ace-combat-7-skies-unknown-screenshot-006.png); [ADG ornithopter image](https://assets.adg.org/media/members/w1680/Dune_Orni1_Hero2021slide_GH_20220113171441__13f6493b.jpg).

Licences:

- **Read:** the `OFL.txt` of the 15 font families linked in section 7 (SIL Open Font License 1.1 header present in each).
- **Not read, so not stated:** licences or terms for any trailer, gameplay video, Steam asset, artist image or article. The `ref-*.jpg` thumbnails are third-party material kept small for internal reference.
- **Own work:** the five `mach-*.webp` plates were generated for this document by script from the values in this document. They contain no third-party imagery; the two fonts drawn into them are B612 Mono and Saira Condensed.

Known gaps and risks:

- Nothing here has been run in three.js. Light intensities, spring constants and particle sizes are estimates to be tuned against the stated on-screen targets (luma ranges, span %, fog table).
- Films were studied from trailers at 360-480p; colour values include the trailer grade and video compression.
- Battlefield 3 flight footage, and long-form gameplay for Strike Vector and Everspace 2, were not obtained.
- Some first-choice YouTube sources were blocked by sign-in checks; the videos listed are the ones that actually downloaded.
- Performance cost of each effect on integrated GPUs is not measured; section 9's tiers are a proposal.
- Colour-blind safety of mint vs hostile orange was not tested; shape coding (triangle/dot/square, bracket vs diamond) is specified so colour is never the only cue.

## 11. Ten findings that most change how MACH should be built

1. Default DUST is pale and low-saturation with a blue-grey sky, not orange; orange is reserved for combat and special weather, otherwise tracers and explosions vanish.
2. Player-owned light is cool (exhaust `#7FB8FF`, HUD `#BFF3EA`); the world is warm. This one split gives readability and the game's identity.
3. Height fog with a sun-ward colour shift is the single most important shader: it supplies scale, depth and the film look, and three.js `FogExp2` cannot do it unmodified.
4. Megastructures are five simple primary shapes built from a constant 30 m module, wider than tall, each with a fly-through gap of at least 60 m; scale comes from haze, repetition and blinking lights, not texture detail.
5. One fixed lighting state (sun 22 degrees, 35 degrees off the canyon axis, fixed exposure) is enough for the slice and lets shadows be largely baked.
6. Chase camera keeps the aircraft at 63-71 % of screen height and 18-37 % of width, with FOV 52-68 degrees tied to speed, roll following at 0.92 with lag, and rotation-only shake.
7. The HUD needs a dark outline on every element because the scene is bright; additive-only HUDs fail on sand and salt.
8. HUD is instruments (ring, arc, tapes, round radar) in B612 Mono and Saira Condensed, both under OFL 1.1 as read; no panels or cards.
9. Aircraft identity is carried by planform, engine count as seen from behind, and an asymmetric colour stripe; distant aircraft need an always-on light sprite and billboard LOD to stay visible.
10. Explosions are a short fireball and a long black smoke column; missile trails outlive the missile. Persistent smoke is how three players find the fight across a large map.
