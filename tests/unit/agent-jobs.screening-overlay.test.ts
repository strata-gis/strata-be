import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { runOverlay, type ClassifiedFeature } from '../../src/modules/agent-jobs/agents/screening-vincoli/overlay.js';

// Synthetic squares in local metres (no real coordinates). Needs the GDAL CLI with SpatiaLite.
const hasGdal = (() => { try { execFileSync('ogr2ogr', ['--version']); return true; } catch { return false; } })();
const square = (x: number, y: number, size: number) => ({ type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] });
const feature = (geometry: unknown, theme: string, classKey: string, redistribute = true): ClassifiedFeature =>
  ({ type: 'Feature', geometry, properties: { theme, class_key: classKey, redistribute } });

describe.skipIf(!hasGdal)('screening overlay (GDAL + SpatiaLite)', () => {
  it('aggregates intersection area, share and distance per theme and class', async () => {
    const workDir = join(await mkdtemp(join(tmpdir(), 'overlay-')), 'job');
    const result = await runOverlay({ workDir, area: { type: 'Feature', geometry: square(1000, 1000, 100) }, features: [
      feature(square(1050, 1050, 100), 'pgra_alluvioni', 'H'),
      feature(square(1000, 1000, 20), 'pgra_alluvioni', 'H'),
      feature(square(1300, 1000, 100), 'natura2000', 'N2000:0'),
      feature({ type: 'LineString', coordinates: [[950, 1050], [1150, 1050]] }, 'pai_dissesti', '214'),
      // Self-intersecting "bow tie": repaired by -makevalid instead of failing the job.
      feature({ type: 'Polygon', coordinates: [[[1000, 1000], [1010, 1010], [1010, 1000], [1000, 1010], [1000, 1000]]] }, 'boschi', '311*', false),
    ] });
    expect(result.areaM2).toBe(10_000);
    const byKey = Object.fromEntries(result.classes.map((item) => [`${item.theme}/${item.classKey}`, item]));
    expect(byKey['pgra_alluvioni/H']).toMatchObject({ intersecting: 2, areaM2: 2900, pctOfArea: 29, minDistanceM: 0, dimension: 2 });
    expect(byKey['pai_dissesti/214']).toMatchObject({ intersecting: 1, areaM2: 0, dimension: 1 });
    expect(byKey['natura2000/N2000:0']).toMatchObject({ intersecting: 0, areaM2: 0, minDistanceM: 200 });
    expect(byKey['boschi/311*']?.intersecting).toBe(1);
    expect(result.layersGpkg.subarray(0, 15).toString()).toBe('SQLite format 3');
  });

  it('counts overlapping features of one class once', async () => {
    const workDir = join(await mkdtemp(join(tmpdir(), 'overlay-')), 'job');
    const result = await runOverlay({ workDir, area: { type: 'Feature', geometry: square(1000, 1000, 100) }, features: [
      // Two 60 m squares overlapping by 20 × 20 m: union 3600 + 3600 − 400 = 6800 m².
      feature(square(1000, 1000, 60), 'vincoli_paesaggistici', '14'),
      feature(square(1040, 1040, 60), 'vincoli_paesaggistici', '14'),
      // Two features covering the whole area: 100%, not 200%.
      feature(square(990, 990, 120), 'vincoli_paesaggistici', '3'),
      feature(square(980, 980, 140), 'vincoli_paesaggistici', '3'),
    ] });
    const byKey = Object.fromEntries(result.classes.map((item) => [`${item.theme}/${item.classKey}`, item]));
    expect(byKey['vincoli_paesaggistici/14']).toMatchObject({ intersecting: 2, areaM2: 6800, pctOfArea: 68 });
    expect(byKey['vincoli_paesaggistici/3']).toMatchObject({ intersecting: 2, areaM2: 10_000, pctOfArea: 100 });
  });

  it('handles an area with no features', async () => {
    const workDir = join(await mkdtemp(join(tmpdir(), 'overlay-')), 'job');
    const result = await runOverlay({ workDir, area: { type: 'Feature', geometry: square(0, 0, 10) }, features: [] });
    expect(result).toMatchObject({ areaM2: 100, classes: [] });
  });
});
