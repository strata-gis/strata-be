import { describe, expect, it } from 'vitest';
import { createPointShapefileZip } from '../../src/modules/datahub/connectors/shapefile-zip.js';
import { selectScoutLayers, scoutQuery } from '../../src/modules/discovery/discovery.scout.js';
import { buildDiscoveryKit } from '../../src/modules/discovery/discovery.packager.js';
import { inspectDiscoveryKit } from '../../src/modules/discovery/qgis-kit.js';
import type { DiscoveryBrief } from '../../src/modules/discovery/discovery.intent.js';

function geojsonLayer(index: number) {
  return {
    title: `Layer ${index}`,
    format: 'geojson' as const,
    data: Buffer.from(JSON.stringify({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: { i: index },
        geometry: { type: 'Point', coordinates: [9 + (index * 0.01), 45] },
      }],
    })),
    sourceId: `source-${index}`,
    license: 'IODL-2.0',
    attribution: 'Regione',
    trustLevel: 'official',
    serviceUri: `https://example.test/wfs/${index}`,
  };
}

function timed<T>(fn: () => T): { value: T; ms: number } {
  const started = performance.now();
  const value = fn();
  return { value, ms: performance.now() - started };
}

function syntheticSources(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `src-${index}`,
    slug: `src-${index}`,
    name: `Geoportale ${index}`,
    kind: index % 2 === 0 ? 'regional_geoportal' : 'cadastre',
    territory: index % 3 === 0 ? 'Lombardia' : 'Emilia-Romagna',
    license: 'CC-BY-4.0',
    attribution: 'Regione',
    trustLevel: 'OFFICIAL',
    endpoints: [{ id: `ep-${index}`, protocol: index % 2 === 0 ? 'WFS' : 'HTTP', url: `https://example.test/${index}` }],
    catalogRecords: [{ id: `r-${index}`, title: 'Confini comunali', externalId: 'boundary', dataSourceEndpointId: `ep-${index}` }],
  }));
}

describe('discovery search + pack benchmarks', () => {
  it('measures kit pack/inspect latency and size against CI budgets', () => {
    const shapefile = createPointShapefileZip({ name: 'sample', x: 9.5, y: 45.5 });
    const rows = [1, 10, 50].map((count) => {
      const layers = Array.from({ length: count }, (_, index) => (
        index === 0 && count > 1
          ? { ...geojsonLayer(index), title: 'Cadastre', format: 'zip' as const, data: shapefile }
          : geojsonLayer(index)
      ));
      const packed = timed(() => buildDiscoveryKit({
        workflow: 'inquadramento',
        targetCrs: 'EPSG:25832',
        bbox: [9, 44, 12, 46],
        layers,
      }));
      const inspected = timed(() => inspectDiscoveryKit(packed.value));
      return {
        layers: count,
        packMs: Number(packed.ms.toFixed(2)),
        inspectMs: Number(inspected.ms.toFixed(2)),
        bytes: packed.value.byteLength,
        qgisOpenable: inspected.value.qgisOpenable,
        openableLayers: inspected.value.layers.filter((layer) => layer.qgisOpenable).length,
      };
    });
    console.log('discovery_kit_benchmark', JSON.stringify(rows));
    expect(rows.every((row) => row.qgisOpenable)).toBe(true);
    expect(rows[0]!.packMs).toBeLessThan(50);
    expect(rows[1]!.packMs).toBeLessThan(150);
    expect(rows[2]!.packMs).toBeLessThan(400);
    expect(rows[1]!.bytes).toBeGreaterThan(rows[0]!.bytes);
  });

  it('measures scout query + layer selection against a synthetic registry', () => {
    const brief: DiscoveryBrief = {
      comune: 'Bologna',
      territory: 'Emilia-Romagna',
      targetCrs: 'EPSG:25832',
      workflow: 'inquadramento',
      layerTypes: ['boundary'],
      trustedOnly: true,
    };
    const sources = syntheticSources(200);
    const selected = timed(() => {
      const query = scoutQuery(brief);
      const scoped = sources.filter((source) => (
        !query.territory || source.territory.toLowerCase().includes(query.territory.toLowerCase())
      ));
      return selectScoutLayers(brief, scoped);
    });
    console.log('discovery_search_benchmark', JSON.stringify({
      registrySize: sources.length,
      scoutMs: Number(selected.ms.toFixed(2)),
      matchedLayers: selected.value.length,
      formats: selected.value.map((layer) => layer.format),
    }));
    expect(selected.ms).toBeLessThan(20);
    expect(selected.value.length).toBeGreaterThan(0);
    expect(selected.value.every((layer) => layer.sourceName.includes('Geoportale'))).toBe(true);
  });
});
