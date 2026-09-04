-- Add PostGIS chat tools to full GIS catalogs already deployed.
-- Does not widen intentionally limited/custom presets.

UPDATE "plans"
SET
  "allowedTools" = (
    SELECT array_agg(t ORDER BY ord)
    FROM (
      SELECT u.t, u.ord
      FROM unnest(COALESCE("plans"."allowedTools", ARRAY[]::TEXT[])) WITH ORDINALITY AS u(t, ord)
      UNION ALL
      SELECT n.t, 100000 + n.ord
      FROM unnest(ARRAY[
        'list_database_connections',
        'describe_database_schema',
        'query_sql',
        'execute_sql',
        'export_layer_to_postgis'
      ]::TEXT[]) WITH ORDINALITY AS n(t, ord)
      WHERE NOT (n.t = ANY(COALESCE("plans"."allowedTools", ARRAY[]::TEXT[])))
    ) s
  ),
  "updatedAt" = CURRENT_TIMESTAMP
WHERE 'query_features' = ANY(COALESCE("allowedTools", ARRAY[]::TEXT[]));

UPDATE "agent_presets"
SET
  "allowedTools" = (
    SELECT array_agg(t ORDER BY ord)
    FROM (
      SELECT u.t, u.ord
      FROM unnest(COALESCE("agent_presets"."allowedTools", ARRAY[]::TEXT[])) WITH ORDINALITY AS u(t, ord)
      UNION ALL
      SELECT n.t, 100000 + n.ord
      FROM unnest(ARRAY[
        'list_database_connections',
        'describe_database_schema',
        'query_sql'
      ]::TEXT[]) WITH ORDINALITY AS n(t, ord)
      WHERE NOT (n.t = ANY(COALESCE("agent_presets"."allowedTools", ARRAY[]::TEXT[])))
    ) s
  ),
  "updatedAt" = CURRENT_TIMESTAMP
WHERE "mode" = 'reviewer'
  AND "scope" = 'global'
  AND 'query_features' = ANY(COALESCE("allowedTools", ARRAY[]::TEXT[]));

UPDATE "agent_presets"
SET
  "allowedTools" = (
    SELECT array_agg(t ORDER BY ord)
    FROM (
      SELECT u.t, u.ord
      FROM unnest(COALESCE("agent_presets"."allowedTools", ARRAY[]::TEXT[])) WITH ORDINALITY AS u(t, ord)
      UNION ALL
      SELECT n.t, 100000 + n.ord
      FROM unnest(ARRAY[
        'list_database_connections',
        'describe_database_schema',
        'query_sql',
        'execute_sql',
        'export_layer_to_postgis'
      ]::TEXT[]) WITH ORDINALITY AS n(t, ord)
      WHERE NOT (n.t = ANY(COALESCE("agent_presets"."allowedTools", ARRAY[]::TEXT[])))
    ) s
  ),
  "updatedAt" = CURRENT_TIMESTAMP
WHERE "mode" = 'editor'
  AND "scope" = 'global'
  AND 'run_python' = ANY(COALESCE("allowedTools", ARRAY[]::TEXT[]))
  AND 'download_file' = ANY(COALESCE("allowedTools", ARRAY[]::TEXT[]))
  AND 'install_python_package' = ANY(COALESCE("allowedTools", ARRAY[]::TEXT[]));
