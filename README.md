# MACH

Cinematic aerial combat over DUST, for one to three pilots in a desktop WebGL 2 browser.

## First flight: Breakaway

**New pilot?** Choose **Learn to play · 1v1**. Take down Ember in a solo warm-up before joining a real heat. The clock waits for you. Hold **F** to follow Ember, then hold **Space** while the amber brackets are visible. **R** retries immediately. **Enter** takes you into four-pilot Breakaway. Warm-ups never count toward Cup records.

**Ace Duel:** Press **H** in the warm-up for a one-life reversal. Ember starts on your tail. Hold **F** to turn, press **G** on the missile warning and beat Ember within 25 seconds. Your fastest win stays on this device. **R** retries the duel, **H** returns to training, and **Enter** starts Breakaway.

Press **Enter**. The opening radio story lasts one minute. Press **Enter** again to skip to the launch countdown (host only in multiplayer). Rematches go straight to the fight.

Fly anywhere for 78 seconds. Turn back over Mirror Lake, climb over the ridge or dive through the arches. The radar turns with you. Move the mouse away from the center to turn, back to center to level out, or use **WASD**. Hold **X** to turn tighter, **Shift** to boost. **Q/E** rolls left/right for one boost bar. Hold **click** or **Space** with a rival in amber brackets. Most points wins: +10 per hit and +100 per takedown.

**Lost the fight?** The red arc points toward the pilot who hit you: top is ahead, bottom is behind. Hold **F** (gamepad: click and hold the left stick) to turn toward that pilot, the rival in amber brackets or a nearby rival, in that order. Chase helps with turns but doesn't guarantee clearance. You still control firing; while chasing, shots wait for the selected rival to enter the brackets. Release **F** to fly and fire freely. After a takedown or manual steering override, release and hold **F** again for a new chase. If you overheat, release fire to cool faster.

**Catching up:** Check the gap under your score. A square on radar and **#1** in flight mark the outright leader when you're behind. In a close fight, the hit count shows what would put you ahead at the current scores, before takedown bonuses.

Watch for an optional **SOS** on the radar. The first pilot to fly low over the red smoke (within 165 m, below 145 m above the lake) scores **180** and refills boost. Three signals appear per round, in a different order on rematches. No checkpoints are required.

**Lake run:** From the Mirror Lake start, hold **S** to dive. Watch the blue bars under your score. Each 100 m skimming at or below 27 m above water builds 60 points, up to 180. Hold **W** to pull up to 45 m over the water before reaching shore to bank the points and recharge one boost bar. You can bank three runs per heat. Shielded flight doesn't count.

Eight mountain passages offer another way to score. Fly through from either side for **125 points** and up to two boost bars, once per opening per heat. Chain different passages without crashing or getting shot down for **250** on the second and **375** each after that. Respawning resets the multiplier, not the openings you already cleared. Shielded crossings don't count.

Try Eagle Window just left of your starting heading at Mirror Lake. Nearby arches appear on radar. Hold **T** (gamepad View) for a north-up map: your jet is gold, rivals are red, and mint lines show passage headings and center altitudes. While holding the map, press **1–8** to pin an opening or **0** to clear it (gamepad D-pad left/right cycles through available openings and off). The gold arc marks the nearer entrance, then the exit. It's a bearing, not a safe route through terrain. Flight continues while the map is open.

Stay for three heats to play a **Breakaway Cup**. Start at Mirror Lake, Braid River, then Red Span. Earn one Cup point for each rival you outscore in a heat; tied pilots get the same points. The most Cup points wins the series. The next Cup starts fresh. Stage and Cup bests stay in this browser if local storage is available.

The first load generates the landscape. Later loads reuse up to 136 MiB of terrain in IndexedDB (`mach-terrain`) when available. Removing just this database rebuilds the landscape without clearing local records.

