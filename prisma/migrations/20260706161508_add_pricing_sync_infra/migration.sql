-- DropIndex
DROP INDEX "index_chunks_embeddingVector_idx";

-- AlterTable
ALTER TABLE "model_prices" ADD COLUMN     "category" TEXT,
ADD COLUMN     "syncedAt" TIMESTAMP(3),
ADD COLUMN     "tierMin" "Tier",
ADD COLUMN     "upstreamUsdPer1mInput" DOUBLE PRECISION,
ADD COLUMN     "upstreamUsdPer1mOutput" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "pricing_config" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pricing_config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pricing_sync_runs" (
    "id" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "modelsUpdated" INTEGER NOT NULL DEFAULT 0,
    "modelsSkipped" INTEGER NOT NULL DEFAULT 0,
    "errors" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pricing_sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool_prices" (
    "id" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tool_prices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pricing_config_key_key" ON "pricing_config"("key");

-- CreateIndex
CREATE INDEX "pricing_sync_runs_startedAt_idx" ON "pricing_sync_runs"("startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "tool_prices_toolName_key" ON "tool_prices"("toolName");
