-- CONTRACT phase: run only after all API/worker instances use identityKey.
-- Until then the old unique index continues to support the previous Prisma client.
DROP INDEX "catalog_records_dataSourceId_externalId_key";
