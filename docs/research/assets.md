# MACH asset research (brief sections 6, 8, 10)

The catalogue at `client/public/assets/manifest.json` lists **208 assets (46.0 MB)**, including research assets not loaded by the game. It gives shared format conventions once, then credits and usage notes per file. The `aircraft/` models are original MACH designs. The research below predates those airframes.

Conventions match `docs/ARCHITECTURE.md`: metres, aircraft nose **-Z**, up **+Y**, right **+X**.

## 1. What changes how the game should be built

1. **No free aircraft model reaches the "AAA film" bar.** The best fully free, no-login set is Quaternius' CC0 pack: stylised low-poly (0.7k-8k triangles, one base-colour texture, no normal or roughness maps). They are shipped as usable airframes, but the hero aircraft should be original geometry (procedural or modelled in Blender) with the PBR metal sets here, or come from Sketchfab CC-BY once a token is available (section 7).
2. **No usable free cockpit interior was found.** Only an untextured CC-BY cockpit tub is shipped. Plan the cockpit view as a HUD-first design (canopy frame + projected instruments) rather than a modelled interior.
3. **The desert is carried by textures and scans, not kits.** Poly Haven's CC0 photoscanned Namaqualand cliffs, boulders and rock faces plus 18 tileable PBR sets are film-quality. Canyon walls should be procedural terrain with triplanar sandstone materials, with the scans instanced as detail.
4. **Free industrial models are building-scale, not megastructure-scale.** Tanks, stacks, towers and modular pipe/facade kits exist; monumental machines must be assembled from these parts (scaled 5-20x) or generated procedurally with the metal/concrete materials.
5. **All GLBs need the meshopt decoder.** They use `EXT_meshopt_compression` + `EXT_texture_webp`; call `GLTFLoader.setMeshoptDecoder(MeshoptDecoder)`. No Draco or KTX2 transcoder files have to be hosted.
6. **KTX2 was not produced** (no KTX-Software/basisu on the build machine). WebP is small on the wire but decodes to uncompressed RGBA on the GPU: 1K sets cost about 5.6 MB VRAM per map with mipmaps. Budget roughly 8-10 terrain/metal sets live at once, or add a KTX2 build step later.
7. **1K HDRIs are for lighting only.** They are sharp enough for PMREM reflections and ambient light but not as a visible sky; the sky, sun disc and clouds should be procedural and colour-matched to `kiara_8_sunset`.
8. **Audio is a complete CC0 set but was selected without listening.** All 45 clips decode and have sane levels; nobody has auditioned them. Loops I cut are crossfaded, not ear-checked. Expect to swap some clips after a listening pass; engine sound should be layered and pitch-shifted from the loops, not played raw.
9. **Audio derives from Freesound's lossy HQ previews**, because original WAV/FLAC downloads need a (free) login. Quality is adequate for SFX; the manifest links every original for a later lossless pass.
10. **Typography is settled and tiny (0.3 MB for 8 families)**: Rajdhani or Saira for HUD numerals, Michroma for titles, JetBrains Mono / Share Tech Mono for telemetry. All OFL 1.1, self-hosted, no Google Fonts request needed.

## 2. Verified first-hand vs inferred

**Verified first-hand (I fetched and read the page or file):**

- Each OpenGameArt asset page used: licence badge and "Author" field (`lowpoly-spaceships-pack` CC0 / quaternius; `pbr-industrial-asset-pack` CC0 / a52; `space-ship-cockpit` CC-BY 3.0 / Osmic).
- The cockpit zip's own `readme-license.txt`: CC-BY 3.0, credit "Ville Seppanen".
- Quaternius' site page for the spaceship pack states "License CC0"; the Quaternius MegaKit zip's licence file states CC0 1.0.
- Poly Haven licence page: "Our assets are all licensed as CC0". Authors come from the Poly Haven API `info` endpoint per asset.
- ambientCG licence page (docs.ambientcg.com/license): "Creative Commons CC0 1.0 Universal License".
- Every one of the 45 Freesound sound pages: each links `creativecommons.org/publicdomain/zero/1.0/`.
- Each font's `OFL.txt` from the google/fonts repository: SIL OFL 1.1; Orbitron and Share Tech Mono declare a Reserved Font Name.
- Every shipped file loads in headless Chrome: 34 GLBs through three r187 `GLTFLoader` + meshopt, 4 `.hdr` through `RGBELoader`, 1 `.exr` through `EXRLoader`, 77 WebP through `TextureLoader`, 45 OGG through `decodeAudioData`, 10 fonts through `FontFace`. 0 failures. Triangle counts and bounding boxes in the manifest are measured from that run. Rendered result: `client/public/assets/previews/models_threejs_contact_sheet.webp`.
- Aircraft orientation (nose -Z) was checked on top/side renders of every exported GLB.

