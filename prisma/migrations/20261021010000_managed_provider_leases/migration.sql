-- Additive in-flight slots for the shared managed provider credential.
CREATE TABLE "managed_provider_leases" (
    "key" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "modelClass" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "managed_provider_leases_pkey" PRIMARY KEY ("requestId")
);

CREATE INDEX "managed_provider_leases_key_modelClass_expiresAt_idx"
    ON "managed_provider_leases"("key", "modelClass", "expiresAt");
