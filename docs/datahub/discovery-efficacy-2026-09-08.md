# Discovery B8 — integrazione ed efficacia, 8 settembre 2026

**Esito: affidabilità dei contratti verificata nel backend locale; efficacia insufficiente per abilitare la discovery.** Nel campione Milano/Roma nessuno dei quattro progetti raggiunge la copertura completa: 5 requisiti verificati su 20. La prudenza nel dichiarare le lacune funziona, ma la selezione contiene dati fuori area, perde fonti locali e offre file che il worker non riesce a consegnare.

Etichette: `scope:connector`, `change:code`, `reuse:candidate`. Revisione valutata: `53b30eb9c41f0e0394ad0eb62e3d61ece2631451`; codice applicativo della serie a `5051e9f`. Questa consegna aggiunge runner, test e documentazione, senza correggere il prodotto durante la misura. [Procedura riproducibile](discovery-evaluation.md).

## Metodo e ambiente

- Fastify avviato su HTTP loopback; registrazione di un account sintetico tramite API pubblica, autenticazione e contratti TypeBox. PostgreSQL 17 dedicato, 34 migrazioni e seed del registry: 49 fonti abilitate. Database utente e produzione esclusi.
- Risoluzione AOI → piano persistito → harvest reale → verifiche reali di distribuzione → anteprima → selezione esplicita → run → download firmato → hash/CRC/manifest → apertura GDAL → ledger e hold. Le consegne dei task passano attraverso gli stessi handler interni usando l'adapter locale; storage a stream su SSD.
- Due città × due profili × catalogo freddo/caldo: otto ricerche. Il freddo elimina soltanto record dinamici e stato di harvest nel database dedicato; l'indice AOI e la fonte ISTAT curata restano disponibili. Il caldo segue immediatamente la medesima ricerca. Le quattro coppie non sono otto progetti indipendenti.
- Budget ricerca di **1 credito sintetico** per piano: registry e cataloghi reali, nessuna query web o chiamata LLM. Nessuna chiave Brave/Serper disponibile. Il test del fallback con provider reale resta aperto; i test sintetici del fallback sono distinti.
- Acquisizione nei quattro casi freddi: primi due dataset distinti con modalità file, dimensione nota ≤16 MiB ciascuno, preferendo temi diversi dai confini; autorizzazione massima 32 crediti. È una politica di campionamento riproducibile, non una simulazione della scelta di un esperto. Esclude WFS di dimensione ignota, verificati poi separatamente.
- Lettura indipendente dei kit con SHA-256, `unzip -t`, verifica di tutti i file nel manifest e `ogrinfo`/`gdalinfo`. Nessuna apertura QGIS desktop in questa valutazione backend. Nessuna build locale; output, scratch e dati temporanei sull'SSD.

## Risultati del campione principale

| Comune e profilo | Requisiti verificati | Ricerca fredda / calda | Acquisizione campionata | Crediti acquisizione |
|---|---:|---:|---|---:|
| Milano — verde pubblico e alberi | 1/4 | 32,2 / 31,9 s | SUCCEEDED: alberi + confini ISTAT | 21 |
| Milano — NBS e clima urbano | 1/6 | 80,9 / 70,6 s | FAILED: due ZIP tabellari | 0 |
| Roma — verde pubblico e alberi | 1/4 | 32,2 / 30,7 s | SUCCEEDED: soli confini ISTAT | 10 |
| Roma — NBS e clima urbano | 2/6 | 69,4 / 67,3 s | FAILED: stessi ZIP tabellari di Milano | 0 |

Tutte le anteprime hanno 48 candidati e stato operativo `SUCCEEDED`, con copertura dichiarata parziale. Nessun falso “completo” osservato. I requisiti coperti sono i confini nei quattro casi e l'uso del suolo nel caso Roma/NBS. Le percentuali riguardano questo piccolo campione; non stimano la qualità dell'intero territorio nazionale.

I due run riusciti superano tutte le verifiche indipendenti sui file. Milano contiene **247.779 punti arborei, EPSG:4326**, più quattro layer ISTAT in **EPSG:32632**: regioni, ripartizioni, province e comuni. Roma contiene gli stessi quattro layer nazionali. I nove layer aperti nei due kit includono quindi copie dello stesso dataset nazionale. Il successo operativo del kit Roma non fornisce dati sul verde e i confini sono nazionali, senza clip all'AOI.

