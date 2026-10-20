# Fonti dei vincoli per lo screening in Lombardia

Stato: accettato il 2026-10-13 sulla base dello spike S3. Bozze del pack e delle righe di registro in `docs/spikes/2026-10-13-screening-vincoli/`, da validare prima della Fase 2.

Esito. I cinque temi principali si interrogano come vettori per area, con la classe in un attributo e la geometria verificata con GDAL. Non serve il ripiego su WMS GetFeatureInfo.

| Tema | Fonte | Protocollo | Campo classe |
|---|---|---|---|
| PGRA scenari H/M/L | Autorità di bacino del Po, `webgis.adbpo.it/geoserver/ows`, 12 layer `itn008_{p3,p2,p1}_{rp,rscm,rsp,acl}_vigente` | WFS 2.0 | `scen` |
| PAI fasce A/B/C | stesso servizio, `paipo_fascia{a,b,c}_dis_fiume_vigente` | WFS 2.0 | `fascia` |
| PAI dissesti e RME | Regione Lombardia, `arcgis1/.../territorio/pai_vigente` | ArcGIS REST | `LEGENDA_PAI` |
| Natura 2000, parchi, riserve, PLIS | Regione Lombardia, `Rete_Natura_2000` e `AreeProtette_WFS`; ripiego EEA | ArcGIS REST | codice sito, tipo |
| Vincoli paesaggistici art. 136/142 | Regione Lombardia, `sistemiverdi/vincoli_paesaggistici`, un layer per categoria | ArcGIS REST | layer, `COD_SITAP` |
| Boschi | DUSAF 2024 `territorio/dusaf8`, classi 3.1 | ArcGIS REST | da `DESCRIZIONE` |
| Fattibilità geologica PGT | `territorio/fattibilita_geologica` | ArcGIS REST | `CLASSE_FATTIBILITA` |
| Classificazione sismica | `protciv/classificazione_sismica`, una riga per comune | ArcGIS REST | `ZONA` |

Il vincolo idrogeologico (RD 3267/1923) non ha un servizio trovato: resta tra i limiti dichiarati del report.

Decisioni.
- **Serve un connettore ArcGIS REST** (`MapServer/<id>/query?f=geojson`, intersezione esatta, `inSR`/`outSR` 32632, paginazione, massimo 1000–2000 record). Quasi tutta la Lombardia è esposta così. Nel registro si aggiunge il protocollo `ARCGIS_REST`.
- **Interrogazione in due passi.** Prima un controllo di presenza senza geometria (mediana 0,24–0,39 s, meno di 2 KB); geometria semplificata e ritaglio solo dove c'è un risultato. I singoli elementi possono essere fiumi o laghi interi da 0,6–2 MB.
- **Intersezione esatta lato server dove regge, altrimenti lato GDAL.** PGRA accetta `CQL_FILTER=INTERSECTS(...)` in EPSG:32632; per le fasce PAI il filtro esatto fallisce ("mixed SRID") e il BBOX del servizio confronta solo gli envelope, quindi si scarica per bbox e si interseca con GDAL.
- **Un risultato vuoto vale "sconosciuto" finché il controllo di salute del tema non lo conferma.** Il WFS ArcGIS della Regione restituisce zero elementi senza errore se il bbox è in EPSG:4326 lon/lat o in EPSG:32632: funziona solo con `urn:ogc:def:crs:EPSG::4326` lat/lon. Per ogni tema c'è una query di salute su un'area di prova dove il layer deve rispondere.
- **Versioni fissate.** Per l'Autorità di bacino si usa uno snapshot datato (esposto dall'API GeoNode, campo `last_updated`) invece dell'alias mobile `_vigente`. Per i servizi ArcGIS della Regione, che non espongono date, la data viene dai metadati RNDT.
- **Geometrie riparate prima del calcolo**: un poligono DUSAF su 17 era invalido.
- **Affidabilità**: timeout di 15 s, un nuovo tentativo, interruttore per endpoint.

Questioni aperte, da non decidere in automatico.
- **Licenze.** Le note legali del Geoportale Lombardia indicano CC BY 4.0 oppure CC BY-NC-ND 4.0 a seconda del prodotto, non IODL 2.0 come oggi nel registro (`regione-lombardia`). Una licenza NC-ND impedisce l'uso commerciale: la licenza di ogni layer va verificata prima di vendere il report.
- **Severità** delle classi nella bozza del pack: proposte da validare con Massimo.
- **Revisione PGRA 2025**: le nuove mappe sono adottate ma non ancora vigenti; il report deve dire quale ciclo usa.
- Lo skill `region-lombardia` cita "DGR IX/2129/2014": probabilmente è X/2129, da verificare.
