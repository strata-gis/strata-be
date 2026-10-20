-- One message per (sessionId, sequence). Gateway turns written before appends
-- were serialized per session can share a sequence, so the sessions that hold
-- duplicates are renumbered first, keeping their current order, and the plain
-- index on the same columns is replaced by a unique one.

-- Hold chat writes until the unique index exists. Sessions are locked before
-- messages, the order the app's writers take them in, so a writer already in
-- flight finishes first instead of deadlocking with this migration.
LOCK TABLE "chat_sessions", "chat_messages" IN SHARE ROW EXCLUSIVE MODE;

-- Renumbering keeps the row count, so the counter is fixed while the affected
-- sessions can still be found by their duplicates.
UPDATE "chat_sessions" AS s
SET "messageCount" = (SELECT count(*) FROM "chat_messages" AS m WHERE m."sessionId" = s."id")
WHERE s."id" IN (
  SELECT "sessionId" FROM "chat_messages"
  GROUP BY "sessionId"
  HAVING count(*) > count(DISTINCT "sequence")
);

UPDATE "chat_messages" AS m
SET "sequence" = r."renumbered"
FROM (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "sessionId" ORDER BY "sequence", "createdAt", "id") - 1 AS "renumbered"
  FROM "chat_messages"
  WHERE "sessionId" IN (
    SELECT "sessionId" FROM "chat_messages"
    GROUP BY "sessionId"
    HAVING count(*) > count(DISTINCT "sequence")
  )
) AS r
WHERE m."id" = r."id" AND m."sequence" <> r."renumbered";

DROP INDEX "chat_messages_sessionId_sequence_idx";

CREATE UNIQUE INDEX "chat_messages_sessionId_sequence_key" ON "chat_messages"("sessionId", "sequence");
