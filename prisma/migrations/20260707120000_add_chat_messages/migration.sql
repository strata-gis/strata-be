-- CreateTable
CREATE TABLE "chat_messages" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "model" TEXT,
    "provider" TEXT,
    "agentMode" TEXT,
    "agentRunId" TEXT,
    "requestId" TEXT,
    "tokensIn" INTEGER,
    "tokensOut" INTEGER,
    "stopReason" TEXT,
    "outcome" TEXT,
    "errorCode" TEXT,
    "latencyMs" INTEGER,
    "toolCalls" JSONB,
    "content" TEXT,
    "contentBlocks" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chat_messages_sessionId_externalId_key" ON "chat_messages"("sessionId", "externalId");

-- CreateIndex
CREATE INDEX "chat_messages_sessionId_sequence_idx" ON "chat_messages"("sessionId", "sequence");

-- CreateIndex
CREATE INDEX "chat_messages_requestId_idx" ON "chat_messages"("requestId");

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "chat_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
