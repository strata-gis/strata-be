# Roadmap Strata Cloud (backend)

> Documento operativo per costruire il backend **Strata Cloud** da zero fino al modello di business: desktop **GPL gratuito**, monetizzazione su **AI gestita, crediti, cloud, integrazioni, automazioni**.
>
> Principi guida: metadata-first, managed/BYOK dual-mode, contract-first (OpenAPI), local-first privacy.
>
> **Revisione:** luglio 2026 — allineata allo stato reale del codice in `strata-be/src/modules/` (~87 file modulo, 29 test integration). Formato checklist: ogni fase riporta la percentuale di completamento nel titolo e lo stato puntuale nelle checkbox.
>
> Il documento è scritto in italiano; identificatori, path, endpoint e nomi di modello restano in inglese.

---

## Indice

0. [Premessa strategica](#0-premessa-strategica)
1. [Vincoli architetturali](#1-vincoli-architetturali)
2. [Contratto col client desktop](#2-contratto-col-client-desktop)
3. [Stato attuale](#3-stato-attuale-luglio-2026)
4. [Architettura target](#4-architettura-target)
5. [Dettaglio fasi](#5-dettaglio-fasi)
   - [B0 — Bootstrap & Autenticazione — 95%](#b0--bootstrap--autenticazione--95)
   - [B1 — Tier, Billing & Credits — 90%](#b1--tier-billing--credits--90)
   - [B2 — Managed Gateway: modelli + streaming — 85%](#b2--managed-gateway-modelli--streaming--85)
   - [B3 — Workspaces & Sync — 90%](#b3--workspaces--sync--90)
   - [B4 — Cloud RAG Index — 55%](#b4--cloud-rag-index--55)
   - [B5 — Managed Agents & Policies — 85%](#b5--managed-agents--policies--85)
   - [B6 — Team & Enterprise — 25%](#b6--team--enterprise--25)
   - [B7 — GIS Workers & Public API — 30%](#b7--gis-workers--public-api--30)
   - [B8 — Data Hub — in validazione](#b8--data-hub--in-validazione)
   - [B9 — MCP Gateway — 0%](#b9--mcp-gateway--0)
   - [B10 — Research Service: knowledge pack verticali — 0%](#b10--research-service-knowledge-pack-verticali--0)
   - [B11 — Gallery & Public Skills — 100%](#b11--gallery--public-skills--100)
6. [Concerns trasversali](#6-concerns-trasversali)
7. [Mappa aree richieste → fasi](#7-mappa-aree-richieste--fasi)
8. [Sequenza sprint](#8-sequenza-sprint)

---

## 0. Premessa strategica

Strata Desktop è un fork **GPL** di QGIS con assistant AI integrato e resta **sempre gratuito**. Il backend **Strata Cloud** non distribuisce software al client: vende **servizi**. Due binari AI convivono e devono restare entrambi attivi:

- **A) Managed** — l'utente fa login, riceve **crediti**, e le chiamate LLM/embeddings passano dal **gateway Strata** (chiavi upstream nostre, monetizziamo noi).
- **B) BYOK** — l'utente usa le proprie API key verso i provider terzi: **il backend non è richiesto**, paga l'utente il provider, noi monetizziamo eventualmente solo feature non-LLM. BYOK resta **sempre gratis** per non alienare la community OSS e gli utenti privacy-conscious.

Il client consuma il contratto OpenAPI pubblicato a `/docs/json`: mantenere accurati request/response schema **è** il contratto tra client e backend.

**MVP commerciale = B0 + B1 + B2** (Free + Pro funzionanti col desktop).

---

## 1. Vincoli architetturali

Riassunto operativo da `.cursor/rules/` e `CLAUDE.md` — vincolano **come** si scrive ogni deliverable delle fasi.

| Area | Regola |
|---|---|
| Stack | Fastify · TypeScript strict · Prisma · `@fastify/swagger(+ui)` · TypeBox/JSON Schema · Google Cloud Tasks |
| Stile | **Funzionale puro**: niente `class` in `src/`/`tests/` (solo `src/generated/` esente). Factory `createXxx(deps)` → plain object; tipo `export type Xxx = ReturnType<typeof createXxx>` |
| Errori | Factory + type guard (`createXxxError` / `isXxxError`), **mai** `class X extends Error`, **mai** `instanceof` su errori di dominio |
| Layering | `Route → Service → Repository → Prisma`. Prisma **solo** nei repository, singleton in `src/core/prisma.ts` |
| File | **Max 300 righe**; splittare in service/repository/schema |
| API | **Ogni** endpoint con Swagger schema (params, body, response). Verifica su `/docs` |
| Privacy | **Metadata-only** di default: mai geometrie/coordinate/sample value senza opt-in esplicito; eventi analytics **senza** contenuto prompt/response (`provider`, `model`, `tokens`, `tool_name`, `tier`) |
| DB | Model PascalCase, tabella snake_case via `@@map`; sempre `createdAt`/`updatedAt`; mai editare migrazioni già applicate |

Layout per dominio: `src/modules/<domain>/<domain>.{routes,schema,service,repository}.ts`. Async work via Google Cloud Tasks verso handler HTTP interni `/internal/tasks/*`; `src/worker.ts` fa solo bootstrap/scheduling idempotente.

---

## 2. Contratto col client desktop

Il client **ha già** il seam "managed": `Provider::Plan` in `strata/src/app/ai/qgsaimodelrouter.cpp` (modello `managed-plan`, endpoint configurabile via `ai/provider/plan/endpoint`). Costruiamo il backend **per onorare questo contratto**, così il client cambia il minimo.

| Capacità | Seam nel client (file di riferimento) | Cosa deve fornire il backend |
|---|---|---|
| Login managed | `setPlanSessionToken()`, settings `ai/provider/plan/{endpoint,token,authcfg}`; auth `Authorization: Bearer <token>` (`qgsaimodelrouter.cpp` ~1211–1283) | session token opaco da usare come `Bearer`; endpoint `/v1/auth/*` |
| Streaming chat | `POST /ai/messages` **SimpleFormat** `{model,stream,messages[]}`; risposta **SSE** delta Anthropic-style `content_block_delta` + `message_delta` finale con `usage` (`qgsaimodelrouter.cpp` ~766–777, 1494–1535) | gateway che accetta SimpleFormat ed emette quegli eventi SSE |
| Crediti esauriti | `creditsExhausted()` su **HTTP 402** "Insufficient/Payment required" (`qgsaiembeddingclient.h`, `qgsaimodelrouter.cpp`) | gateway/embeddings ritornano **402** con error envelope coerente |
| Catalogo modelli | menu modelli oggi **hardcoded** nel dock (`qgsaichatdockwidget.cpp`) | `GET /v1/models` (opzionale) per popolare il dropdown dei modelli managed |
| Embeddings managed | registry pluggable `QgsAiEmbeddingProvider` + `RemoteEmbeddingProvider` (`index/qgsaiembeddingprovider.*`) | nuovo provider `strata-cloud` → `POST /v1/embeddings` batch (role `query`/`passage`, **384-dim**) |
| Workspace | scope index `ws_[sha1(project_root)]_[provider]` (`index/qgsaiworkspaceindex.cpp` ~287–316) | workspace identificato per `fingerprint = sha1(project_root)` |
| Tool/agenti | 3 modi `reviewer/planner/editor`, filtro `allowedToolsForActiveAgent` (`qgsaiagentsessionmanager.cpp`); schema tool Anthropic | `AgentPolicy` server-authoritative + `GET /v1/agents*` |

**Nota wire-format:** il client già parsa lo SimpleFormat/Anthropic-style. Il gateway adotta **quel** formato in uscita (non un protocollo nuovo): è il percorso a minor cambiamento client.

---

# 3. Stato attuale (luglio 2026)

## Legenda

- `[x]` — implementato e utilizzabile in produzione/staging locale
- `[ ]` — mancante
- Item `[ ]` con sotto-checkbox miste — parziale: le sub-voci `[x]` dicono cosa esiste, le `[ ]` cosa manca
- Le percentuali di fase sono **pesate per effort**, non il semplice rapporto checkbox (il rapporto grezzo è indicato dove diverge)
- Gli ID tra parentesi (AUTH/BILL/GW/WS/IDX/AGT/ENT/WRK/HUB) restano inline
- Il suffisso **(need: N)** indica in quanti dei 27 meeting utente (Granola, mag–lug 2026) è emerso quel bisogno

## Vista d'insieme

| Fase | % | Gap principale |
|---|---|---|
| B0 — Bootstrap & Auth | 95% | `retry.ts`, `core/sse.ts`, smoke test staging |
| B1 — Tier, Billing & Credits | 90% | subscription ricorrente Free/Pro, ToolPrice B8 |
| B2 — Managed Gateway | 85% | adapter multi-provider (oggi solo OpenRouter) |
| B3 — Workspaces & Sync | 90% | `orgId` su workspace, tier-gating session sync |
| B4 — Cloud RAG Index | 55% | IndexProject/Job, reindex incrementale, status completo, embedding managed reale |
| B5 — Managed Agents | 85% | policy org, tabella `AgentPolicy` dedicata |
| B6 — Team & Enterprise | 25% | SSO/SAML, SCIM, pooled credits wired, on-prem, compliance |
| B7 — GIS Workers & Public API | 30% | QGIS headless reale (oggi stub), cloud agent loop, scheduled runs |
| B8 — Data Hub | In validazione | discovery implementata; efficacia reale e staging ancora vincolanti per il rilascio |
| B9 — MCP Gateway | 0% | host MCP nel gateway TS per tool di terzi (analisi lug 2026) |
| B10 — Research Service | 0% | modulo research: backend della Sezione 15 desktop (AI-VKP) |
| B11 — Gallery & Public Skills | 100% | catalogo pubblico curato, seed canonico e UI strata-fe completati |

## Architettura moduli esistente

```mermaid
flowchart LR
  UI[Client Desktop Provider::Plan] --> GW[gateway]
  UI --> IDX[index]
  GW --> AUTH[auth]
  GW --> CRED[credits]
  GW --> AGT[agents]
  IDX --> CRED
  AUTH --> ACC[account]
  BILL[billing] --> CRED
  WS[workspaces] --> CHAT[chat]
  WS --> INS[instructions]
  ENT[enterprise] --> ORG[Organization]
  PUB[public-api] --> GIS[GisWorkerRun stub]
```

**Directory chiave:** `src/modules/` — auth, account, billing, credits, feature-flags, gateway, models, events, workspaces, chat, index, agents, instructions, enterprise, public-api, search, fetch, tasks.

## Prossimo focus

- [ ] **B8 Data Hub v1** — registry sorgenti + ricerca federata (need: 15)
- [ ] B8 estrazione AOI + signed URL artifact
- [ ] Integrazione `catalog_search` registry-first (delega a datahub)
- [ ] B4 reindex incrementale + IndexJob + status completo
- [ ] B7 GIS worker reale (QGIS headless)
- [ ] Smoke test staging con provider reali + integrazione client `strata`

Loop di valore da possedere: `login → crediti → chat managed → tool GIS → index cloud → data hub → report/workflow`.

Cosa evitare:

- niente index cloud con geometrie di default
- niente gate BYOK sul core GIS
- niente SSO enterprise prima di B8 e MVP commerciale validato

---

# 4. Architettura target

```mermaid
flowchart LR
  subgraph Client["Strata Desktop (GPL)"]
    Plan["Provider::Plan\nPOST /ai/messages"]
    Emb["strata-cloud embedding provider\nPOST /v1/embeddings"]
  end

  Plan -->|Bearer token + SSE| GW[gateway]
  Emb -->|Bearer token| IDX[index]

  subgraph Backend["Strata Cloud (Fastify)"]
    AUTH[auth] --> ACC[account]
    GW --> CRED[credits]
    GW --> FF[feature-flags]
    GW --> EVT[events]
    GW --> AGT[agents]
    IDX --> CRED
    DH[datahub] --> CRED
    DH --> FF
    BILL[billing] --> CRED
  end

  GW -->|chiavi upstream server-side| UP["OpenAI / Anthropic / OpenRouter"]
  DH -->|WMS/WFS/CSW/CKAN/STAC| GEO["Geoportali regionali / AdE / ISTAT / Copernicus"]
  Backend --> DB[("Postgres + pgvector")]
  Backend --> TQ[("Google Cloud Tasks")]
  BILL --> ST["Stripe"]
```

Google Cloud Tasks — stato handler:

| Task | Stato |
|---|---|
| `billing-webhook` | [x] |
| `credits-grant` | [x] |
| `index-embedding` | [x] |
| `pricing-sync` | [x] (extra) |
| `gis-run` | [x] stub |
| `datahub-harvest` | [ ] |
| `datahub-extract` | [ ] |
| `datahub-refresh` | [ ] |

---

# 5. Dettaglio fasi

## B0 — Bootstrap & Autenticazione — 95%

> Orizzonte: breve · Area 1 (autenticazione utente) · Prerequisito del binario **Managed**; BYOK non lo richiede.

- [x] Scaffold Fastify (`src/app.ts`, `src/server.ts`, `src/worker.ts`)
- [x] Core: `config.ts`, `errors.ts`, `prisma.ts`, `tasks.ts`, `schemas.ts`, `health.routes.ts`, `plugins/` (error-handler, cors, swagger, rate-limit)
- [ ] Core mancanti
  - [ ] `src/core/retry.ts`
  - [ ] `src/core/sse.ts` (oggi SSE in `gateway/gateway.sse.ts`)
- [x] Docker-compose Postgres/pgvector (porta 35432); migrazioni Prisma iniziali
- [x] Modelli Prisma (AUTH)
  - [x] `User` (email, passwordHash argon2id nullable per soli-OAuth, status)
  - [x] `OAuthIdentity` (provider `google|apple`, subject, userId) + `OAuthState` CSRF/PKCE
  - [x] `Session` (refresh, userAgent, revokedAt)
  - [x] `ApiToken` — session token desktop/CLI, **hashed at rest** (`setPlanSessionToken()`)
  - [x] `Account` + `Tier` enum (`FREE|PRO|ULTRA|ENTERPRISE`)
  - [x] `Organization` / `Membership` (stub, completati in B6)
  - [x] `RateLimitBucket` (extra)
- [x] Auth email/password (`src/modules/auth/`)
  - [x] `POST /v1/auth/register`, `/login`, `/refresh`, `/logout`, `/logout-all`
  - [x] `POST /v1/auth/token` (emette session token desktop)
  - [x] `GET /v1/auth/me`
  - [x] `GET/DELETE /v1/auth/tokens*`
- [x] OAuth Google/Apple (`src/modules/auth/oauth.*`)
  - [x] `GET /v1/auth/oauth/:provider` + callback
- [x] Account (`src/modules/account/`)
  - [x] `GET /v1/account/profile`, `PATCH /v1/account/profile`
- [x] Auth guard Bearer → utente/tier (`auth.guard.ts`)
- [x] Sicurezza: rate-limit login/registrazione, argon2id, rotazione/revoca token, hash compare su token opachi
- [ ] Acceptance smoke test staging (AUTH-00x)
  - [x] Desktop configura endpoint Plan e ottiene session token valido (integration test locale)
  - [x] `GET /v1/auth/me` con Bearer → 200 con tier; senza token → 401
  - [x] Login Google e Apple creano `OAuthIdentity` (integration test locale)
  - [ ] Validazione end-to-end con client desktop in staging

---

## B1 — Tier, Billing & Credits — 90%

> Orizzonte: breve · Area 2 (gestione consumi token) · Prerequisito economico del gateway.

- [x] Modelli Prisma (BILL/CRED)
  - [x] `Plan` (tier, prezzo, grant mensile, rate limit, modelli/tool ammessi)
  - [x] `Subscription` (Stripe customerId, subscriptionId, status, currentPeriodEnd)
  - [x] `CreditLedger` append-only (`grant|debit|hold|release|refund`)
  - [x] `CreditBalance`, `CreditHold`, `MonthlyGrant`, `ProcessedWebhookEvent`
  - [x] `ModelPrice`, `ToolPrice`, `PricingConfig`, `PricingSyncRun` (extra economics)
  - [x] `AccountModelPreference` (extra)
- [x] Feature flags (`src/modules/feature-flags/`)
  - [x] Mapping tier → modelli, tool, grant, rate limit
  - [x] `GET /v1/features`
- [x] Billing Stripe (`src/modules/billing/`)
  - [x] `POST /v1/billing/checkout`, `GET /portal`, `GET /subscription`, `GET /plans`
  - [x] `POST /v1/billing/webhook` — verifica firma + idempotente
  - [x] Cloud Task **`billing-webhook`** async
  - [x] Top-up crediti (extra): `POST /checkout/topup`, `/checkout/bank-transfer`
- [x] Credits (`src/modules/credits/`)
  - [x] `GET /v1/credits/balance`, `GET /v1/credits/ledger` (paginato)
  - [x] Pattern **hold → settle → release** (gateway, index, tools)
  - [x] Conversione token → crediti per modello (`ModelPrice`, `quoteCredits()`)
  - [x] Cloud Task idempotente **`credits-grant`**
  - [x] Error envelope **402** "Insufficient credits" (gestito dal client)
- [x] Pricing sync (extra): Cloud Task **`pricing-sync`**, `src/modules/pricing/`
- [ ] Modello commerciale subscription ricorrente
  - [x] Checkout Stripe + webhook idempotente + grant crediti
  - [ ] Abbonamento Free/Pro ricorrente come da roadmap originale (oggi seed con pacchetti prepagati, `monthlyCredits: 0` su FREE con starter signup)
- [ ] ToolPrice B8 nel seed
  - [x] `catalog_search` = 1 credito
  - [ ] `datahub_extract`, `datahub_scene_search`, `datahub_refresh`
- [ ] Acceptance smoke test staging (BILL-00x, CRED-00x)
  - [x] Checkout test mode alza tier; webhook accredita crediti; balance coerente
  - [x] hold + settle consistente; hold + release non addebita
  - [x] Crediti insufficienti → 402
  - [ ] Validazione Stripe live/staging con client desktop

---

## B2 — Managed Gateway: modelli + streaming — 85%

> Orizzonte: breve–medio · Aree 3 (modelli) + 4 (streaming) · **Completa l'MVP** commerciale.

- [x] Catalogo modelli (`src/modules/models/`)
  - [x] `GET /v1/models` — id, label, context_window, prezzo-in-crediti, tier-gating, capabilities
  - [x] `GET/PUT /v1/models/preferences*` (extra)
  - [x] Backed da `ModelPrice` config-driven (non tabella `ModelCatalog` separata)
- [x] Endpoint chat — `POST /ai/messages` SimpleFormat (`src/modules/gateway/`)
  - [x] Accetta `{model, stream, messages[], tools?}`
  - [x] Streaming SSE (`gateway.sse.ts`): `content_block_delta`, `tool_use`, `message_delta` + `usage`
  - [x] OpenAI-format adapter (`gateway.openai-format.ts`)
- [ ] Provider adapter multi-upstream
  - [x] Adapter OpenRouter (`gateway.providers.ts`)
  - [ ] Factory `createOpenAiAdapter` / `createAnthropicAdapter` separati (roadmap originale)
- [x] Accounting integrato nel gateway (GW)
  - [x] Pre-flight: feature-flags valida modello (→ 403) + rate limit DB (→ 429)
  - [x] `credits.hold(stima)` pre-stream
  - [x] Proxy + stream
  - [x] `credits.settle(actual)` su usage finale; `release` su abort/errore
  - [x] Crediti insufficienti pre-flight → 402
- [x] Events metadata-only (`src/modules/events/`)
  - [x] Emissione interna gateway + `POST /v1/events` batch
  - [x] Campi: `chat_request`, tokens, model, provider, tool_name, tier, latency, `installId`
  - [x] Mai contenuto prompt/response
- [x] Agent policy enforcement in gateway (`agents.service.ts` → `authorizeGatewayRequest`)
- [ ] Acceptance smoke test staging (GW-00x, EVT-00x)
  - [x] Streaming managed end-to-end (integration test + contract test locale)
  - [x] Addebito su consumo reale (settle = usage upstream)
  - [x] Modello fuori-tier → 403; crediti → 402; rate limit → 429
  - [ ] `Provider::Plan` desktop in staging con provider upstream reali
  - [ ] Eventi con `install_id` popolato dal client reale

---

## B3 — Workspaces & Sync — 90%

> Orizzonte: medio · Area 5 (workspaces stile Cursor) · Frontiera per index, agenti, pooling crediti Team.

- [x] Modelli Prisma (WS)
  - [x] `Workspace` (`fingerprint = sha1(project_root)`, `ownerId`, `name`, `settings` JSON)
  - [x] `WorkspaceMember` (ruolo, sharing)
  - [x] `ChatSession` / `ChatMessage` — sync opzionale con `contentOptIn`
  - [ ] `orgId` su `Workspace` — mancante
  - [ ] Tabella `WorkspaceSettings` dedicata — oggi settings JSON su `Workspace.settings`
- [x] Workspace CRUD (`src/modules/workspaces/`)
  - [x] `POST /v1/workspaces`, `GET /v1/workspaces`, `GET/PATCH /v1/workspaces/:id`
  - [x] `GET/POST/DELETE /v1/workspaces/:id/members*`
  - [x] `PUT/GET /v1/workspaces/:id/sessions` — sync metadata sessioni
- [x] Chat message sync (extra, oltre roadmap B3)
  - [x] `PUT/GET /v1/workspaces/:id/sessions/:sessionId/messages` (`src/modules/chat/`)
- [x] Agent rules/skills cloud (extra)
  - [x] CRUD `/v1/workspaces/:id/rules|skills` (`src/modules/instructions/`)
  - [x] UI di gestione rules/skills per workspace in **strata-fe** (page SC + Panel client + route BFF): Markdown completo autoritativo, owner/member write, viewer read-only, slug immutabile e normalizzazione legacy; round-trip desktop esplicito

- [ ] Tier-gating Pro/Team per session sync — non enforced nel service (accesso owner/member)
- [ ] Acceptance (WS-00x)
  - [x] Registrazione workspace per fingerprint; progetti distinti → workspace distinti
  - [x] `indexMode` in settings fa round-trip
  - [x] Sessioni sync solo metadata; contenuto solo con opt-in
  - [ ] Gating tier Pro verificato in staging

---

## B4 — Cloud RAG Index — 55%

> Orizzonte: medio · Area 6 (indicizzazione RAG layer) · Embeddings gestiti + vector store metadata-first. (Rapporto checkbox grezzo ~45%; reindex e IndexProject dominano l'effort residuo.)

- [ ] Modelli Prisma completi (IDX)
  - [x] `IndexChunk` con pgvector (`embeddingVector`, `contentHash`, dedup)
  - [ ] `IndexProject` (per workspaceId + providerId/modelId)
  - [ ] `IndexJob` (stato reindex async)
  - [ ] Campi `featureIdMin/Max`, `sourceMtime` su chunk
- [x] Endpoint base (`src/modules/index/`)
  - [x] `POST /v1/embeddings` — batch `{texts[], role: "query"|"passage"}` → float32
  - [x] `POST /v1/index/:ws/chunks` — upsert con dedup `contentHash`
  - [x] Cloud Task **`index-embedding`** async
  - [x] `POST /v1/index/:ws/search` — pgvector cosine, schema compatibile `search_workspace`
  - [x] `GET /v1/index/:ws/status` — parziale (solo chunks + dimension)
  - [x] `POST /v1/index/:ws/context` — ingest contesto (extra)
- [ ] Embeddings managed production-grade
  - [x] Provider OpenAI se configurato (`embedding.provider.ts`)
  - [ ] `role` query/passage rispettato nel service (schema accetta, service usa sempre `passage`)
  - [ ] Embedding managed reale sempre disponibile (oggi fallback hash locale deterministico 384-dim)
- [ ] Reindex incrementale
  - [x] Dedup per `contentHash` su upsert
  - [ ] Reindex su `sourceMtime` + `ReplaceScope` (`All|AllFiles|AllLayers|SingleLayer`)
- [ ] Status completo
  - [ ] Parità `index_status`: file count, last sync
- [ ] Search output completo
  - [ ] `feature_id_min/max` in risultati search
- [x] Privacy enforcement (load-bearing)
  - [x] Rifiuto geometrie/coordinate/datasource URI → **422**
  - [x] Default **384-dim** per swap local↔cloud
  - [ ] Isolamento `orgId` + workspace fingerprint
  - [ ] Dimensioni >384 Pro con IndexProject separato
- [ ] Acceptance (IDX-00x)
  - [x] Vettori 384-dim coerenti (test integration)
  - [x] Dedup contentHash; search conforme schema tool
  - [x] Payload con geometrie → 422
  - [ ] Provider `strata-cloud` client popola SQLite locale end-to-end
  - [ ] Reindex incrementale non riembedda chunk invariati

---

## B5 — Managed Agents & Policies — 85%

> Orizzonte: medio · Area 7 (gestione agenti) · Loop tool resta client-side; backend authoritative per Managed.

- [x] Modelli Prisma (AGT)
  - [x] `AgentPreset` (mode, allowedTools[], allowedModels[], scope `global|org`)
  - [x] `AuditEvent` metadata-only
  - [x] `AgentRun` + approval queue (extra, overlap B7)
  - [ ] Tabella `AgentPolicy` dedicata — oggi logica da `Plan.allowedTools/Models` + runtime modes
  - [ ] `systemPromptRef` su preset — non presente
- [x] Endpoints (`src/modules/agents/`)
  - [x] `GET /v1/agents` — preset tier/org (seed reviewer/planner/editor)
  - [x] `GET /v1/agents/policy` — allowlist tool+modelli authoritative
  - [x] Audit metadata-only **server-side only** (`POST /v1/audit` rimosso; write interno da gateway/policy)
  - [x] `POST /v1/agents/runs`, `POST .../approve` (extra)
- [x] Gateway consulta policy in pre-flight (`authorizeGatewayRequest`)
- [x] Default runtime mode `ask` se `agent_mode` è omesso (no bypass `auto_edit`)
- [x] `Plan.allowedTools` authoritative (niente union con `ALL_TOOL_IDS`)
- [x] Search/fetch sotto `authorizeGatewayRequest` (`datahub_extract` resta tier-gated)
- [ ] Policy org-level
  - [x] Modello `AgentPreset.scope = org` supportato
  - [ ] Seed/preset org; override policy per organizzazione
- [ ] Acceptance (AGT-00x)
  - [x] Lista tool/modelli tier-gated servita e applicata dal gateway
  - [x] Preset gestito selezionabile
  - [x] Audit event senza contenuto prompt
  - [ ] Client desktop usa preset managed in staging

> L'esecuzione **server-side** del loop agente è rinviata a **B7**.

---

## B6 — Team & Enterprise — 25%

> Orizzonte: lungo · Allinea Fase desktop 7 (Team ed Enterprise). (Rapporto grezzo ~20%; SSO/on-prem/compliance dominano l'effort.)

- [x] Fondamenta org (`src/modules/enterprise/`)
  - [x] `Organization`, `Membership` in Prisma
  - [x] `POST/GET /v1/orgs`
  - [x] `GET/POST/DELETE /v1/orgs/:id/members*`
  - [x] `PATCH /v1/orgs/:id/policy` — JSON blob (modelli, data policy stub)
  - [x] `PATCH /v1/orgs/:id/seats` — in policy JSON (no tabella `Seat`)
  - [x] `PATCH /v1/orgs/:id/pooled-credits` — config JSON (non wired al ledger)
  - [x] `PATCH /v1/orgs/:id/sso` — salva JSON stub (no SAML callback)
  - [x] `GET /v1/orgs/:id/audit-export` — query `AuditEvent` membri
- [ ] Org & seats completi (ENT)
  - [ ] Tabella `Seat` dedicata
  - [ ] `GET /v1/orgs/:id` singola org
  - [ ] Crediti pooled effettivi a livello org (wired al ledger)
  - [ ] Ruoli formali (admin/member/security officer)
- [ ] SSO/SAML + SCIM (ENT-007, ENT-008)
  - [ ] `SsoConnection` model
  - [ ] Callback SSO funzionante
  - [ ] Provisioning SCIM
- [ ] Policy enterprise (ENT-004)
  - [ ] `OrgPolicy` tabella dedicata
  - [ ] Data policy: forza index locale, blocca remote embeddings
  - [ ] Model allowlist/blocklist amministrata
- [ ] Audit & compliance (ENT-005)
  - [ ] `AuditExport` model + export enterprise completo
  - [ ] DPA, GDPR export/delete enterprise
- [ ] Deployment (ENT-009, ENT-010)
  - [ ] Private cloud / on-prem self-host
  - [ ] Modalità air-gapped / BYOK-org
- [ ] Admin console + usage analytics (ENT-006)
- [ ] Primo pilota enterprise/ente completato

Backlog `ENT-00x` allineato agli item `ENT-*` della roadmap desktop.

---

## B7 — GIS Workers & Public API — 30%

> Orizzonte: lungo · Allinea Fase desktop 8 (Strata CLI, GIS Workers). (Rapporto grezzo ~25%; orchestrazione QGIS headless domina l'effort.)

- [x] Public REST API keys (`src/modules/public-api/`)
  - [x] `PublicApiKey` model con scopes (`gis:run`, `gis:read`, `webhook:write`)
  - [x] `POST/GET/DELETE /v1/api-keys`
  - [x] Auth dual Bearer JWT o API key
- [x] GIS run queue (parziale)
  - [x] `GisWorkerRun` model
  - [x] `POST/GET /v1/gis-runs`, `POST .../approve`
  - [x] Cloud Task **`gis-run`** handler
  - [ ] Worker QGIS headless reale — oggi stub `{ worker: 'local-gis-worker' }` marca completed
- [ ] Cloud agent loop
  - [ ] Esecuzione server-side loop tool in ambiente headless (rinviato da B5)
- [ ] Orchestrazione produzione (WRK)
  - [ ] Pool container QGIS headless
  - [ ] Scheduled runs
  - [ ] Webhook outbound funzionante
  - [ ] Dashboard orchestrazione
- [ ] Human approval queue asincrona completa (AGT-013)
- [ ] Artifact bundle per run (log, layer, PDF)
- [ ] Docker image worker + deployment Kubernetes

Backlog `WRK-00x` allineato agli item GIS Workers della roadmap desktop.

---

## B8 — Data Hub — in validazione

Aggiornamento 2026-09-09: discovery B8 e serie di fix implementate nei branch dedicati backend/desktop, con nuovi avvii disabilitati fino ai gate. Il backlog storico sottostante non costituisce lo stato di rilascio della discovery.

- [x] AOI ISTAT versionata, profili e requisiti espliciti; cataloghi normalizzati con filtri e harvest persistito.
- [x] Piani asincroni, anteprima, budget separati, selezione immutabile e idempotenza per utente.
- [x] Outbox, lease, recupero dopo crash, streaming, verifiche GDAL e retention.
- [x] DecisionCase compatibile e review ExpertDecision scoped a utente/workspace.
- [x] Desktop: cinque tool, anteprima e conferma unica, download asincrono, verifiche e importazione QGIS; test Qt/QGIS locali superati su SSD.
- [x] Smoke pubblico locale separato dai benchmark: Milano CKAN, ISTAT e campione Copernicus, con lacune esplicite.
- [x] Valutazione backend completa su PostgreSQL e cataloghi reali Milano/Roma: [rapporto di efficacia 2026-09-08](docs/datahub/discovery-efficacy-2026-09-08.md).
- [x] Politica `discovery-verification/2`: identificazione limitata, tabelle/riferimenti, consenso al contenuto incerto, copertura per modalità e risultati effettivi condivisi con il desktop.
- [x] Query CKAN corrette, paginazione, recupero di alternative, deduplica e ranking per requisiti verificati; conflitti territoriali e verifica dell'estensione osservata.
- [x] Cache query scoped con TTL, cursore/checkpoint atomici, lease e ripresa; quarantena degli endpoint errati e STAC conforme alle capacità dichiarate.
- [x] 250 test unitari/formato e 159 integrazioni PostgreSQL; Qt/QGIS su SSD. WFS Lazio: 6.103 elementi in 7 pagine, API/GDAL/QGIS e filtro riproiettato esplicito.
- [x] Kit GIS sintetico vicino a 2 GiB con heap Node 64 MiB, hash/CRC e lettura completa GDAL, su SSD.
- [x] Confronto completo Milano/Roma: [rapporto del 9 settembre](docs/datahub/discovery-efficacy-2026-09-09.md), recupero 3/3 riferimenti milanesi; copertura parziale ammessa e dichiarata.
- [x] Otto casi esterni Bologna/Torino con riferimenti arborei indipendenti; correzione del ranking GIS/riferimenti emersa dalla prova.
- [x] Conferme API finali Lazio/Torino: 8/8 controlli Lazio; shapefile Torino consegnato con 131.994 elementi in EPSG:3003. Metriche separate per recupero, disponibilità GIS e copertura.
- [ ] Gate fallback con provider reale subordinato alle credenziali di test.
- [ ] Gate staging su fonti reali per entrambi i profili e importazione dalla UI; abilitazione controllata.

Contratti e rollout: [discovery-release.md](docs/datahub/discovery-release.md). Fuori scope B10, indicatori NBS, rilevamento alberi e clip raster server.

> Orizzonte: breve–medio · Area 8 (reperimento dati territoriali) · Bisogno #1 dalle interviste (need: 15). La discovery include il desktop con anteprima e importazione verificata; gli endpoint Data Hub esistenti restano compatibili.

- [x] Modulo `src/modules/datahub/` — presente; validazione del rilascio tracciata sopra
- [ ] Modelli Prisma (HUB)
  - [ ] `DataSource` — registry curato: slug, name, kind, territory, license, attribution, trustLevel, enabled
  - [ ] `DataSourceEndpoint` — protocol, url, version, healthStatus, lastCheckedAt
  - [ ] `CatalogRecord` — cache metadata dataset (harvest + lazy on-search)
  - [ ] `DataJob` — AOI_EXTRACT|REFRESH, status, creditHoldId
  - [ ] `DownloadArtifact` — storagePath, format, sizeBytes (≤ 2 GiB), sha256, version chain
  - [ ] `DataSubscription` — refresh periodico, change detection via sha256
- [ ] Cloud Tasks B8
  - [ ] **`datahub-harvest`** — refresh cache CatalogRecord
  - [ ] **`datahub-extract`** — WFS/OGC API bbox extract → object storage
  - [ ] **`datahub-refresh`** — subscription change detection
- [ ] Ricerca federata
  - [ ] `POST /v1/datahub/search` — registry-first, dedup, ranking trustLevel
  - [ ] Connector factory (`createCswConnector`, `createCkanConnector`, `createStacConnector`, `createWfsConnector`) in `connectors/`
  - [ ] `GET /v1/datahub/sources` — registry consultabile
  - [ ] CRUD admin `POST/PATCH/DELETE /v1/datahub/sources/:id`
- [ ] Estrazione AOI
  - [ ] `POST /v1/datahub/extract` — hold crediti, enqueue extract task
  - [ ] WFS GetFeature bbox + paging / OGC API Features
  - [ ] `GET /v1/datahub/jobs/:id` — polling + signed URL a SUCCEEDED
  - [ ] `GET /v1/datahub/artifacts` — storico versioni
  - [ ] Formato geojson nativo; gpkg via worker GDAL (pattern B7)
  - [ ] Cap 2 GiB per artifact
- [ ] Satellite e refresh schedulato
  - [ ] `POST /v1/datahub/scenes/search` — Copernicus STAC Sentinel-2
  - [ ] `POST/GET/DELETE /v1/datahub/subscriptions`
  - [ ] Scheduling idempotente in `src/worker.ts`
  - [ ] Change detection: invariato → no addebito; cambiato → version+1 + evento `dataset_changed`
- [ ] Registry v1 seed config-driven
  - [ ] `docs/datahub/sources-registry.csv` + seed Prisma
  - [ ] 20 geoportali regionali (WMS/WFS/ATOM)
  - [ ] Catasto AdE (WMS)
  - [ ] ISTAT (HTTP zip, WFS)
  - [ ] Copernicus Data Space (STAC)
  - [ ] dati.gov.it, geodati.gov.it, data.europa.eu (CKAN/CSW/OGC API Records)
  - [ ] Nessun host hardcoded nel service (supera allowlist `trustedHosts` in `search.service.ts`)
- [ ] Integrazione client zero-modifiche
  - [x] `POST /v1/tools/catalog-search` esistente (`src/modules/search/`) — oggi web search Brave/Serper + allowlist hardcoded
  - [ ] Delega registry-first a `datahub.search`; web search come fallback
  - [ ] Signed URL artifact → tool `download_file`
  - [ ] `serviceUri` WMS/WFS → tool `add_layer_from_service`
  - [ ] Asset STAC href → tool `download_file`
- [ ] Crediti e tier-gating
  - [x] `catalog_search` = 1 credito (ToolPrice seed)
  - [ ] `datahub_extract` a consumo (hold bbox, settle sizeBytes)
  - [ ] `datahub_scene_search` = 1 credito
  - [ ] `datahub_refresh` addebitato solo su nuova versione
  - [ ] `datahub_extract` e subscription in `allowedTools` da Pro
- [ ] Privacy e licenze
  - [ ] Solo open data pubblici; license + attribution in ogni risposta
  - [ ] Rate-limit per host; cache TTL; User-Agent identificabile
  - [ ] Artifact expiresAt + garbage collection
  - [ ] Bbox AOI mai in analytics events
- [ ] Acceptance (HUB-00x)
  - [ ] `catalog-search` query territoriale IT → risultati registry-first `trustLevel: official`
  - [ ] `extract` bbox WFS regionale → signed URL + sha256 verificabile da `download_file`
  - [ ] Item WMS/WFS con `serviceUri` caricabile via `add_layer_from_service`
  - [ ] `scenes/search` Sentinel-2 filtrato cloud cover + asset href
  - [ ] `datahub-refresh`: invariato → no artifact/addebito; cambiato → version+1
  - [ ] extract tier Free → 403; crediti → 402; settle su sizeBytes reali

**Registry v1 — sorgenti curate target**

| Categoria | Sorgenti | Protocolli |
|---|---|---|
| Geoportali regionali | 20 regioni (Lombardia, Piemonte, Veneto, …) | WMS/WFS/ATOM |
| Catasto | Agenzia delle Entrate — cartografia catastale | WMS |
| ISTAT | confini amministrativi, basi territoriali, censimento | HTTP (zip), WFS |
| Satellite | Copernicus Data Space Ecosystem (Sentinel-1/2) | STAC |
| Cataloghi nazionali/UE | dati.gov.it, geodati.gov.it (RNDT), data.europa.eu | CKAN/CSW; data.europa.eu resta riferimento senza interfaccia verificata |

| Output backend | Seam client esistente |
|---|---|
| Item ricerca (title, url, snippet, format, trustLevel, license) | tool `catalog_search` → `POST /v1/tools/catalog-search` |
| Signed URL artifact + sha256 (≤ 2 GiB) | tool `download_file` |
| serviceUri WMS/WFS/XYZ preformato | tool `add_layer_from_service` |
| Asset STAC href (COG Sentinel) | tool `download_file` |

---

## B9 — MCP Gateway — 0%

> Orizzonte: medio–lungo · Estendibilità tool di terzi senza C++ nel client. **Decisione architetturale (analisi lug 2026):** il loop agente resta custom client-side — niente LangGraph/Mastra (nessun framework in uso oggi, valutati e scartati per il client desktop); MCP è l'unico standard esterno da adottare, con l'**host MCP nel gateway TS** perché non esiste (né è pianificato) un SDK C++ ufficiale. Effort stimato: 2–4 settimane via gateway; embedding C++ nativo sconsigliato (4–8 settimane + manutenzione perpetua sulla spec).
>
> **Aggiornamento 2026-10-13:** la decisione vale per il loop del desktop, che resta custom. Gli agenti eseguiti lato server (`AgentJob`) usano LangGraph.js senza checkpointer, con LLM solo via gateway — vedi `docs/adr/2026-10-13-server-agents-langgraph.md` e `docs/adr/2026-10-13-agent-boundaries.md`.

- [ ] Host MCP nel gateway (`src/modules/mcp/`)
  - [ ] Client MCP con SDK TS ufficiale Tier-1 (`@modelcontextprotocol/sdk`)
  - [ ] Solo transport **Streamable HTTP + stdio** (HTTP+SSE legacy deprecato, shutdown vendor da metà 2026)
  - [ ] Compatibilità doppia spec: 2025-11-25 stabile e 2026-07-28 (stateless core)
  - [ ] Aggregazione tool dei server connessi → esposti al loop client nello schema Anthropic già in uso (zero protocollo nuovo lato client)
- [ ] Registry server curato (mai registry aperto: gran parte dei ~9.400–20.000 server pubblici è wrapper di bassa qualità)
  - [ ] Allowlist server con pin di versione
  - [ ] Scanning statico delle tool description (tool poisoning = rischio n.1: MCPTox fino a 72,8% attack success; 5/7 client non validano i metadata)
  - [ ] Policy per-tier in `AgentPolicy` (`GET /v1/agents/policy`) — tool MCP nel payload solo se ammessi
- [ ] Sicurezza (riferimento: guida NSA/CISA MCP, mag 2026)
  - [ ] Metadata server trattati come untrusted → wrap `<untrusted-data>` client-side (seam già esistente)
  - [ ] Approvazione umana per tool MCP mutanti — riusa i layer di approvazione del client (workspace trust, approval dialogs)
- [ ] Server MCP GIS candidati (sinergia B8): PostGIS, cataloghi CSW/CKAN/STAC, geocoding OSM/Nominatim
- [ ] Acceptance (MCP-00x)
  - [ ] Tool MCP appare nel payload solo se in allowlist tier
  - [ ] Round-trip completo tool call MCP dal client desktop con approvazione umana
  - [ ] Server con description malevola bloccato dallo scanning statico

---

## B10 — Research Service: knowledge pack verticali — 0%

> Orizzonte: medio · Backend della **Sezione 15 desktop (AI-VKP)** in `strata/ROADMAP.md` · Job asincrono: scholar search → fetch → distillazione LLM → ingest nel RAG di workspace. **Opt-in, mai automatico** all'avvio progetto. Origine: test NBS lug 2026 — il metodo "letteratura prima, codice dopo" validato a mano da Massimo (conoscenza distillata dagli 8 PDF → formule Landsat C2L2 corrette al primo colpo).

- [ ] Modulo `src/modules/research/` (routes/schema/service/repository)
- [ ] Modelli Prisma (RES)
  - [ ] `ResearchRun` — workspaceId, vertical, status `queued|running|completed|failed`, query, result Json, creditHoldId (pattern `GisWorkerRun`)
  - [ ] `ResearchSource` — doi/url, title, year, license, oaStatus
- [ ] Scholar search
  - [ ] Nuovo provider con allowlist accademica (OpenAlex, Crossref, Semantic Scholar, arXiv/DOAJ) — l'allowlist attuale di `search.service.ts` è solo geo-istituzionale
  - [ ] Filtro anno configurabile (default ultimi 5 anni) **senza escludere le referenze canoniche** citate dai paper recenti
- [ ] Retrieval full-text: riuso `fetch` (Jina Reader) con fetch multipli oltre il cap ~32k char; estrazione PDF dedicata solo se necessaria (dipendenza extra → approvazione esplicita, `CLAUDE.md`)
- [ ] Distillazione via gateway LLM (chiavi server-side): output markdown skill con **citazione per ogni affermazione** + sezione "range di validità" delle soglie
- [ ] Ingest: riuso `POST /v1/index/:ws/context` con nuovo `sourceType: article` (oggi `layer|pdf|image|rule|skill`); `contentOptIn` obbligatorio già enforced
- [ ] Cloud Task **`research-run`**: nuova entry `TaskKind`/`TASK_PATHS` + handler `/internal/tasks/research-run`; pattern hold-prima-dell'enqueue → settle/release nel task handler (già usato da `index-embedding`)
- [ ] Crediti e tier-gating: `ToolPrice` `deep_research` a consumo stimato (decine di fetch + distillazione ≠ 1 credito flat); in `allowedTools` da Pro
- [ ] Endpoint: `POST /v1/research/runs` (crea + enqueue), `GET /v1/research/runs/:id` (polling, pattern GisRun), `GET /v1/research/runs/:id/result` (markdown bozza + fonti)
- [ ] Privacy e licenze
  - [ ] Solo fonti OA con license + attribution in ogni risposta (pattern B8)
  - [ ] La verticale scelta dall'utente è l'unica keyword inviata — mai nomi layer/file del progetto negli analytics events
- [ ] Acceptance (RES-00x)
  - [ ] Run "verde urbano" → bozza con fonti citate e license valide per ogni soglia/formula
  - [ ] Crediti insufficienti → 402; tier Free → 403
  - [ ] Run identico (stesso vertical + workspace) → dedup idempotente, nessun doppio addebito

---

## B11 — Gallery & Public Skills — 100%

> Orizzonte: medio · Catalogo **pubblico curato** di skill/rules per la [gallery desktop/landing](../strata/ROADMAP.md) (Fase 0 + Fase 10) e la pagina gallery in **strata-fe** · Solo staff-curated in v1 (utenti creano solo private via modulo `instructions`), incluse skill **distillate da fonti esterne** (paper/blog/GitHub) con rimando alla fonte. Origine: richiesta utente lug 2026 (es. paper arXiv sul riconoscimento alberi → skill con link + licenza).

**Decisione architetturale**: NON aggiungere `visibility` ai modelli `AgentRule`/`AgentSkill` (romperebbe `workspaceId` NOT NULL + `@@unique([workspaceId,slug])` e mischierebbe un contratto pubblico read-only con la CRUD workspace che il desktop già sincronizza). Il pubblico curato vive in **modello e modulo separati**.

- [x] Modulo `src/modules/gallery/` (functional style, ≤300 righe/file, Route→Service→Repository)
- [x] Modelli Prisma nuovi (GAL), non scoped a workspace: `GallerySkill` e `GalleryRule` separati; `type` non persistito, derivato nelle risposte
  - [x] Campi comuni: `id`, slug univoco, name/description, Markdown completo, category/tags, source/licenza/attribution/trust, enabled, timestamp, `contentHash`, `seedPath`; `GalleryRule` aggiunge `globs` e `alwaysApply`
  - [x] Provenienza tipizzata: `source Json` (`kind: paper|blog|github|dataset`, URL HTTPS, `doi?`, `title`, `author?`, `year?`), `license`, `attribution`, `trustLevel`
  - [x] Migrazione additiva `20260802120000_add_gallery_public_skills`
- [x] Endpoint pubblici non-auth
  - [x] `GET /v1/gallery/skills|rules` e dettaglio per slug, filtro `category`/`q`, summary senza content ed esclusione disabled
  - [x] Swagger schema su ogni endpoint (contratto client)
- [x] CRUD staff `POST/PATCH/DELETE /v1/gallery/skills|rules`
  - [x] `User.role = USER|STAFF|ADMIN`, esposto da `/v1/auth/me` ma letto dal database e non inserito nel JWT; guard `requireStaff`
- [x] Seed idempotente da `strata/docs/gallery/**/*.md`, verifica manifest/hash e disabilita solo seed rimossi; CI/deploy usa sparse checkout e lock del manifest canonico
- [x] Import staff manuale da fonte esterna (paper/blog/GitHub): il backend non scarica/distilla URL; richiede provenance completa e applica allowlist licenze OA (`CC-BY-4.0`, `MIT`)
- [x] Consumo `strata-fe`: pagina `app/(console)/gallery/`, filtri/detail via BFF e azione "copia in un mio workspace" senza overwrite dello slug
- [ ] Consumo desktop (v-future): client read-only `fetch /v1/gallery/*` + import via `writeRuleMarkdown`/`writeSkillMarkdown` (riusa workspace-trust/approval) — fuori dalla v1
- [x] Privacy e licenze: `license` + `attribution` in ogni risposta; niente contenuto prompt negli analytics
- [x] Acceptance (GAL-00x)
  - [x] `GET /v1/gallery/skills|rules` senza auth → curate con `source`/`license` valorizzati
  - [x] CRUD protetta da guard staff → 403 per USER e accesso per STAFF/ADMIN
  - [x] Skill da paper OA espone DOI/URL, licenza e attribution verificati
  - [x] strata-fe: "copia in workspace" crea rule/skill via `instructions`; smoke desktop verifica POST→fetch/match→PATCH senza slug

---

## 6. Concerns trasversali

Validi per **tutte** le fasi; non sono una fase a sé.

**Sicurezza**
- [x] Chiavi upstream solo server-side
- [x] Token hashed at rest
- [x] Rate limit DB-backed su auth
- [ ] Anti credit-farming/abuse completo
- [ ] CORS stretto in produzione
- [ ] Secret via secret manager (oggi env)

**Osservabilità** (percorso scelto con l'analisi lug 2026: OTel GenAI semconv + Langfuse)
- [x] Logging strutturato senza contenuto prompt/response
- [x] Dominio `events` come fonte business metadata
- [ ] Metriche latency/token/errori per modello
- [ ] Tracing distribuito
  - [ ] `@fastify/otel` + `@opentelemetry/instrumentation-http` (attenzione: il vecchio `@opentelemetry/instrumentation-fastify` contrib è stato **rimosso** a mar 2026)
  - [ ] Span GenAI semconv (`invoke_agent`/`chat`/`execute_tool`, attributi `gen_ai.*`) — semconv ancora in stato Development: pin della versione + nomi attributo isolati in un modulo costanti
  - [ ] Backend **Langfuse** (unico con self-host MIT completo + regione cloud EU + ingest OTLP/HTTP): partire da cloud EU (~0–29 €/mese), self-host se richiesto dai clienti
  - [ ] Route relay `/otel` per la telemetria del client desktop: auth con session token esistente, **mai chiavi Langfuse nel binario**, masking PII, propagazione `traceparent` client→gateway (le metriche billing restano server-side: la telemetria client è spoofabile, solo diagnostica)
  - [ ] Cattura contenuto prompt **OFF di default** (opt-in utente esplicito — default OTel e precedente GitHub Copilot)
- [ ] Evals in CI
  - [ ] Golden-set **promptfoo** contro il gateway: assertion deterministiche + `llm-rubric` model-graded, gate GitHub Actions su regressione (nota governance: promptfoo acquisito da OpenAI mar 2026, resta open source — monitorare)

**Multi-tenancy**
- [x] Scoping workspaceId su query index/workspace
- [ ] Scoping orgId su ogni query
- [ ] Isolamento dati index per org
- [ ] Data residency EU

**Idempotency**
- [x] Webhook Stripe idempotente (`ProcessedWebhookEvent`)
- [x] Credit hold/settle/release idempotente per ref
- [x] Monthly grant idempotente per periodo

**Testing**
- [x] Unit test service/repository (Prisma mockato)
- [x] Integration test Postgres reale (`docker compose`)
- [x] Contract test OpenAPI (`tests/integration/managed-cloud*.test.ts`)
- [ ] Smoke test provider reali in staging
- [ ] E2E con client desktop `strata`

**Disciplina DB**
- [x] Migrazioni versionate, mai editate dopo apply
- [x] `createdAt`/`updatedAt` ovunque
- [ ] `migrate deploy` verificato in staging/prod

**GDPR**
- [x] Metadata-first sull'index
- [ ] Right-to-delete utente
- [ ] Export dati utente
- [ ] DPA enterprise

---

## 7. Mappa aree richieste → fasi

| # | Area richiesta | Fase | % | Seam client da onorare |
|---|---|---|---|---|
| 1 | Autenticazione utente | **B0** | 95% | `setPlanSessionToken()`, `Bearer` token |
| 2 | Gestione consumi token | **B1** | 90% | HTTP 402 `creditsExhausted()` |
| 3 | Modelli AI disponibili Strata | **B2** | 85% | dropdown modelli → `GET /v1/models` |
| 4 | Streaming | **B2** | 85% | `POST /ai/messages` SSE `content_block_delta` + `usage` |
| 5 | Workspaces (stile Cursor) | **B3** | 90% | scope `ws_[sha1(project_root)]` |
| 6 | Indicizzazione RAG layer | **B4** | 55% | registry `QgsAiEmbeddingProvider` → `strata-cloud` |
| 7 | Gestione agenti | **B5** | 85% | modi `reviewer/planner/editor`, `allowedToolsForActiveAgent` |
| 8 | Reperimento dati territoriali (il "muro iniziale") | **B8** | In validazione | discovery con anteprima, selezione e kit verificato; avvii disabilitati fino ai gate |

---

# 8. Sequenza sprint

## Priorità (P0 → P3)

| Priorità | Cosa | Perché |
|---|---|---|
| **P0** | B0 + B1 + B2 = MVP commerciale | Senza gateway+crediti non si monetizza |
| **P0 (client)** | Tool GIS nativi + dataset assistant (`strata/`) | Senza, il tier Pro ha poco valore |
| **P1** | **B8** Data Hub | Bisogno #1 dalle interviste (need: 15); sblocca abbonamento dati |
| **P1** | Smoke test staging + integrazione client | Chiude gap acceptance B0–B2 |
| **P2** | B4 Cloud RAG (reindex, IndexJob, embedding reale) | Feature Pro, sync team |
| **P2** | B3 orgId + tier-gating session sync | Multi-tenant team-ready |
| **P2** | Osservabilità (OTel + Langfuse) + evals promptfoo CI | Rende misurabile la qualità dell'agente prima di scalare |
| **P3** | B5 policy org, B6 Enterprise, B7 Workers/API, B9 MCP Gateway, B10 Research Service, B11 Gallery & Public Skills | Team/Enterprise (Fasi desktop 7–8) + estendibilità tool terzi + backend AI-VKP (Sezione 15 desktop) + catalogo pubblico curato |
| **P2 (strata-fe)** | UI gestione rules/skills per workspace (B3) | Backend già pronto; sblocca l'uso utente delle skill private senza lavoro server |

## Q3 2026 — B8 Data Hub + gap B4

- [ ] Sprint 1 `[PROSSIMO]` — B8 modelli Prisma + registry seed CSV + `datahub-harvest` + connector CSW/CKAN base
- [ ] Sprint 2 — B8 ricerca federata `POST /v1/datahub/search` + integrazione `catalog_search` registry-first
- [ ] Sprint 3 — B8 estrazione AOI + `datahub-extract` + signed URL artifact + ToolPrice
- [ ] Sprint 4 — B8 scenes search STAC + subscriptions + `datahub-refresh` + change detection

## Q4 2026 — B4 maturo + staging E2E

- [ ] Sprint 5 — B4 IndexProject/IndexJob + reindex incrementale + status completo
- [ ] Sprint 6 — B4 embedding managed reale + role query/passage; smoke test client desktop staging
- [ ] Sprint 7 — B1 subscription ricorrente Free/Pro; B2 adapter Anthropic/OpenAI
- [ ] Sprint 8 — Concerns: metriche, GDPR export, staging prod-like; tracing OTel (`@fastify/otel` + Langfuse EU) + evals promptfoo in CI

## Q1 2027 — B7 worker reale + inizio B6

- [ ] Sprint 9–10 — B7 QGIS headless container + artifact bundle; cloud agent loop base
- [ ] Sprint 11–12 — B6 SSO stub → SAML callback; pooled credits wired; primo pilota team; **B9 MCP host v1** (SDK TS, allowlist curata, policy per-tier); **B10 Research Service v1** (scholar search + `research-run` + ToolPrice); **B11 Gallery v1** (modulo `gallery/` + modelli curati + endpoint pubblici + guard staff + seed da `docs/gallery/`)

> Nota: la UI strata-fe di gestione rules/skills per workspace (B3) è indipendente dal backend (già pronto) e può partire **subito**, prima di questi sprint.

**Anti-scope (non fare ora)**
- SSO enterprise completo, chat API pubblica completa, **index cloud con geometrie** (mai di default), marketplace
- **Ricerca scientifica automatica all'avvio progetto**: B10 è solo opt-in on-demand (card/comando esplicito), mai trigger automatico
- **Gallery pubblica user-generated**: in v1 la gallery pubblica è **solo staff-curated**; niente pubblicazione utente né coda di moderazione (le skill utente restano private nel workspace)
- **BYOK resta sempre gratis**: nessun gate sul core GIS, nessun account obbligatorio per usare Strata

> *"Strata non è ChatGPT sulla mappa — è un assistente GIS che ti porta dal dato grezzo al layer pronto."* Il backend monetizza i **servizi** attorno a questo, non il software.

### B2 — Strata 1.6.1 compatibility patch

- [x] Validate provider media at content boundaries, preserving web tool history URLs.
- [x] Cover three streaming/non-streaming web rounds and rejection accounting in isolated integration tests.
- [x] Record early gateway error codes and retain application codes in SSE.
- [ ] Candidate Cloud Run smoke and production promotion evidence: `docs/releases/1.6.1-gateway.md`.

### B2 — Credit reservation recovery

- [x] Budget the response on the selected model and spendable balance; exclude costlier fallback routes.
- [x] Report available and required reservation credits without claiming every insufficient balance is empty.
- [ ] Local regression suite, candidate validation and production promotion recorded in `docs/releases/credit-reservation.md`.
