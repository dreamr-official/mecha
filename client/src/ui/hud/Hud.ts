import type { GameContext } from '../../core/types';
import type { Settings } from '../settings';

export class Hud {
  constructor(_parent: HTMLElement) {}
  configure(_s: Settings) {}
  boot() {}
  update(_ctx: GameContext, _dt: number, _visible: boolean) {}
  dispose() {}
}
