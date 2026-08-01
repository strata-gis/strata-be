import { Type } from 'typebox';

export const EmbeddingsBody = Type.Object({
  texts: Type.Array(Type.String(), { minItems: 1, maxItems: 128 }),
  role: Type.Union([Type.Literal('query'), Type.Literal('passage')]),
});

export const EmbeddingsResponse = Type.Object({
  model: Type.String(),
  dimension: Type.Integer(),
  embeddings: Type.Array(Type.Array(Type.Number())),
});

export const WorkspaceParam = Type.Object({ ws: Type.String({ minLength: 1 }) });
export const FileParam = Type.Object({ ws: Type.String({ minLength: 1 }), fileId: Type.String({ minLength: 1 }) });

export const ChunkBody = Type.Object({
  contentOptIn: Type.Boolean({ description: 'Required per-ingest privacy opt-in; must be true' }),
  chunks: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, maxItems: 1024 }),
}, { additionalProperties: false });

export const ContextItem = Type.Object({
  sourceType: Type.Union([Type.Literal('layer'), Type.Literal('pdf'), Type.Literal('image'), Type.Literal('rule'), Type.Literal('skill'), Type.Literal('file')]),
  path: Type.Optional(Type.String()),
  layerId: Type.Optional(Type.String()),
  title: Type.Optional(Type.String()),
  mimeType: Type.Optional(Type.String()),
  text: Type.Optional(Type.String()),
  ocrText: Type.Optional(Type.String()),
  caption: Type.Optional(Type.String()),
  chunkIndex: Type.Optional(Type.Integer()),
  geometry: Type.Optional(Type.Unknown()),
  coordinates: Type.Optional(Type.Unknown()),
  datasourceUri: Type.Optional(Type.Unknown()),
  datasourceURI: Type.Optional(Type.Unknown()),
  wkt: Type.Optional(Type.Unknown()),
}, { additionalProperties: false });

export const ContextBody = Type.Object({
  contentOptIn: Type.Boolean({ description: 'Required per-ingest privacy opt-in; must be true' }),
  items: Type.Array(ContextItem, { minItems: 1, maxItems: 128 }),
}, { additionalProperties: false });

const FileFields = {
  title: Type.String({ minLength: 1, maxLength: 512 }),
  path: Type.Optional(Type.String({ maxLength: 1024 })),
  mimeType: Type.String({ minLength: 1, maxLength: 255 }),
  sourceType: Type.String({ minLength: 1, maxLength: 64 }),
  text: Type.String({ minLength: 1, maxLength: 1048576, description: 'Client-extracted text; no binary upload' }),
  contentOptIn: Type.Boolean({ description: 'Required per-ingest privacy opt-in; must be true' }),
  geometry: Type.Optional(Type.Unknown()),
  coordinates: Type.Optional(Type.Unknown()),
  datasourceUri: Type.Optional(Type.Unknown()),
  datasourceURI: Type.Optional(Type.Unknown()),
  wkt: Type.Optional(Type.Unknown()),
};

export const FileIngestBody = Type.Object(FileFields, { additionalProperties: false });
export const ChatPromoteBody = Type.Object({
  ...FileFields,
  chatSessionId: Type.Optional(Type.String({ maxLength: 255 })),
  chatMessageId: Type.Optional(Type.String({ maxLength: 255 })),
}, { additionalProperties: false });

export const JobSummary = Type.Object({
  id: Type.String(),
  type: Type.String(),
  status: Type.String(),
  error: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
});

export const IndexedFileResponse = Type.Object({
  id: Type.String(),
  title: Type.String(),
  path: Type.Union([Type.String(), Type.Null()]),
  mimeType: Type.String(),
  sourceType: Type.String(),
  source: Type.Union([Type.Literal('knowledge'), Type.Literal('chat_promote')]),
  contentHash: Type.String(),
  contentOptIn: Type.Boolean(),
  status: Type.String(),
  uploader: Type.Union([Type.Object({ id: Type.Union([Type.String(), Type.Null()]), email: Type.String() }), Type.Null()]),
  lastJob: Type.Union([JobSummary, Type.Null()]),
  createdAt: Type.String(),
  updatedAt: Type.String(),
});

export const FileAcceptedResponse = Type.Object({
  file: IndexedFileResponse,
  job: JobSummary,
});
export const FilesResponse = Type.Object({ items: Type.Array(IndexedFileResponse) });
export const PurgeAcceptedResponse = Type.Object({ status: Type.Literal('deleting'), jobId: Type.String() });
export const LegacyIngestResponse = Type.Record(Type.String(), Type.Unknown());

export const SearchBody = Type.Object({
  query: Type.String({ minLength: 1, maxLength: 8192 }),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
}, { additionalProperties: false });
export const SearchResponse = Type.Object({
  items: Type.Array(Type.Object({
    source_type: Type.String(),
    path: Type.Union([Type.String(), Type.Null()]),
    layer_id: Type.Union([Type.String(), Type.Null()]),
    chunk_index: Type.Integer(),
    score: Type.Number(),
    text: Type.String(),
    file_id: Type.String(),
    title: Type.String(),
    source: Type.String(),
  })),
});
export const IndexStatusResponse = Type.Object({
  vectorStore: Type.Union([Type.Literal('chroma'), Type.Literal('pgvector')]),
  fileCount: Type.Integer(),
  chunkCount: Type.Integer(),
  chunks: Type.Integer(),
  dimension: Type.Integer(),
  jobs: Type.Object({ pending: Type.Integer(), running: Type.Integer(), done: Type.Integer(), failed: Type.Integer() }),
});
