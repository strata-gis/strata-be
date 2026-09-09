# Discovery B8 — confronto dopo i fix, 9 settembre 2026

**Stato:** confronto Milano/Roma, casi esterni Bologna/Torino e conferme API Lazio/Torino conclusi. Discovery disabilitata in attesa dei gate web reale e staging. Questo documento distingue risultati misurati, correzioni successive e limiti ancora presenti.

Il confronto completo recupera i tre dataset milanesi di riferimento, contro uno nel [rapporto dell'8 settembre](discovery-efficacy-2026-09-08.md). Tre acquisizioni producono almeno un layer leggibile, contro due; nessun file geograficamente incompatibile viene consegnato. Restano lacune sostanziali: copertura verificata dell'anteprima 5/20 requisiti, nessun progetto completo e tempi maggiori. Un kit parziale non certifica l'adeguatezza metodologica dei dati NBS.

## Metodo e revisioni

- Confronto precedente: codice `5051e9`, condizioni descritte nel rapporto dell'8 settembre.
- Confronto completo del 9 settembre: `209094f`, otto ricerche Milano/Roma × due profili × freddo/caldo, dalle 09:53 alle 10:26 UTC. Casi esterni su `a2e4b29`, dalle 10:39 alle 11:20 UTC; conferme API finali su `b1e3fb9`, concluse alle 11:26 e 11:32 UTC. Correzioni successive e misure derivate sono indicate separatamente.
- PostgreSQL 17 dedicato, 35 migrazioni, account e crediti sintetici, HTTP loopback, stessi handler Cloud Tasks tramite adattatore locale. Storage, scratch, kit e risultati sull'SSD. Node 24.3.0, GDAL 3.13.1.
- Ricerca: 1 credito per piano, senza web o LLM. Acquisizione dei soli casi freddi: massimo due dataset distinti, dimensione nota entro 16 MiB, massimo 32 crediti. Stesso criterio precedente, con consenso esplicito per contenuto incerto richiesto dal nuovo contratto.
- I riferimenti sono verificati direttamente sui cataloghi ufficiali prima della misura; non vengono inseriti nel registry per favorire il recupero. I report conservano URL, timestamp e hash dell'evidenza.

Le prove intermedie interrotte o eseguite prima delle correzioni di query, ranking e rinnovo della sessione sono conservate sull'SSD ma escluse dal confronto. Gli account delle prove interrotte sono stati chiusi senza hold residui.

## Confronto completo Milano/Roma

| Caso | Ricerca 8/9 freddo / caldo | Ricerca 9/9 freddo / caldo | Copertura anteprima 9/9 | Acquisizione 9/9 |
|---|---:|---:|---|---|
| Milano — verde pubblico e alberi | 32,2 / 31,9 s | 261,4 / 204,4 s | 1/4: confini | `SUCCEEDED`: alberi e ISTAT |
| Milano — NBS e clima | 80,9 / 70,6 s | 291,0 / 219,6 s | 1/6: confini | `PARTIAL`: località abitate; archivio tabellare respinto |
| Roma — verde pubblico e alberi | 32,2 / 30,7 s | 282,5 / 177,5 s | 1/4: confini | `PARTIAL`: ISTAT; confine della Maremma respinto |
| Roma — NBS e clima | 69,4 / 67,3 s | 300,1 / 181,1 s | 2/6: confini e uso del suolo | `FAILED`: due risorse fuori AOI respinte |

La copertura dell'anteprima resta 5/20, come nella prova precedente. La copertura dei kit viene invece ricalcolata sulle sole consegne: Milano verde 2/4; Milano NBS 1/6; Roma verde 1/4; Roma NBS 0/6. La selezione di prova preferisce file piccoli e requisiti diversi dai confini; non rappresenta una scelta esperta di tutte le modalità disponibili. Il WFS Lazio viene verificato separatamente perché non offre una dimensione nota in anteprima.

Risultati delle quattro acquisizioni: **1 riuscita, 2 parziali, 1 fallita**; dieci layer aperti con GDAL e metadati coerenti con il manifest. Otto sono componenti ISTAT ripetuti nei due kit: il conteggio dei layer non misura la diversità delle fonti. I 247.779 alberi milanesi conservano EPSG:4326; i confini ISTAT conservano EPSG:32632. Il dataset delle località abitate contiene 13 geometrie con attributi demografici del censimento 2011: la sua età resta visibile e non ne dimostra l'adeguatezza a un'analisi attuale.

Contabilizzazione: 48 crediti sintetici complessivi, contro 47 nel rapporto precedente; 8 risoluzioni, 8 ricerche e 32 crediti di acquisizioni consegnate. Un solo addebito per risorsa idempotente e **0 crediti trattenuti** a fine prova. I tentativi falliti conservano byte e motivazione, senza essere conteggiati come GIS consegnati.

### Recupero e pertinenza

Recuperati **3/3 dataset milanesi distinti**: [alberi](https://dati.comune.milano.it/api/3/action/package_show?id=609a5892-f5fa-4fa3-98e3-eab9ebeba5b8), [impermeabilità](https://dati.comune.milano.it/api/3/action/package_show?id=588ecbc0-6edc-4814-888e-8790fdba1e35), [confine comunale](https://dati.comune.milano.it/api/3/action/package_show?id=e75d91fa-eca6-4ee5-b96e-08bcdbb8d6f0). I profili recuperano rispettivamente alberi+confine e impermeabilità+confine. Recupero non significa automaticamente contenuto identificato, copertura o acquisizione riuscita.

Nelle otto anteprime, zero candidati marcati incompatibili o identificati come tabellari risultano selezionabili. Questo controllo automatico non equivale a pertinenza geografica perfetta: metadati con area ignota possono ancora richiedere un tentativo autorizzato e fallire il controllo dell'estensione osservata.

La prova completa ha respinto dopo il download un confine della Maremma, un raster termico di Ferrara e l'uso del suolo catastale di Casole d'Elsa. Per gli ultimi due è stato anticipato il blocco nell'anteprima: nome municipale dell'editore anche senza prefisso e nome territoriale contenuto in un riferimento GeoNames sono indizi di conflitto L2, non prove di copertura. Gli URL GeoNames privi di un nome o di un crosswalk curato non vengono trasformati in coordinate inventate.

Una regressione successiva impedisce inoltre che confini di parchi, particelle catastali o sezioni censuarie sostituiscano i confini amministrativi richiesti. La prova negativa attraversa l'API e PostgreSQL per entrambi i profili: anche con tutti gli altri requisiti disponibili, il piano conserva la lacuna `boundary`. I risultati della prova completa precedente restano invariati nel confronto.

### Cache, limiti e tempi

| Caso | Richieste HTTP freddo → caldo | Byte di rete freddo → caldo | Harvest serviti da cache nel caldo |
|---|---:|---:|---:|
| Milano verde | 368 → 322 | 30.286.889 → 1.294.392 | 6/6 |
| Milano NBS | 385 → 317 | 38.209.433 → 1.646.237 | 6/6 |
| Roma verde | 360 → 315 | 31.150.571 → 1.939.060 | 6/6 |
| Roma NBS | 390 → 327 | 34.482.327 → 2.091.319 | 6/6 |

La cache evita nuovi harvest identici finché è valida. Restano le verifiche delle distribuzioni: tutte le prove raggiungono 144 verifiche e dichiarano ricerca incompleta; CSW/CKAN/STAC possono inoltre fermarsi al limite di paginazione. Il tempo caldo scende rispetto al freddo, ma resta peggiore del vecchio campione. Non è un benchmark di latenza isolato né una stima P95: rete, cataloghi e carico della macchina variano.

I byte di rete includono metadati, intestazioni e chunk ricevuti prima dell'interruzione; sono distinti dai byte consumati per ispezionare i file. Questi ultimi sono fra 288.693 e 484.278 per piano, entro il tetto di 16 MiB. I server che ignorano Range non vengono scaricati integralmente in anteprima.

## Conferme successive e casi esterni

### WFS Lazio e QGIS

La prima conferma API, su `a2e4b29`, ha correttamente segnalato un fallimento: il servizio dichiara EPSG:25833 nativo e restituisce CRS84, ma alcune geometrie intersecano soltanto l'envelope riproiettato del BBOX. La normalizzazione del CRS da sola non risolveva questo caso. Il controllo è stato corretto in `cfc33ab`: GDAL verifica il CRS bidimensionale dichiarato e trasforma l'envelope del filtro, senza scambiare assi, inventare un margine o modificare geometrie.

Il percorso completo di estrazione diretta ha acquisito **6.103 elementi in 7 pagine**, coerenti con `numberMatched=6103`, senza troncamento: GeoJSON di 4.855.591 byte, EPSG:4326. **167 elementi** intersecano soltanto l'envelope trasformato, circostanza conservata nell'esito. Le geometrie possono oltrepassare il rettangolo richiesto perché il filtro seleziona per intersezione: il clip resta escluso.

GDAL ha aperto il file completo. Il provider OGR di **QGIS 4.3.1-Master / Qt 6.11.1** lo ha poi letto e scritto in GeoPackage tramite `qgis_process`, algoritmo nativo C++, con Python e plugin disabilitati. Verifica indipendente del GeoPackage: 6.103 elementi, EPSG:4326 ed estensione invariata. Build, profilo QGIS e file esclusivamente sull'SSD. Questo controllo non sostituisce il flusso UI verso staging.

La conferma API finale su `b1e3fb9`, conclusa alle 11:26 UTC, supera **8/8 controlli**: Roma da linguaggio naturale, omonimia, area mancante, richiesta legacy senza addebito, versione obsoleta, estrazione completa Lazio, cancellazione duplicata e review duplicata. Il run file è `SUCCEEDED`, con **6.103 elementi / 7 pagine**, stessi byte e hash dell'estrazione diretta; GDAL apre il kit pubblicato. Tempo di acquisizione 15,99 s, **5 crediti** entro i 16 autorizzati. Il collegamento come servizio riesce in 3,45 s a costo zero; non viene contato come layer aperto da GDAL. La prova complessiva usa 10 crediti sintetici e termina senza hold residui.

La nuova anteprima Roma NBS impiega 319,5 s, conserva 2/6 requisiti e dichiara ancora il limite di 144 verifiche. Ferrara e Casole non compaiono fra i candidati dell'anteprima: entrambi gli identificatori del confronto sono registrati fra le esclusioni territoriali con revisione L2. La selezione del solo WFS consegnato soddisfa 1/6 requisiti (`land_cover`): il successo dell'estrazione non viene convertito in progetto completo. Il piano appartiene a un nuovo account sintetico, con 2/6 harvest già in cache; questa esecuzione mirata non sostituisce una coppia freddo/caldo del confronto.

### Casi esterni Bologna/Torino

Otto ricerche e quattro acquisizioni concluse su `a2e4b29`, separate dal confronto Milano/Roma. I riferimenti verificati prima della misura sono [Alberi in manutenzione — Bologna](https://opendata.comune.bologna.it/api/explore/v2.1/catalog/datasets/alberi-manutenzioni) e [Alberate — Torino](https://aperto.comune.torino.it/api/3/action/package_show?id=alberate). Entrambi i dataset sono recuperati nel profilo verde pubblico, a freddo e a caldo. Questi riferimenti riguardano i censimenti arborei: non costituiscono un insieme di verità completo per misurare il recupero NBS.

| Caso | Ricerca freddo / caldo | HTTP freddo → caldo | Cache nel caldo | Copertura anteprima | Acquisizione |
|---|---:|---:|---:|---|---|
| Bologna verde | 265,9 / 201,3 s | 494 → 451 | 6/6 | 1/4 | `PARTIAL`: confini ISTAT |
| Bologna NBS | 256,0 / 300,5 s | 589 → 521 | 6/6 | 1/6 | `FAILED` |
| Torino verde | 282,9 / 230,8 s | 508 → 464 | 6/6 | 1/4 | `PARTIAL`: confini ISTAT |
| Torino NBS | 504,7 / 329,3 s | 928 → 852 | 3/6 | 1/6 | `FAILED` |

Copertura totale 4/20; zero progetti completi. Gli otto layer GDAL sono componenti ISTAT ripetuti nei due kit, non otto fonti distinte. Spesi **36 crediti sintetici**, inclusi risoluzione e ricerca; **0 trattenuti**. Nessun candidato esplicitamente incompatibile o tabellare è selezionabile; i tentativi con geografia ignota possono ancora fallire dopo il download. Tutti i piani raggiungono 144 verifiche e dichiarano ricerca incompleta.

Nel caldo Torino NBS tre harvest parziali ripartono dopo il termine di ripresa: due ricerche scoped conservano cursori/checkpoint e un CSW resta parziale. Non si tratta di ricerche concluse con cache ancora valida. Il volume ricevuto passa da 25.089.388 a 36.549.936 byte, mentre le altre coppie scendono a circa 1,4–1,9 MB. I byte di ispezione dei contenuti restano entro 16 MiB per piano. La cache non garantisce un tempo caldo inferiore: Bologna NBS risulta più lento anche senza nuovi harvest.

Il censimento di Bologna non dichiara una dimensione utilizzabile dal criterio automatico di acquisizione del confronto; il server ignora Range, quindi resta un file incerto autorizzabile. Il recupero del dataset non equivale alla sua consegna.

A Torino l'ispezione ha riconosciuto lo shapefile, ma la selezione dei 48 candidati mostrava il CSV dello stesso dataset perché aveva costo zero. La correzione `b1e3fb9` applica prima del costo la disponibilità effettiva e l'identificazione del contenuto. Tre regressioni coprono alternativa tabellare, indisponibile e incerta, senza attribuire copertura geografica non dimostrata.

La conferma reale successiva su `b1e3fb9` recupera lo shapefile nell'anteprima e lo consegna: **131.994 alberi, EPSG:3003, 5.147.593 byte e 5 crediti**, apertura GDAL e controllo dell'estensione superati. La ricerca a freddo impiega 340,0 s, 514 richieste HTTP e 144 verifiche. La seconda risorsa scelta dal criterio automatico, una rete di località/strade esterna all'AOI, viene respinta: il run resta `PARTIAL`. Spesi 7 crediti complessivi con risoluzione e ricerca, nessun hold residuo.

La copertura dell'anteprima rimane 1/4; il kit selezionato conserva 0/4 requisiti formalmente verificati perché il riferimento amministrativo del censimento Torino non è risolto dal crosswalk curato. La leggibilità e la sovrapposizione dell'estensione osservata non vengono usate come prova di copertura dell'intero Comune. Questo è un limite esplicito della verifica territoriale, pur avendo consegnato il censimento pertinente.

### Misure del recupero

Il runner, da `00e2b5d`, distingue dataset recuperati, distribuzioni acquisibili, contenuti GIS identificati e requisiti con copertura verificata. Applicando queste metriche agli snapshot già raccolti, senza modificare i risultati grezzi:

| Riferimenti nell'anteprima | Dataset recuperati | Acquisibili, anche con consenso all'incertezza | GIS identificati | Con requisiti verificati |
|---|---:|---:|---:|---:|
| Milano verde, confronto completo | 2/2 | 2/2 | 0/2 | 0/2 |
| Milano NBS, confronto completo | 2/2 | 2/2 | 0/2 | 0/2 |
| Bologna verde, casi esterni | 1/1 | 1/1 | 0/1 | 0/1 |
| Torino verde, prima del fix di ranking | 1/1 | 0/1 | 0/1 | 0/1 |
| Torino verde, conferma dopo il fix | 1/1 | 1/1 | 1/1 | 0/1 |

Il confine milanese è condiviso fra i due profili: i riferimenti distinti restano tre. I contenuti incerti possono essere verificati soltanto dopo acquisizione autorizzata, come avvenuto per gli alberi milanesi. La tabella riguarda i riferimenti indipendenti, non tutti i candidati: la copertura dei confini in anteprima può provenire dalla distribuzione nazionale ISTAT. Nessuno di questi conteggi equivale automaticamente a un kit consegnato.

## Verifiche del codice e del desktop

- **250 test unitari/formato** in 57 file e **159 test di integrazione PostgreSQL** in 25 file superati: prodotto `b1e3fb9`, con due test aggiuntivi delle metriche in `00e2b5d`. GDAL obbligatorio; `Public parks` è una regressione ordinaria, senza fallimenti attesi. Inclusi contenuti misti, firme ingannevoli, Range ignorati, query oltre i vecchi limiti, alternative, cache concorrente, crash, lease, cancellazione e contabilizzazione.
- Contratto OpenAPI: contenuti, evidenze territoriali, requisiti per modalità, diagnostica e consenso sono esposti e verificati. I piani con politica obsoleta restano leggibili ma non avviano nuovi run.
- Fallback sintetico: più risultati, lacune ricalcolate, autorità dei metadati e della distribuzione, 150 alternative inutilizzabili, tetto condiviso di 144 verifiche e nessun addebito duplicato. Con provider e budget disponibili, 24 verifiche sono riservate al web; gli altri piani mantengono 144 verifiche del registry.
- Qt e app QGIS sul checkout desktop isolato: contenuto identificato/incerto, consenso unico, download, importazione OGR, CRS nativo, gruppo dedicato, review, parziali e interruzioni. Compilazioni e cache sull'SSD. Il test non sostituisce la prova della UI collegata allo staging.
- CI backend su `b1e3fb9`: [sei job superati](https://github.com/strata-gis/strata-be/actions/runs/34345024488), inclusi build, PostgreSQL, GDAL e memoria. Desktop `d203cb0a8eb`: [Qt](https://github.com/francemazzi/strata/actions/runs/34343842945) e [pre-commit](https://github.com/francemazzi/strata/actions/runs/34343842993) superati. La CI macOS precedente aveva esposto due fixture JSON incompatibili con il parser moc; corrette e ricompilate su SSD, con i due test Data Hub/trees superati. Le build complete multipiattaforma del desktop restano separate e non vengono dichiarate superate mentre sono in corso.
- Streaming: kit GeoTIFF sintetico **2.144.536.883 byte**, heap Node 64 MiB, picco RSS Node **124,6 MiB**, 32,01 s; hash/CRC, apertura GDAL e checksum di tutti i pixel dopo l'estrazione. È un test locale del percorso file, distinto da Cloud Tasks/GCS e dalla memoria complessiva di un'istanza cloud.

## Gate aperti e rilascio

Il fallback con provider reale non è stato eseguito: mancano credenziali di test Brave/Serper. Il runner con `DISCOVERY_EVAL_REQUIRE_WEB=true` rifiuta la configurazione sintetica prima di avviare il lavoro; tale rifiuto **non è un test di efficacia superato**. La configurazione Cloud Tasks trovata è di produzione e non viene usata come staging.

Restano obbligatori staging Cloud Tasks/GCS, kit vicino a 2 GiB nell'ambiente distribuito e flusso Qt completo verso staging, inclusi parziali e interruzioni. Nessun nuovo avvio viene abilitato. Rollout e rollback seguono [discovery-release.md](discovery-release.md); politica e confini B8 sono nell'[ADR locale](../adr/2026-09-09-discovery-verification.md).

Evidenze grezze conservate in `/Volumes/LLM_MODELS/strata-discovery-validation/fixes/`, separate dal codice: `live-verified/`, `live-holdout/`, `live-supplement-final/`, `live-torino-final/`, `recall-metrics-derived.json`, log delle suite, test Qt/QGIS e `gis-memory-near-kit-limit.log`. I report completi contengono snapshot dei cataloghi pubblici e restano sull'SSD; non sono fixture di test né vengono pubblicati in Git. I dati dei servizi di test PostgreSQL e Chroma sono anch'essi sull'SSD.
