-- 20260706161508_add_pricing_sync_infra dropped index_chunks_embeddingVector_idx: prisma migrate dev
-- regenerates that DROP because the ivfflat index on the Unsupported("vector") column is invisible to
-- schema.prisma (same drift as 20260702231344, first restored in 20260703110000). vectorSearch in
-- index.repository depends on it — restore it and re-check every generated migration for this DROP.

CREATE INDEX IF NOT EXISTS "index_chunks_embeddingVector_idx"
  ON "index_chunks"
  USING ivfflat ("embeddingVector" vector_cosine_ops)
  WITH (lists = 100);
