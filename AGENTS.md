# Agent Instructions — Backend

> Keep this file in sync with `CLAUDE.md` (identical content).

## Project

Strata Cloud backend — API server for managed AI, accounts, billing, and cloud services consumed by Strata Desktop.

## Stack (mandatory)

| Layer      | Technology                             |
| ---------- | -------------------------------------- |
| HTTP       | Fastify                                |
| Language   | TypeScript (strict)                    |
| ORM        | Prisma                                 |
| API docs   | @fastify/swagger + @fastify/swagger-ui |
| Validation | TypeBox or JSON Schema                 |
| Jobs       | Google Cloud Tasks                     |

## Directory Layout

```text
src/
  app.ts                    Fastify instance, plugin registration
  server.ts                 HTTP entry point
  worker.ts                 Cloud Tasks bootstrap entry point
  core/                     Cross-cutting infrastructure
    config.ts               Env-driven configuration
    errors.ts               Error factories + type guards (no classes)
    retry.ts                Retry policy + retryable error factories
    prisma.ts               Prisma client singleton
    tasks.ts                Google Cloud Tasks adapter + local test adapter
    schemas.ts              Shared TypeBox schemas (error envelope)
    sse.ts                  SSE helpers
    health.routes.ts        Health/diagnostics endpoints
    plugins/                error-handler, cors, swagger
  generated/prisma/         Prisma client output (gitignored, never edit)
  modules/<domain>/         One folder per domain
    <domain>.routes.ts      Route definitions (thin handlers)
    <domain>.schema.ts      Request/response validation schemas
    <domain>.service.ts     Business logic
    <domain>.repository.ts  Prisma data access
prisma/
  schema.prisma             Database schema
  migrations/               Prisma migrations
```

## Domains

| Domain          | Responsibility                                      |
| --------------- | --------------------------------------------------- |
| `auth`          | Authentication, sessions, OAuth callbacks           |
| `account`       | User profile, org membership, tier lookup           |
| `billing`       | Stripe subscriptions, webhooks, checkout            |
| `credits`       | Credits ledger, balance, consumption                |
| `gateway`       | Managed LLM proxy, rate limits, model routing       |
| `events`        | Analytics events (metadata only, no prompt content) |
| `feature-flags` | Tier-based model and feature enforcement            |
| `index`         | Cloud metadata indexing jobs (async, optional)      |

## Architecture

```text
Route → Service → Repository → Prisma
```

- **Route**: parse request, call service, return typed response
- **Service**: business rules, orchestration, error mapping
- **Repository**: Prisma queries only, no business logic
- **Async work**: Google Cloud Tasks HTTP targets under `/internal/tasks/*`; `src/worker.ts` only bootstraps idempotent scheduled tasks

## Rules

1. **Functional style only — the `class` keyword is forbidden** (except generated code in `src/generated/`). Services, repositories, connectors and utilities are factory functions `createXxx(deps)` returning plain objects; instance types are `export type Xxx = ReturnType<typeof createXxx>`.
2. **Errors are factory functions + type guards**, never `class X extends Error`. Use `createXxxError(...)` from `src/core/errors.ts` patterns and check with `isXxxError(error)` — never `instanceof` on domain errors.
3. **Max 300 lines per file.** Split into services, repositories, or schemas when exceeded.
4. **No code duplication.** Shared schemas, error handlers, repository methods.
5. **Code in English.** Clear, explicit naming. Single responsibility per module.
6. **Every endpoint must have Swagger schema** for params, body, and response.
7. **Never access Prisma outside repositories.** Singleton at `src/core/prisma.ts`.
8. **Never use Express, raw SQL drivers, or alternative ORMs.**

## Testing

Add or update tests when changing services, routes, schemas, or repositories.

| Layer | When | Environment |
| ----- | ---- | ----------- |
| Unit | services, repositories, error mapping | mock Prisma, no DB |
| Integration | routes, Swagger schemas, critical Prisma flows | Docker Postgres + local Cloud Tasks adapter |
| Smoke | health checks, read-only GETs | staging/production only |

