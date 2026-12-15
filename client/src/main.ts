import { AIRCRAFT, type AircraftId } from '@mach/shared';
import { DefaultLoadingManager } from 'three';
import { AircraftSystem } from './aircraft/AircraftSystem';
import { preloadHullMaps } from './aircraft/materials';
import { AudioSystem } from './audio/AudioSystem';
import { CombatEffects, CombatStatus, OfflineCombat } from './combat';
import { Game } from './core/Game';
import { InputSystem } from './core/Input';
import { ChaseCamera, LocalFlight } from './flight/LocalFlight';
import { Dust } from './fx/Dust';
import { PostFX } from './fx/PostFX';
import { NetClient } from './net/NetClient';
import { Interface } from './ui/Interface';
import { DustWorld } from './world/DustWorld';

const params = new URLSearchParams(location.search);
const requested = params.get('aircraft') ?? '';
const aircraft: AircraftId = Object.hasOwn(AIRCRAFT, requested) ? (requested as AircraftId) : 'phantom';
const name = params.get('name') ?? 'PILOT';

const boot = document.getElementById('boot')!;
const status = boot.querySelector('span')!;
if (import.meta.env.MODE === 'offline') {
  DefaultLoadingManager.setURLModifier((url) => window.machAssets[url] ?? url);
}

async function start() {
  const game = new Game(document.getElementById('view') as HTMLCanvasElement);
  preloadHullMaps(game.ctx.renderer);
  game.ctx.events.on('loadProgress', ({ label, fraction }) => {
    status.textContent = fraction < 1 ? `${label}  /  ${Math.floor(fraction * 100)}%` : 'Preparing aircraft';
  });
  // Order matters: input → simulation → network → camera → presentation.
  game.add(
    new InputSystem(),
    new DustWorld(),
    new LocalFlight(aircraft, name),
    new NetClient({ name, aircraft }),
    new OfflineCombat(),
    new ChaseCamera(),
    new CombatEffects(),
    new AircraftSystem(),
    new CombatStatus(),
    new Interface(),
    new AudioSystem(),
    new Dust(),
    new PostFX(),
  );
  (window as unknown as { mach: Game }).mach = game;
  await game.start();
  boot.remove();
}

void start().catch((err) => {
  console.error(err);
  status.textContent = 'Could not start. Enable hardware acceleration in a WebGL 2 browser and reload.';
});
