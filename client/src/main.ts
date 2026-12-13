import { AIRCRAFT, type AircraftId } from '@mach/shared';
import { AircraftSystem } from './aircraft/AircraftSystem';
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
const aircraft: AircraftId = requested in AIRCRAFT ? (requested as AircraftId) : 'phantom';
const name = params.get('name') ?? 'PILOT';

const game = new Game(document.getElementById('view') as HTMLCanvasElement);
// Order matters: input → simulation → network → camera → presentation.
game.add(
  new InputSystem(),
  new DustWorld(),
  new LocalFlight(aircraft, name),
  // No room code: the menus join one at launch.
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
void game.start();

// Debug handle for automated tests and the console.
(window as unknown as { mach: Game }).mach = game;
