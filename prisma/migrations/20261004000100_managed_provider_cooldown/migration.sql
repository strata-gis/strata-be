CREATE TABLE "ManagedProviderCooldown" (
    "key" TEXT NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,
    "limitSource" TEXT,
    "reason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ManagedProviderCooldown_pkey" PRIMARY KEY ("key")
);
