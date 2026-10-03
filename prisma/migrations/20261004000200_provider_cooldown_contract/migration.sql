-- This table was introduced in the preceding migration; no customer rows are changed.
ALTER TABLE "ManagedProviderCooldown" RENAME TO "managed_provider_cooldowns";
ALTER TABLE "managed_provider_cooldowns" ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
