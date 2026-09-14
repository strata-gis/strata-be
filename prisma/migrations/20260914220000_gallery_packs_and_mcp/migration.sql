-- Gallery plugin packs and curated MCP connector registry.

CREATE TYPE "McpTransport" AS ENUM ('builtin', 'http');
CREATE TYPE "McpScanStatus" AS ENUM ('pending', 'passed', 'blocked');

CREATE TABLE "gallery_plugin_packs" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "skillSlugs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ruleSlugs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "connectors" JSONB NOT NULL DEFAULT '[]',
    "source" JSONB NOT NULL,
    "license" TEXT NOT NULL,
    "attribution" TEXT NOT NULL,
    "trustLevel" "GalleryTrustLevel" NOT NULL DEFAULT 'CURATED',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "contentHash" TEXT NOT NULL,
    "seedPath" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "gallery_plugin_packs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "gallery_plugin_packs_slug_key" ON "gallery_plugin_packs"("slug");
CREATE UNIQUE INDEX "gallery_plugin_packs_seedPath_key" ON "gallery_plugin_packs"("seedPath");
CREATE INDEX "gallery_plugin_packs_enabled_category_idx" ON "gallery_plugin_packs"("enabled", "category");

CREATE TABLE "mcp_servers" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "transport" "McpTransport" NOT NULL,
    "versionPin" TEXT NOT NULL,
    "mutating" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "scanStatus" "McpScanStatus" NOT NULL DEFAULT 'passed',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mcp_servers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mcp_servers_slug_key" ON "mcp_servers"("slug");

CREATE TABLE "user_mcp_servers" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "user_mcp_servers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_mcp_servers_userId_serverId_key" ON "user_mcp_servers"("userId", "serverId");
CREATE INDEX "user_mcp_servers_userId_idx" ON "user_mcp_servers"("userId");

ALTER TABLE "user_mcp_servers" ADD CONSTRAINT "user_mcp_servers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_mcp_servers" ADD CONSTRAINT "user_mcp_servers_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "mcp_servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
