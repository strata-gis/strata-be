# Remote Agents local staging

Remote Agents is validated locally before production. No shared cloud staging environment is used.

## Storage boundary

Build output, databases, artifacts, scratch files, logs, evidence and synthetic fixtures belong under:

```text
/Volumes/LLM_MODELS/strata-remote-agents/
```

The existing `/Volumes/LLM_MODELS/strata_core-build-pyqgis` build is read-only input and must not be cleaned or overwritten. Use `/Volumes/LLM_MODELS/strata-remote-agents-build-macos` for the isolated Desktop build.

## Local services

Start the dedicated PostgreSQL and Chroma instances without touching the normal development containers:

```bash
docker compose -f docker-compose.remote-agents.yml up -d
```

Use these local-only endpoints:

```text
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:35433/strata_test
DIRECT_URL=postgresql://postgres:postgres@127.0.0.1:35433/strata_test
CHROMA_URL=http://127.0.0.1:38001
DATAHUB_LOCAL_STORAGE_PATH=/Volumes/LLM_MODELS/strata-remote-agents/artifacts
DISCOVERY_SCRATCH_PATH=/Volumes/LLM_MODELS/strata-remote-agents/scratch
AGENT_JOBS_ENABLED=true
REMOTE_RUNNER_ENABLED=true
GIS_WORKER_ENABLED=true
GIS_WORKER_URL=http://127.0.0.1:38080
R3GIS_ENABLED=false
```

The first three flags are enabled only in this isolated local environment. The local GIS worker accepts only the two approved synthetic fixtures. Production defaults remain `false` and are promoted independently through the allowlist rollout.

Keep credentials in an untracked environment file. Never point local tests at production database, queues or buckets.

## Gate

1. Generate Prisma Client and apply every migration to `strata_test`.
2. Seed only synthetic catalog/test data.
3. Run typecheck, unit, integration, OpenAPI contract and production build.
4. Store test output and hashes under `evidence/`; do not commit raw customer or provider data.
5. Stop only the dedicated `strata-remote-agents-*` containers when the validation is complete.
