# MACH

Cinematic aerial combat over DUST, for one to three pilots in a desktop WebGL 2 browser.

## First flight: Canyon Clash

Press **Enter** for a 78-second chase through a sandstone gorge, across a lake and into a forested mountain pass. Your jet follows the bends. Move into a rival's lane until amber brackets appear, then hold **Space**. Let go to cool down. Every hit scores 10, a takedown adds 100, and the pilot in front earns 45 every two seconds. Highest score wins.

- **Arrows / WASD / left stick:** steer clear of rockfalls. Up climbs.
- **Down / S** over the reservoir: skim the water for 15 points per second. Stay between the bridge piers and pull up before the far shore.
- **Shift / RT:** surge ahead for up to four seconds. Release to recharge. Each bar under the timer is one second of boost. **X / LT:** brake briefly to slip behind a rival.
- **Draft ×2:** line up 24–110 m behind another jet, matching its altitude and lane. Release boost to recharge twice as fast, then surge past.
- **Space / left click / A:** fire. **M / right click / B:** missile. **G / gamepad X:** flares on the incoming warning.
- **Host friends** on the title screen creates an invite-only match. **Esc → Copy invite link**, send it to up to two friends, then resume. They press **Enter** to join. When you see their names, press **Enter** for a three-second countdown. AI fills vacant seats.
- **Esc → Copy invite link** also works during a public heat. Anyone can match into open seats in that mode.

Online heats restart automatically. The match continues during the menu. A full or expired invitation is labelled and falls back to solo. In the offline edition you're up against three bots; **Esc** pauses and **Enter** plays again after the results.

## Ring practice: Canyon Run

Select **Ring practice** on the title screen. The jet follows the canyon; you choose your line through 20 rings. Follow the prompts until the ring turns mint. Climb over pipes and dive under stone arches.

- **Arrows / WASD / left stick:** steer. Up climbs, down dives.
- **Shift / RT:** boost. **X / LT:** slow down.
- **Esc:** pause. **R:** restart. Impacts retry the current section; missed rings cost a point, not a restart.

This timed challenge runs solo in both editions. On the results screen, press **Enter** to race again or **Esc** to leave.

## Free flight, combat and multiplayer

1. Click **Free flight & combat** (or press **H**) to enter the hangar. Choose your aircraft with **A / D**. Sandbox invite links open the hangar instead of Canyon Clash.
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
