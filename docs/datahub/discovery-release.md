# Rilascio e verifica della discovery B8

`DISCOVERY_ENABLED=false` resta il default. GET, cancellazione, review e replay idempotenti dei risultati esistenti restano disponibili quando i nuovi avvii sono disabilitati.

## Sequenza di rilascio

1. Eseguire `node scripts/discovery-migrate.mjs expand`, con `DIRECT_URL` esplicito, quindi il seed. La fase additive crea piani, candidati, outbox, passi, review, oggetti di retention e cache delle query (`20260909080000_discovery_query_cache`); mantiene l'indice usato dai vecchi client Prisma. Il seed applica le quarantene documentate nella [politica dei cataloghi](discovery-cache-policy.md).
2. Distribuire API e worker nuovi con la feature disabilitata. Verificare GDAL, storage a stream, prezzi e accesso ai cataloghi. Completare il drenaggio delle revisioni precedenti, inclusi i worker di harvest.
3. Eseguire `DISCOVERY_BACKEND_ROLLED_OUT=true node scripts/discovery-migrate.mjs contract`. La sola migrazione contract rimuove l'unicità troppo ampia fonte/identificatore; la nuova identità include l'endpoint. Non anticiparla al rollout: i vecchi upsert Prisma richiedono l'indice precedente.
4. Configurare il reconciler ogni minuto tramite `infra/discovery/reconciler.tf`, sul worker autorizzato. Il service account deve poter invocare Cloud Run. Il segreto del task resta un input sensibile del progetto infrastrutturale.
5. Distribuire il desktop; eseguire i gate seguenti su staging e abilitare la discovery soltanto dopo il risultato end-to-end.

Rollback: impostare `DISCOVERY_ENABLED=false` mantenendo la nuova API/worker per consultazione, riconciliazione e retention. Dopo la fase contract non ripristinare il vecchio binario che usa l'indice rimosso; un rollback del codice richiede prima una strategia di compatibilità per eventuali identificatori duplicati tra endpoint. Nessuna eliminazione dei risultati o delle review.

## Risorse del worker

Il kit ha un limite totale di 2 GiB, overhead compreso; gli archivi sorgente hanno un limite separato di 4 GiB decompressi. I dataset si elaborano uno per volta, i trasferimenti e lo ZIP sono a stream. Il worker richiede GDAL, inclusi `ogrinfo -json`, `gdalinfo`, `gdaltransform` e `gdalsrsinfo -o PROJJSON`, forniti dal Dockerfile Debian trixie.

Impostare `DISCOVERY_SCRATCH_PATH` su un volume con spazio di lavoro sufficiente: almeno 8 GiB per acquisizione concorrente. Su Cloud Run il filesystem scrivibile predefinito utilizza memoria; per kit grandi configurare un volume NFS/Filestore o un worker con disco effettivo. Il solo limite dell'heap Node non risolve questo vincolo. La validazione a memoria limitata deve essere ripetuta nell'ambiente di staging scelto.

Concorrenza iniziale: una acquisizione per istanza e massimo una istanza del worker discovery, così il limite di due richieste per host vale anche per il servizio nel suo insieme. Aumentare il numero di istanze richiede prima un coordinamento distribuito delle quote per host. Il semaforo HTTP limita a due richieste per host **per processo**; dimensionare il numero di istanze secondo le policy dei cataloghi. Timeout delle richieste metadata: 30 s; tre tentativi transienti. Configurare il timeout Cloud Run almeno a 1800 s per i task di estrazione. Lease di 90 s, rinnovo ogni 20 s, riconciliazione ogni minuto. Le deadline di piano e run sono rispettivamente 30 minuti e due ore.

Gli oggetti temporanei registrati prima dell'upload scadono dopo tre ore e vengono cancellati dopo la consegna. I kit seguono `DATAHUB_ARTIFACT_TTL_SECONDS`; la migrazione registra anche i kit legacy. I fallimenti di cancellazione vengono recuperati dal reconciler. Conservare i metadati decisionali secondo la retention applicativa, separata dai file.

## Gate riproducibili

