import { describe, expect, it } from 'vitest';
import { validateBbox } from '../../src/modules/datahub/connectors/wfs.connector.js';
import { bboxAreaKm2, inferRegionFromBbox, resolveTreesCoverage } from '../../src/modules/trees/trees.coverage.js';
import { isAppError } from '../../src/core/errors.js';

describe('Trees coverage resolver', () => {
  it('infers the region from a municipal bbox and rejects extents that are too large', () => {
    const milan = validateBbox([9.15, 45.44, 9.22, 45.50]);
    expect(inferRegionFromBbox(milan)).toBe('lombardia');
    expect(bboxAreaKm2(milan)).toBeLessThan(150);
    expect(resolveTreesCoverage(milan).cadastreSlug).toBe('agenzia-entrate-catasto-lombardia');
    expect(resolveTreesCoverage(milan).imageryClass).toBe('basemap_fallback');

    const florence = validateBbox([11.22, 43.75, 11.28, 43.80]);
    expect(inferRegionFromBbox(florence)).toBe('toscana');

    try {
      resolveTreesCoverage(validateBbox([8.5, 44.7, 11.5, 46.6]));
      throw new Error('expected bbox_too_large');
    } catch (error) {
      expect(isAppError(error) && error.code).toBe('bbox_too_large');
    }
  });

  it('records a region mismatch but lets the bbox inference win', () => {
    const resolved = resolveTreesCoverage(validateBbox([9.15, 45.44, 9.22, 45.50]), 'toscana');
    expect(resolved.region).toBe('lombardia');
    expect(resolved.mismatch).toBe(true);
    expect(resolved.requested).toBe('toscana');
  });
});
