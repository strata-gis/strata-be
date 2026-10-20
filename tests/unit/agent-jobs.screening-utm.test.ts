import { describe, expect, it } from 'vitest';
import { envelope, geometryToUtm32, toUtm32 } from '../../src/modules/agent-jobs/agents/screening-vincoli/utm.js';

describe('UTM 32N projection', () => {
  it('matches GDAL/PROJ within a centimetre', () => {
    const [x, y] = toUtm32([9.2, 45.5]); // GDAL 3.10 / PROJ 9.6: 515625.3596 5038515.9558
    expect(x).toBeCloseTo(515_625.36, 1);
    expect(y).toBeCloseTo(5_038_515.96, 1);
    expect(toUtm32([9, 0])).toEqual([500_000, 0]);
  });

  it('reprojects nested geometries and builds envelopes with a margin', () => {
    const poly = geometryToUtm32({ type: 'Polygon', coordinates: [[[9, 45], [9.01, 45], [9.01, 45.01], [9, 45]]] });
    expect(poly.coordinates[0]![0]![0]).toBeCloseTo(500_000, 3);
    expect(envelope([[0, 0], [10, 5]], 2)).toEqual([-2, -2, 12, 7]);
  });
});
