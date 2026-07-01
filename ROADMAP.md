# Roadmap Strata Cloud (backend)

> Documento operativo per costruire il backend **Strata Cloud** da zero fino al modello di business: desktop **GPL gratuito**, monetizzazione su **AI gestita, crediti, cloud, integrazioni, automazioni**.
>
> **Revisione:** giugno 2026 — `strata-be/` contiene una baseline Fastify/Prisma con auth, billing, crediti, Cloud Tasks, gateway managed, workspace, index, agents, enterprise foundations e public API.
>
> Il documento è scritto in italiano; identificatori, path, endpoint e nomi di modello restano in inglese.

---

## Indice

0. [Premessa strategica](#0-premessa-strategica)
1. [Vincoli architetturali](#1-vincoli-architetturali)
2. [Contratto col client desktop](#2-contratto-col-client-desktop)
3. [Vista sintetica delle fasi](#3-vista-sintetica-delle-fasi)
4. [Architettura target](#4-architettura-target)
5. [Dettaglio fasi](#5-dettaglio-fasi)
   - [B0 — Bootstrap & Autenticazione](#b0--bootstrap--autenticazione)
   - [B1 — Tier, Billing & Credits](#b1--tier-billing--credits)
   - [B2 — Managed Gateway: modelli + streaming](#b2--managed-gateway-modelli--streaming)
   - [B3 — Workspaces & Sync](#b3--workspaces--sync)
   - [B4 — Cloud RAG Index](#b4--cloud-rag-index)
   - [B5 — Managed Agents & Policies](#b5--managed-agents--policies)
   - [B6 — Team & Enterprise](#b6--team--enterprise)
   - [B7 — GIS Workers & Public API](#b7--gis-workers--public-api)
6. [Concerns trasversali](#6-concerns-trasversali)
7. [Mappa aree richieste → fasi](#7-mappa-aree-richieste--fasi)
8. [Sequenza, priorità e anti-scope](#8-sequenza-priorità-e-anti-scope)

---

## 0. Premessa strategica

Strata Desktop è un fork **GPL** di QGIS con assistant AI integrato e resta **sempre gratuito**. Il backend **Strata Cloud** non distribuisce software al client: vende **servizi**. Due binari AI convivono e devono restare entrambi attivi:

- **A) Managed** — l'utente fa login, riceve **crediti**, e le chiamate LLM/embeddings passano dal **gateway Strata** (chiavi upstream nostre, monetizziamo noi).
- **B) BYOK** — l'utente usa le proprie API key verso i provider terzi: **il backend non è richiesto**, paga l'utente il provider, noi monetizziamo eventualmente solo feature non-LLM. BYOK resta **sempre gratis** per non alienare la community OSS e gli utenti privacy-conscious.

> **Legenda stato** — `[FATTO]` implementato e in produzione · `[PARZIALE]` base presente ma incompleta · `[MANCANTE]` nessuna implementazione. Oggi: S0 + B0-B7 `[FATTO]` nel backend locale; restano smoke test staging/provider reali e integrazione client `strata`.

Il client consuma il contratto OpenAPI pubblicato a `/docs/json`: mantenere accurati request/response schema **è** il contratto tra client e backend.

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

## 3. Vista sintetica delle fasi

| Fase | Orizzonte | Obiettivo | Esito atteso | Dipende da | Area utente | Stato |
|---:|---|---|---|---|---|---|
| **B0** | breve | Bootstrap + Auth | Login (email/Google/Apple) + session token desktop | — | 1 | `[FATTO]` |
| **B1** | breve | Tier, Billing & Credits | Free/Pro su Stripe + ledger crediti + 402 | B0 | 2 | `[FATTO]` |
| **B2** | breve–medio | Managed Gateway | Streaming gestito end-to-end con addebito reale | B0, B1 | 3, 4 | `[FATTO]` |
| **B3** | medio | Workspaces & Sync | Workspace per fingerprint, base multi-tenant | B0 | 5 | `[FATTO]` |
| **B4** | medio | Cloud RAG Index | Embeddings gestiti + vector store metadata-first | B1, B3 | 6 | `[FATTO]` |
| **B5** | medio | Managed Agents & Policies | Allowlist tool/modelli per tier + preset + audit | B2, B3 | 7 | `[FATTO]` |
| **B6** | lungo | Team & Enterprise | Org, seats, SSO, policy, on-prem (≈ Fase desktop 7) | B3, B5 | — | `[FATTO]` |
| **B7** | lungo | GIS Workers & Public API | REST API + agent runs headless (≈ Fase desktop 8) | B5, B6 | — | `[FATTO]` |

**MVP commerciale = B0 + B1 + B2** (Free + Pro funzionanti col desktop).

---

## 4. Architettura target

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
    BILL[billing] --> CRED
  end

  GW -->|chiavi upstream server-side| UP["OpenAI / Anthropic / OpenRouter"]
  Backend --> DB[("Postgres + pgvector")]
  Backend --> TQ[("Google Cloud Tasks")]
  BILL --> ST["Stripe"]
```

Google Cloud Tasks: handler `billing-webhook`, `index-embedding`, `credits-grant` (mensile/idempotente), in futuro `gis-workers`.

---

## 5. Dettaglio fasi

### B0 — Bootstrap & Autenticazione

*Orizzonte: breve · Copre: area 1 (autenticazione utente)*

Fondamenta del progetto e identità utente. È il prerequisito del binario **Managed**; BYOK non lo richiede.

**Scaffold & core**
- `src/app.ts` (istanza Fastify + registrazione plugin), `src/server.ts`, `src/worker.ts`.
- `src/core/`: `config.ts` (env), `errors.ts` (factory + type guard), `retry.ts`, `prisma.ts` (singleton), `tasks.ts`, `schemas.ts` (error envelope condiviso), `sse.ts`, `health.routes.ts`, `plugins/` (error-handler, cors, swagger).
- `docker-compose` Postgres/pgvector (35432); `prisma migrate dev` iniziale.

**Modelli Prisma (chiave)**
- `User` (email, passwordHash argon2id nullable per soli-OAuth, status).
- `OAuthIdentity` (provider `google|apple`, subject, userId) — login social.
- `Session` (refresh, userAgent, revokedAt).
- `ApiToken` — **session token desktop/CLI**, salvato **hashed at rest**, è il token che il client memorizza via `setPlanSessionToken()`.
- `Account` (profilo, tier corrente), `Tier` enum (`FREE|PRO|ULTRA|ENTERPRISE`).
- `Organization` / `Membership` (stub, completati in B6).

**Endpoints (`auth`, `account`)**
- `POST /v1/auth/register` (email+password, argon2id), `POST /v1/auth/login`.
- OAuth: `GET /v1/auth/oauth/:provider` + `GET /v1/auth/oauth/:provider/callback` (**Google**, **Apple**).
- `POST /v1/auth/token` (emette session token per il desktop), `POST /v1/auth/refresh`, `POST /v1/auth/logout`, `GET /v1/auth/me`.
- `GET /v1/account/profile`, `PATCH /v1/account/profile`; lookup tier.
- Plugin di autenticazione: risolve `Bearer` → utente/tier, decora `request.user`.

**Sicurezza**
- Rate-limit su login/registrazione (Postgres), hashing argon2id, rotazione/revoca token, secret solo via env. Verifica firma sui token opachi (hash compare).

**Acceptance (`AUTH-00x`)**
1. Il desktop configura l'endpoint Plan e ottiene/incolla un session token valido.
2. `GET /v1/auth/me` con `Bearer` → 200 con tier; senza token → 401.
3. Login Google e Apple completano e creano `OAuthIdentity`.

---

### B1 — Tier, Billing & Credits

*Orizzonte: breve · Copre: area 2 (gestione consumi token)*

Trasforma l'identità in **capacità di spesa**. Introduce il ledger crediti e l'abbonamento Stripe. È il prerequisito economico del gateway.

**Modelli Prisma**
- `Plan` (configurazione tier: prezzo, grant mensile crediti, rate limit, modelli/tool ammessi — sorgente per `feature-flags`).
- `Subscription` (Stripe `customerId`, `subscriptionId`, status, currentPeriodEnd).
- `CreditLedger` — **append-only**: `type` (`grant|debit|hold|release|refund`), `amount`, `reason`, `refType/refId` (es. `chat_request`, `embedding_batch`), `createdAt`. Saldo = somma; nessun update distruttivo.
- `CreditBalance` (derivato/materializzato per lettura rapida), `MonthlyGrant` (traccia grant periodici per evitare doppi accrediti).

**Dominio `feature-flags`**
- Mapping tier → modelli ammessi, tool ammessi, grant mensile, rate limit.
- `GET /v1/features` (consumato dal client per gating coerente lato UI).

**Dominio `billing` (Stripe)**
- `POST /v1/billing/checkout` (Free/Pro), `GET /v1/billing/portal`, `GET /v1/billing/subscription`.
- `POST /v1/billing/webhook` — **verifica firma** + **idempotente** (idempotency key su event id); processa async via Cloud Task **`billing-webhook`**: su `checkout.session.completed`/`invoice.paid` → aggiorna `Subscription` + emette `grant` nel ledger.

**Dominio `credits`**
- `GET /v1/credits/balance`, `GET /v1/credits/ledger` (paginato).
- **API interna** (usata da gateway/index): pattern **hold → settle → release**
  - `hold(amount, ref)` prenota crediti **prima** della chiamata LLM (stima);
  - `settle(holdId, actualTokens)` addebita il consumo reale a fine stream;
  - `release(holdId)` rilascia su errore/abort.
- Tabella conversione **token → crediti** per modello (input/output pesati).
- Cloud Task idempotente **`credits-grant`**: accredito mensile Free/Pro.

**Acceptance (`BILL-00x`, `CRED-00x`)**
1. Checkout Stripe in test mode alza il tier; il webhook (idempotente) accredita i crediti; `balance` riflette il grant.
2. Una `hold` seguita da `settle` lascia il ledger consistente; una `hold`+`release` non addebita.
3. A crediti insufficienti l'API ritorna l'**error envelope 402** "Insufficient credits" già gestito dal client.

---

### B2 — Managed Gateway: modelli + streaming

*Orizzonte: breve–medio · Copre: aree 3 (modelli) + 4 (streaming)*

Il cuore commerciale: proxy LLM gestito che il `Provider::Plan` del desktop chiama. **Completa l'MVP** (Free+Pro operativi con il desktop).

**Catalogo modelli — `GET /v1/models`**
- Ritorna `id`, `label`, provider upstream, `context_window`, **prezzo-in-crediti**, tier-gating, capabilities/tool support. Sostituisce il dropdown hardcoded del client. Backed da `ModelCatalog` (config-driven o tabella Prisma).

**Endpoint chat — `POST /ai/messages` (SimpleFormat)**
- Accetta `{model:"managed-plan"|<id>, stream, messages[], tools?}`.
- **Provider adapter** (factory `createOpenAiAdapter` / `createAnthropicAdapter` / `createOpenRouterAdapter`): traducono SimpleFormat ↔ formato upstream e tengono le **chiavi upstream solo server-side** (mai esposte al client).
- **Streaming SSE** via `core/sse.ts`: re-emette i delta upstream come `content_block_delta` (formato già parsato dal client), forwarda i blocchi `tool_use`, chiude con `message_delta` + `usage:{input_tokens,output_tokens}`.

**Accounting integrato (il nodo dello streaming)**
1. Pre-flight: `feature-flags` valida il modello per il tier (→ **403** se vietato) e il rate limit DB-backed (→ 429).
2. `credits.hold(stima)` su input + `max_tokens`.
3. Proxy + stream.
4. Su `usage` finale: `credits.settle(actual)`; su abort/errore: `credits.release`.
5. Crediti insufficienti già in pre-flight → **402**.

**Dominio `events` (metadata-only)**
- Emissione interna dal gateway + `POST /v1/events` (batch) dal client: `chat_request`, `tokens`, `model`, `provider`, `tool_name`, `tier`, `latency`, `install_id` → mapping utente. **Mai** contenuto prompt/response né payload completi nei log.

**Acceptance (`GW-00x`, `EVT-00x`)**
1. Il `Provider::Plan` del desktop streama una completion gestita end-to-end (delta visibili nel dock).
2. I crediti sono addebitati sul **consumo reale** (settle = usage upstream).
3. Modello fuori-tier → 403; crediti esauriti → 402; rate limit → 429.
4. Gli eventi sono registrati **senza** contenuto; `install_id` mappato all'utente.

---

### B3 — Workspaces & Sync

*Orizzonte: medio · Copre: area 5 (workspaces stile Cursor)*

Introduce il **workspace** come unità multi-tenant, rispecchiando lo scope del client (`ws_[sha1(project_root)]`). È la frontiera per index, agenti e pooling crediti Team. Parallelo Cursor: workspace = repo; qui = fingerprint del progetto QGIS.

**Modelli Prisma**
- `Workspace` (`fingerprint = sha1(project_root)`, `ownerId`/`orgId`, `name`, `settings`).
- `WorkspaceMember` (ruolo, per condivisione team).
- `ChatSession` / `ChatMessage` — **sync opzionale**: **metadata-only** di default (titolo, agent, counts, timestamp); contenuto solo con **opt-in** esplicito.
- `WorkspaceSettings` (consensi privacy, `indexMode` `local|cloud`).

**Dominio `workspace`**
- `POST /v1/workspaces` (registra per fingerprint), `GET /v1/workspaces`, `GET/PATCH /v1/workspaces/:id`.
- `POST /v1/workspaces/:id/members` (sharing).
- `PUT/GET /v1/workspaces/:id/sessions` — sync metadata sessioni (feature **Pro/Team**, default **off**).

**Acceptance (`WS-00x`)**
1. Il client registra un workspace per fingerprint; due progetti distinti → due workspace distinti.
2. `WorkspaceSettings` fa round-trip; cambiare `indexMode` persiste.
3. (Pro) la lista sessioni sincronizza solo metadata; nessun contenuto senza opt-in.

---

### B4 — Cloud RAG Index

*Orizzonte: medio · Copre: area 6 (indicizzazione RAG dei layer)*

Oggi il client indicizza **solo localmente** (E5-small **384-dim** ONNX) o via **BYOK** (OpenRouter/OpenAI). Il cloud index offre **embeddings gestiti** + vector store condiviso (sync team, modelli migliori senza ONNX locale), restando **metadata-first**.

**Modelli Prisma + pgvector**
- `IndexProject` (per `workspaceId` + `providerId`/`modelId` — rispecchia `ws_[sha1]_[provider]`; index separati per provider come nel client).
- `Chunk`: `sourceType` (`file|layer`), `relativePath`, `layerId`, `chunkIndex`, `text?`, `contentHash` (SHA1, per **dedup**), `providerId`, `modelId`, `embeddingDimension`, `embedding` (`vector`), `featureIdMin/Max`, `sourceMtime`. **Niente** WKT/geometrie/coordinate/datasource URI di default.
- `IndexJob` (stato reindex async).

**Dominio `index`**
- `POST /v1/embeddings` — **batch** che il nuovo provider `strata-cloud` del client chiama: `{texts[], role: "query"|"passage"}` → vettori float32. Integrazione minima: il client tiene la sua SQLite locale ma usa **embeddings gestiti** (parità BYOK ma managed).
- `POST /v1/index/:ws/chunks` — upsert con **dedup per contentHash**; embedding async via Cloud Task **`index-embedding`**.
- `POST /v1/index/:ws/search` — ricerca semantica server-side (pgvector/cosine) con output che **rispecchia lo schema del tool `search_workspace`** (`{source_type, path, chunk_index, score, text, [layer_id, feature_id_min/max]}`), così il tool client può puntare cloud o locale in modo trasparente.
- `GET /v1/index/:ws/status` — parità con `index_status` (file/chunk count, last sync). Reindex incrementale (contentHash + `sourceMtime`); `ReplaceScope` `All|AllFiles|AllLayers|SingleLayer`.

**Privacy enforcement (load-bearing)**
- Rifiuto **server-side** di geometrie/coordinate/datasource URI → **422**; metadata-only di default; remote embeddings **opt-in**; encryption at rest; isolamento per `orgId` + workspace fingerprint.
- Default **384-dim** per garantire swap local↔cloud; dimensioni superiori come opzione **Pro** (IndexProject separato per provider).

**Acceptance (`IDX-00x`)**
1. Il provider `strata-cloud` del client riceve vettori coerenti (dim 384) e popola la sua SQLite.
2. Ingest chunk con dedup per `contentHash`; reindex incrementale non riembedda chunk invariati.
3. `search` ritorna ranking conforme allo schema del tool; un payload con geometrie → **422**.

---

### B5 — Managed Agents & Policies

*Orizzonte: medio · Copre: area 7 (gestione agenti)*

Gli agenti (`reviewer/planner/editor`) e il loop tool **restano client-side**. Il backend gestisce **quali agenti/tool/modelli** un tier/org può usare, i **preset gestiti** e l'**audit cloud** — authoritative per il binario Managed (defense-in-depth oltre al filtro client `allowedToolsForActiveAgent`).

**Modelli Prisma**
- `AgentPreset` (`mode`, `systemPromptRef`, `allowedTools[]`, `allowedModels[]`, scope `global|org`).
- `AgentPolicy` (tier/org → modi consentiti, tool allowlist, requisiti di approvazione).
- `AuditEvent` (cloud, **metadata-only**: `agent_run`, `tool_used`, esito — nessun contenuto).

**Endpoints**
- `GET /v1/agents` — preset disponibili per tier/org (il client può esporre preset gestiti oltre ai 3 built-in).
- `GET /v1/agents/policy` — allowlist tool+modelli authoritative per managed mode.
- `POST /v1/audit` — ingest audit metadata-only (Team/Enterprise), rispecchia l'audit log locale del client.
- Il **gateway** (B2) consulta `AgentPolicy` per rifiutare tool/modelli non ammessi.

**Acceptance (`AGT-00x`)**
1. La lista tool/modelli tier-gated è servita e applicata in pre-flight dal gateway.
2. Un preset gestito è selezionabile dal client.
3. Gli audit event sono registrati **senza** contenuto prompt.

> L'esecuzione **server-side** del loop agente (agente eseguito in cloud) è rinviata a **B7**.

---

### B6 — Team & Enterprise

*Orizzonte: lungo · Allinea: Fase desktop 7 (Team ed Enterprise)*

Governance e deployment per organizzazioni.

- **Org & seats**: `Organization`, `Seat`, `Role` (admin/member); **crediti pooled** a livello org (Team).
- **SSO/SAML + SCIM**: `SsoConnection`, provisioning utenti; callback SSO.
- **Policy**: `OrgPolicy` model policy (allow/block modelli), data policy (forza index locale / blocca remote embeddings).
- **Audit & compliance**: `AuditExport` (export enterprise), DPA, GDPR.
- **Deployment**: private cloud / **on-prem** (self-host del backend), modalità air-gapped / BYOK-org.
- Endpoints admin console + `/v1/orgs/:id/policy` + gestione seat + usage analytics.

Backlog `ENT-00x` (allineato agli item `ENT-*` della roadmap desktop).

---

### B7 — GIS Workers & Public API

*Orizzonte: lungo · Allinea: Fase desktop 8 (Strata CLI, GIS Workers)*

Esecuzione remota e integrazioni esterne.

- **Public REST API**: API key + scopes per integrazioni terze.
- **GIS Workers**: orchestrazione **QGIS headless** (Google Cloud Tasks + pool container) per batch/scheduled agent runs; coda **approvazione umana**; webhook.
- **Cloud agent loop**: l'esecuzione server-side dell'agente rinviata da B5 (il backend esegue il loop tool in ambiente headless).
- Scheduled runs, dashboard di orchestrazione.

Backlog `WRK-00x` (allineato agli item GIS Workers della roadmap desktop).

---

## 6. Concerns trasversali

Validi per **tutte** le fasi; non sono una fase a sé.

| Tema | Pratiche |
|---|---|
| **Sicurezza** | Chiavi upstream **solo server-side**; token hashed at rest; rate limit DB-backed; anti **credit-farming**/abuse; CORS stretto; secret via env/secret manager |
| **Osservabilità** | Logging strutturato **senza contenuto** prompt/response; metriche (latency, token, errori per modello); tracing; dominio `events` come fonte business |
| **Multi-tenancy** | Scoping per `orgId`/`workspaceId` su ogni query; isolamento dati index; opzione **data residency EU** |
| **Idempotency** | Webhook Stripe e operazioni crediti idempotenti (chiavi su event/ref id) |
| **Testing** | Unit (Prisma mockato) su service/repository; integration su Postgres reale + local Cloud Tasks adapter (`docker compose`); **contract test** sull'OpenAPI consumato dal client (`/docs/json`) |
| **Disciplina DB** | Migrazioni mai editate dopo apply; `migrate deploy` in staging/prod; `createdAt`/`updatedAt` ovunque |
| **GDPR** | Right-to-delete, export dati, DPA enterprise; metadata-first sull'index |

---

## 7. Mappa aree richieste → fasi

| # | Area richiesta | Fase | Seam client da onorare |
|---|---|---|---|
| 1 | Autenticazione utente | **B0** | `setPlanSessionToken()`, `Bearer` token |
| 2 | Gestione consumi token | **B1** | HTTP 402 `creditsExhausted()` |
| 3 | Modelli AI disponibili Strata | **B2** | dropdown modelli → `GET /v1/models` |
| 4 | Streaming | **B2** | `POST /ai/messages` SSE `content_block_delta` + `usage` |
| 5 | Workspaces (stile Cursor) | **B3** | scope `ws_[sha1(project_root)]` |
| 6 | Indicizzazione RAG layer | **B4** | registry `QgsAiEmbeddingProvider` → `strata-cloud` |
| 7 | Gestione agenti | **B5** | modi `reviewer/planner/editor`, `allowedToolsForActiveAgent` |

---

## 8. Sequenza, priorità e anti-scope

**Priorità (P0 → P3)**

| Priorità | Cosa | Perché |
|---|---|---|
| **P0** | **B0 + B1 + B2** = MVP commerciale (Free+Pro col desktop) | Senza gateway+crediti non si monetizza |
| **P0 (client)** | Tool GIS nativi + dataset assistant (repo `strata/`, non backend) | Senza, il tier Pro ha poco valore |
| **P1** | `events`/telemetria, catalogo modelli (parte di B2) | Capire chi usa cosa, gating modelli |
| **P2** | **B3** Workspaces, **B4** Cloud RAG | Feature Pro, sync team |
| **P3** | **B5** Agents policy, **B6** Enterprise, **B7** Workers/API | Team/Enterprise (Fasi desktop 7–8) |

**Anti-scope (non fare ora)**
- SSO enterprise, chat API pubblica completa, **index cloud con geometrie** (mai di default), marketplace.
- **BYOK resta sempre gratis**: nessun gate sul core GIS, nessun account obbligatorio per usare Strata.

> *"Strata non è ChatGPT sulla mappa — è un assistente GIS che ti porta dal dato grezzo al layer pronto."* Il backend monetizza i **servizi** attorno a questo, non il software.
