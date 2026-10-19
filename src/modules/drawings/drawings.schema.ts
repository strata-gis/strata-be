import { Type } from 'typebox';
import { errorResponses } from '../../core/schemas.js';

const DrawingStatus = Type.Union([
  Type.Literal('pending_upload'),
  Type.Literal('queued'),
  Type.Literal('running'),
  Type.Literal('done'),
  Type.Literal('failed'),
]);

const DrawingKind = Type.Union([
  Type.Literal('unknown'),
  Type.Literal('vector'),
  Type.Literal('raster'),
]);

const DownloadFormat = Type.Union([Type.Literal('dxf'), Type.Literal('dwg'), Type.Literal('dwf')]);

export const DrawingParams = Type.Object({
  id: Type.String({ minLength: 1 }),
});

export const DrawingIdParams = Type.Object({
  id: Type.String({ minLength: 1 }),
  drawingId: Type.String({ minLength: 1 }),
});

export const DrawingCreateBody = Type.Object({
  filename: Type.String({ minLength: 1, maxLength: 180 }),
  sizeBytes: Type.Integer({ minimum: 1 }),
  contentHash: Type.String({ minLength: 7, maxLength: 80 }),
}, { additionalProperties: false });

const SignedUpload = Type.Object({
  url: Type.String(),
  method: Type.Literal('PUT'),
  headers: Type.Record(Type.String(), Type.String()),
  expiresAt: Type.String(),
});

export const DrawingCreateResponse = Type.Object({
  id: Type.String(),
  filename: Type.String(),
  status: DrawingStatus,
  upload: SignedUpload,
});

export const DrawingRow = Type.Object({
  id: Type.String(),
  filename: Type.String(),
  status: DrawingStatus,
  kind: DrawingKind,
  pageCount: Type.Integer(),
  entityCount: Type.Integer(),
  error: Type.Union([Type.String(), Type.Null()]),
  downloadFormat: DownloadFormat,
  pagePreviewUrl: Type.Union([Type.String(), Type.Null()]),
  drawingPreviewUrl: Type.Union([Type.String(), Type.Null()]),
  downloadUrl: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
});

export const DrawingListResponse = Type.Object({
  items: Type.Array(DrawingRow),
});

export const DrawingCompleteResponse = Type.Object({
  id: Type.String(),
  status: DrawingStatus,
});

export const drawingErrorResponses = errorResponses;
