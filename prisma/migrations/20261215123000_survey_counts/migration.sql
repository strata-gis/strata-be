-- One counter per combination, no per-response rows or precise timestamps.
CREATE TABLE "survey_counts" (
    "week" DATE NOT NULL,
    "channel" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "usage" TEXT NOT NULL,
    "barrier" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATE NOT NULL,
    "updatedAt" DATE NOT NULL,
    CONSTRAINT "survey_counts_pkey" PRIMARY KEY ("week", "channel", "period", "stage", "usage", "barrier"),
    CONSTRAINT "survey_counts_dates" CHECK ("createdAt" = "week" AND "updatedAt" = "week" AND EXTRACT(ISODOW FROM "week") = 1)
);
-- Only the backend database owner accesses these counters, never Supabase public clients.
ALTER TABLE "survey_counts" ENABLE ROW LEVEL SECURITY;
