-- NOTE: prisma migrate dev also generated `DROP INDEX "index_chunks_embeddingVector_idx"` here.
-- That is spurious drift, not an intended change: the ivfflat index on the Unsupported("vector")
-- column is invisible to schema.prisma (see 20260707000000_restore_index_pgvector_after_pricing_sync).
-- Removed it — re-check every generated migration for this DROP.

-- AlterTable
ALTER TABLE "chat_sessions" ALTER COLUMN "contentOptIn" SET DEFAULT true;
