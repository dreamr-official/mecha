# MACH

Cinematic aerial combat over DUST, for one to three pilots in a desktop WebGL 2 browser.

## Fly

1. Press **Enter** to enter the hangar. Choose your aircraft with **A / D**.
2. Choose **Open sky** or **Private**. For a private flight, copy the invite link and send it to up to two friends. No player accounts required.
3. Choose **Off** for free flight or **1–3** AI opponents. The first pilot to launch sets the room's AI count. Press **Enter** to launch.

Click to steer with the mouse. Press **Esc** to release it, then **Esc** again for settings. The simulation keeps running in the menu.

| Action | Keys |
| --- | --- |
| Pull up / push down | S / W |
| Roll left / right | A / D |
| Yaw left / right | Q / E |
| Throttle up / down | R / F or wheel |
| Afterburner / brake | Shift / X |
| Cannon / missile / flares | Space / Ctrl / G |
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