**Host friends** creates a private Breakaway lobby. Press **Esc → Copy invite link**, send it to up to two friends, then resume. They press **Enter** to join. When you see their names, press **Enter** for the countdown. AI fills vacant seats.

## Last Light · Race

Fly between the glowing columns at **two of the three relays**. Missing signals? Cut left through the narrow amber recovery beam after the glacier. Cross the summit uplink alive before the 78-second clock runs out. Highest score among finishers wins. First through each relay gets 120 points; first at the summit gets 300.

Your jet follows the bends. Move into a rival's lane until amber brackets appear, then hold **Space**. Let go to cool down. Every hit scores 10, a takedown adds 100, and the pilot in front earns 45 every two seconds.

- **Arrows / WASD / left stick:** follow the amber dodge cues. Up climbs. Pass within 25 m of an outcrop without hitting it for 65 points and a bar of boost.
- **Down / S** over the reservoir: skim the water for 15 points per second. Stay between the bridge piers and pull up before the far shore.
- **Shift / RT:** surge ahead for up to four seconds. Release to recharge. Each bar under the timer is one second of boost. **X / LT:** brake briefly to slip behind a rival.
- **Draft ×2:** line up 24–110 m behind another jet, matching its altitude and lane. Release boost to recharge twice as fast, then surge past within 38 m for 85 points and a bar of boost.
- **Space / left click / A:** fire. **M / right click / B:** missile. **G / gamepad X:** flares on the incoming warning.
- **Esc → Copy invite link** also works during a public heat. Anyone can match into open seats in that mode.

Online heats restart automatically. The match continues during the menu. A full or expired invitation is labelled and falls back to solo. In the offline edition you're up against three bots; **Esc** pauses and **Enter** plays again after the results.

## Ring practice: Canyon Run

Select **Ring practice** on the title screen. The jet follows the canyon; you choose your line through 20 rings. Follow the prompts until the ring turns mint. Climb over pipes and dive under stone arches.

- **Arrows / WASD / left stick:** steer. Up climbs, down dives.
- **Shift / RT:** boost. **X / LT:** slow down.
- **Esc:** pause. **R:** restart. Impacts retry the current section; missed rings cost a point, not a restart.

This timed challenge runs solo in both editions. On the results screen, press **Enter** to race again or **Esc** to leave.

## Free flight, combat and multiplayer

1. Click **Hangar** (or press **H**). Choose your aircraft with **A / D**. Sandbox invite links open the hangar instead of Breakaway.
2. Choose **Open sky** or **Private**. For a private flight, copy the invite link and send it to up to two friends. No player accounts required.
3. Choose **Off** for free flight or **1–3** AI opponents. The first pilot to launch sets the room's AI count. Press **Enter** to launch.

Click to steer with the mouse. **Esc** opens the menu. The simulation keeps running here. This mode uses flight-stick controls, not the assisted canyon controls.

| Action | Keys |
| --- | --- |
| Pull up / push down | S / W |
| Roll left / right | A / D |
| Yaw left / right | Q / E |
| Throttle up / down | R / F or wheel |
| Afterburner / brake | Shift / X |
| Cannon / missile / flares | Space / M / G |
| Chase or cockpit / free look / look behind | V / hold C / hold B |

For slower hardware, choose **Settings → Graphics → Low**. See **Settings → Controls** for gamepad bindings.

## Run from source

Use Node.js 22.12+ and npm. From the repository root:

```sh
npm ci
npm run build
npm start
```

Open http://localhost:2567. For local development, `npm run dev` serves the client on port 5173 and the server on 2567. Localhost links only work on the host computer. For internet multiplayer see [free hosting and redeployment](docs/DEPLOY.md).

## Offline edition

After `npm ci`, run `npm run build:offline`. Copy `dist/offline` to any desktop and open `MACH.html` directly in Chrome or Edge. No server or installation needed to play. AI combat includes wingman HALO; **Off** clears the sky. Room sharing needs the server build.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for structure and ownership.
