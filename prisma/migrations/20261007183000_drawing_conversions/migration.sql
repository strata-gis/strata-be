-- PDF to DXF sheets stored on an existing workspace folder.

CREATE TYPE "DrawingStatus" AS ENUM ('PENDING_UPLOAD', 'QUEUED', 'RUNNING', 'DONE', 'FAILED');

CREATE TYPE "DrawingKind" AS ENUM ('UNKNOWN', 'VECTOR', 'RASTER');

CREATE TABLE "drawing_conversions" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "status" "DrawingStatus" NOT NULL DEFAULT 'PENDING_UPLOAD',
    "kind" "DrawingKind" NOT NULL DEFAULT 'UNKNOWN',
    "pageCount" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "inputKey" TEXT NOT NULL,
    "inputBytes" INTEGER NOT NULL,
    "inputSha256" TEXT NOT NULL,
    "outputKey" TEXT,
    "pagePreviewKey" TEXT,
    "drawingPreviewKey" TEXT,
    "downloadFormat" TEXT NOT NULL DEFAULT 'dxf',
    "entityCount" INTEGER NOT NULL DEFAULT 0,
    "creditHoldId" TEXT,
    "expiresAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "drawing_conversions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "drawing_conversions_inputKey_key" ON "drawing_conversions"("inputKey");

CREATE UNIQUE INDEX "drawing_conversions_creditHoldId_key" ON "drawing_conversions"("creditHoldId");

CREATE INDEX "drawing_conversions_workspaceId_createdAt_idx" ON "drawing_conversions"("workspaceId", "createdAt");

CREATE INDEX "drawing_conversions_userId_status_idx" ON "drawing_conversions"("userId", "status");

ALTER TABLE "drawing_conversions" ADD CONSTRAINT "drawing_conversions_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "drawing_conversions" ADD CONSTRAINT "drawing_conversions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "drawing_conversions" ADD CONSTRAINT "drawing_conversions_creditHoldId_fkey" FOREIGN KEY ("creditHoldId") REFERENCES "credit_holds"("id") ON DELETE SET NULL ON UPDATE CASCADE;
