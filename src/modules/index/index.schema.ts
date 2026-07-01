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

export const WorkspaceParam = Type.Object({ ws: Type.String() });

export const ChunkBody = Type.Object({
  chunks: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1 }),
});

export const ChunkResponse = Type.Object({ upserted: Type.Integer(), queued: Type.Optional(Type.Integer()) });
export const ContextItem = Type.Object({
  sourceType: Type.Union([
    Type.Literal('layer'),
    Type.Literal('pdf'),
    Type.Literal('image'),
    Type.Literal('rule'),
    Type.Literal('skill'),
  ]),
  path: Type.Optional(Type.String()),
  layerId: Type.Optional(Type.String()),
  title: Type.Optional(Type.String()),
  mimeType: Type.Optional(Type.String()),
  text: Type.Optional(Type.String()),
  ocrText: Type.Optional(Type.String()),
  caption: Type.Optional(Type.String()),
  chunkIndex: Type.Optional(Type.Integer()),
});
export const ContextBody = Type.Object({
  contentOptIn: Type.Boolean(),
  items: Type.Array(ContextItem, { minItems: 1, maxItems: 128 }),
});
export const SearchBody = Type.Object({ query: Type.String(), limit: Type.Optional(Type.Integer()) });
export const SearchResponse = Type.Object({ items: Type.Array(Type.Record(Type.String(), Type.Unknown())) });
export const IndexStatusResponse = Type.Object({ chunks: Type.Integer(), dimension: Type.Integer() });
