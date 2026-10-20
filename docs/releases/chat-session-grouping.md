# Managed chat: one persisted session per desktop conversation

Scope: core. Change: code. Reuse: candidate. Roadmap: B2 managed AI gateway.

Gateway turns are persisted into a `ChatSession` keyed by `resolvePersistSessionId`
(`src/modules/chat/chat.persist.ts`). It preferred `agentClientSessionId` over
`session_id`. Strata Desktop sends one `agentClientSessionId` per app launch
(`QgsAiAgentSessionManager`) and one `session_id` = `strata:<epoch>:<conversationId>`
per conversation (`QgsAiModelRouter::planPromptCacheSessionId`). Every conversation
of a launch therefore landed in a single `ChatSession`: one title (the first prompt
of the launch), a combined `messageCount` and interleaved `sequence` values in
`/v1/me/conversations` and the staff views.

Precedence is now `sessionId` (explicit cloud sync) → `session_id` (conversation) →
`agentClientSessionId` (launch) → `req:<requestId>`. Clients that send only one
identifier keep the same key. Event metadata `sessionExternalId` follows the same
rule, and `agentClientSessionId` is still recorded for agent correlation.

No database migration. Already merged sessions cannot be split reliably: neither
`chat_messages` nor event metadata stores `session_id`, so no stored field says
which conversation a turn came from. Those sessions are bounded to one launch,
keep the launch UUID as `externalId`, and are deleted by chat retention
(`CHAT_RETENTION_DAYS`, default 90) after their last update. After deployment,
a conversation that started before it continues in a new session. A conversation also
starts a new session when the user resets the managed prompt cache in Desktop
settings, because that rotates `<epoch>`. The request shape and `/docs/json` are
unchanged.

Known limitation, fixed separately in strata-gis/strata-be#56: `recordGatewayTurn` and `recordErrorTurn` read
the session's highest `sequence` before the write transaction. Concurrent turns on
the same session can therefore share a `sequence` and leave `messageCount` stale.
`chat_messages` has no unique constraint on `(sessionId, sequence)`. A local
probe with four parallel turns produced duplicate sequences. With a new session,
it also stored 8 rows while `messageCount` was 4. With this fix, such a race needs
parallel requests in one conversation, not just two conversations in one launch.

Validation: unit tests for precedence, empty identifiers and telemetry
success/error/event paths. Dedicated PostgreSQL integration (`gateway.persist-session`)
sends two conversations from one launch (streaming and non-streaming) and checks
their sessions, sequences, titles, `/v1/me/conversations` counts and event metadata.
It also covers both fallbacks.
