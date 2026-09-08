# Discovery B8 — verifica del 2026-09-08

Implementazione su checkout isolati. Etichette: `scope:connector`, `change:code`, `reuse:candidate`. I checkout originali e le modifiche desktop locali sono preservati. Compilazioni e output di validazione risiedono sull'SSD di sviluppo.

Aggiornamento successivo: la [valutazione completa backend su Milano/Roma](discovery-efficacy-2026-09-08.md) ha trovato efficacia insufficiente: 0/4 progetti completi e acquisizioni fallite. I risultati dello smoke circoscritto sotto non sostituiscono questa verifica. Il nuovo rapporto include 339 controlli soddisfatti e un difetto noto riprodotto come fallimento atteso.

## Prove sintetiche locali

| Gate | Esito |
|---|---|
| TypeScript strict e compilazione backend | Superati; output compilato sull'SSD |
| Unit e formati | 199 test verificati, inclusi limiti ZIP/XML, AOI, classificazioni, budget e GDAL |
| PostgreSQL 17 reale | 120 test verificati; database dedicato, provider esterni sintetici e Chroma come in CI |
| Outbox/accounting | Doppia consegna, concorrenza, crash, fencing, ripresa, cancellazione, un addebito e hold chiuso |
| Ricerca parziale | Candidati verificati ancora selezionabili dopo errore del fallback; copertura distinta dal successo operativo |
| Qt | Cinque casi: autorizzazione unica, persistenza, percorsi/hash, archivi/ripresa e download interrotto |
| QGIS app | Compilazione completa e tre casi con provider reali: flusso completo, provider assente, CRS errato con importazione parziale |
| Memoria | Pipeline sintetica da 256 MiB con heap Node limitato a 64 MiB, streaming e controllo hash |

La suite PostgreSQL usa una base dedicata e dati sintetici. Chroma replica la configurazione CI. La configurazione alternativa pgvector ha evidenziato due errori preesistenti nel purge dell'indice managed-cloud, fuori dalla discovery; non è il gate qui dichiarato superato.

La [CI backend iniziale](https://github.com/strata-gis/strata-be/actions/runs/34255687696), eseguita sul codice applicativo della serie (`5051e9f`), ha superato tutti i job: build, typecheck, unit, integrazione PostgreSQL, formati/memoria e contratto gallery. Dopo l'aggiunta dei test e dei runner di efficacia, anche la [CI completa su `c2a5903`](https://github.com/strata-gis/strata-be/actions/runs/34261901514) è verde. Sul desktop i test Qt e QGIS sono stati ripetuti dopo gli adeguamenti alle regole CI e risultano verdi; la matrice remota completa resta un gate prima del merge.

## Smoke pubblico locale, separato da staging

Eseguito con `node --import tsx scripts/discovery-public-smoke.mjs <report.json>`. Legge metadati pubblici e verifica le distribuzioni; nessun account applicativo, LLM, provider di ricerca a pagamento o acquisizione di dataset. Campione: Milano, codice ISTAT 015146; due profili verde urbano.

L'ultima esecuzione ha acquisito 123 record CKAN pertinenti e due scene Sentinel-2 che intersecano l'AOI, in circa 8 secondi. Il campione STAC non è un harvest esaustivo. Il nuovo filtro tematico usa il campo `title` per la sintassi CKAN; i cataloghi geografici e le query circoscritte al piano mantengono stati distinti.

- [Milano — localizzazione degli alberi](https://dati.comune.milano.it/dataset/ds2484_infogeo_alberi_localizzazione): la distribuzione GeoJSON è disponibile; l'extent non è dichiarato nel record, quindi il requisito resta con copertura non verificata. CSV/JSON non geografici restano riferimenti.
- [ISTAT — confini amministrativi](https://www.istat.it/notizia/confini-delle-unita-amministrative-a-fini-statistici-al-1-gennaio-2018-2/): archivio generalizzato 2026 verificato come distribuzione, con provenienza del medesimo indice usato dal resolver. Il CRS effettivo viene controllato nuovamente durante l'acquisizione.
- [Copernicus — STAC](https://documentation.dataspace.copernicus.eu/APIs/STAC.html): conservati asset, alternative HTTPS, CRS e richiesta di autenticazione. Gli asset che richiedono credenziali restano riferimenti.

In entrambi i profili la copertura verificata del campione comprende solo i confini. I dati arborei e di impermeabilità trovati sono selezionabili ma hanno lacune di copertura nei metadati. Mancano altre fonti obbligatorie: nessuno dei due profili è dichiarato completo. Il risultato misura il comportamento prudente del flusso, non la completezza del registry nazionale.

## Gate ancora aperti

Staging reale con account di test, preview → selezione approvata → acquisizione → QGIS per entrambi i profili; misure di pertinenza, copertura, tempo e costo nell'ambiente distribuito, incluso il volume scratch. CI remota e revisione delle PR devono essere verdi prima del merge/rilascio.

`DISCOVERY_ENABLED=false` resta il default. Non sono state applicate migrazioni a staging/produzione, distribuiti servizi o abilitati nuovi avvii. Vedere [procedura di rilascio](discovery-release.md).
