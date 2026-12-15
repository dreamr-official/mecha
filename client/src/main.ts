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
import { wordmark } from './ui/dom';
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
  boot.querySelector('strong')!.replaceWith(wordmark());
  const hullMaps = preloadHullMaps();
  const world = await DustWorld.load(fraction => {
    const label = fraction <= .8 ? 'Surveying DUST' : fraction < .89 ? 'Casting shadows' : 'Lighting cliffs';
    boot.style.setProperty('--progress', String(fraction));
    status.textContent = `${label}  /  ${Math.floor(fraction * 100)}%`;
  });
  status.textContent = 'Preparing aircraft';
  boot.style.setProperty('--progress', '1');
  // Keep GPU uploads out of the parallel terrain and image decoding phase.
  const game = new Game(document.getElementById('view') as HTMLCanvasElement);
  for (const map of hullMaps) {
    if (!map.image) continue;
    game.ctx.renderer.initTexture(map);
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  // Order matters: input → simulation → network → camera → presentation.
  game.add(
    new InputSystem(),
    world,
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
