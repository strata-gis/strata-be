ALTER TABLE "data_source_endpoints" ADD COLUMN "healthReason" TEXT;
CREATE TABLE "catalog_queries" (
  "key" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "workspaceId" TEXT, "endpointId" TEXT NOT NULL,
  "input" JSONB NOT NULL, "status" TEXT NOT NULL DEFAULT 'PENDING', "nextRequest" JSONB,
  "leaseToken" TEXT, "leaseUntil" TIMESTAMP(3), "expiresAt" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0, "pageCount" INTEGER NOT NULL DEFAULT 0,
  "recordCount" INTEGER NOT NULL DEFAULT 0, "error" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "catalog_queries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "catalog_queries_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "data_source_endpoints"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "catalog_queries_userId_workspaceId_endpointId_idx" ON "catalog_queries"("userId", "workspaceId", "endpointId");
CREATE INDEX "catalog_queries_expiresAt_idx" ON "catalog_queries"("expiresAt");
CREATE TABLE "catalog_query_records" (
  "queryKey" TEXT NOT NULL, "recordId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("queryKey", "recordId"),
  CONSTRAINT "catalog_query_records_queryKey_fkey" FOREIGN KEY ("queryKey") REFERENCES "catalog_queries"("key") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "catalog_query_records_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "catalog_records"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "catalog_query_records_recordId_idx" ON "catalog_query_records"("recordId");
