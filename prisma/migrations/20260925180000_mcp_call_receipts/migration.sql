-- Idempotent MCP calls: one receipt per (user, idempotency key).

CREATE TYPE "McpCallReceiptStatus" AS ENUM ('PENDING', 'SUCCEEDED');

CREATE TABLE "mcp_call_receipts" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "status" "McpCallReceiptStatus" NOT NULL DEFAULT 'PENDING',
    "response" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mcp_call_receipts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mcp_call_receipts_userId_idempotencyKey_key" ON "mcp_call_receipts"("userId", "idempotencyKey");
CREATE INDEX "mcp_call_receipts_expiresAt_idx" ON "mcp_call_receipts"("expiresAt");

ALTER TABLE "mcp_call_receipts" ADD CONSTRAINT "mcp_call_receipts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
