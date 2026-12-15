import type * as THREE from 'three';
import type { AircraftId, EntitySnapshot, FlightState, GameEvent, PilotInput } from '@mach/shared';
import type { Settings } from '../ui/settings';
import type { CanyonRun } from '../flight/CanyonRun';
import type { CanyonClash } from '../flight/CanyonClash';

/** An aircraft known to the client: the local player, a remote pilot or an AI. */
export interface AircraftEntity {
  id: string;
  name: string;
  aircraft: AircraftId;
  local: boolean;
  ai: boolean;
  /** Render-time state. For the local player this is the predicted state. */
  flight: FlightState;
  hp: number;
  /** Root object; position/quaternion are written by the game each frame. */
  object: THREE.Object3D;
  /** Latest server snapshot, if networked. */
  snapshot?: EntitySnapshot;
}

/** Everything a system may read or touch. Systems talk through this, not through each other. */
export interface GameContext {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Seconds since start, advanced by the frame loop. */
  time: number;
  /** Set by the post-processing system to draw the frame instead of a plain renderer.render(). */
  renderFrame?: (dt: number) => void;
  prepareFlight?: (world: THREE.Scene, camera: THREE.Camera) => void;
  cliffMaps?: { map: THREE.Texture; normalMap: THREE.Texture };
  /** Current local pilot input (after device mapping). */
  input: PilotInput;
  /** The local player's aircraft, once spawned. */
  player: AircraftEntity | null;
  canyon?: CanyonRun;
  clash?: CanyonClash;
  entities: Map<string, AircraftEntity>;
  events: EventBus;
}

/**
 * A self-contained slice of the game (world, camera, combat, audio, HUD...).
 * Each directory under src/ owns its systems; register them in main.ts.
 */
export interface System {
  init?(ctx: GameContext): void | Promise<void>;
  /** Fixed 60 Hz simulation step. */
  fixedUpdate?(ctx: GameContext, dt: number): void;
  /** Once per rendered frame, after simulation. `alpha` is the interpolation factor between fixed steps. */
  update?(ctx: GameContext, dt: number, alpha: number): void;
  dispose?(): void;
}

export interface ClientEvents {
  /** Gameplay events relayed from the server (or generated locally offline). */
  game: GameEvent;
  surface: { pos: import('@mach/shared').Vec3; kind: 'water' | 'metal' | 'stone' | 'forest'; scale: number };
  entityAdded: AircraftEntity;
  entityRemoved: AircraftEntity;
  resize: { width: number; height: number };
  /** Front-end state: menus (hangar), the launch sequence, then flight. Emitted by the interface. */
  phase: { phase: GamePhase; previous: GamePhase };
  /** Player settings, emitted once after init and on every change. */
  settings: Settings;
  /** The pilot chose a callsign and aircraft in the menus; applies to the local aircraft and to the next room joined. */
  pilot: { name: string; aircraft: AircraftId; bots: number };
  /** Interface moments that other systems (audio) may want to score. */
  ui: { cue: UiCue; value?: number };
}

export type GamePhase = 'menu' | 'launch' | 'flight';
export type UiCue =
  | 'hover' | 'select' | 'back' | 'toggle' | 'adjust' | 'deny' | 'open' | 'close'
  | 'aircraft' | 'power' | 'ignite' | 'catapult' | 'airborne';

export class EventBus {
  private handlers = new Map<string, Set<(p: never) => void>>();
  on<K extends keyof ClientEvents>(type: K, fn: (payload: ClientEvents[K]) => void): () => void {
    let set = this.handlers.get(type);
    if (!set) this.handlers.set(type, (set = new Set()));
    set.add(fn as (p: never) => void);
    return () => set.delete(fn as (p: never) => void);
  }
  emit<K extends keyof ClientEvents>(type: K, payload: ClientEvents[K]): void {
    this.handlers.get(type)?.forEach((fn) => (fn as (p: ClientEvents[K]) => void)(payload));
  }
}
