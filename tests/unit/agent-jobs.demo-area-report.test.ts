import { describe, expect, it } from 'vitest';
import { measureBbox, meridianArcM, parallelArcM, quadrangleAreaM2 } from '../../src/modules/agent-jobs/agents/demo-area-report/measure.js';
import { municipalitiesInBbox } from '../../src/modules/agent-jobs/agents/demo-area-report/overlay.js';
import { checkSummary, templateSummary, type SummaryFacts } from '../../src/modules/agent-jobs/agents/demo-area-report/prompt.js';
import { reportHtml } from '../../src/modules/agent-jobs/agents/demo-area-report/report.js';
import { demoAreaReportDefinition } from '../../src/modules/agent-jobs/agents/demo-area-report/definition.js';
import type { PlaceIndex } from '../../src/modules/discovery/discovery.aoi.js';

// Independent check: integrate the ellipsoid area element M(φ)·N(φ)·cos φ numerically.
function numericAreaM2(west: number, south: number, east: number, north: number): number {
  const a = 6_378_137; const f = 1 / 298.257223563; const e2 = f * (2 - f); const rad = Math.PI / 180;
  const steps = 2000; const h = ((north - south) * rad) / steps; let sum = 0;
  for (let i = 0; i < steps; i += 1) {
    const phi = south * rad + (i + 0.5) * h; const w = 1 - e2 * Math.sin(phi) ** 2;
    sum += ((a * (1 - e2)) / w ** 1.5) * (a / Math.sqrt(w)) * Math.cos(phi) * h;
  }
  return sum * (east - west) * rad;
}

describe('demo area report measures', () => {
  it('matches a numeric integral of the WGS84 ellipsoid within 0.1%', () => {
    for (const box of [[0, 0, 1, 1], [9, 45, 9.5, 45.4], [11, 44, 13, 46]] as const) {
      const exact = quadrangleAreaM2([...box]);
      expect(Math.abs(exact - numericAreaM2(...box)) / exact).toBeLessThan(0.001);
    }
  });

  it('computes perimeters from meridian and parallel arcs', () => {
    expect(meridianArcM(0, 1)).toBeCloseTo(110_574, -1);
    expect(parallelArcM(0, 1)).toBeCloseTo(111_319, -1);
    const { perimeterKm, areaKm2 } = measureBbox([0, 0, 1, 1]);
    expect(perimeterKm).toBeCloseTo(2 * 110.574 + 111.319 + 111.302, 0);
    expect(areaKm2).toBeGreaterThan(12_000);
  });

  it('refuses areas over the limit and stores a rounded bbox only', () => {
    expect(() => demoAreaReportDefinition.validateInput({ bbox: [8, 44, 10, 46] })).toThrow(expect.objectContaining({ code: 'agent_input_too_large' }));
    expect(demoAreaReportDefinition.validateInput({ bbox: [9.1234567, 45.1, 9.2, 45.2] }))
      .toEqual({ bbox: [9.123457, 45.1, 9.2, 45.2], title: 'Area', language: 'it' });
  });
});

describe('demo area report overlay and checks', () => {
  const index: PlaceIndex = { version: 'test', sourceUrl: 'https://example.test/istat.zip', sourceSha256: 'x', places: [
    { code: '000001', name: 'Alfa', aliases: [], provinceCode: '1', province: 'P1', regionCode: '1', region: 'R', bbox: [0, 0, 0.5, 1] },
    { code: '000002', name: 'Beta', aliases: [], provinceCode: '1', province: 'P1', regionCode: '1', region: 'R', bbox: [0.5, 0, 2, 1] },
    { code: '000003', name: 'Gamma', aliases: [], provinceCode: '1', province: 'P1', regionCode: '1', region: 'R', bbox: [5, 5, 6, 6] },
  ] };

  it('ranks municipalities by covered share with evidence ids', () => {
    const result = municipalitiesInBbox([0, 0, 1, 1], index);
    expect(result.total).toBe(2);
    expect(result.items.map((item) => [item.id, item.name, item.overlapPct])).toEqual([['E1', 'Alfa', 50], ['E2', 'Beta', 50]]);
  });

  const facts: SummaryFacts = { title: 'Test', language: 'it', areaKm2: 12.34, perimeterKm: 15.1, municipalitiesTotal: 2,
    municipalities: [{ id: 'E1', name: 'Alfa', province: 'P1', overlapPct: 60 }, { id: 'E2', name: 'Beta', province: 'P1', overlapPct: 40 }] };

  it('accepts cited facts and rejects invented numbers or citations', () => {
    expect(checkSummary({ summary: 'Area di 12.34 km² su 2 comuni, Alfa [E1] copre il 60%.', citations: ['E1'] }, facts)).toBeNull();
    expect(checkSummary({ summary: 'Area di 99 km² su 2 comuni [E1].', citations: ['E1'] }, facts)).toMatch(/99/);
    expect(checkSummary({ summary: 'Area di 12.34 km² [E7].', citations: ['E7'] }, facts)).toMatch(/E7/);
    expect(checkSummary({ summary: 'Area di 12.34 km² senza citazioni.', citations: [] }, facts)).toMatch(/cite/);
  });

  it('builds a template that passes its own checks and escapes the HTML report', () => {
    const template = templateSummary(facts);
    expect(checkSummary({ summary: template.text, citations: template.citations }, facts)).toBeNull();
    const html = reportHtml({ title: '<script>x</script>', summary: 'a & b', summarySource: 'model', areaKm2: 1, perimeterKm: 4,
      municipalities: [], municipalitiesTotal: 0, sources: ['ISTAT'], disclaimer: 'demo', createdAt: '2026-10-19T00:00:00.000Z' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&#60;script&#62;');
  });
});
