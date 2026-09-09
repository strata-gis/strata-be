# Public administrative index

`istat-2026.json` contains 7,896 municipality envelopes and administrative codes derived from the generalized ISTAT boundaries at 1 January 2026. It contains public reference data, not customer/workspace data.

Source: https://www.istat.it/storage/cartografia/confini_amministrativi/generalizzati/2026/Limiti01012026_g.zip

Rebuild with Node and GDAL installed:

```sh
node scripts/build-istat-index.mjs /path/to/Limiti01012026_g.zip
```

The builder verifies the archive SHA256, reprojects each complete geometry from the source CRS to EPSG:4326, and rounds its envelope outward. Source version, hash, URL and attribution accompany every resolved municipality. An envelope is not a clipping polygon. The boundaries are statistical reference data and do not certify legal boundaries.

Names and aliases require an exact normalized toponym. Homonyms require a code or province/region; a conflicting explicit map extent requires correction. Model-generated coordinates cannot enter the resolver.