**Inferred or not verified:**

- Audio content is judged from titles, durations, sample rates and peak/mean levels only. No clip was listened to.
- Seamlessness of the loops I constructed (`engine_turbine_loop`, `engine_interior_rumble_loop`, `afterburner_loop`, `wind_strong_loop`) is by construction (equal-power crossfade), not by ear. Clips named "loop" by their uploader are passed through and assumed to loop.
- That a52's industrial pack is a rebake of rubberduck's CC0 pack is inferred from matching object names and the pack title.
- Sketchfab entries in section 7: licence is what the search API returned ("CC Attribution"); the model pages were not read and nothing was downloaded.
- Subsetting and WOFF2 conversion of OFL fonts without a Reserved Font Name is permitted by my reading of OFL 1.1; the two fonts with a Reserved Font Name are shipped unmodified to stay clear of that clause.
- GPU memory figures in section 1 are arithmetic (1024 x 1024 x 4 bytes x 1.33), not measured.

## 3. Models

| File(s) | Source | Licence | Triangles | Notes |
|---|---|---|---|---|
| `models/aircraft/challenger.glb` | Quaternius | CC0 | 1,748 | suggested PHANTOM |
| `models/aircraft/striker.glb` | Quaternius | CC0 | 4,530 | suggested VIPER |
| `models/aircraft/insurgent.glb` | Quaternius | CC0 | 8,292 | suggested TITAN |
| `models/aircraft/omen.glb` | Quaternius | CC0 | 1,426 | suggested GHOST |
| `models/aircraft/dispatcher.glb`, `executioner.glb`, `imperial.glb` | Quaternius | CC0 | 748 / 3,388 / 2,642 | AI aircraft |
| `models/cockpit/cockpit_shell.glb` | Ville Seppanen | CC-BY 3.0 | 1,488 | untextured tub |
| `models/industrial/{big_tank,tank_capsule,tank_sphere,smokestack,tower,tower_2,garage,container}.glb` | a52 / rubberduck | CC0 | 12-1,786 | baked colour + normal |
| `models/industrial/modular_factory_facade_lod{0,1}.glb` | Poly Haven | CC0 | 135,529 / 72,180 (whole kit) | 192 separately named pieces |
| `models/industrial/modular_industrial_pipes_01_lod{0,1}.glb` | Poly Haven | CC0 | 11,346 / 7,259 (whole kit) | 8 separately named pieces |
| `models/industrial/modular_pipes_lod{0,1}.glb` | Poly Haven | CC0 | 83,700 / 33,432 (whole kit) | 106 separately named pieces |
| `models/terrain/namaqualand_cliff_01_lod{0,1}.glb` | Poly Haven | CC0 | 11,322 / 1,885 | source 177k |
| `models/terrain/namaqualand_cliff_02_lod{0,1}.glb` | Poly Haven | CC0 | 11,643 / 1,939 | source 364k |
| `models/terrain/namaqualand_boulder_02_lod{0,1}.glb` | Poly Haven | CC0 | 19,583 / 2,935 | |
| `models/terrain/namaqualand_boulders_01_lod{0,1}.glb` | Poly Haven | CC0 | 11,254 / 1,224 | |
| `models/terrain/rock_face_01_lod{0,1}.glb`, `rock_face_02_lod{0,1}.glb` | Poly Haven | CC0 | 8,382 / 602, 14,017 / 886 | |

Pipeline: Blender 4.2.3 (join, apply transforms, re-orient, scale, triangulate, export GLB), then
`gltf-transform optimize --compress meshopt --texture-compress webp --texture-size 1024|512 [--simplify-ratio R]` (gltf-transform 4.5.1).
The three Poly Haven kits are optimised with `--join false --flatten false --instance false` so every source piece stays its own named node; pick pieces with `scene.getObjectByName()`.
Aircraft are normalised to 16 m long and centred; industrial props keep authored scale with the origin at the base; Poly Haven scans keep authored (real-world) scale.

