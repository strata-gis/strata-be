-- Restore pgvector column dropped accidentally in account_model_preferences migration.
-- Index repository uses embeddingVector for upsert + vectorSearch; Float[] embedding is the portable copy.

CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE "index_chunks"
  ADD COLUMN IF NOT EXISTS "embeddingVector" vector(384);

CREATE INDEX IF NOT EXISTS "index_chunks_embeddingVector_idx"
  ON "index_chunks"
  USING ivfflat ("embeddingVector" vector_cosine_ops)
  WITH (lists = 100);
