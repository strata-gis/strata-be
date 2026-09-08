CREATE TABLE "catalog_harvests" (
  "endpointId" TEXT PRIMARY KEY REFERENCES "data_source_endpoints"("id") ON DELETE CASCADE,
  "status" TEXT NOT NULL DEFAULT 'PENDING', "leaseUntil" TIMESTAMP(3), "expiresAt" TIMESTAMP(3),
  "etag" TEXT, "lastModified" TEXT, "recordCount" INTEGER NOT NULL DEFAULT 0,
  "pageCount" INTEGER NOT NULL DEFAULT 0, "error" TEXT, "updatedAt" TIMESTAMP(3) NOT NULL
);
