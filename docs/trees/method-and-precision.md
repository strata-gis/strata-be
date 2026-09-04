# Public-tree detection — method and precision

`trees_detect` returns **individuals** (street-row and park trees), not a canopy-cover index.
Height and DBH are **crown-allometry estimates**, not field or LiDAR measurements.

## Pipeline

1. Infer the Italian region from the bbox centroid (simplified ISTAT polygons). Municipal cap: 150 km².
2. Resolve sources from `docs/datahub/trees-coverage.json`. Cadastre = AdE WFS bbox extract (zip is provenance/fallback, not downloaded per job).
3. Fetch orthophoto tiles. Official regional WMTS/WMS when seeded; otherwise Esri World Imagery (`imageryClass: basemap_fallback`).
4. Detect crowns with pretrained DeepForest on the mosaic. Copernicus 30 m is out of scope.
5. Exclude points inside cadastral parcels (treated as private). A 1 m road buffer keeps street-row trees.
6. Drop closed-canopy pairs (box IoU ≥ 0.35) and individuals below **6 m / 45 cm** estimated size.

## Quality report

Every succeeded job stores `quality` on `DataJob` and in `FeatureCollection.provenance.quality`.

| Field | Meaning |
| --- | --- |
| `precisionClass` | `method_declared` in product. `empirically_validated` only if a local eval sidecar exists (`TREES_GT_PATH`). |
| `confidenceKind` | `deepforest_score` in live; `placeholder` in local-test. |
| `imageryClass` | `official_ortho` or `basemap_fallback`. Never present a basemap as AGEA. |
| `counts` | `detected`, `privateExcluded`, `closedCanopyExcluded`, `belowThreshold`, `kept`. |

Do not use municipal censuses (including Casalmaggiore) in CI, git, or chat. Optional local eval:

```
TREES_GT_PATH=/local/gt.geojson python3 -m alberi_pubblici.eval < predicted.geojson
```

## Known limits

- Linear crown proxies: `height_m_est ≈ 1.1 × crown_m`, `dbh_cm_est ≈ 7 × crown_m` (McPherson & Peper 2012).
- No species, health, or Street View.
- False positives on large dark circular objects (domes).
- Cadastral parcels can be misaligned; some provinces may be missing from AdE extracts.
- Basemap fallback is weaker than a current regional orthophoto in dense centres.
