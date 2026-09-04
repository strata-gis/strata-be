export const TREES_PIPELINE_VERSION = 'trees.public_detect.v2';

export const TREE_REGION_SLUGS = [
  'valle-aosta',
  'piemonte',
  'liguria',
  'lombardia',
  'trentino-alto-adige',
  'veneto',
  'friuli-venezia-giulia',
  'emilia-romagna',
  'toscana',
  'umbria',
  'marche',
  'lazio',
  'abruzzo',
  'molise',
  'campania',
  'puglia',
  'basilicata',
  'calabria',
  'sicilia',
  'sardegna',
] as const;

export type TreeRegionSlug = (typeof TREE_REGION_SLUGS)[number];

export const TREES_QUALITY_LIMITS = [
  'height_m_est and dbh_cm_est are crown allometry, not field or LiDAR measurements',
  'species is not predicted',
  'Copernicus 30 m imagery is out of scope for street-scale detection',
  'false positives occur on large dark circular objects such as domes',
  'cadastral parcels may be misaligned with the current street layout',
  'basemap fallback imagery is less reliable than official regional orthophotos in dense centres',
  'some cadastral provinces may be missing from the AdE extract',
] as const;

export type TreesImageryClass = 'official_ortho' | 'basemap_fallback' | 'synthetic';
export type TreesConfidenceKind = 'placeholder' | 'deepforest_score';
export type TreesPrecisionClass = 'method_declared' | 'empirically_validated';

export interface TreesQuality {
  precisionClass: TreesPrecisionClass;
  confidenceKind: TreesConfidenceKind;
  imageryClass: TreesImageryClass;
  region: {
    slug: string;
    method: 'centroid_in_istat_polygon';
    inferred: boolean;
    requested: string | null;
    mismatch: boolean;
  };
  model: { name: string; version: string; checkpoint: string };
  imagery: {
    source: string;
    attribution: string;
    gsdCm: number | null;
    coveragePct: number;
    date: string | null;
  };
  filters: { minHeightM: number; minDbhCm: number; closedCanopyIou: number; roadBufferM: number };
  counts: {
    detected: number;
    privateExcluded: number;
    closedCanopyExcluded: number;
    belowThreshold: number;
    kept: number;
  };
  allometry: { heightFactor: number; dbhFactor: number; citation: string; estimate: true };
  limits: string[];
  contextIncomplete: boolean;
  pipelineVersion: string;
}

export function isTreeRegionSlug(value: string): value is TreeRegionSlug {
  return (TREE_REGION_SLUGS as readonly string[]).includes(value);
}

export function placeholderTreesQuality(input: {
  region: string;
  inferred: boolean;
  requested: string | null;
  mismatch: boolean;
  imageryClass: TreesImageryClass;
  imagerySource: string;
  imageryAttribution: string;
  counts?: TreesQuality['counts'];
  contextIncomplete?: boolean;
  confidenceKind?: TreesConfidenceKind;
}): TreesQuality {
  return {
    precisionClass: 'method_declared',
    confidenceKind: input.confidenceKind ?? 'placeholder',
    imageryClass: input.imageryClass,
    region: {
      slug: input.region,
      method: 'centroid_in_istat_polygon',
      inferred: input.inferred,
      requested: input.requested,
      mismatch: input.mismatch,
    },
    model: { name: 'deepforest', version: 'unwired-local-test', checkpoint: 'none' },
    imagery: {
      source: input.imagerySource,
      attribution: input.imageryAttribution,
      gsdCm: null,
      coveragePct: 100,
      date: null,
    },
    filters: { minHeightM: 6, minDbhCm: 45, closedCanopyIou: 0.35, roadBufferM: 1 },
    counts: input.counts ?? {
      detected: 2,
      privateExcluded: 0,
      closedCanopyExcluded: 0,
      belowThreshold: 0,
      kept: 2,
    },
    allometry: {
      heightFactor: 1.1,
      dbhFactor: 7,
      citation: 'McPherson EG, Peper PJ (2012) Urban tree growth modeling. Arboriculture & Urban Forestry 38(5): 172-180. Linear crown proxy; estimate only.',
      estimate: true,
    },
    limits: [...TREES_QUALITY_LIMITS],
    contextIncomplete: input.contextIncomplete ?? false,
    pipelineVersion: TREES_PIPELINE_VERSION,
  };
}
