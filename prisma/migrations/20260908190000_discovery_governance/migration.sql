-- Dataset identifiers are scoped to the actual endpoint, never to a source slug.
ALTER TABLE catalog_records ADD COLUMN "identityKey" TEXT;
UPDATE catalog_records SET "identityKey" = encode(sha256(convert_to("dataSourceId" || '|' || coalesce("dataSourceEndpointId", '') || '|' || "externalId", 'UTF8')), 'hex');
ALTER TABLE catalog_records ALTER COLUMN "identityKey" SET NOT NULL;
CREATE UNIQUE INDEX "catalog_records_identityKey_key" ON catalog_records("identityKey");
CREATE INDEX "catalog_records_dataSourceId_externalId_idx" ON catalog_records("dataSourceId", "externalId");
CREATE FUNCTION discovery_catalog_identity() RETURNS trigger AS $$
BEGIN
  NEW."identityKey" := encode(sha256(convert_to(NEW."dataSourceId" || '|' || coalesce(NEW."dataSourceEndpointId", '') || '|' || NEW."externalId", 'UTF8')), 'hex');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER discovery_catalog_identity_before_write BEFORE INSERT OR UPDATE ON catalog_records
FOR EACH ROW EXECUTE FUNCTION discovery_catalog_identity();
-- Keep retention for kits produced by the old worker as well as the selected-run worker.
INSERT INTO discovery_objects (path, "runId", kind, sha256, "sizeBytes", "expiresAt")
SELECT "storagePath", id, 'kit', sha256, "sizeBytes", "expiresAt" FROM discovery_runs
WHERE "storagePath" IS NOT NULL AND sha256 IS NOT NULL AND "sizeBytes" IS NOT NULL AND "expiresAt" IS NOT NULL
ON CONFLICT (path) DO NOTHING;