Il campione principale registra **47 crediti sintetici**: 8 resolve, 8 ricerche e 31 acquisizioni; nessun addebito duplicato, nessun hold aperto. Gli errori di acquisizione sono terminali con hold chiuso e zero crediti di acquisizione. Non sono stati utilizzati crediti dell'account dell'utente o servizi a pagamento.

## Prova mirata Lazio e controlli HTTP

Il candidato `geonode:cus_2016`, “Aggiornamento Carta di Uso del Suolo — v. 2016”, compare nell'anteprima Roma/NBS con copertura e protocollo verificati.

| Prova supplementare | Esito |
|---|---|
| Modalità servizio, budget 0 | SUCCEEDED in 1,4 s; kit da 3.021 byte, hash/CRC/manifest validi, zero crediti; collegamento non aperto in QGIS |
| Modalità file, limite 16 MiB / 16 crediti | FAILED in 2,9 s: `WFS ignored requested CRS`; zero crediti, hold chiuso |
| Roma da solo testo libero, senza hint comune/bbox | AOI ISTAT verificata e `ready` |
| Samone e richiesta senza località | `needs_clarification`; omonimi distinti e nessuna area inventata |
| Vecchio run con solo brief | `409 discovery_plan_required`, nessun movimento sul saldo/hold |
| Versione del piano errata | `409 discovery_plan_stale` |
| Cancellazione duplicata del run in coda | CANCELLED anche dopo il drain dei task |
| Review duplicata della selezione | Un solo ExpertDecision, nessuna importazione desktop dichiarata |

Una richiesta diagnostica WFS di un solo elemento restituisce HTTP 200, `numberMatched=6103` e CRS `urn:ogc:def:crs:CRS::84`. Il controllo in `discovery.wfs-stream.ts` accetta solo stringhe contenenti `4326` o `CRS84` e rifiuta questa notazione legacy. Anche GDAL non risolve direttamente questo identificatore: serve una normalizzazione esplicita con verifica dell'ordine degli assi, senza sopprimere il controllo CRS. La notazione compare in un [documento tecnico OGC](https://docs.ogc.org/per/09-075r1/09-075r1.pdf); per gli assi vedere il [tutorial GDAL](https://gdal.org/en/stable/tutorials/osr_api_tut.html). Non è stato verificato il download completo dei 6.103 elementi.

I sette controlli HTTP supplementari passano; contabilità finale senza hold aperti. Due tentativi preliminari del runner sono esclusi dalle metriche: correggevano un'asserzione che pretendeva un ledger anche per un servizio gratuito e il confronto numerico `-0/0`. Nessuna modifica al backend per far passare la prova.

## Difetti osservati e priorità

| Priorità | Evidenza | Fix richiesto e criterio di verifica |
|---|---|---|
| P1 | ZIP con tabella JSON e CSV etichettati `file`, poi `No GIS files or too many layers` | Distinguere file GIS, tabelle da collegare e archivi non verificati. HEAD e MIME ZIP non provano il contenuto. Il medesimo campione non deve promettere una consegna GIS senza controlli aggiuntivi. |
| P1 | Nei primi dieci risultati Roma/NBS, sette distribuzioni riguardano Milano o Siena | Normalizzare territorio, editore e codici amministrativi dei singoli dataset degli aggregatori; escludere incompatibilità esplicite e separare extent ignoto. La copertura nazionale del catalogo non prova quella di ogni record. |
| P1 | Fonti locali pertinenti assenti nell'anteprima piena del registry | Misurare i candidati persi prima/dopo i limiti, garantire diversità per requisito/editore/dataset e rivalutare dopo i fallimenti di verifica. Oggi si applicano un limite di 500 record per fonte e 48 candidati prima delle verifiche; l'esatto contributo di ciascun limite alla perdita resta da isolare. |
| P1 | WFS Lazio selezionabile ma acquisizione rifiutata per `CRS::84` | Normalizzare gli identificatori supportati e verificare coordinate/assi; aggiungere il caso legacy alle regressioni del downloader e ripetere il run completo. |
| P2 | Alberi di Milano realmente leggibili, copertura ancora ignota | Acquisire evidenza territoriale da metadati amministrativi autorevoli e conservarne la provenienza. L'effettiva estensione del dato può integrare le verifiche dopo il download. |
| P2 | Cache calda ancora 31–71 s; harvest parziali o falliti ripetuti | Cache di query con chiave AOI/tema/versione, stato esplicito e backoff per endpoint; avanzare i cursori senza presentare la copertura del catalogo come esaustiva. |
| P2 | Alias inglese `Public parks` riconosciuto dal classificatore ma non recuperato dalla query | Allineare espansione delle query e classificazione; il test `it.fails` aggiunto deve diventare un test ordinario dopo il fix. |

