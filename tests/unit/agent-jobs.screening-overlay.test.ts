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
      // Self-intersecting "bow tie": repaired by -makevalid instead of failing the job.
      feature({ type: 'Polygon', coordinates: [[[1000, 1000], [1010, 1010], [1010, 1000], [1000, 1010], [1000, 1000]]] }, 'boschi', '311*', false),
    ] });
    expect(result.areaM2).toBe(10_000);
    const byKey = Object.fromEntries(result.classes.map((item) => [`${item.theme}/${item.classKey}`, item]));
    expect(byKey['pgra_alluvioni/H']).toMatchObject({ intersecting: 2, areaM2: 2900, pctOfArea: 29, minDistanceM: 0 });
    expect(byKey['natura2000/N2000:0']).toMatchObject({ intersecting: 0, areaM2: 0, minDistanceM: 200 });
    expect(byKey['boschi/311*']?.intersecting).toBe(1);
    expect(result.layersGpkg.subarray(0, 15).toString()).toBe('SQLite format 3');
  });

  it('counts overlapping features of the same class as a union, not a sum', async () => {
    const workDir = join(await mkdtemp(join(tmpdir(), 'overlay-overlap-')), 'job');
    const result = await runOverlay({ workDir, area: { type: 'Feature', geometry: square(0, 0, 100) }, features: [
      feature(square(0, 0, 100), 'vincoli_paesaggistici', 'ART136'),
      feature(square(0, 0, 80), 'vincoli_paesaggistici', 'ART136'),
    ] });
    expect(result.areaM2).toBe(10_000);
    expect(result.classes).toEqual([expect.objectContaining({
      theme: 'vincoli_paesaggistici', classKey: 'ART136', intersecting: 2, areaM2: 10_000, pctOfArea: 100,
    })]);
  });

  it('handles an area with no features', async () => {
    const workDir = join(await mkdtemp(join(tmpdir(), 'overlay-')), 'job');
    const result = await runOverlay({ workDir, area: { type: 'Feature', geometry: square(0, 0, 10) }, features: [] });
    expect(result).toMatchObject({ areaM2: 100, classes: [] });
  });
});
