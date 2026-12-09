CREATE TABLE "site_download_events" (
    "id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "source" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "site_download_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "site_download_events_day_source_platform_key" ON "site_download_events"("day", "source", "platform");
