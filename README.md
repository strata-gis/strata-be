# Strata Cloud Backend

**Backend API per AI gestita, account, billing e servizi cloud — pensato per [Strata Desktop](https://github.com/strata-gis/strata).**

Strata Desktop è un assistente GIS open source (fork di QGIS), **gratuito e GPL**. Questo backend alimenta il piano **managed cloud**: l’utente fa login, consuma crediti e usa l’AI tramite il gateway Strata, senza portarsi dietro le proprie API key.

La modalità **BYOK** (bring your own key) resta sempre disponibile sul desktop e **non richiede** questo server.

---

## Cosa fa

Strata Cloud sta tra **Strata Desktop** e i provider AI upstream (OpenAI, Anthropic, OpenRouter). Gestisce identità, pagamenti, contabilità dei crediti, rate limit e funzionalità cloud rispettose della privacy — esponendo un contratto **OpenAPI** stabile su `/docs/json`, che il client desktop consuma direttamente.

```mermaid
flowchart LR
  Desktop["Strata Desktop\n(GPL, gratuito)"]
  Backend["Strata Cloud\n(questo repo)"]
  Providers["Provider LLM\nOpenAI · Anthropic · OpenRouter"]
  DB[("PostgreSQL\nregistry + pgvector rollback")]
  Chroma[("ChromaDB\nworkspace vectors")]
  Tasks["Google Cloud Tasks"]

  Desktop -->|"Bearer token · chat SSE"| Backend
  Desktop -->|"embeddings · search · workspace"| Backend
  Backend --> Providers
  Backend --> DB
  Backend --> Chroma
  Backend --> Tasks
```

---

## Funzionalità

### Identità e account
- Registrazione e login email/password con JWT e refresh token opachi
- Login social OAuth (Google, Apple Sign In)
- Profilo utente e tier (`FREE`, `PRO`, `ULTRA`, `ENTERPRISE`)

### Billing e crediti
- Abbonamenti e checkout Stripe
- Webhook per il ciclo di vita delle subscription
- Ledger crediti con hold / settle / release
- Grant mensili per tier (job asincroni via task queue)
- **HTTP 402** quando i crediti sono esauriti — segnale che il desktop intercetta

### Gateway AI gestito
- `POST /ai/messages` — chat in SimpleFormat con **streaming SSE** (delta in stile Anthropic)
- Routing verso provider upstream con addebito crediti per richiesta
- `GET /v1/models` — catalogo modelli per il menu del desktop
- `GET /v1/features` — feature flags per tier (modelli e tool consentiti)

### Workspace e indice cloud
- Workspace identificati da fingerprint progetto (`sha1` della root)
- Embeddings gestiti a 384 dimensioni, **metadata-first** (niente geometrie grezze di default)
- Knowledge Base con registry Postgres, job asincroni e Chroma isolato per collection `ws_<workspaceId>`
- Ricerca semantica compatibile con `search_workspace`; rollback tramite `INDEX_VECTOR_STORE=pgvector`
- Ruoli `owner`, `member`, `viewer` applicati centralmente prima di ogni accesso allo store
- Web search (Brave in produzione, adapter deterministico in locale/test)
- Rules & Skills private per workspace, con CRUD owner/member e viewer read-only

### Gallery pubblica
- `GallerySkill` e `GalleryRule` curati, con provenance, licenza, attribution e hash del Markdown
- lettura anonima degli elementi enabled; mutazioni riservate a `STAFF` e `ADMIN`
- seed idempotente da `docs/gallery` del repository desktop, verificato dal manifest bloccato in `gallery-content.lock.json`

### Agenti e policy
- Preset server-side (`reviewer`, `planner`, `editor`)
- Allowlist di tool e modelli per tier
- Run agenti con approvazioni e audit trail

### Enterprise
- Organizzazioni, membri e gestione posti (seats)
- Configurazione SSO
- Eventi di audit enterprise

### Public API e GIS workers
- API key per automazione e integrazioni headless
- Orchestrazione GIS worker runs via task queue
- Superficie REST documentata sotto `/v1`

### Piattaforma
- Health check su `/health/ready` (database + task queue + Chroma quando attivo)
- Documentazione interattiva su `/docs`
- Job asincroni con **Google Cloud Tasks** (adapter in-process in dev/CI)
- Eventi analytics strutturati — solo metadata, mai contenuto di prompt/risposte

---

## Stack

| Layer | Tecnologia |
|-------|------------|
| HTTP | [Fastify](https://fastify.dev/) 5 |
| Linguaggio | TypeScript (strict) |
| ORM | [Prisma](https://www.prisma.io/) 7 + PostgreSQL |
| Vettori | [Chroma](https://www.trychroma.com/) 1.5.3 + pgvector per rollback |
| API docs | `@fastify/swagger` + Swagger UI |
| Validazione | TypeBox / JSON Schema |
| Job | Google Cloud Tasks |
| Pagamenti | Stripe |
| Test | Vitest |

Richiede **Node.js ≥ 22**.

---

## Avvio rapido

### Prerequisiti

- Node.js 22+
- Docker (Postgres e Chroma locali)

### 1. Dipendenze

```bash
npm ci
npx prisma generate
```

### 2. Environment

```bash
cp .env.example .env
# Modifica .env — al minimo JWT_SECRET e TASK_HANDLER_SECRET
```

### 3. Database

```bash
npm run db:up          # Postgres :35432 + Chroma :38000
npm run migrate:dev    # prima installazione schema
npm run db:seed        # catalogo tier, prezzi modelli, preset agenti
npm run db:seed:gallery -- --content-dir ../strata/docs/gallery
```

### 4. Server

```bash
npm run dev            # API su http://localhost:3001
npm run worker         # bootstrap schedule Cloud Tasks (terminale separato)
```

Apri **http://localhost:3001/docs** per l’explorer API interattivo.

---

## Test

```bash
npm run test:unit              # veloci — nessun database
npm run test:integration       # richiede Docker + DB di test migrato
npm test                       # entrambi i layer
```

Workflow integration locale:

```bash
npm run db:up
npm run migrate:test
npm run db:seed:test
npm run test:integration
```

Su ogni push e PR verso `main`, [`.github/workflows/ci.yml`](.github/workflows/ci.yml) esegue typecheck, unit test, integration test (Postgres + Chroma reali) e build di produzione.

## Cutover Chroma e rollback

`INDEX_VECTOR_STORE` seleziona un solo adapter: non viene eseguito dual-write continuo. In produzione la variabile è obbligatoria. Chroma deve essere raggiungibile su rete privata o tramite proxy autenticato; `CHROMA_AUTH_TOKEN`, quando presente, viene inviato esclusivamente come `x-chroma-token`.

Procedura di rollout:

```bash
# 1. Deploy con INDEX_VECTOR_STORE=pgvector e Chroma già pronto/readiness verde
npm run index:backfill -- --dry-run
npm run index:backfill

# 2. Imposta INDEX_VECTOR_STORE=chroma, poi ripeti per coprire la finestra di cutover
npm run index:backfill
```

Il backfill è idempotente, non apre nuovi hold e normalizza i vecchi `IndexChunk` in file sintetici. Il rollback consiste nel ripristinare `INDEX_VECTOR_STORE=pgvector`. Gli endpoint KB accettano testo già estratto e richiedono `contentOptIn: true` per ogni ingest; non accettano blob, path assoluti, geometrie, WKT o URI datasource.

---

## Struttura del progetto

```text
src/
  app.ts                 wiring Fastify
  server.ts              entry point HTTP
  worker.ts              bootstrap Cloud Tasks
  core/                  config, errori, prisma, tasks, swagger, health
  modules/<domain>/      routes · schema · service · repository
prisma/
  schema.prisma          schema database
  migrations/            migrazioni versionate
  seed.ts                catalogo tier (upsert idempotente)
  seed-gallery.ts        gallery canonica (upsert + disable dei seed rimossi)
tests/
  unit/                  service con Prisma mockato
  integration/           app completa + Postgres reale
```

Regola architetturale: **Route → Service → Repository → Prisma**. La business logic non tocca l’ORM fuori dai repository.

---

## Profili environment

| File | Uso |
|------|-----|
| `.env` | Sviluppo locale |
| `.env.test` | Test di integrazione (database `strata_test`) |
| `.env.production` | Supabase + Cloud Tasks (mai committare segreti) |

In produzione il database è **Supabase PostgreSQL**; i job asincroni girano su **Google Cloud Tasks** in `europe-west1`.

---

## Deploy su Cloud Run

Servizio `strata-be`, progetto `strata-dev-qgis`, region `europe-west1`.

URL pubblico desktop/web:

`https://strata-be-372580174147.europe-west1.run.app`

Dopo ogni deploy (o aggiornamento del servizio), mantenere **almeno un'istanza calda** così il login desktop non incappa nel cold start (timeout Qt → «Operation canceled»):

```bash
gcloud run services update strata-be \
  --project strata-dev-qgis \
  --region europe-west1 \
  --min-instances=1 \
  --cpu-boost
```

Note:

- `--min-instances=1` evita scale-to-zero; `--cpu-boost` accelera lo startup delle revisioni nuove.
- Il client desktop usa `…/ai/messages` come Plan endpoint e autentica su `/v1/auth/login` + `/v1/auth/token` sulla stessa origin.
- Health: `GET /health` e `GET /health/ready`.

---

## Documentazione

| Documento | Contenuto |
|-----------|-----------|
| [`ROADMAP.md`](ROADMAP.md) | Fasi prodotto, contratto desktop, stato feature |
| [`AGENTS.md`](AGENTS.md) | Guida contributor, comandi, regole di codice |
| `/docs/json` | OpenAPI live (source of truth per Strata Desktop) |

---

## Licenza

Proprietaria — vedi [`LICENSE`](LICENSE).

Strata Desktop resta **GPL**. Questo backend è il layer cloud commerciale che monetizza l’AI gestita e le funzionalità team, senza limitare il client open source.
