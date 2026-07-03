/*
  Warnings:

  - You are about to drop the column `embeddingVector` on the `index_chunks` table. All the data in the column will be lost.

*/
-- DropIndex
DROP INDEX "index_chunks_embeddingVector_idx";

-- AlterTable
ALTER TABLE "index_chunks" DROP COLUMN "embeddingVector";

-- CreateTable
CREATE TABLE "account_model_preferences" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "account_model_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "account_model_preferences_accountId_idx" ON "account_model_preferences"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "account_model_preferences_accountId_modelId_key" ON "account_model_preferences"("accountId", "modelId");

-- AddForeignKey
ALTER TABLE "account_model_preferences" ADD CONSTRAINT "account_model_preferences_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
