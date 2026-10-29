import type { ArcgisRestClient } from '../../../datahub/connectors/arcgis-rest.connector.js';
import { createWfsConnector } from '../../../datahub/connectors/wfs.connector.js';
import type { ClassifiedFeature } from './overlay.js';
import { classify, type ScreeningTheme } from './pack.js';
import { envelope, geometryToUtm32 } from './utm.js';

const MAX_FEATURES = 2000;
const HEALTH_TTL_MS = 10 * 60_000;
const SIMPLIFY_M = 2;

/** The screened area in both reference systems (lon/lat for WFS, EPSG:32632 for ArcGIS and the overlay). */
export interface ScreeningArea {
  lonLatBbox: [number, number, number, number];
  /** MultiPolygon rings in EPSG:32632; each item is one polygon (exterior + holes). */
  utmPolygons: number[][][][];
}

export interface ThemeAcquisition {
  themeId: string;
  /** partial: some layers did not answer (listed in failedLayers). */
  status: 'ok' | 'partial' | 'failed';
  failedLayers?: string[];
  features: ClassifiedFeature[];
  truncated: boolean;
  /** For an empty result: true only if the service answered with data on its health area. */
  emptyVerified: boolean;
  retrievedAt: string;
  error?: string;
}

type WfsFactory = (endpoint: string) => Pick<ReturnType<typeof createWfsConnector>, 'extractWithDiagnostics'>;

/** Rough inverse of UTM 32N, only to place the small health box of WFS themes (metres of error are fine). */
function healthBoxLonLat([x0, y0, x1, y1]: [number, number, number, number]): [number, number, number, number] {
  const lat = (y: number) => y / 111_132;
  const lon = (x: number, y: number) => 9 + (x - 500_000) / (111_320 * Math.cos((lat(y) * Math.PI) / 180));
  return [lon(x0, y0), lat(y0), lon(x1, y1), lat(y1)];
}

function expandLonLat([w, s, e, n]: [number, number, number, number], metres: number): [number, number, number, number] {
  const dLat = metres / 111_320;
  const dLon = metres / (111_320 * Math.cos((((s + n) / 2) * Math.PI) / 180));
  return [w - dLon, s - dLat, e + dLon, n + dLat];
}

