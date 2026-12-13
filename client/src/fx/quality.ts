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
  /** MSAA samples on the HDR scene buffer. */
  msaa: number;
  /** Radius in metres of the finest terrain LOD ring. */
  terrainLodRange: number;
  /** Close-range terrain texture layer (second sample per projection). */
  terrainDetail: boolean;
  bloom: boolean;
  /** Ray-marched light shafts in the haze. */
  lightShafts: number;
  /** Ray-marched volumetric dust clouds (0 = off, otherwise step count). */
  volumetricClouds: number;
  cirrus: boolean;
  motionBlur: boolean;
  lens: boolean;
  /** Fraction of instanced scatter (boulders, debris) to draw. */
  scatterDensity: number;
  /** Shadow map size for the near sun cascade; 0 disables shadow maps. */
  shadowMapSize: number;
}

const TIERS: Record<QualityTier, QualitySettings> = {
  low: { tier: 'low', maxPixelRatio: 1, minScale: 0.5, msaa: 0, terrainLodRange: 1300, terrainDetail: false, bloom: false, lightShafts: 0, volumetricClouds: 0, cirrus: true, motionBlur: false, lens: false, scatterDensity: 0.35, shadowMapSize: 0 },
  medium: { tier: 'medium', maxPixelRatio: 1.25, minScale: 0.6, msaa: 0, terrainLodRange: 1700, terrainDetail: true, bloom: true, lightShafts: 0, volumetricClouds: 0, cirrus: true, motionBlur: false, lens: true, scatterDensity: 0.6, shadowMapSize: 1024 },
  high: { tier: 'high', maxPixelRatio: 1.5, minScale: 0.65, msaa: 4, terrainLodRange: 2200, terrainDetail: true, bloom: true, lightShafts: 16, volumetricClouds: 0, cirrus: true, motionBlur: true, lens: true, scatterDensity: 1, shadowMapSize: 2048 },
  ultra: { tier: 'ultra', maxPixelRatio: 2, minScale: 0.75, msaa: 4, terrainLodRange: 3000, terrainDetail: true, bloom: true, lightShafts: 32, volumetricClouds: 40, cirrus: true, motionBlur: true, lens: true, scatterDensity: 1, shadowMapSize: 4096 },
};

const isTier = (v: unknown): v is QualityTier => typeof v === 'string' && v in TIERS;
/** ?quality= pins the tier for testing and wins over the player's setting. */
const urlTier = new URLSearchParams(location.search).get('quality');

function initialTier(): QualityTier {
  return isTier(urlTier) ? urlTier : getSettings().graphics.quality;
}

class Quality {
  settings: QualitySettings = { ...TIERS[initialTier()] };
  /** Whether resolution follows frame time. */
  dynamicResolution = new URLSearchParams(location.search).get('dynres') !== '0';
  /** Current dynamic resolution scale, written by the renderer. */
  scale = 1;
  /** Player's render scale setting, 0.5..1. */
  renderScale = getSettings().graphics.renderScale;
  private listeners = new Set<(s: QualitySettings) => void>();

  readonly tiers = Object.keys(TIERS) as QualityTier[];

  set(tier: QualityTier): void {
    if (tier === this.settings.tier) return;
    this.settings = { ...TIERS[tier] };
    this.listeners.forEach((fn) => fn(this.settings));
  }

  /** Follow the player's settings (the `settings` event). Returns true if the render scale changed. */
  apply(s: Settings): boolean {
    if (!isTier(urlTier)) this.set(s.graphics.quality);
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
