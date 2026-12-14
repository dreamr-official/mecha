# Deploying MACH

MACH is one Node process: it serves the built client and the game WebSockets on a single port (`$PORT`, default 2567). The repository ships a `Dockerfile` and a Render Blueprint (`render.yaml`) for it.

Only the host needs a Render account. Players use a browser link. GitHub Pages can host solo play, but cannot run the multiplayer server. Check [Render's free limits](https://render.com/docs/free) before deploying: free hours, bandwidth and builds are shared across the workspace. For a strict zero-cost setup, do not add a payment method or enable paid upgrades. Stop if signup requires a card.

**Before the game is merged into `main`**, deploy `integration` instead. In [Render](https://dashboard.render.com/) choose **New → Web Service → Public Git Repository**. Paste `https://github.com/dreamr-official/mecha`, select branch `integration`, runtime **Docker**, plan **Free**, health check `/healthz`, and deploy. With a public Git URL, use **Manual Deploy → Deploy latest commit** for updates. After merging, change **Settings → Branch** to `main` and redeploy.

If using the GitHub-connected Blueprint below, merging to `main` does not deploy anything until step A has been done once. After that, pushes to the connected branch redeploy automatically.

## A. Recommended: everything on Render (one service, about 5 minutes)

1. Sign in at https://dashboard.render.com with your GitHub account and allow Render to read `dreamr-official/mecha`.
2. Open this link: https://dashboard.render.com/blueprint/new?repo=https://github.com/dreamr-official/mecha
3. Keep the defaults (service `mach`, plan `Free`, branch `main`) and press **Deploy Blueprint**. Render builds the `Dockerfile`; the first build takes a few minutes.
4. When the service shows **Live**, open the URL Render gives it (of the form `https://mach-xxxx.onrender.com`). That page is the game.
5. Check it from a terminal (replace the host):

   ```
   curl https://mach-xxxx.onrender.com/healthz
   ```

   It prints `ok`.
6. For a private Canyon Clash, choose **Host friends**, then **Esc → Copy invite link**. Send that link to up to two friends and resume. They press **Enter** to join. Once they're listed, press **Enter** to start. A fourth player gets a full-room notice and solo play. Use `?room=ALPHA` only for the separate free-flight hangar.

**Redeploying.** Automatic on every push to `main`. To redeploy by hand: Render dashboard → `mach` → **Manual Deploy** → **Deploy latest commit**. To deploy another branch (for example `integration`) change **Settings → Branch**.

### Cold start

- A free Render service is stopped after 15 minutes with no HTTP request and no WebSocket message. Active matches exchange WebSocket messages throughout play.
- The first visit after a sleep takes about one minute while Render starts the container. The page itself comes from the same service, so the browser simply waits on a Render loading page.
- If the client is hosted elsewhere (section B) it loads at once and `NetClient` reports the state `waking` until the server answers, for up to two minutes, then connects. The menu should call `NetClient.prewarm()` when it opens so the server is already starting while the pilot picks an aircraft.
- Rooms live in memory. A redeploy or a sleep ends every match in progress. Create a new Clash invite after that or when everyone has left. Free-flight room codes can be reused.
- Free plan limits (from Render's docs, not measured): 512 MB RAM, 0.1 CPU, 750 instance hours a month. In Docker locally the server idles at about 36 MB.
- Load. Measured in Docker with `--cpus=0.1` (the free plan's share), three pilots and three AI aircraft: 0.2 to 0.3 ms per 60 Hz tick (budget 16.7 ms), 60 ticks a second held, 4 to 5 % of one core for the whole process. One full room fits; a second full room at the same time would reach the limit. `npx tsx server/bench/tick.ts` measures the simulation alone.
- To see the load of a running server (CPU since the previous call, memory, and per room the mean and worst tick time over the last 10 s, ticks per second and ticks dropped):

  ```
  curl https://mach-xxxx.onrender.com/stats
  ```

## B. Optional: client on Cloudflare Pages, server on Render

Use this only if you want the page to load instantly while the server wakes, or to keep asset downloads off Render's bandwidth allowance. Do section A first.

1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → pick `dreamr-official/mecha`.
2. Build settings:
   - Build command: `npm ci && npm run build -w client`
   - Build output directory: `client/dist`
   - Environment variables: `VITE_SERVER_URL` = `https://mach-xxxx.onrender.com` (your Render URL, no trailing slash) and `NODE_VERSION` = `22`
3. **Save and Deploy**. The game is at the `*.pages.dev` address Cloudflare shows. Invitation links use that address.

Or from a terminal, without connecting Git:

```
npm ci
VITE_SERVER_URL=https://mach-xxxx.onrender.com npm run build -w client
npx wrangler pages deploy client/dist --project-name mach
```

**Redeploying.** With Git connected, Cloudflare rebuilds on every push to `main`. With the terminal method, run the three commands again after each change. `VITE_SERVER_URL` is baked in at build time, so changing it needs a rebuild. The server accepts any origin, so no CORS setting is needed.

Client and server must be built from the same commit: the binary protocol has no version negotiation yet. After merging, make sure both have redeployed before testing.

## C. Fallback server host: Railway

Railway's free plan also needs no card (per its [docs](https://docs.railway.com/reference/pricing/free-trial)) and builds the same `Dockerfile`: **New Project → Deploy from GitHub repo → `dreamr-official/mecha`**, then **Settings → Networking → Generate Domain**. Its allowance is $5 of metered usage a month and services stop when that is spent, so it is the second choice.

## Run the production image locally

```
docker build -t mach .
docker run --rm -p 2567:2567 mach
```

Open http://localhost:2567. Without Docker: `npm ci && npm run build && npm start`.

## CI

`.github/workflows/ci.yml` runs typecheck, tests and build on every pull request and on pushes to `main`. It does not deploy; Render and Cloudflare pull from GitHub themselves.
