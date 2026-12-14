// Graphics quality: four tiers following settings.graphics.quality, overridable with ?quality=low|medium|high|ultra.
// Other systems read `quality.settings` and subscribe with `quality.onChange`.
import { getSettings, type Settings } from '../ui/settings';

export type QualityTier = 'low' | 'medium' | 'high' | 'ultra';

export interface QualitySettings {
  tier: QualityTier;
  /** Upper bound on device pixel ratio. */
  maxPixelRatio: number;
  /** Lowest scale dynamic resolution may drop to (fraction of maxPixelRatio). */
  minScale: number;
  /**
   * Whether the frame goes through the HDR post chain. Without it the scene is drawn once, straight to the canvas,
   * with tone mapping and haze in the surface shaders: no offscreen targets and no full-screen passes.
   */
  post: boolean;
  /** Anisotropic filtering of the surface textures. */
  anisotropy: number;
  /** MSAA samples on the HDR scene buffer; 0 uses SMAA instead. */
  msaa: number;
  /** Radius in metres of the finest terrain LOD ring. */
  terrainLodRange: number;
  /** Terrain beyond this distance in metres is not drawn. */
  drawDistance: number;
  /** Terrain shaded from one colour sample per projection: no normal maps, close-range layer or specular. */
  terrainSimple: boolean;
  /** Metres beyond which terrain is shaded from one baked colour sample instead of its material layers. */
  terrainFar: number;
  /** Close-range terrain texture layer (second sample per projection). */
  /** Close-range terrain texturing: 0 none, 1 colour and normal, 2 adds roughness and occlusion. */
  terrainDetail: 0 | 1 | 2;
  /** Resolution of the sun-shadow field over the 65 km inner terrain, texels per side. */
  shadowResolution: number;
  bloom: boolean;
  /** Ray-march steps of the light shafts in the haze, 0 = off. */
  lightShafts: number;
  /** Cloud tier: 0 clear sky, 1 cirrus painted on the sky, 2 adds ray-marched cumulus. */
  clouds: 0 | 1 | 2;
  motionBlur: boolean;
  /** Chromatic fringe in the finishing pass. */
  lens: boolean;
  /** Wind-borne sand streaks around the camera. */
  dustStreaks: number;
  /** Drifting dust sheets near the ground. */
  dustSheets: number;
  /** Fraction of structure dressing (pilasters, roof plant, flanges) to draw. */
  scatterDensity: number;
}

const TIERS: Record<QualityTier, QualitySettings> = {
  low: { tier: 'low', maxPixelRatio: 0.75, minScale: 0.5, post: false, anisotropy: 1, msaa: 0, terrainLodRange: 1300, drawDistance: 30000, terrainFar: 900, terrainSimple: true, terrainDetail: 0, shadowResolution: 1024, bloom: false, lightShafts: 0, clouds: 0, motionBlur: false, lens: false, dustStreaks: 0, dustSheets: 0, scatterDensity: 0 },
  medium: { tier: 'medium', maxPixelRatio: 1.25, minScale: 0.5, post: true, anisotropy: 4, msaa: 0, terrainLodRange: 1700, drawDistance: 46000, terrainFar: 3600, terrainSimple: false, terrainDetail: 1, shadowResolution: 2048, bloom: true, lightShafts: 0, clouds: 1, motionBlur: false, lens: true, dustStreaks: 500, dustSheets: 48, scatterDensity: 0.5 },
  high: { tier: 'high', maxPixelRatio: 1.5, minScale: 0.5, post: true, anisotropy: 8, msaa: 0, terrainLodRange: 2200, drawDistance: 70000, terrainFar: 5000, terrainSimple: false, terrainDetail: 2, shadowResolution: 4096, bloom: true, lightShafts: 16, clouds: 1, motionBlur: true, lens: true, dustStreaks: 1400, dustSheets: 110, scatterDensity: 1 },
  ultra: { tier: 'ultra', maxPixelRatio: 2, minScale: 0.6, post: true, anisotropy: 16, msaa: 4, terrainLodRange: 3000, drawDistance: 100000, terrainFar: 6000, terrainSimple: false, terrainDetail: 2, shadowResolution: 4096, bloom: true, lightShafts: 32, clouds: 2, motionBlur: true, lens: true, dustStreaks: 2600, dustSheets: 180, scatterDensity: 1 },
};

const isTier = (v: unknown): v is QualityTier => typeof v === 'string' && v in TIERS;
/** ?quality= pins the tier for testing and wins over the player's setting. */
const urlTier = new URLSearchParams(location.search).get('quality');

function initialTier(): QualityTier {
  return isTier(urlTier) ? urlTier : getSettings().graphics.quality;
}

// ?q.<field>=<value> overrides one field of every tier, for measuring what a feature costs.
for (const [key, value] of new URLSearchParams(location.search)) {
  if (!key.startsWith('q.')) continue;
  const field = key.slice(2);
  for (const tier of Object.values(TIERS) as unknown as Record<string, unknown>[]) {
    if (field in tier && field !== 'tier') tier[field] = typeof tier[field] === 'boolean' ? value === '1' || value === 'true' : Number(value);
  }
}

class Quality {
  settings: QualitySettings = { ...TIERS[initialTier()] };
  /** Whether resolution follows frame time. */
  dynamicResolution = new URLSearchParams(location.search).get('dynres') !== '0';
  /** Current dynamic resolution scale, written by the renderer. */
  scale = 1;
  /** Still unable to sustain 10 fps at minimum Low resolution. */
  constrained = false;
  /** Player's render scale setting, 0.5..1. */
  renderScale = getSettings().graphics.renderScale;
  private listeners = new Set<(s: QualitySettings) => void>();

  readonly tiers = Object.keys(TIERS) as QualityTier[];

  /** The tier the player asked for; `settings.tier` can be lower after `degrade`. */
  private chosen = this.settings.tier;

  set(tier: QualityTier): void {
    this.chosen = tier;
    this.use(tier);
  }

  private use(tier: QualityTier): void {
    if (tier === this.settings.tier) return;
    this.settings = { ...TIERS[tier] };
    this.listeners.forEach((fn) => fn(this.settings));
  }

  /**
   * Drop one tier, for a machine that cannot hold a playable rate even at the lowest render scale.
   * Holds until the player picks a tier again. Returns false when pinned or already at the bottom.
   */
  degrade(): boolean {
    const i = this.tiers.indexOf(this.settings.tier);
    if (isTier(urlTier) || i <= 0) return false;
    this.use(this.tiers[i - 1]);
    return true;
  }

  /** Follow the player's settings (the `settings` event). Returns true if the render scale changed. */
  apply(s: Settings): boolean {
    if (!isTier(urlTier) && s.graphics.quality !== this.chosen) this.set(s.graphics.quality);
    const changed = s.graphics.renderScale !== this.renderScale;
    this.renderScale = s.graphics.renderScale;
    return changed;
  }

  onChange(fn: (s: QualitySettings) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

export const quality = new Quality();
