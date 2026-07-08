import { Type } from 'typebox';

/** Save mode. HEAVY (project + bundled data via multipart) is reserved for a later phase. */
const ProjectSaveMode = Type.Union([Type.Literal('LIGHT'), Type.Literal('HEAVY')]);
const ProjectUploadState = Type.Union([
  Type.Literal('PENDING'),
  Type.Literal('COMMITTED'),
  Type.Literal('EXPIRED'),
]);

/**
 * A layer "card" — metadata only. Geometry/coordinate keys are pinned to `Never` so the desktop
 * cannot smuggle raw spatial data into the cloud store (mirrors the workspaces session-sync guard).
 */
export const LayerCard = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 512 }),
    crs: Type.Optional(Type.String({ maxLength: 128 })),
    extent: Type.Optional(Type.String({ maxLength: 256 })),
    fieldCount: Type.Optional(Type.Integer({ minimum: 0 })),
    sourceType: Type.Optional(Type.String({ maxLength: 64 })),
    geometry: Type.Optional(Type.Never()),
    coordinates: Type.Optional(Type.Never()),
    features: Type.Optional(Type.Never()),
    wkt: Type.Optional(Type.Never()),
    geojson: Type.Optional(Type.Never()),
  },
  { additionalProperties: false },
);

export const ProjectParams = Type.Object({ id: Type.String({ minLength: 1 }) });
export const ProjectVersionParams = Type.Object({
  id: Type.String({ minLength: 1 }),
  versionId: Type.String({ minLength: 1 }),
});

export const CreateProjectBody = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 256 }),
    workspaceId: Type.Optional(Type.String({ minLength: 1 })),
    fingerprint: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  },
  { additionalProperties: false },
);

export const CreateVersionBody = Type.Object(
  {
    sizeBytes: Type.Integer({ minimum: 1 }),
    contentHash: Type.String({ minLength: 8, maxLength: 128 }),
    mode: Type.Optional(ProjectSaveMode),
    bundledLayers: Type.Optional(Type.Array(LayerCard, { maxItems: 10000 })),
  },
  { additionalProperties: false },
);

export const VersionSummary = Type.Object({
  id: Type.String(),
  version: Type.Integer(),
  sizeBytes: Type.Integer(),
  contentHash: Type.String(),
  mode: ProjectSaveMode,
  uploadState: ProjectUploadState,
  createdAt: Type.String(),
  committedAt: Type.Union([Type.String(), Type.Null()]),
});

export const ProjectResponse = Type.Object({
  id: Type.String(),
  name: Type.String(),
  workspaceId: Type.Union([Type.String(), Type.Null()]),
  fingerprint: Type.Union([Type.String(), Type.Null()]),
  currentVersion: Type.Union([VersionSummary, Type.Null()]),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});

export const ProjectsResponse = Type.Object({ items: Type.Array(ProjectResponse) });
export const VersionsResponse = Type.Object({ items: Type.Array(VersionSummary) });

const SignedUploadSchema = Type.Object({
  url: Type.String(),
  method: Type.Literal('PUT'),
  headers: Type.Record(Type.String(), Type.String()),
  expiresAt: Type.String(),
});

export const CreateVersionResponse = Type.Object({
  version: VersionSummary,
  upload: SignedUploadSchema,
});

export const CompleteVersionResponse = Type.Object({
  project: ProjectResponse,
  version: VersionSummary,
});

export const DownloadResponse = Type.Object({
  url: Type.String(),
  expiresAt: Type.String(),
  version: Type.Integer(),
});

export const DeleteProjectResponse = Type.Object({ success: Type.Boolean() });