Full policy: `.cursor/rules/backend-code-quality.mdc`. Staging gate before production: `.cursor/rules/backend-prisma.mdc`.

### Local integration workflow (Docker)

Integration tests must be **realistic** — boot a real Fastify app against real Postgres. Use the local Cloud Tasks adapter, which calls the same internal HTTP task handlers with `fastify.inject()`.

1. `docker compose up -d postgres` (Postgres on `:35432`)
2. Point `DATABASE_URL` at a dedicated test database (e.g. `strata_test` — not the dev DB)
3. `npx prisma migrate deploy` against the test database
4. `npm run db:seed:test`
5. `npm run test:integration`

Rules:

- Use synthetic fixtures only; never commit real GIS coordinates in test data
- Verify request/response shapes match OpenAPI at `/docs/json` (Strata Desktop client contract)
- Repeat integration tests on staging before promoting migrations to production

## Adding an Endpoint

1. Define JSON Schema / TypeBox in `src/modules/<domain>/<domain>.schema.ts`
2. Add repository method in `src/modules/<domain>/<domain>.repository.ts`
3. Add service method in `src/modules/<domain>/<domain>.service.ts`
4. Register route in `src/modules/<domain>/<domain>.routes.ts` with schema attached
5. Verify Swagger output at `/docs` before finishing

## Commands

```bash
npm run dev                    # Start dev server with hot reload (port 3001)
npm run worker                 # Bootstrap Cloud Tasks schedules with hot reload
npm run build                  # Production build (prisma generate first)
npm start                      # Run built server
npm run start:worker           # Run built worker
npx prisma migrate dev         # Create and apply migration (dev only)
npx prisma migrate deploy      # Apply migrations (staging/production/test DB)
npx prisma generate            # Regenerate Prisma Client
docker compose up -d postgres         # Required before integration tests (pg 35432)
npm run test:unit              # Fast; no Docker
npm run test:integration       # Requires Docker + migrated test DB
npm test                       # Both layers
# CI (GitHub Actions): `.github/workflows/ci.yml` runs typecheck, unit, integration (Postgres pgvector service), and build on every PR/push to main.
# DB deploy: after CI succeeds on `main`, `.github/workflows/db-deploy.yml` opens a GitHub issue and waits
# for manual approval from `francemazzi` (native environment reviewers require GitHub Team on private repos).
# After approval, it runs `prisma migrate deploy` and the idempotent catalog seed on Supabase prod via
# `DIRECT_URL` (GitHub environment `production`, branch `main` only). Seed touches only catalog tables
# (Plan, ModelPrice, ToolPrice, PricingConfig, AgentPreset) — upsert by unique key, no user data.
```

## Do Not

- Use the `class` keyword anywhere in `src/` or `tests/`
- Add dependencies outside the approved stack without explicit approval
- Create files over 300 lines
- Put business logic or Prisma calls in route handlers
- Ship endpoints without Swagger schema definitions
- Edit already-applied migration files
- Use in-memory databases or Redis/BullMQ in integration tests
- Run integration tests against the dev or production database
- Run destructive or non-idempotent tests against production data
- Persist geometries, coordinates, or sample field values by default — layer metadata only (names, fields, CRS, aliases) unless the data model has explicit opt-in
- Log or store LLM prompt/response content in analytics events — metadata only (`provider`, `model`, `tokens`, `tool_name`, `tier`)

## Cursor Rules

Project-specific rules live in `.cursor/rules/`. They enforce stack, Prisma, code quality, and testing standards:

- `backend-stack.mdc` — Fastify, Swagger, layer separation
- `backend-prisma.mdc` — schema, migrations, data access
- `backend-code-quality.mdc` — functional style, testing policy, examples

## Client Contract

Strata Desktop (GPL client, separate `strata/` repo) consumes the OpenAPI spec at `/docs/json`. Keep request/response schemas accurate — they are the contract between client and backend. The backend is not required for BYOK usage (user API key → provider directly).
