import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'colyseus';
import { ROOM_NAME } from '@mach/shared';
import { MachRoom } from './MachRoom';

const port = Number(process.env.PORT ?? 2567);
const clientDist = resolve(dirname(fileURLToPath(import.meta.url)), '../../client/dist');

const server = new Server({
  express: (app) => {
    app.get('/healthz', (_req, res) => res.send('ok'));
    // In production one process serves both the built client and the game sockets.
    if (existsSync(clientDist)) app.use(express.static(clientDist));
  },
});

// Players who enter the same invite code land in the same room.
server.define(ROOM_NAME, MachRoom).filterBy(['code']);

server.listen(port).then(() => console.log(`MACH server listening on :${port}`));
