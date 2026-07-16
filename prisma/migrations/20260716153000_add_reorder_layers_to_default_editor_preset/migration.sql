-- `editor` is the seeded full-catalog preset. Existing installations already
-- have its old array, so add the new safe native reorder tool without widening
-- intentionally limited/custom presets.
UPDATE "agent_presets"
SET
  "allowedTools" = array_append( COALESCE( "allowedTools", ARRAY[]::TEXT[] ), 'reorder_layers' ),
  "updatedAt" = CURRENT_TIMESTAMP
WHERE "mode" = 'editor'
  AND "scope" = 'global'
  AND NOT ( 'reorder_layers' = ANY( COALESCE( "allowedTools", ARRAY[]::TEXT[] ) ) )
  AND 'run_python' = ANY( COALESCE( "allowedTools", ARRAY[]::TEXT[] ) )
  AND 'download_file' = ANY( COALESCE( "allowedTools", ARRAY[]::TEXT[] ) )
  AND 'install_python_package' = ANY( COALESCE( "allowedTools", ARRAY[]::TEXT[] ) );
