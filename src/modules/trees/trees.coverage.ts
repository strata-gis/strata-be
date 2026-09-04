import { readFileSync } from 'node:fs';
import { badRequest } from '../../core/errors.js';
import type { Bbox } from '../datahub/connectors/wfs.connector.js';
import {
  isTreeRegionSlug,
  type TreeRegionSlug,
  type TreesImageryClass,
} from './trees.quality.js';

export interface TreesCoverageOrtho {
  provider: string;
  protocol: 'XYZ' | 'WMS' | 'WMTS';
  url: string;
  attribution: string;
  license: string;
  imageryClass: 'basemap_fallback' | 'official_ortho';
}

interface CoverageFile {
  version: number;
  pipelineVersion: string;
  maxBboxAreaKm2: number;
  cadastreWfsSlug: string;
  cadastreWfsTypeName: string;
  fallbackOrtho: TreesCoverageOrtho;
  regions: Record<string, {
    enabled: boolean;
    cadastreSlug: string;
    orthoSlug?: string;
    roadsSlug?: string;
    roadsTypeName?: string;
  }>;
}

interface RegionFeature {
  type: 'Feature';
  properties: { slug: string };
  geometry: { type: 'Polygon'; coordinates: number[][][] };
}

interface RegionCollection {
  features: RegionFeature[];
}

export interface ResolvedTreesCoverage {
  region: TreeRegionSlug;
  inferred: boolean;
  requested: string | null;
  mismatch: boolean;
  cadastreSlug: string;
  cadastreWfsSlug: string;
  cadastreWfsTypeName: string;
  roadsSlug: string | null;
  roadsTypeName: string | null;
  imageryClass: TreesImageryClass;
  ortho: TreesCoverageOrtho;
}

type Ring = Array<[number, number]>;

const COVERAGE_URL = new URL('../../../docs/datahub/trees-coverage.json', import.meta.url);
const REGIONS_URL = new URL('../../../docs/datahub/italy-regions.geojson', import.meta.url);

let coverageCache: CoverageFile | null = null;
let regionRings: Array<{ slug: TreeRegionSlug; ring: Ring; area: number }> | null = null;

function loadCoverageFile(): CoverageFile {
  coverageCache ??= JSON.parse(readFileSync(COVERAGE_URL, 'utf8')) as CoverageFile;
  return coverageCache;
}

function ringArea(ring: Ring): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i += 1) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[i + 1]!;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function pointInRing(point: [number, number], ring: Ring): boolean {
  const [x, y] = point;
  let inside = false;
  let j = ring.length - 1;
  for (let i = 0; i < ring.length; i += 1) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    const intersects = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 0.0) + xi;
    if (intersects) inside = !inside;
    j = i;
  }
  return inside;
}

function loadRegionRings() {
  if (regionRings) return regionRings;
  const geojson = JSON.parse(readFileSync(REGIONS_URL, 'utf8')) as RegionCollection;
  regionRings = geojson.features.flatMap((feature) => {
    const slug = feature.properties.slug;
    if (!isTreeRegionSlug(slug)) return [];
    const ring = feature.geometry.coordinates[0] as Ring;
    return [{ slug, ring, area: ringArea(ring) }];
  });
  return regionRings;
}

export function bboxAreaKm2(bbox: Bbox): number {
  const midLat = ((bbox[1] + bbox[3]) / 2) * (Math.PI / 180);
  const kmPerDegLat = 110.574;
  const kmPerDegLon = 111.32 * Math.cos(midLat);
  return (bbox[2] - bbox[0]) * kmPerDegLon * (bbox[3] - bbox[1]) * kmPerDegLat;
}

export function inferRegionFromBbox(bbox: Bbox): TreeRegionSlug {
  const centroid: [number, number] = [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
  const matches = loadRegionRings().filter((region) => pointInRing(centroid, region.ring));
  if (matches.length === 0) {
    throw badRequest('bbox centroid is outside Italy; region could not be inferred', 'region_not_inferred');
  }
  matches.sort((left, right) => left.area - right.area);
  if (matches.length > 1) {
    const smallest = matches[0]!.area;
    const next = matches[1]!.area;
    if (next <= smallest * 1.1) {
      throw badRequest('bbox centroid is on a regional boundary; pass an explicit region or shrink the extent', 'region_not_inferred');
    }
  }
  return matches[0]!.slug;
}

export function resolveTreesCoverage(bbox: Bbox, requested?: string): ResolvedTreesCoverage {
  const coverage = loadCoverageFile();
  if (requested && !isTreeRegionSlug(requested)) {
    throw badRequest(`region ${requested} is not a supported Italian region`, 'region_unknown');
  }
  const area = bboxAreaKm2(bbox);
  if (area > coverage.maxBboxAreaKm2) {
    throw badRequest(
      `bbox area ${area.toFixed(1)} km² exceeds the ${coverage.maxBboxAreaKm2} km² municipal cap`,
      'bbox_too_large',
      { areaKm2: area, maxBboxAreaKm2: coverage.maxBboxAreaKm2 },
    );
  }
  const inferred = inferRegionFromBbox(bbox);
  const region = inferred;
  const mismatch = Boolean(requested && requested !== inferred);
  const row = coverage.regions[region];
  if (!row?.enabled) {
    throw badRequest(`region ${region} is not enabled for trees_detect`, 'region_not_enabled');
  }
  return {
    region,
    inferred: true,
    requested: requested ?? null,
    mismatch,
    cadastreSlug: row.cadastreSlug,
    cadastreWfsSlug: coverage.cadastreWfsSlug,
    cadastreWfsTypeName: coverage.cadastreWfsTypeName,
    roadsSlug: row.roadsSlug ?? null,
    roadsTypeName: row.roadsTypeName ?? null,
    imageryClass: row.orthoSlug ? 'official_ortho' : coverage.fallbackOrtho.imageryClass,
    ortho: row.orthoSlug
      ? { ...coverage.fallbackOrtho, imageryClass: 'official_ortho', provider: row.orthoSlug }
      : coverage.fallbackOrtho,
  };
}

export function loadTreesCoverage(): CoverageFile {
  return loadCoverageFile();
}
