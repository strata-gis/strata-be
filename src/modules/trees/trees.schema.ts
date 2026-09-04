import { Type } from 'typebox';
import { ManagedToolContext } from '../search/search.schema.js';
import { TREE_REGION_SLUGS } from './trees.quality.js';

const regionLiterals = TREE_REGION_SLUGS.map((slug) => Type.Literal(slug));
const Region = Type.Union(regionLiterals as typeof regionLiterals & { 0: (typeof regionLiterals)[0]; 1: (typeof regionLiterals)[1] });

export const TreesDetectBody = Type.Intersect([
  Type.Object({
    bbox: Type.Tuple([
      Type.Number({ minimum: -180, maximum: 180 }),
      Type.Number({ minimum: -90, maximum: 90 }),
      Type.Number({ minimum: -180, maximum: 180 }),
      Type.Number({ minimum: -90, maximum: 90 }),
    ]),
    region: Type.Optional(Region),
    format: Type.Literal('geojson'),
  }),
  ManagedToolContext,
]);

export const TreesDetectResponse = Type.Object({
  id: Type.String(),
  status: Type.String(),
  format: Type.Literal('geojson'),
  region: Type.String(),
  createdAt: Type.String(),
});

export const TreesQuality = Type.Object({
  precisionClass: Type.Union([Type.Literal('method_declared'), Type.Literal('empirically_validated')]),
  confidenceKind: Type.Union([Type.Literal('placeholder'), Type.Literal('deepforest_score')]),
  imageryClass: Type.Union([
    Type.Literal('official_ortho'),
    Type.Literal('basemap_fallback'),
    Type.Literal('synthetic'),
  ]),
  region: Type.Object({
    slug: Type.String(),
    method: Type.Literal('centroid_in_istat_polygon'),
    inferred: Type.Boolean(),
    requested: Type.Union([Type.String(), Type.Null()]),
    mismatch: Type.Boolean(),
  }),
  model: Type.Object({
    name: Type.String(),
    version: Type.String(),
    checkpoint: Type.String(),
  }),
  imagery: Type.Object({
    source: Type.String(),
    attribution: Type.String(),
    gsdCm: Type.Union([Type.Number(), Type.Null()]),
    coveragePct: Type.Number(),
    date: Type.Union([Type.String(), Type.Null()]),
  }),
  filters: Type.Object({
    minHeightM: Type.Number(),
    minDbhCm: Type.Number(),
    closedCanopyIou: Type.Number(),
    roadBufferM: Type.Number(),
  }),
  counts: Type.Object({
    detected: Type.Integer(),
    privateExcluded: Type.Integer(),
    closedCanopyExcluded: Type.Integer(),
    belowThreshold: Type.Integer(),
    kept: Type.Integer(),
  }),
  allometry: Type.Object({
    heightFactor: Type.Number(),
    dbhFactor: Type.Number(),
    citation: Type.String(),
    estimate: Type.Literal(true),
  }),
  limits: Type.Array(Type.String()),
  contextIncomplete: Type.Boolean(),
  pipelineVersion: Type.String(),
});

export const TreesJobResponse = Type.Object({
  id: Type.String(),
  status: Type.String(),
  error: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
  finishedAt: Type.Union([Type.String(), Type.Null()]),
  artifact: Type.Union([
    Type.Object({
      id: Type.String(),
      format: Type.String(),
      sizeBytes: Type.String(),
      sha256: Type.String(),
      version: Type.Integer(),
      expiresAt: Type.String(),
      createdAt: Type.String(),
      downloadUrl: Type.String(),
    }),
    Type.Null(),
  ]),
  provenance: Type.Object({
    sourceId: Type.String(),
    endpointId: Type.String(),
    sourceName: Type.String(),
    serviceUri: Type.String(),
    license: Type.String(),
    attribution: Type.String(),
    trustLevel: Type.String(),
  }),
  quality: Type.Union([TreesQuality, Type.Null()]),
});

export const TreesIdParams = Type.Object({ id: Type.String({ minLength: 1 }) });
