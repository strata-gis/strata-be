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
export const SearchBody = Type.Object({ query: Type.String(), limit: Type.Optional(Type.Integer()) });
export const SearchResponse = Type.Object({ items: Type.Array(Type.Record(Type.String(), Type.Unknown())) });
export const IndexStatusResponse = Type.Object({ chunks: Type.Integer(), dimension: Type.Integer() });
