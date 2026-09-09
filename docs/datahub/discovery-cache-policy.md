# Discovery B8 — cache e configurazioni dei cataloghi

Politica `catalog-normalizer/2`, 9 settembre 2026. Etichette: `scope:connector`, `change:code`, `reuse:candidate`.

Le ricerche CKAN/STAC hanno identità persistente per utente, workspace, endpoint/versione, AOI, query, collezioni richieste, profilo/versione e normalizzatore. La selezione automatica delle collezioni è una politica versionata; gli identificatori risolti sono conservati nell'input della ricerca. I record restano metadati pubblici del catalogo; l'appartenenza alla ricerca è separata e scoped.

Un risultato concluso, anche vuoto, vale 24 ore. Una ricerca parziale riparte dopo cinque minuti dal cursore persistito. Gli errori hanno backoff da cinque minuti a sei ore. Lease di due minuti, rinnovato ogni trenta secondi. Il checkpoint dei record, delle appartenenze e della pagina è una transazione PostgreSQL; il token impedisce scritture di worker scaduti. Le ricerche STAC per collezione avanzano a rotazione, con continuazioni GET/POST e corpo persistito.

Le quarantene sono applicate dal seed a URL esatti, con motivazione in `DataSourceEndpoint.healthReason`. Non disabilitano la fonte intera:

| Fonte | Correzione | Evidenza |
|---|---|---|
| Lombardia | Il vecchio `/geoserver/ows` restituisce 404; resta il riferimento ufficiale ai servizi per dataset. | [Directory OGC Lombardia](https://www.geoportale.regione.lombardia.it/servizi-ogc) |
| ISTAT | La landing HTML `/server/services` non è una capabilities WFS; resta attiva la distribuzione verificata dei confini 2026. | [Informazioni territoriali ISTAT](https://www.istat.it/statistiche-per-temi/focus/informazioni-territoriali-e-cartografiche/) |
| data.europa.eu | Rimossa l'assunzione CKAN; portale consultabile come riferimento. | [Portale dei dataset](https://data.europa.eu/data/datasets) |
| Copernicus | Collezioni dichiarate, filtro AOI, selezione tematica e cursori separati; asset autenticati restano riferimenti. | [API STAC ufficiale](https://documentation.dataspace.copernicus.eu/APIs/STAC.html) |

La migrazione `20260909080000_discovery_query_cache` è additiva. I test PostgreSQL coprono coalescenza, isolamento delle chiavi, cache vuota, rollback atomico, worker scaduto, ripresa parziale, backoff e quarantena selettiva. La verifica live e i gate di rilascio sono riportati separatamente nel report di efficacia.
