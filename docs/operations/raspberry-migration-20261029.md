# Strata: migrazione Raspberry del 29 ottobre 2026

Il progetto Google Cloud `strata-dev-qgis` ha fatturazione disabilitata (`billingEnabled: false`). Tutti i cinque servizi Cloud Run sono stati eliminati dopo la migrazione; prima erano state rimosse 88 revisioni obsolete. Gli altri progetti dell’account Google non sono stati modificati. I consumi già maturati restano da fatturare.

## Servizi attivi

| Funzione | Indirizzo |
| --- | --- |
| App | https://app.getstrata.org |
| Conversione disegni | https://dwg.getstrata.org |
| API | https://api.getstrata.org |
| Bandi PNR | https://bandipnr.getstrata.org |
| Endpoint desktop | https://api.getstrata.org/ai/messages |

Host: `frasma@100.87.252.83`. Stack Docker Compose `/mnt/ssd/strata/compose.yaml`, progetto `strata`, rete privata `10.66.44.0/24`. I container backend, frontend, drawings, chroma, bandipnr e tunnel ripartono automaticamente. Le porte 8430–8433 sono associate solo a localhost. Cloudflare Tunnel pubblica i quattro domini; `/internal/*` dell’API restituisce 404 dall’esterno.

Il database Postgres rimane su Supabase, invariato. Chroma locale conserva i dati in `data/chroma`: il servizio Google aveva zero collezioni nel database predefinito. I 59 oggetti GCS (21.438.055 byte) sono copiati in `data/objects`, verificati con SHA-256 e risincronizzati al cambio servizio. Upload e download usano URL firmati con scadenza. Le eventuali tariffe di Supabase e dei provider AI restano separate da Google Cloud.

## Code e pianificazione

Il backend usa `TASK_QUEUE_DRIVER=filesystem`, `TASK_QUEUE_PATH=/data/tasks` e `LOCAL_TASK_DRAIN_MS=1000`. La coda su SSD conserva i task tra i riavvii, deduplica gli identificativi, riprova gli errori e mantiene per 24 ore i completamenti. Eseguire una sola istanza backend per questo driver. I task sono consegnati almeno una volta: i gestori devono restare idempotenti.

Sono replicati i tre job attivi di Google: provider-health ogni 5 minuti, agent-jobs-reconcile ogni minuto, credits-grant una volta al giorno (prima esecuzione del giorno sul nuovo runtime). Cloud Scheduler e Cloud Tasks Google sono stati messi in pausa prima dello spegnimento. Nessun task era in attesa al cambio.

Il webhook Stripe esistente è stato aggiornato a `https://api.getstrata.org/v1/billing/webhook`, preservando firma e configurazione degli eventi.

## Desktop

Su questo Mac sono state aggiornate le impostazioni `provider\plan\endpoint` dei profili Strata e QGIS in Application Support. Il valore predefinito nel sorgente desktop `src/app/ai/qgsaimodelrouter.cpp` è stato aggiornato; il desktop non è stato ricompilato né distribuito ad altri computer.

Sugli altri desktop impostare il servizio cloud su `https://api.getstrata.org/ai/messages` e riavviare Strata. In alternativa avviare con la variabile `STRATA_PLAN_ENDPOINT` impostata a quell’URL se il profilo non contiene un override esplicito. Gli indirizzi Google `run.app` precedenti sono spenti e non inoltrano più le richieste.

## Gestione e ripristino sul Raspberry

```sh
ssh -o BatchMode=yes frasma@100.87.252.83
cd /mnt/ssd/strata
docker compose ps
curl -fsS http://127.0.0.1:8431/health/ready
docker compose up -d
```

Configurazioni riservate in `config/`; non stamparle, pubblicarle o aggiungerle a Git. Volumi persistenti in `data/`; non usare `docker compose down -v` e non cancellarli. Prima degli aggiornamenti salvare configurazioni e dati, inclusa la coda, con permessi riservati. Le immagini ARM sono caricate localmente sul Raspberry e sul Mac con tag `raspberry-20261029`; gli archivi sorgenti sono in `backups/`. Il backend parte dal commit di produzione `1b0a30c` più le modifiche del worktree `ops/raspberry-migration-20261029`, integrate nella linea principale durante la preparazione della release 1.7.0.

Backup della migrazione sul Mac: `/Users/francesco/.local/state/strata-raspberry-migration-20261029` (directory privata). Copie dei sorgenti e dell’inventario originale anche in `/mnt/ssd/strata/backups/`. Conservare una copia esterna del volume SSD per proteggersi dal guasto del Raspberry; il backup sullo stesso disco non copre questo caso.

Il tunnel Cloudflare resta soggetto ai limiti del piano, compresi dimensione massima della singola richiesta e timeout. Il trasferimento sintetico piccolo è verificato; non è stato validato un upload da 256 MB né una conversione superiore al timeout del tunnel.

## Verifiche eseguite

- Build TypeScript e immagini ARM64 completate.
- 88 file di test unitari, 417 test passati.
- Readiness pubblica: database, coda e Chroma tutti `true`.
- App e Bandi HTTP 200; DWG indirizza alla pagina prevista; API interne non esposte.
- Login con credenziali sintetiche non valide restituisce 401 attraverso frontend e backend.
- Webhook senza firma respinto con 400.
- Conversione PDF vettoriale sintetica HTTP 200, output DXF/PNG/DWF prodotto.
- Upload firmato HTTP 201 e download HTTP 200 con contenuto identico; oggetto di prova eliminato.
- Cicli dei tre job completati senza retry, anche dopo il riavvio del backend.
- Controllo finale: API, App, DWG e Bandi HTTP 200; vecchio endpoint Google HTTP 404.

Non è stato eseguito un pagamento reale né una richiesta AI a consumo. Le verifiche sono eseguite localmente; nessun runner CI cloud viene avviato.

