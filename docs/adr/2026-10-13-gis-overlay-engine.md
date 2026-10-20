# Motore di overlay GIS per gli agenti lato server

Stato: accettato il 2026-10-13 sulla base dello spike S2.

Decisione. Intersezioni, aree, percentuali, distanze minime e ritagli si calcolano con la CLI GDAL già installata nell'immagine runtime (`gdal-bin` nel `Dockerfile`), tramite `ogr2ogr` e `ogrinfo` con `-dialect SQLite` e le funzioni SpatiaLite. Niente PostGIS e niente worker Python per lo screening vettoriale. Un worker Python su Cloud Run, come `python/drawings`, si introduce solo per raster (pendenze, esposizione) o per il PDF.

Spike del 2026-10-13 su `node:22-trixie-slim` con `gdal-bin`: GDAL 3.10.3, SpatiaLite 5.1.0, PROJ 9.6.0.
- `ST_Intersects`, `ST_Intersection`, `ST_Area`, `ST_Distance`, `ST_IsValid` funzionano su GeoPackage in EPSG:32632; i risultati su geometrie sintetiche coincidono con i valori attesi.
- `-makevalid` ripara un poligono auto-intersecante; serve `-nlt PROMOTE_TO_MULTI` per un GeoPackage conforme.
- Prestazioni con 20.000 poligoni sintetici: caricamento con `-makevalid` 252 ms, overlay per classe 49 ms, distanza minima su 6.700 elementi 46 ms, con limite di 1 GB di memoria.
- Il driver GML rispetta l'ordine degli assi latitudine/longitudine di `urn:ogc:def:crs:EPSG::6706` e riproietta correttamente in EPSG:32632. `gdaltransform` usa invece l'ordine x/y tradizionale: nel codice si passa sempre da `ogr2ogr` sui file sorgente.
- Nell'immagine non ci sono griglie PROJ: la conversione da Monte Mario (EPSG:3003) usa una trasformazione approssimata, con differenze dell'ordine di decine di metri. Va dichiarata nei limiti della sezione per i layer in Monte Mario, oppure si aggiungono le griglie in un secondo momento.

Regole di implementazione. `execFile` con argomenti fissi, mai una shell. Gli identificatori SQL (tabelle, campi classe) arrivano solo dal pack validato, mai dall'input dell'utente. Tutte le misure si fanno in EPSG:32632 dopo `-t_srs` e `-makevalid`. I file temporanei stanno in una cartella di lavoro per job e vengono cancellati alla fine; su Cloud Run `/tmp` consuma memoria, quindi dimensione dei layer e area dell'AOI hanno un tetto.