Rejected after inspection: OGA `scifi-plane` (CC-BY 3.0, odd pod-and-fins shape, ambiguous nose), `3d-spaceships-pack` (CC0, 250-500 triangle untextured hulls), `fighter-jets` (CC0, tiny real-aircraft lookalikes), `space-fighters` Raider ships (57k-321k triangles, untextured), `stealth-bomber` (page shows both CC-BY 3.0 and CC0), Quaternius Modular SciFi MegaKit (CC0 but interior corridors, not exterior megastructures).

## 4. Textures and HDRIs

All texture sets: 1024 px WebP `*_color_1k`, `*_normal_gl_1k` (OpenGL), `*_arm_1k` (AO/roughness/metalness in R/G/B), plus 512 px `*_height_512`. Every file is under 300 KB.

| Use | Sets |
|---|---|
| Sand | `sand_03`, `red_sand`, `aerial_sand` (Poly Haven), `ground054` (ambientCG) |
| Sandstone / cliff / rock | `cliff_side`, `old_sandstone_02`, `sandstone_cracks`, `rock_face_03` (Poly Haven), `rock061` (ambientCG) |
| Rusted / painted metal | `rusty_metal_04`, `rusty_painted_metal`, `metal_plate_02`, `corrugated_iron_02` (Poly Haven), `paintedmetal006`, `paintedmetal016` (ambientCG) |
| Concrete | `concrete_wall_008`, `concrete_panels`, `hangar_concrete_floor` (Poly Haven) |

HDRIs (lighting): `hdri/kiara_8_sunset_1k.hdr` (primary), `kiara_9_dusk_1k.hdr`, `kiara_1_dawn_1k.hdr`, `goegap_1k.hdr` (Poly Haven, Greg Zaal, CC0) and `eveningsky_046b_1k.exr` (ambientCG, CC0, sky only). Each has a `*_preview.webp`.

Too large to commit; fetch on demand:

- 2K/4K/8K textures and HDRIs: `https://api.polyhaven.com/files/<asset_id>` returns direct URLs for every resolution and format (for example `https://polyhaven.com/a/kiara_8_sunset`).
- ambientCG: `https://ambientcg.com/get?file=<AssetId>_2K-JPG.zip` (HDRIs: `<AssetId>_4K.zip`).
- Unsimplified Poly Haven scans (177k-364k triangles): the `gltf` entry of the same API.

## 5. Audio

45 OGG Vorbis clips, 44.1 kHz, 8.1 MB, all CC0 from Freesound. Per-clip source URL, uploader, processing and duration are in the manifest.

| Folder | Clips |
|---|---|
| `audio/engine/` | cockpit loop, turbine loop, interior rumble loop, thrust loop, turbine whine loop, afterburner ignite / loop / long, jet flyby, whoosh flyby, sonic boom |
| `audio/wind/` | desert wind loop, strong wind loop, stereo desert wind |
| `audio/weapons/` | cannon burst, M61 burst, CIWS burst, gatling, missile launch x3, flare |
| `audio/explosions/` | large x2, far, distant, muffled, metal impact, metal boom |
| `audio/warning/` | missile lock warning, lock-on tone, radar ping, terrain warning, comms beep |
| `audio/ui/` | click x2, select, confirm, denied |
| `audio/music/` | tonal wind ambience, orchestral suspense loop, ominous background, danger approaching, dark strings drone, dark action loop (5.7 minutes total) |

Not usable without an account or blocked: Freesound API and original-quality downloads (401 without a token), Pixabay (licence page returned 403 to automated requests, so its terms were not read and nothing was taken). OpenGameArt CC0 audio was searched and had nothing better than the Freesound set for jets, cannons or lock tones.

## 6. Fonts

| Family | File | Role |
|---|---|---|
| Rajdhani | `Rajdhani-Medium.woff2`, `Rajdhani-SemiBold.woff2` | HUD numerals and labels |
| Saira (variable width + weight) | `Saira-Variable.woff2` | condensed HUD to wide headings |
| Michroma | `Michroma-Regular.woff2` | titles, aircraft names |
| Chakra Petch | `ChakraPetch-Medium.woff2`, `ChakraPetch-SemiBold.woff2` | menu display |
| Exo 2 (variable) | `Exo2-Variable.woff2` | body text |
| JetBrains Mono (variable) | `JetBrainsMono-Variable.woff2` | telemetry |
| Orbitron (variable) | `Orbitron-Variable.ttf` | alternate display, unmodified |
| Share Tech Mono | `ShareTechMono-Regular.ttf` | HUD readouts, unmodified |

Each family folder contains its `OFL.txt`, which must ship with the font.

