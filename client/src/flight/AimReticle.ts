import * as THREE from 'three';
import { controls } from '../core/Input';
import type { AircraftEntity, GameContext } from '../core/types';

const RANGE = 1500;
const v = new THREE.Vector3();

const CSS = `
.flight-mark { position: absolute; left: 0; top: 0; pointer-events: none; will-change: transform; opacity: 0; transition: opacity 0.25s; }
.flight-mark.on { opacity: 1; }
.flight-nose { width: 26px; height: 26px; margin: -13px 0 0 -13px; }
.flight-nose::before, .flight-nose::after { content: ''; position: absolute; background: #bff3ea; filter: drop-shadow(0 0 1px #14110e) drop-shadow(0 0 1px #14110e); }
.flight-nose::before { left: 12px; top: 0; width: 2px; height: 26px; clip-path: polygon(0 0, 100% 0, 100% 34%, 0 34%, 0 66%, 100% 66%, 100% 100%, 0 100%); }
.flight-nose::after { left: 0; top: 12px; width: 26px; height: 2px; clip-path: polygon(0 0, 34% 0, 34% 100%, 0 100%, 66% 100%, 66% 0, 100% 0, 100% 100%); }
.flight-aim { width: 38px; height: 38px; margin: -19px 0 0 -19px; border: 2px solid #bff3ea; border-radius: 50%; box-shadow: 0 0 0 1px #14110e, inset 0 0 0 1px #14110e; }
.flight-aim::after { content: ''; position: absolute; left: 50%; top: 50%; width: 4px; height: 4px; margin: -2px 0 0 -2px; border-radius: 50%; background: #bff3ea; box-shadow: 0 0 0 1px #14110e; }
`;

/**
 * Screen markers for flying: a cross where the nose points, and in mouse-aim flight a
 * ring where the mouse is asking the aircraft to go. Kept with the flight code because
 * mouse-aim is unflyable without it; the interface workstream may restyle `.flight-mark`.
 */
export class AimReticle {
  private style = document.createElement('style');
  private nose = document.createElement('div');
  private aim = document.createElement('div');

  init() {
    this.style.textContent = CSS;
    document.head.append(this.style);
    this.nose.className = 'flight-mark flight-nose';
    this.aim.className = 'flight-mark flight-aim';
    (document.getElementById('ui') ?? document.body).append(this.nose, this.aim);
  }

  dispose() {
    this.style.remove();
    this.nose.remove();
    this.aim.remove();
  }

  update(ctx: GameContext, p: AircraftEntity) {
    const cockpit = controls.view === 'cockpit';
    this.place(ctx, this.nose, v.set(0, 0, -RANGE).applyQuaternion(p.object.quaternion).add(p.object.position), controls.mouseAim || cockpit);
    this.place(ctx, this.aim, v.set(0, 0, -RANGE).applyQuaternion(controls.aim).add(p.object.position), controls.mouseAim);
  }

  private place(ctx: GameContext, el: HTMLElement, world: THREE.Vector3, show: boolean) {
    world.project(ctx.camera);
    const visible = show && world.z < 1 && Math.abs(world.x) < 1.05 && Math.abs(world.y) < 1.05;
    el.classList.toggle('on', visible);
    if (!visible) return;
    const x = (world.x * 0.5 + 0.5) * window.innerWidth;
    const y = (-world.y * 0.5 + 0.5) * window.innerHeight;
    el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
  }
}
