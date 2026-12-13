import type { GameContext, System } from '../core/types';
import { quality } from '../fx/quality';
import { atmosphere, makeNoiseTexture } from './atmosphere';
import { Sky } from './Sky';
import { Structures, castStructureShadows, loadStructureTextures } from './Structures';
import { Terrain, loadTerrainTextures } from './Terrain';
import { buildTerrainData } from './terrainData';

/** DUST: terrain, structures, sky and lighting. */
export class DustWorld implements System {
  private terrain!: Terrain;
  private sky!: Sky;
  private structures!: Structures;

  async init(ctx: GameContext): Promise<void> {
    const { renderer, scene } = ctx;
    const q = quality.settings;
    atmosphere.uNoiseTex.value = makeNoiseTexture();

    const progress = (fraction: number) => ctx.events.emit('loadProgress', { label: 'Surveying DUST', fraction });
    const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const [data, textures, structureTextures] = await Promise.all([
      buildTerrainData(progress, castStructureShadows),
      loadTerrainTextures(anisotropy),
      loadStructureTextures(anisotropy),
    ]);
    atmosphere.uShadowTex.value = data.shadowTex;
    atmosphere.uShaftTex.value = data.shaftTex;

    this.sky = new Sky(renderer, { clouds: q.cirrus });
    scene.background = null;
    scene.fog = null;
    scene.environment = this.sky.environment;
    scene.add(this.sky.dome, this.sky.sun);

    this.terrain = new Terrain(data, textures, { lodRange: q.terrainLodRange, detail: q.terrainDetail });
    // LOD selection has to run before three.js uploads instance buffers, so hook the scene rather than the mesh.
    const before = scene.onBeforeRender;
    scene.onBeforeRender = (...args) => {
      before.apply(scene, args);
      this.terrain.update(args[2]);
    };
    scene.add(this.terrain.mesh);

    this.structures = new Structures(structureTextures, data.heightTex, q.scatterDensity);
    scene.add(this.structures.group);

    quality.onChange((s) => {
      this.terrain.setOptions({ lodRange: s.terrainLodRange, detail: s.terrainDetail });
      this.structures.setDensity(s.scatterDensity);
    });
  }

  dispose(): void {
    this.terrain.dispose();
    this.structures.dispose();
    this.sky.dispose();
  }
}
