CREATE TABLE "managed_anthropic_spend" (
    "requestId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "model" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "bookedMicros" INTEGER NOT NULL,
    "providerRequestId" TEXT,
    "settledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "managed_anthropic_spend_pkey" PRIMARY KEY ("requestId")
);

CREATE INDEX "managed_anthropic_spend_day_idx" ON "managed_anthropic_spend"("day");
