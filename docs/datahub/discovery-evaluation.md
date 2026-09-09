# Ripetere la valutazione backend della discovery

Il [rapporto dell'8 settembre 2026](discovery-efficacy-2026-09-08.md) separa contratti sintetici, efficacia su cataloghi reali e gate distribuiti. I runner non leggono implicitamente `.env`: la configurazione viene passata esplicitamente. Usare un checkout isolato e output sull'SSD, senza compilazioni nel checkout locale.

Il [confronto dopo i fix del 9 settembre](discovery-efficacy-2026-09-09.md) conserva i risultati Milano/Roma, i casi esterni Bologna/Torino e le conferme mirate WFS/GIS, con revisioni distinte e limiti di validità espliciti.

## Prerequisiti

Node ≥22, dipendenze del repository e client Prisma già generato; PostgreSQL 17 con pgvector; Chroma 1.5.3; GDAL con `ogrinfo -json` e `gdalinfo`; `unzip`. L'assenza di GDAL deve far fallire la prova. Per questa esecuzione: Node 24.3.0 e GDAL Homebrew.

Il runner live richiede intenzionalmente PostgreSQL su `127.0.0.1:35433`, database **`strata_discovery_efficacy_test`**. All'inizio di ogni prova fredda cancella cataloghi dinamici e stato di harvest in quel database; non usarlo per altri dati. La suite sintetica deve usare un secondo database, **`strata_discovery_test`**, perché resetta le tabelle applicative. I due processi non devono condividere il medesimo database.

Esempio di infrastruttura isolata, da creare una sola volta:

```sh
export DISCOVERY_EVAL_ROOT=/Volumes/LLM_MODELS/strata-discovery-validation/efficacy
mkdir -p "$DISCOVERY_EVAL_ROOT/postgres" "$DISCOVERY_EVAL_ROOT/chroma" "$DISCOVERY_EVAL_ROOT/tmp"
docker run --detach --name strata-discovery-efficacy-test \
  --publish 127.0.0.1:35433:5432 \
  --mount "type=bind,source=$DISCOVERY_EVAL_ROOT/postgres,target=/var/lib/postgresql/data" \
  --env POSTGRES_USER=strata_eval --env POSTGRES_PASSWORD=synthetic-discovery-eval \
  --env POSTGRES_DB=strata_discovery_efficacy_test pgvector/pgvector:pg17
docker run --detach --name strata-discovery-chroma-test \
  --publish 127.0.0.1:38003:8000 \
  --mount "type=bind,source=$DISCOVERY_EVAL_ROOT/chroma,target=/data" \
  --read-only --tmpfs /tmp:size=64m --log-driver none chromadb/chroma:1.5.3
docker exec strata-discovery-efficacy-test \
  createdb -U strata_eval strata_discovery_test
```

Attendere `pg_isready` prima di `createdb`. Se i container/database di test esistono già, riutilizzarli. Il database di sviluppo sulla porta 35432 resta escluso. La password sopra identifica soltanto il cluster sintetico locale.

Salvare sull'SSD due file di configurazione, permessi `0600`; non inserirli in Git. Configurazione minima comune:

```dotenv
NODE_ENV=test
DATABASE_URL=postgresql://strata_eval:synthetic-discovery-eval@127.0.0.1:35433/strata_discovery_efficacy_test
DIRECT_URL=postgresql://strata_eval:synthetic-discovery-eval@127.0.0.1:35433/strata_discovery_efficacy_test
JWT_SECRET=synthetic-discovery-efficacy-jwt
TASK_HANDLER_SECRET=synthetic-discovery-efficacy-tasks
DISCOVERY_ENABLED=true
TASK_QUEUE_DRIVER=local-test
DATAHUB_STORAGE_DRIVER=local-test
DATAHUB_PUBLIC_BASE_URL=http://127.0.0.1:35435
DATAHUB_LOCAL_STORAGE_PATH=/Volumes/LLM_MODELS/strata-discovery-validation/efficacy/artifacts
DISCOVERY_SCRATCH_PATH=/Volumes/LLM_MODELS/strata-discovery-validation/efficacy/scratch
TMPDIR=/Volumes/LLM_MODELS/strata-discovery-validation/efficacy/tmp
EMBEDDINGS_PROVIDER=local-test
INDEX_VECTOR_STORE=chroma
CHROMA_URL=http://127.0.0.1:38003
WEB_SEARCH_PROVIDER=local-test
WEB_FETCH_PROVIDER=local-test
```

Chiamare questo file `test.env`. Per `synthetic.env` cambiare il database in entrambi gli URL a `strata_discovery_test`. Non includere credenziali di produzione. Il runner live imposta `NODE_ENV=development` per attivare le verifiche HTTP/GIS reali, disabilita Stripe/OpenRouter e usa account generati con crediti sintetici.

Migrazioni e seed, per ciascuno dei due file:

```sh
node_modules/.bin/dotenv -o -e "$DISCOVERY_EVAL_ROOT/test.env" -- npm run migrate:ci
node_modules/.bin/dotenv -o -e "$DISCOVERY_EVAL_ROOT/test.env" -- npm run db:seed:ci
node_modules/.bin/dotenv -o -e "$DISCOVERY_EVAL_ROOT/synthetic.env" -- npm run migrate:ci
node_modules/.bin/dotenv -o -e "$DISCOVERY_EVAL_ROOT/synthetic.env" -- npm run db:seed:ci
```

## Contratti, regressioni e formati

```sh
node_modules/.bin/dotenv -o -e "$DISCOVERY_EVAL_ROOT/synthetic.env" -- \
  node_modules/.bin/vitest run tests/integration tests/formats tests/unit \
  --reporter=json --outputFile="$DISCOVERY_EVAL_ROOT/results.json"
npm run typecheck:discovery-eval
TMPDIR="$DISCOVERY_EVAL_ROOT/tmp" node --max-old-space-size=64 --import tsx scripts/discovery-stream-memory.mjs
TMPDIR="$DISCOVERY_EVAL_ROOT/tmp" DISCOVERY_GIS_RASTER_EDGE=32744 node --max-old-space-size=64 --import tsx scripts/discovery-gis-memory.mjs
```

`npm run test:discovery:efficacy` limita l'esecuzione ai test dei due profili, con la stessa configurazione PostgreSQL. I requisiti attesi sono indipendenti dal codice del profilo. Dopo il fix del 9 settembre, `Public parks` è un test ordinario: nessun fallimento atteso viene conteggiato come controllo soddisfatto.

La CI ordinaria include queste fixture in `tests/integration`. Il runner live è manuale perché disponibilità e dati upstream variano; non sostituisce i gate sintetici e non inserisce coordinate reali nelle fixture.

## Cataloghi reali e acquisizioni

Usare una directory output nuova a ogni esecuzione; il download dei kit non sovrascrive file precedenti. La porta HTTP 35435 deve essere libera. Non avviare contemporaneamente i due runner live.

```sh
node_modules/.bin/dotenv -o -e "$DISCOVERY_EVAL_ROOT/test.env" -- \
  npm run eval:discovery -- "$DISCOVERY_EVAL_ROOT/live-run-01"
node_modules/.bin/dotenv -o -e "$DISCOVERY_EVAL_ROOT/test.env" -- \
  npm run eval:discovery:supplement -- "$DISCOVERY_EVAL_ROOT/supplement-01"
```

Il primo runner esegue Milano/Roma × due profili × freddo/caldo e acquisisce solo i casi freddi. Salva snapshot incrementali, operazioni persistite, accounting, kit e ispezioni. Il secondo verifica il WFS Lazio in modalità servizio/file, testo libero, omonimie, legacy, versione del piano, cancellazione e review. Il limite file è 16 MiB; nessuna acquisizione alternativa implicita.

Per Bologna/Torino impostare `DISCOVERY_EVAL_HOLDOUT=true` sul primo runner e scegliere una directory distinta. Prima di avviare i piani vengono interrogati i metadati ufficiali dei dataset di riferimento, conservandone disponibilità, URL, timestamp e hash dell'evidenza. Non vengono inseriti nel registry per favorire la misura. Il confronto registra recupero delle fonti note, richieste HTTP, byte di rete/ispezione, cache, arresti per limiti, selezionabilità, durata e costo. La sessione HTTP viene rinnovata durante prove lunghe.

Per confermare un fix su un caso specifico si possono impostare `DISCOVERY_EVAL_CITY` e `DISCOVERY_EVAL_PROFILE`. Il report riporta `targeted=true` e il numero effettivo di esperimenti attesi: queste prove non devono essere presentate come l'intero confronto di otto ricerche.

Per gli archivi incerti il campionamento conserva i limiti precedenti, ma invia anche il consenso esplicito richiesto dal nuovo contratto. Un contenuto identificato in anteprima non è ancora una verifica completa GDAL/QGIS. Dataset con area ignota possono fallire il controllo dell'estensione dopo il download; questo risultato va riportato, senza considerarli consegnati.

`case.status=COMPLETED` significa che l'esperimento ha finito di raccogliere misure: controllare separatamente `plan.coverage`, `acquisition.run.status`, `assessment` e `guards[].passed`. Un processo concluso correttamente non certifica efficacia o copertura completa. Un run di acquisizione fallito resta nel rapporto e non viene contato come consegna riuscita.

Con provider `local-test`, il budget della ricerca è 1 credito e il fallback non parte. Per una prova distinta del fallback reale configurare `WEB_SEARCH_PROVIDER=brave` oppure `serper` con la relativa chiave dell'account di test, e `WEB_FETCH_PROVIDER=jina` (chiave Jina opzionale). Il runner usa allora un tetto di 20 crediti per ricerca: massimo quattro query e quattro letture, senza aumentare il budget; può consumare quote upstream. OpenRouter resta disabilitato, quindi l'efficacia LLM non è coperta da questo runner.

Impostare `DISCOVERY_EVAL_REQUIRE_WEB=true` per il gate dedicato: il runner fallisce prima di iniziare se sono configurati provider sintetici e fallisce il gate se nessun piano esercita effettivamente il fallback. La mancanza di credenziali o il mancato esercizio del provider non sono successi. Il budget di 20 crediti è un tetto per piano, mai ampliato automaticamente.

## Lettura del risultato e pulizia

Confrontare soltanto esecuzioni con revisione, seed, provider, budget e politica di selezione dichiarati. Separare errori di trasporto, record non verificati, copertura dei requisiti, pertinenza manuale e consegna GIS. Conservare gli snapshot prima di correggere il prodotto per misurare il miglioramento sul medesimo campione.

Gli URL firmati vengono rimossi dai JSON del runner. Log HTTP e dati scaricati restano sul volume locale; non pubblicarli in Git. Alla fine fermare esclusivamente i container di test se non servono più, preservando i dati per l'audit. Per il rilascio restano obbligatori i [gate di staging](discovery-release.md).