Controllo indipendente su tre dataset ufficiali di Milano, distinto dalla metrica di copertura:

- [Localizzazione degli alberi](https://dati.comune.milano.it/dataset/ds2484_infogeo_alberi_localizzazione): trovato e scaricato con successo.
- [Superficie impermeabile](https://dati.comune.milano.it/api/3/action/package_show?id=588ecbc0-6edc-4814-888e-8790fdba1e35): pubblicata con ZIP; assente dai 48 candidati Milano/NBS.
- [Confine comunale](https://dati.comune.milano.it/dataset/e75d91fa-eca6-4ee5-b96e-08bcdbb8d6f0): pubblicato con distribuzione GeoJSON; assente dalle due anteprime di Milano.

La presenza pubblica è verificata con `package_show`, non inferita dai risultati del sistema. Questo controllo è un piccolo riferimento manuale, non una misura generale di recall.

## Endpoint e costo temporale

| Endpoint del registry | Risultato osservato |
|---|---|
| Geoportale Lombardia, WFS | HTTP 404 |
| ISTAT `gisportal.../server/services` | Risposta rifiutata dal parser XML per dichiarazioni/entità; l'endpoint va corretto, senza indebolire il parser |
| Copernicus STAC, query del harness | HTTP 400; il precedente smoke su due scene usava una query più circoscritta e non dimostra che questa richiesta funzioni |
| data.europa.eu, registrato CKAN | HTTP 403 |
| RNDT CSW | PARTIAL, limite di 2.000 record nel freddo |
| dati.gov.it CKAN | 899 record verde; limite 2.000 per NBS |
| Milano CKAN | 31 record verde, 95 NBS |
| Lazio WFS | 247 record da capabilities |

## Gate sintetici e limiti

Suite finale unica: **340 casi riportati verdi da Vitest**, di cui **339 controlli soddisfatti e un fallimento atteso esplicito** (`Public parks`). Comprende i 319 controlli preesistenti e 20 nuovi casi canonici: entrambi i profili completi, dieci requisiti mancanti e otto casi con licenza, extent, disponibilità o TTL insufficienti. I requisiti attesi sono definiti nelle fixture indipendentemente dall'implementazione del profilo. Zero falsi completi nei casi negativi sintetici.

PostgreSQL reale copre anche outbox, concorrenza, doppia consegna, crash, lease/fencing, ripresa, cancellazione, review, selezione immutabile e accounting. I test dei formati richiedono GDAL e falliscono se manca. Typecheck del prodotto e dei runner superato. Pipeline sintetica da 256 MiB con heap Node 64 MiB: picco RSS 128.080 KiB, hash verificato.

La [CI remota completa sul commit `c2a5903`](https://github.com/strata-gis/strata-be/actions/runs/34261901514) ha superato tutti i sei job: typecheck, unit, integrazione PostgreSQL, formati/memoria, contratto gallery e build. I cataloghi reali restano una valutazione locale separata; il verde della CI non chiude il gate di efficacia.

Restano da misurare: fallback web/LLM con provider reale, Cloud Tasks e GCS distribuiti, carico multiutente, kit da 2 GiB nel volume di staging, QGIS dalla UI e qualità scientifica/date/risoluzione dei dataset. Non attribuire a questi test una certificazione metodologica o normativa. La prova su otto ricerche non è un load test.

`DISCOVERY_ENABLED=false` resta il default. Il gate di efficacia è aperto per i difetti sopra, oltre al gate di staging. Nessun merge, deploy o migrazione su ambienti condivisi è stato eseguito.

## Evidenze conservate

Output integrali sul volume di sviluppo: `/Volumes/LLM_MODELS/strata-discovery-validation/efficacy/`.

- `final-results.json`, `final-tests.log`, `typecheck.log`, `memory.log`.
- `live-baseline/report.json`, otto snapshot con candidati/checks/operazioni e i due kit con ispezioni GDAL.
- `live-supplement-verified/report.json`, prova mirata e sette controlli pubblici HTTP.
- `publisher-reference.json`, `zip-diagnostics/report.json`, `wfs-diagnostic.json`.

I dati GIS reali, le configurazioni locali e i link firmati non entrano nel repository. Gli URL firmati vengono rimossi dai report del runner; i log HTTP locali possono contenerli e restano sul volume di test.
