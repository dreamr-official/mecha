import * as THREE from 'three';
import type { GameContext } from '../core/types';
import { viewOf } from './createAircraft';
import { PALETTE } from './materials';

const MAX = 8;
/** The marker takes over as the airframe shrinks from FADE_IN to FULL pixels across. */
const FADE_IN = 12;
const FULL = 6;
/** Wingspan-ish size used to estimate how large an aircraft draws. */
const SPAN = 15;

const pos = new THREE.Vector3();
const ahead = new THREE.Vector3();
const a = new THREE.Vector3();
const b = new THREE.Vector3();

/**
 * Keeps far aircraft readable. Below about six pixels an airframe is noise, so each one gets a
 * small two-tone chevron pointing along its heading, with its identity light at the centre:
 * dark outline against the pale sky, bone for friends and warm red for hostiles. One draw call.
 */
export class DistantMarkers {
  readonly points: THREE.Points;
  private position = new THREE.BufferAttribute(new Float32Array(MAX * 3), 3);
  /** x: screen heading (rad), y: opacity, z: 1 if hostile. */
  private info = new THREE.BufferAttribute(new Float32Array(MAX * 3), 3);
  private material: THREE.ShaderMaterial;

  constructor() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('info', this.info);
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uSize: { value: 15 },
        uFriend: { value: new THREE.Color(PALETTE.navLight) },
        uHostile: { value: new THREE.Color(PALETTE.hostile) },
      },
      vertexShader: /* glsl */ `
        attribute vec3 info;
        uniform float uSize;
        varying vec3 vInfo;
        void main() {
          vInfo = info;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = info.y > 0.0 ? uSize : 0.0;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uFriend;
        uniform vec3 uHostile;
        varying vec3 vInfo;
        // Distance to a chevron (arrowhead with a notched tail) pointing along +y, in point units.
        float chevron(vec2 p) {
          p.x = abs(p.x);
          float outer = dot(p - vec2(0.0, 0.42), normalize(vec2(0.86, 0.5)));
          float notch = -dot(p - vec2(0.0, -0.08), normalize(vec2(0.62, 0.78)));
          return max(max(outer, notch), -p.y - 0.4);
        }
        void main() {
          vec2 p = (gl_PointCoord - 0.5) * vec2(2.0, -2.0);
          float c = cos(vInfo.x), s = sin(vInfo.x);
          p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
          float d = chevron(p);
          float w = fwidth(d) + 0.02;
          float fill = 1.0 - smoothstep(-w, w, d);
          float outline = 1.0 - smoothstep(-w, w, d - 0.2);
          vec3 tone = mix(uFriend, uHostile, vInfo.z);
          // Identity light at the centre, brighter than the body.
          float light = 1.0 - smoothstep(0.08, 0.2, length(p - vec2(0.0, 0.05)));
          vec3 col = mix(vec3(0.03, 0.03, 0.035), tone, fill) + tone * light * 0.6;
          float alpha = max(fill, outline * 0.7) * vInfo.y;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  update(ctx: GameContext) {
    const cam = ctx.camera;
    const height = ctx.renderer.domElement.clientHeight || 720;
    const pxPerRad = height / (2 * Math.tan((cam.fov * Math.PI) / 360));
    this.material.uniforms.uSize!.value = 15 * ctx.renderer.getPixelRatio();
    let n = 0;
    for (const e of ctx.entities.values()) {
      if (n >= MAX) break;
      if (e === ctx.player || e.hp <= 0 || !e.object.visible) continue;
      pos.copy(e.object.position);
      const px = (SPAN / Math.max(1, pos.distanceTo(cam.position))) * pxPerRad;
      const opacity = THREE.MathUtils.clamp((FADE_IN - px) / (FADE_IN - FULL), 0, 1);
      if (opacity <= 0) continue;
      // Heading on screen: where the nose points after projection.
      ahead.set(0, 0, -1).applyQuaternion(e.object.quaternion).multiplyScalar(SPAN * 4).add(pos);
      a.copy(pos).project(cam);
      b.copy(ahead).project(cam);
      const heading = Math.atan2((b.x - a.x) * cam.aspect, b.y - a.y);
      this.position.setXYZ(n, pos.x, pos.y, pos.z);
      this.info.setXYZ(n, -heading, opacity, viewOf(e.object)?.hostile ? 1 : 0);
      n++;
    }
    this.points.geometry.setDrawRange(0, n);
    this.position.needsUpdate = this.info.needsUpdate = true;
  }

  dispose() {
    this.points.geometry.dispose();
    this.material.dispose();
  }
}
