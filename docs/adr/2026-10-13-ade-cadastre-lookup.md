# Ricerca della particella sul WFS catastale dell'Agenzia delle Entrate

Stato: accettato il 2026-10-13 sulla base dello spike S1. L'input per particella (comune, foglio, particella) entra nella prima versione dello screening, con le condizioni sotto.

Servizio. `https://wfs.cartografia.agenziaentrate.gov.it/inspire/wfs/owfs01.php`, WFS 2.0.0 e 1.1.0 solo in GET, layer `CP:CadastralParcel` e `CP:CadastralZoning` (fogli). Unico CRS EPSG:6706 con assi latitudine/longitudine; output solo GML; `count` massimo 100 con paginazione tramite `startIndex`. Nessuna stored query e nessun filtro per attributo funzionante: uguaglianza, `PropertyIsLike` e perfino il filtro BBOX dentro `fes:Filter` restituiscono zero o vengono respinti. Province autonome di Trento e Bolzano escluse. Licenza CC BY 4.0 con attribuzione all'Agenzia delle Entrate.

Riferimento nazionale. Formato `CCCC S FFFF A V . particella`: codice Belfiore, sezione (`_` se assente), foglio su quattro cifre, allegato e sviluppo (`0` se assenti), particella uguale a `LABEL` e non riempita con zeri. Le particelle possono essere alfanumeriche oppure `STRADA…` e `ACQUA…`. Le sezioni catastali con lettera non sono state verificate.

Percorso di ricerca. 1) Codice Belfiore e bbox del comune in locale; 2) fogli nel bbox del comune a riquadri, partendo dal centro, fino al foglio cercato; 3) particelle nell'estensione del foglio a riquadri di al massimo 0,012° × 0,017°, con confronto locale del riferimento e stop al primo risultato. Spike: 10/10 particelle lombarde trovate in due campioni, mediana 2,5–5 s, massimo 10,1 s; una particella fuori regione trovata in 6,1 s. Per i comuni molto estesi la ricerca a freddo è stimata fino a 15–20 s.

Comportamenti del proxy da gestire. Gli errori arrivano con HTTP 200 e un'eccezione "Richiesta non valida" nel corpo. Circa il 10% delle richieste valide viene respinto al primo tentativo e la stessa URL resta respinta per minuti: il nuovo tentativo deve cambiare la URL con un parametro anti-cache. Un riquadro troppo grande restituisce zero elementi senza errore: un risultato vuoto vale "sconosciuto", mai "assente". Una sola richiesta alla volta verso il servizio.

Condizioni.
- Connettore dedicato `ade-cadastre`: i connettori WFS esistenti (`wfs.connector.ts`, `discovery.wfs-stream.ts`) impongono GeoJSON, EPSG:4326 e `count=1000`, che il servizio rifiuta. Il GML si converte con GDAL, che rispetta l'ordine degli assi di EPSG:6706.
- Codici Belfiore aggiunti all'indice ISTAT dal CSV ufficiale `Elenco-comuni-italiani.csv` (colonna "Codice Catastale del comune", unita sul codice alfanumerico del comune).
- Indice dei fogli per comune in cache, riempito alla prima ricerca o precalcolato dal download massivo semestrale (`LOMBARDIA.zip`, 1,43 GB, un archivio per provincia).
- Timeout complessivo di 20 s; oltre, si chiede all'utente un'area o un punto. Errori espliciti per foglio o particella non trovati.
- Provenienza salvata con ogni geometria: endpoint, data del foglio, attribuzione.

Rischi. Limiti di estensione e regole del proxy non sono documentati e possono cambiare. Il campione è piccolo. Il riferimento catastale è un dato personale: vive negli artifact e in `AgentJob.input` con retention, mai negli eventi.
