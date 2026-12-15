import type { GameContext, System } from '../core/types';
import { clamp, SKIM_HEIGHT, overWater } from '@mach/shared';
import { quality } from '../fx/quality';
import { atmosphere, makeNoiseTexture } from './atmosphere';
import { Sky } from './Sky';
import * as THREE from 'three';
import { Boulders } from './Boulders';
import { Forest } from './Forest';
import { Cascades } from './Cascades';
import { Flocks } from './Flocks';
import { Front } from './Front';
import { PIXEL_ANGLE, Structures, loadStructureTextures } from './Structures';
import { castStructureShadows } from './structureShadows';
import { Terrain, cliffMaps, loadTerrainTextures, type TextureArrays } from './Terrain';
import { buildTerrainData, shadowTexture, type TerrainData } from './terrainData';

/** DUST: terrain, structures, sky and lighting. */
const size = new THREE.Vector2();

export class DustWorld implements System {
  private terrain!: Terrain;
  private sky!: Sky;
  private structures!: Structures;
  private boulders!: Boulders;
  private forest!: Forest;
  private cascades = new Cascades();
  private flocks = new Flocks();
  private front!: Front;
  private data: TerrainData;
  private shadowTex: import('three').Texture | null = null;
  private uploads: THREE.Texture[] = [];

  private constructor(data: TerrainData, private textures: TextureArrays,
    private structureTextures: TextureArrays, private skyline: THREE.Texture) {
    this.data = data;
  }

  static async load(progress: (fraction: number) => void) {
    const { anisotropy } = quality.settings;
    const [data, textures, structureTextures, skyline] = await Promise.all([
      buildTerrainData(progress, castStructureShadows),
      loadTerrainTextures(anisotropy),
      loadStructureTextures(anisotropy),
      Sky.loadSkyline(),
    ]);
    return new DustWorld(data, textures, structureTextures, skyline);
  }

  init(ctx: GameContext) {
    const { renderer, scene } = ctx;
    const { data, textures, structureTextures, skyline } = this;
    const q = quality.settings;
    atmosphere.uNoiseTex.value = makeNoiseTexture();
    renderer.initTexture(skyline);
    ctx.cliffMaps = cliffMaps(textures);
    // The dust system drapes its sheets over the same heights.
    scene.userData.terrainHeightTex = data.heightTex;
    this.setShadowResolution(q.shadowResolution);
    atmosphere.uShaftTex.value = data.shaftTex;

    this.sky = new Sky(renderer, { clouds: q.clouds > 0 }, skyline);
    this.front = new Front(scene,this.sky.sun);
    scene.background = null;
    scene.fog = null;
    scene.environment = this.sky.environment;
    scene.add(this.sky.dome, this.sky.sun);

    this.forest = new Forest(renderer);
    scene.add(this.forest.group, ...this.cascades.meshes, this.flocks.mesh);
    this.terrain = new Terrain(renderer, data, textures, this.forest.shade, { lodRange: q.terrainLodRange, detail: q.terrainDetail, simple: q.terrainSimple, far: q.terrainFar, drawDistance: q.drawDistance });
    // LOD selection has to run before three.js uploads instance buffers, so hook the scene rather than the mesh.
    const before = scene.onBeforeRender;
    scene.onBeforeRender = (...args) => {
      before.apply(scene, args);
      // Menus look at another layer and draw none of the world.
      if (this.terrain.material.visible && args[2].layers.test(this.terrain.mesh.layers)) {
        this.terrain.update(args[2], quality.constrained);
        this.boulders?.update(args[2]);
        this.forest.update(args[2], quality.constrained);
        this.cascades.update(args[2], ctx.time);
      }
      const cam = args[2] as THREE.PerspectiveCamera;
      if (cam.isPerspectiveCamera) PIXEL_ANGLE.value = (2 * Math.tan((cam.fov * Math.PI) / 360)) / args[0].getDrawingBufferSize(size).y;
    };
    scene.add(this.terrain.mesh);

    this.structures = new Structures(structureTextures, data.heightTex, q.scatterDensity);
    scene.add(this.structures.group);
    this.boulders = new Boulders(q.scatterDensity);
    scene.add(this.boulders.group);

    for (const set of [textures,structureTextures]) this.uploads.push(set.albedo,set.normal,set.arm);
    const {uMacro,uMacroOuter}=this.terrain.material.uniforms;
    this.uploads.push(data.shaftTex,this.forest.shade,uMacro.value,uMacroOuter.value,
      ctx.cliffMaps.map,ctx.cliffMaps.normalMap);
    if (this.shadowTex) this.uploads.push(this.shadowTex);

    quality.onChange((s) => {
      this.terrain.setOptions({ lodRange: s.terrainLodRange, detail: s.terrainDetail, simple: s.terrainSimple, far: s.terrainFar, drawDistance: s.drawDistance });
      this.structures.setDensity(s.scatterDensity);
      this.boulders.setDensity(s.scatterDensity);
      this.sky.setClouds(s.clouds > 0);
      this.setShadowResolution(s.shadowResolution);
      const a = Math.min(s.anisotropy, renderer.capabilities.getMaxAnisotropy());
      for (const set of [textures, structureTextures]) {
        for (const t of [set.albedo, set.normal, set.arm]) {
          if (t.anisotropy === a) continue;
          t.anisotropy = a;
          t.needsUpdate = true;
        }
      }
    });
  }

  update(ctx: GameContext) {
    // Start uploading in the hangar, even before a mode is selected.
    const texture=this.uploads.shift();
    if (texture) ctx.renderer.initTexture(texture);
    if (ctx.clash && ctx.player) this.front.update(ctx.camera.position,ctx.clash.frame.time,-ctx.player.flight.pos[2],ctx.clash.arena);
    const wake: THREE.Vector4 = this.terrain.material.uniforms.uSkimmer.value;
    wake.w = 0;
    if (ctx.player && ctx.player.hp > 0) {
      const {pos: [x,y,z], vel} = ctx.player.flight;
      if (y < SKIM_HEIGHT && overWater(x,z)) {
        const strength = clamp((SKIM_HEIGHT - y) / 18, 0, 1);
        wake.set(x, z, Math.atan2(vel[0], -vel[2]), strength * clamp(Math.hypot(vel[0],vel[2])/100,0,1));
      }
    }
    if (ctx.player && (ctx.clash || ctx.canyon)) {
      this.flocks.update(ctx.clash?.frame.time ?? ctx.canyon!.time, -ctx.player.flight.pos[2]);
    } else this.flocks.mesh.visible = false;
  }

  private setShadowResolution(size: number): void {
    const tex = shadowTexture(this.data, size);
    if (tex === atmosphere.uShadowTex.value) return;
    if (this.shadowTex) {
      const pending = this.uploads.indexOf(this.shadowTex);
      if (pending >= 0) this.uploads[pending] = tex;
      if (this.shadowTex !== this.data.shadowTex) this.shadowTex.dispose();
    }
    this.shadowTex = tex;
    atmosphere.uShadowTex.value = tex;
  }

  dispose(): void {
    this.terrain.dispose();
    this.structures.dispose();
    this.boulders.dispose();
    this.forest.dispose();
    this.cascades.dispose();
    this.flocks.dispose();
    this.front.dispose();
    this.sky.dispose();
  }
}
