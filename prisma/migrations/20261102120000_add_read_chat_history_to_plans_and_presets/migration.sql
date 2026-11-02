-- Plans and the seeded `editor`/`reviewer` presets already in the database keep their old arrays:
-- add the read-only chat history tool wherever the read tools are, without widening custom presets
-- or the planner, which runs no tools.
UPDATE "plans"
SET
  "allowedTools" = array_append( COALESCE( "allowedTools", ARRAY[]::TEXT[] ), 'read_chat_history' ),
  "updatedAt" = CURRENT_TIMESTAMP
WHERE NOT ( 'read_chat_history' = ANY( COALESCE( "allowedTools", ARRAY[]::TEXT[] ) ) )
  AND 'query_sql' = ANY( COALESCE( "allowedTools", ARRAY[]::TEXT[] ) );

UPDATE "agent_presets"
SET
  "allowedTools" = array_append( COALESCE( "allowedTools", ARRAY[]::TEXT[] ), 'read_chat_history' ),
  "updatedAt" = CURRENT_TIMESTAMP
WHERE "mode" IN ( 'editor', 'reviewer' )
  AND "scope" = 'global'
  AND NOT ( 'read_chat_history' = ANY( COALESCE( "allowedTools", ARRAY[]::TEXT[] ) ) )
  AND 'query_sql' = ANY( COALESCE( "allowedTools", ARRAY[]::TEXT[] ) );
