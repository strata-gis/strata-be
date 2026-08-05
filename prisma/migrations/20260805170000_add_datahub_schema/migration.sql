-- Data Hub MVP: curated sources, endpoints, cached catalog records, asynchronous
-- extraction jobs, and versioned download artifacts. This migration is intentionally
-- review-only here and must be applied through the normal deployment pipeline.

CREATE TYPE "DataSourceTrustLevel" AS ENUM ('OFFICIAL', 'CURATED', 'COMMUNITY');
CREATE TYPE "DataEndpointProtocol" AS ENUM ('WFS', 'WMS', 'ATOM', 'HTTP', 'CKAN', 'CSW', 'STAC', 'OGC_API_RECORDS');
CREATE TYPE "DataEndpointHealth" AS ENUM ('UNKNOWN', 'HEALTHY', 'DEGRADED', 'UNAVAILABLE');
CREATE TYPE "DataJobKind" AS ENUM ('AOI_EXTRACT', 'REFRESH');
CREATE TYPE "DataJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');
CREATE TYPE "DataArtifactFormat" AS ENUM ('GEOJSON');

CREATE TABLE "data_sources" (
  "id" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "territory" TEXT NOT NULL,
  "license" TEXT NOT NULL,
  "attribution" TEXT NOT NULL,
  "trustLevel" "DataSourceTrustLevel" NOT NULL DEFAULT 'CURATED',
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "data_sources_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "data_source_endpoints" (
  "id" TEXT NOT NULL,
  "dataSourceId" TEXT NOT NULL,
  "protocol" "DataEndpointProtocol" NOT NULL,
  "url" TEXT NOT NULL,
  "version" TEXT,
  "healthStatus" "DataEndpointHealth" NOT NULL DEFAULT 'UNKNOWN',
  "lastCheckedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "data_source_endpoints_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "catalog_records" (
  "id" TEXT NOT NULL,
  "dataSourceId" TEXT NOT NULL,
  "dataSourceEndpointId" TEXT,
  "externalId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "keywords" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "format" TEXT,
  "serviceUri" TEXT,
  "downloadUrl" TEXT,
  "bbox" JSONB,
  "metadata" JSONB,
  "harvestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "catalog_records_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "data_jobs" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "catalogRecordId" TEXT,
  "dataSourceEndpointId" TEXT NOT NULL,
  "kind" "DataJobKind" NOT NULL,
  "status" "DataJobStatus" NOT NULL DEFAULT 'QUEUED',
  "format" "DataArtifactFormat" NOT NULL DEFAULT 'GEOJSON',
  "bbox" JSONB NOT NULL,
  "creditHoldId" TEXT,
  "error" TEXT,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "data_jobs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "download_artifacts" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "dataJobId" TEXT NOT NULL,
  "storagePath" TEXT NOT NULL,
  "format" "DataArtifactFormat" NOT NULL DEFAULT 'GEOJSON',
  "sizeBytes" BIGINT NOT NULL,
  "sha256" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "previousVersionId" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "download_artifacts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "data_sources_slug_key" ON "data_sources"("slug");
CREATE INDEX "data_sources_enabled_trustLevel_idx" ON "data_sources"("enabled", "trustLevel");
CREATE INDEX "data_sources_territory_idx" ON "data_sources"("territory");
CREATE UNIQUE INDEX "data_source_endpoints_dataSourceId_protocol_url_key" ON "data_source_endpoints"("dataSourceId", "protocol", "url");
CREATE INDEX "data_source_endpoints_protocol_healthStatus_idx" ON "data_source_endpoints"("protocol", "healthStatus");
CREATE UNIQUE INDEX "catalog_records_dataSourceId_externalId_key" ON "catalog_records"("dataSourceId", "externalId");
CREATE INDEX "catalog_records_dataSourceId_title_idx" ON "catalog_records"("dataSourceId", "title");
CREATE INDEX "catalog_records_expiresAt_idx" ON "catalog_records"("expiresAt");
CREATE UNIQUE INDEX "data_jobs_creditHoldId_key" ON "data_jobs"("creditHoldId");
CREATE INDEX "data_jobs_userId_status_createdAt_idx" ON "data_jobs"("userId", "status", "createdAt");
CREATE INDEX "data_jobs_dataSourceEndpointId_createdAt_idx" ON "data_jobs"("dataSourceEndpointId", "createdAt");
CREATE UNIQUE INDEX "download_artifacts_storagePath_key" ON "download_artifacts"("storagePath");
CREATE UNIQUE INDEX "download_artifacts_dataJobId_version_key" ON "download_artifacts"("dataJobId", "version");
CREATE INDEX "download_artifacts_userId_createdAt_idx" ON "download_artifacts"("userId", "createdAt");
CREATE INDEX "download_artifacts_expiresAt_idx" ON "download_artifacts"("expiresAt");
CREATE INDEX "download_artifacts_previousVersionId_idx" ON "download_artifacts"("previousVersionId");

ALTER TABLE "data_source_endpoints" ADD CONSTRAINT "data_source_endpoints_dataSourceId_fkey"
  FOREIGN KEY ("dataSourceId") REFERENCES "data_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "catalog_records" ADD CONSTRAINT "catalog_records_dataSourceId_fkey"
  FOREIGN KEY ("dataSourceId") REFERENCES "data_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "catalog_records" ADD CONSTRAINT "catalog_records_dataSourceEndpointId_fkey"
  FOREIGN KEY ("dataSourceEndpointId") REFERENCES "data_source_endpoints"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "data_jobs" ADD CONSTRAINT "data_jobs_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "data_jobs" ADD CONSTRAINT "data_jobs_catalogRecordId_fkey"
  FOREIGN KEY ("catalogRecordId") REFERENCES "catalog_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "data_jobs" ADD CONSTRAINT "data_jobs_dataSourceEndpointId_fkey"
  FOREIGN KEY ("dataSourceEndpointId") REFERENCES "data_source_endpoints"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "data_jobs" ADD CONSTRAINT "data_jobs_creditHoldId_fkey"
  FOREIGN KEY ("creditHoldId") REFERENCES "credit_holds"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "download_artifacts" ADD CONSTRAINT "download_artifacts_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "download_artifacts" ADD CONSTRAINT "download_artifacts_dataJobId_fkey"
  FOREIGN KEY ("dataJobId") REFERENCES "data_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "download_artifacts" ADD CONSTRAINT "download_artifacts_previousVersionId_fkey"
  FOREIGN KEY ("previousVersionId") REFERENCES "download_artifacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