## 7. Candidates not downloaded (Sketchfab, needs a free API token)

Licence below is as reported by the Sketchfab search API, not read from the model page. Open each page and confirm before use; all would need attribution.

| Model | Author | Faces | URL |
|---|---|---|---|
| F-38 Next Generation Stealth Fighter Jet | Muhamad Mirza Arrafi | 26k | https://sketchfab.com/3d-models/b8fcf0e71572448cae6806b166be2a76 |
| Bladeless Stealth Fighter | kii | 3k | https://sketchfab.com/3d-models/932d0a7bb69f41b0a5a37bbf3a194bd7 |
| XA-01 Hellhound | larrynguyen | 116k | https://sketchfab.com/3d-models/c56fcbd4a529495a98484f4be48529ef |
| Sci-Fi Fighter Jet Vehicle with Missile weapons | gbarzu | 180k | https://sketchfab.com/3d-models/2a6076e4a513458c9f0a4e9b13452f6f |
| Space Fighter Aircraft with Animated Wings | Inditrion Dradnon | 40k | https://sketchfab.com/3d-models/5a01a2fc03cf4b53b530cdcca5a8582b |
| Sci-fi Spaceship Cockpit 02 | NotARealStudio | 36k | https://sketchfab.com/3d-models/c6825892999242319c1a29326c4e7713 |
| Rare Earth Element Refinery | novusod | 16k | https://sketchfab.com/3d-models/41fc8f48094f4e74ae5cf9c1e915dead |
| Large industrial factory or refinery complex | Chenzoss | 120k | https://sketchfab.com/3d-models/599735133b5b4641907f72c55ef3c8bb |

Skipped on purpose: models that copy existing game, film or real military designs.

## 8. Loading example

```ts
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';

const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync('/assets/models/aircraft/striker.glb');
const env = await new RGBELoader().loadAsync('/assets/hdri/kiara_8_sunset_1k.hdr');
env.mapping = THREE.EquirectangularReflectionMapping;
scene.environment = env;
```

## CREDITS

Attribution is legally required only for the CC-BY item and the OFL fonts (licence text must accompany them). CC0 authors are credited by courtesy.

**Attribution required**

- "Space ship cockpit" by Ville Seppanen, licensed under CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/), source https://opengameart.org/content/space-ship-cockpit. Modified: converted to GLB, rescaled, re-oriented. The author's licence note ships as `models/cockpit/LICENSE.txt`; the game's credits screen must show this line.
- Fonts under the SIL Open Font License 1.1 (licence in each `fonts/<family>/OFL.txt`): Rajdhani (Indian Type Foundry), Chakra Petch (The Chakra Petch Project Authors), Michroma (The Michroma Project Authors), JetBrains Mono (The JetBrains Mono Project Authors), Exo 2 (The Exo 2 Project Authors), Saira (The Saira Project Authors), Orbitron (The Orbitron Project Authors), Share Tech Mono (Carrois Type Design, Ralph du Carrois).

**CC0 (public domain dedication)**

- Aircraft: Quaternius, "Ultimate Spaceships" pack, https://quaternius.com and https://opengameart.org/content/lowpoly-spaceships-pack
- Industrial props: a52, https://opengameart.org/content/pbr-industrial-asset-pack, based on rubberduck's industrial packs, https://opengameart.org/content/high-quality-industrial-asset-pack
- Poly Haven (https://polyhaven.com) models, textures and HDRIs by Greg Zaal, Rico Cilliers, Dario Barresi, Jenelle van Heerden, James Ray Cock, Jorge Camacho, Kuutti Siitonen, Charlotte Baglioni, Rohit Seervi, Rob Tuytel, Dimitrios Savva, Amal Kumar, Sergej Majboroda.
- ambientCG (https://ambientcg.com) materials and HDRI (author name not verified; credited as ambientCG).
- Freesound (https://freesound.org) sounds by Qvantor, qubodup, craigsmith, Jakegwizdak, TiesWijnen, JSK_Productions, StoneyJ, Nox_Sound, dhallcomposer, lextrack, KasDonatov, Seidhepriest, NHMWretched, Jarusca, frankelmedico, V-ktor, klangfabrik, unfa, Mr_KeybOred, NenadSimic, Rickplayer, Johnnyfarmer, Alxy, KIZILSUNGUR, suntemple, benzix2, CS279, Jofae, janbezouska, awrmacd, Zat_Dude, szegvari, burning-mir. Per-file links are in `manifest.json`.
