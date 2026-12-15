import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server, WebSocketTransport } from 'colyseus';
import { ARENA_ROOM, CLASH_ROOM, ROOM_NAME } from '@mach/shared';
import { ClashRoom } from './ClashRoom';
import { MachRoom } from './MachRoom';

const port = Number(process.env.PORT ?? 2567);
const clientDist = resolve(dirname(fileURLToPath(import.meta.url)), '../../client/dist');

let cpu = { usage: process.cpuUsage(), at: performance.now() };

const server = new Server({
  // Leave headroom for browser stalls during world and shader loading.
  transport: new WebSocketTransport({ pingInterval: 3000, pingMaxRetries: 6 }),
  express: (app) => {
    app.get('/healthz', (_req, res) => res.send('ok'));
    // Load at a glance: process CPU since the last request (percent of one core), memory, tick cost per room.
    app.get('/stats', (_req, res) => {
      const now = performance.now();
      const used = process.cpuUsage(cpu.usage);
      const cpuPercent = Math.round(((used.user + used.system) / 10 / Math.max(1, now - cpu.at)) * 10) / 10;
      cpu = { usage: process.cpuUsage(), at: now };
      res.json({ cpuPercent, rssMb: Math.round(process.memoryUsage().rss / 1048576), rooms: [...MachRoom.live, ...ClashRoom.live].map((r) => r.stats()) });
    });
    // In production one process serves both the built client and the game sockets.
    if (existsSync(clientDist)) app.use(express.static(clientDist));
  },
});

// Players who enter the same invite code land in the same room.
server.define(ROOM_NAME, MachRoom).filterBy(['code']);
server.define(CLASH_ROOM, ClashRoom);
server.define(ARENA_ROOM, ClashRoom);

server.listen(port).then(() => console.log(`MACH server listening on :${port}`));
