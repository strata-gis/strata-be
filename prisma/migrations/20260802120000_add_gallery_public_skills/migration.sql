-- Add the account-level staff role used by curated gallery mutations.
CREATE TYPE "UserRole" AS ENUM ('USER', 'STAFF', 'ADMIN');
ALTER TABLE "users" ADD COLUMN "role" "UserRole" NOT NULL DEFAULT 'USER';

CREATE TYPE "GalleryTrustLevel" AS ENUM ('CURATED', 'VERIFIED');

CREATE TABLE "gallery_skills" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "source" JSONB NOT NULL,
    "license" TEXT NOT NULL,
    "attribution" TEXT NOT NULL,
    "trustLevel" "GalleryTrustLevel" NOT NULL DEFAULT 'CURATED',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "contentHash" TEXT NOT NULL,
    "seedPath" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "gallery_skills_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "gallery_rules" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "globs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "alwaysApply" BOOLEAN NOT NULL DEFAULT true,
    "source" JSONB NOT NULL,
    "license" TEXT NOT NULL,
    "attribution" TEXT NOT NULL,
    "trustLevel" "GalleryTrustLevel" NOT NULL DEFAULT 'CURATED',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "contentHash" TEXT NOT NULL,
    "seedPath" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "gallery_rules_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "gallery_skills_slug_key" ON "gallery_skills"("slug");
CREATE UNIQUE INDEX "gallery_skills_seedPath_key" ON "gallery_skills"("seedPath");
CREATE INDEX "gallery_skills_enabled_category_idx" ON "gallery_skills"("enabled", "category");
CREATE UNIQUE INDEX "gallery_rules_slug_key" ON "gallery_rules"("slug");
CREATE UNIQUE INDEX "gallery_rules_seedPath_key" ON "gallery_rules"("seedPath");
CREATE INDEX "gallery_rules_enabled_category_idx" ON "gallery_rules"("enabled", "category");
