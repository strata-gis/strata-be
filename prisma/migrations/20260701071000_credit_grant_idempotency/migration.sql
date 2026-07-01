-- Guarantees idempotent credit grants for Stripe invoices and monthly grants even if Cloud Tasks
-- retries race concurrently. Partial index keeps normal ledger rows unrestricted.
CREATE UNIQUE INDEX "credit_ledger_grant_ref_unique"
  ON "credit_ledger" ("accountId", "refType", "refId")
  WHERE "type" = 'GRANT' AND "refType" IS NOT NULL AND "refId" IS NOT NULL;