- Unit: `npm run test:unit`; regressioni AOI, harvest freddo/caldo, filtri, fonti nazionali, profili, nomi duplicati, barriera di completamento, XML/ZIP e sicurezza URL.
- PostgreSQL dedicato: migrazioni e seed, quindi `npm run test:integration:ci` con `NODE_ENV=test` e un database sintetico. Inclusi idempotenza concorrente, duplicazione Cloud Tasks, crash dopo estrazione, lease scaduta, cancellazione, un solo addebito e hold chiuso, review e selezione immutabile.
- GDAL obbligatorio: `npx vitest run tests/formats`. I test falliscono se GDAL manca; verificano GeoPackage con CRS nativi differenti e file corrotti.
- Memoria: `node --max-old-space-size=64 --import tsx scripts/discovery-stream-memory.mjs`. Produce, impacchetta ed espande 256 MiB sintetici, con controllo del picco RSS. Non sostituisce il test da 2 GiB nell'ambiente di staging.
- Volume vicino al limite: impostare `DISCOVERY_MEMORY_BYTES=2146435072` sullo stesso runner, con scratch su SSD/disco effettivo. La verifica locale dello streaming non certifica Cloud Tasks/GCS né un kit GIS reale della stessa dimensione.
- Volume GIS: `node --max-old-space-size=64 --import tsx scripts/discovery-gis-memory.mjs` crea un GeoTIFF sintetico, verifica CRS/area, packaging, hash/CRC, apertura GDAL e checksum di tutti i pixel dopo l'estrazione. La CI usa 8192×8192×2; `DISCOVERY_GIS_RASTER_EDGE=32744` produce un kit prossimo a 2 GiB. Anche questa prova locale non sostituisce Cloud Tasks/GCS su staging.
- Qt e QGIS: istruzioni nel branch desktop, `tests/discovery` e test app di importazione. In locale macOS usare esclusivamente directory di build sull'SSD; non modificare i checkout o le build dell'utente per eseguire i test.
- Staging reale: `DISCOVERY_SMOKE_BASE_URL`, `DISCOVERY_SMOKE_TOKEN` e `DISCOVERY_SMOKE_MAX_CREDITS` configurati esplicitamente, quindi `node scripts/discovery-staging-smoke.mjs`. Conservare il report JSON. Lo script ricerca entrambi i profili e non autorizza automaticamente acquisizioni. Completare nella UI la selezione e l'importazione QGIS, allegando `desktop-review.json` e misure di pertinenza/copertura/tempo/costo. I risultati reali devono restare separati dalle fixture sintetiche.

Non dichiarare superato il gate staging sulla base dei soli test locali. Paginazione e quote upstream possono dare cataloghi parziali: la preview deve mostrare i requisiti ancora mancanti. Data e risoluzione mancanti non vengono inventate. Un catasto non prova proprietà pubblica; un'immagine ottica non soddisfa il requisito termico.

La versione desktop compatibile deve comprendere `content`, `spatialStatus`, `eligibleRequirementsByMode`, consenso `allowUnverifiedContent` e risultati per candidato. I piani con politica precedente rimangono consultabili, ma nuovi run ricevono `409 discovery_plan_stale`. Rollout e rollback non aggiornano retroattivamente la provenienza dei piani storici. Vedere [ADR della verifica](../adr/2026-09-09-discovery-verification.md).

L'harvest condiviso conserva il cursore dopo il limite di 20 pagine e rinnova una lease con token ad ogni pagina; un worker scaduto non può chiudere lo stato del successore. Le query STAC con bbox e CKAN tematiche appartengono al piano e non certificano l'acquisizione completa del catalogo condiviso. Quattro endpoint possono avanzare insieme, sempre entro il limite per host.

Lo smoke dei soli metadati pubblici si esegue con `node --import tsx scripts/discovery-public-smoke.mjs <report.json>`. Risultati e limiti sono separati dai benchmark in [discovery-validation.md](discovery-validation.md). Le selezioni corrette possono essere registrate nella review del piano con motivo ed evidenze; incrementano la versione e non avviano acquisizioni né modificano run esistenti.
