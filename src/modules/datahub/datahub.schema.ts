import { Type } from 'typebox';
import { CatalogSearchBody, CatalogSearchResponse, ManagedToolContext } from '../search/search.schema.js';

const NullableString = Type.Union([Type.String(), Type.Null()]);
const Endpoint = Type.Object({
  id: Type.String(),
  dataSourceId: Type.String(),
  protocol: Type.String(),
  url: Type.String(),
  version: NullableString,
  healthStatus: Type.String(),
  lastCheckedAt: NullableString,
  createdAt: Type.String(),
  updatedAt: Type.String(),
});

const Source = Type.Object({
  id: Type.String(),
  slug: Type.String(),
  name: Type.String(),
  kind: Type.String(),
  territory: Type.String(),
  license: Type.String(),
  attribution: Type.String(),
  trustLevel: Type.String(),
  enabled: Type.Boolean(),
  endpoints: Type.Array(Endpoint),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});

export const DataHubSourcesResponse = Type.Object({ items: Type.Array(Source) });
export const DataHubSearchBody = Type.Intersect([
  CatalogSearchBody,
  Type.Object({ limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })) }),
]);
export const DataHubSearchResponse = CatalogSearchResponse;

export const DataHubExtractBody = Type.Intersect([
  Type.Object({
    endpointId: Type.String({ minLength: 1 }),
    catalogRecordId: Type.Optional(Type.String({ minLength: 1 })),
    typeName: Type.String({ minLength: 1, maxLength: 300 }),
    bbox: Type.Tuple([
      Type.Number({ minimum: -180, maximum: 180 }),
      Type.Number({ minimum: -90, maximum: 90 }),
      Type.Number({ minimum: -180, maximum: 180 }),
      Type.Number({ minimum: -90, maximum: 90 }),
    ]),
    format: Type.Union([Type.Literal('geojson'), Type.Literal('zip')]),
  }),
  ManagedToolContext,
]);

export const DataHubExtractResponse = Type.Object({
  id: Type.String(),
  status: Type.String(),
  format: Type.Union([Type.Literal('geojson'), Type.Literal('zip')]),
  createdAt: Type.String(),
});

export const DataHubIdParams = Type.Object({ id: Type.String({ minLength: 1 }) });
/** State of a Data Hub or trees job after a cancel request. */
export const DataJobCancelResponse = Type.Object({ id: Type.String(), status: Type.String() });
export const DataHubArtifactsQuery = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
});

const Artifact = Type.Object({
  id: Type.String(),
  format: Type.String(),
  sizeBytes: Type.String(),
  sha256: Type.String(),
  version: Type.Integer(),
  expiresAt: Type.String(),
  createdAt: Type.String(),
  downloadUrl: Type.String(),
});

export const DataHubJobResponse = Type.Object({
  id: Type.String(),
  status: Type.String(),
  error: NullableString,
  createdAt: Type.String(),
  finishedAt: NullableString,
  artifact: Type.Union([Artifact, Type.Null()]),
  provenance: Type.Object({
    sourceId: Type.String(),
    endpointId: Type.String(),
    sourceName: Type.String(),
    serviceUri: Type.String(),
    license: Type.String(),
    attribution: Type.String(),
    trustLevel: Type.String(),
  }),
});
export const DataHubArtifactsResponse = Type.Object({ items: Type.Array(Artifact) });
export const DataHubDownloadQuery = Type.Object({
  path: Type.String({ minLength: 1 }),
  expires: Type.Integer(),
  token: Type.String({ minLength: 1 }),
});