export function createThemeAcquirer(deps: { arcgis: ArcgisRestClient; wfs?: WfsFactory; now?: () => Date }) {
  const wfs = deps.wfs ?? ((endpoint: string) => createWfsConnector(endpoint));
  const health = new Map<string, { ok: boolean; at: number }>();

  function keep(theme: ScreeningTheme, layerId: string, properties: Record<string, unknown>, geometry: unknown): ClassifiedFeature | null {
    const match = classify(theme, layerId, properties);
    return match ? { type: 'Feature', geometry, properties: { theme: theme.id, class_key: match.key, redistribute: theme.licence.redistributeGeometry } } : null;
  }

  async function arcgisLayer(theme: ScreeningTheme, layerId: string, area: ScreeningArea, signal: AbortSignal) {
    const layer = theme.source.layers.find((item) => item.id === layerId)!;
    // A layer with a fixed class needs no class field (and may not have the theme's one).
    const outFields = layer.class ? [] : [layer.classField ?? theme.source.classField].filter((field): field is string => Boolean(field));
    // ArcGIS expects one polygon per request; additional MultiPolygon parts can otherwise be interpreted as holes.
    const geometries = theme.searchRadiusM > 0
      ? [{ kind: 'envelope' as const, bbox: envelope(area.utmPolygons.flat(2), theme.searchRadiusM) }]
      : area.utmPolygons.map((rings) => ({ kind: 'polygon' as const, rings }));
    const features: ClassifiedFeature[] = [];
    const seen = new Set<string>();
    let truncated = false;
    for (const geometry of geometries) {
      const query = { layerUrl: `${theme.source.endpoint}/${layerId}`, geometry, srid: 32632, outFields, where: theme.source.where, signal };
      const presence = await deps.arcgis.presence(query);
      truncated ||= presence.truncated;
      if (!presence.attributes.some((attributes) => classify(theme, layerId, attributes))) continue;
      const result = await deps.arcgis.features(query, { maxAllowableOffset: SIMPLIFY_M, maxFeatures: MAX_FEATURES });
      truncated ||= result.truncated;
      for (const feature of result.collection.features) {
        const kept = keep(theme, layerId, (feature.properties ?? {}) as Record<string, unknown>, feature.geometry);
        if (!kept) continue;
        const key = JSON.stringify([kept.properties, kept.geometry]);
        if (seen.has(key)) continue;
        seen.add(key);
        features.push(kept);
      }
    }
    return { features, truncated };
  }

  async function wfsLayer(theme: ScreeningTheme, layerId: string, area: ScreeningArea) {
    const result = await wfs(theme.source.endpoint).extractWithDiagnostics({ typeName: layerId, bbox: expandLonLat(area.lonLatBbox, theme.searchRadiusM),
      maxFeatures: MAX_FEATURES });
    const features = result.features.map((feature) => keep(theme, layerId, (feature.properties ?? {}) as Record<string, unknown>, geometryToUtm32(feature.geometry)))
      .filter((feature): feature is ClassifiedFeature => feature !== null);
    return { features, truncated: result.features.length >= MAX_FEATURES };
  }

  /** An empty answer counts as "absent" only if the same service returns data where data must exist. */
  async function healthy(theme: ScreeningTheme, signal: AbortSignal): Promise<boolean> {
    const cached = health.get(theme.id);
    if (cached && Date.now() - cached.at < HEALTH_TTL_MS) return cached.ok;
    let ok = false;
    try {
      if (theme.source.protocol === 'ARCGIS_REST') {
        const presence = await deps.arcgis.presence({ layerUrl: `${theme.source.endpoint}/${theme.health.layer}`,
          geometry: { kind: 'envelope', bbox: theme.health.bbox }, srid: 32632, outFields: [], signal }, 1);
        ok = presence.count > 0;
      } else {
        const result = await wfs(theme.source.endpoint).extractWithDiagnostics({ typeName: theme.health.layer, bbox: healthBoxLonLat(theme.health.bbox), maxFeatures: 1 });
        ok = !result.diagnostics.emptyResultUnverified;
      }
    } catch { ok = false; }
    health.set(theme.id, { ok, at: Date.now() });
    return ok;
  }

  return {
    async acquire(theme: ScreeningTheme, area: ScreeningArea, signal: AbortSignal): Promise<ThemeAcquisition> {
      const retrievedAt = (deps.now?.() ?? new Date()).toISOString();
      const features: ClassifiedFeature[] = [];
      const failedLayers: string[] = [];
      let truncated = false;
      let lastError = '';
      for (const layer of theme.source.layers) {
        signal.throwIfAborted();
        try {
          const result = theme.source.protocol === 'ARCGIS_REST' ? await arcgisLayer(theme, layer.id, area, signal) : await wfsLayer(theme, layer.id, area);
          features.push(...result.features);
          truncated ||= result.truncated;
        } catch (error) {
          if (signal.aborted) throw error;
          failedLayers.push(layer.id);
          lastError = error instanceof Error ? error.message.slice(0, 200) : 'unknown error';
        }
      }
      const status = failedLayers.length === 0 ? 'ok' : failedLayers.length === theme.source.layers.length ? 'failed' : 'partial';
      const emptyVerified = status === 'ok' && features.length === 0 ? await healthy(theme, signal) : status === 'ok';
      return { themeId: theme.id, status, features, truncated, emptyVerified, retrievedAt,
        ...(failedLayers.length ? { failedLayers, error: lastError } : {}) };
    },
  };
}

export type ThemeAcquirer = ReturnType<typeof createThemeAcquirer>;
