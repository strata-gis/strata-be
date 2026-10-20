import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AgentJobContext, OperationContext } from '../../src/modules/agent-jobs/agent-jobs.types.js';
import { createScreeningVincoliDefinition } from '../../src/modules/agent-jobs/agents/screening-vincoli/definition.js';
import { resolveScreeningInput } from '../../src/modules/agent-jobs/agents/screening-vincoli/input.js';
import { loadScreeningPack } from '../../src/modules/agent-jobs/agents/screening-vincoli/pack.js';
import { buildSections } from '../../src/modules/agent-jobs/agents/screening-vincoli/sections.js';
import { checkSummary, summaryFacts, templateSummary } from '../../src/modules/agent-jobs/agents/screening-vincoli/prompt.js';
import type { ThemeAcquisition } from '../../src/modules/agent-jobs/agents/screening-vincoli/acquire.js';
import type { PlaceIndex } from '../../src/modules/discovery/discovery.aoi.js';

const pack = loadScreeningPack(new URL('../../datasets/agent-packs/screening-vincoli/lombardia.json', import.meta.url));
// Synthetic municipalities (not real places): one in the pack region, one outside.
const index: PlaceIndex = { version: 't', sourceUrl: 'x', sourceSha256: 'x', places: [
  { code: '099001', name: 'Borgo Prova', aliases: [], provinceCode: '99', province: 'PV', regionCode: '03', region: 'Lombardia', bbox: [9.0, 45.0, 9.1, 45.1] },
  { code: '099002', name: 'Fuori', aliases: [], provinceCode: '98', province: 'XX', regionCode: '05', region: 'Altro', bbox: [12.0, 45.0, 12.1, 45.1] },
] };
const codes = { '099001': 'Z901', '099002': 'Z902' };

describe('screening input', () => {
  it('resolves a parcel by name or ISTAT code inside the region', () => {
    expect(resolveScreeningInput({ comune: 'borgo prova', foglio: '12', particella: '345' }, pack, index, codes))
      .toMatchObject({ mode: 'parcel', istat: '099001', belfiore: 'Z901', foglio: '12', particella: '345', language: 'it' });
    expect(resolveScreeningInput({ comune: '099001', foglio: '65a', particella: '7' }, pack, index, codes)).toMatchObject({ foglio: '65A' });
  });

  it('refuses incomplete parcels, other regions and oversized boxes', () => {
    expect(() => resolveScreeningInput({ comune: 'Borgo Prova', foglio: '12' }, pack, index, codes)).toThrow(expect.objectContaining({ code: 'agent_input_invalid' }));
    expect(() => resolveScreeningInput({ comune: 'Fuori', foglio: '1', particella: '1' }, pack, index, codes)).toThrow(expect.objectContaining({ code: 'agent_input_out_of_region' }));
    expect(() => resolveScreeningInput({ bbox: [12.01, 45.01, 12.02, 45.02] }, pack, index, codes)).toThrow(expect.objectContaining({ code: 'agent_input_out_of_region' }));
    expect(() => resolveScreeningInput({ bbox: [9.0, 45.0, 9.1, 45.1] }, pack, index, codes)).toThrow(expect.objectContaining({ code: 'agent_input_too_large' }));
    expect(resolveScreeningInput({ bbox: [9.01, 45.01, 9.02, 45.02] }, pack, index, codes)).toMatchObject({ mode: 'bbox' });
  });
});

const ok = (themeId: string, features: number, emptyVerified = true): ThemeAcquisition =>
  ({ themeId, status: 'ok', features: Array.from({ length: features }, () => ({}) as never), truncated: false, emptyVerified, retrievedAt: '2026-10-20T00:00:00.000Z' });

describe('screening sections', () => {
  it('never turns a failed or unverified source into "assente"', () => {
    const acquisitions = pack.themes.map((theme) => ok(theme.id, 0));
    acquisitions[1] = { ...ok('pai_fasce', 0), status: 'failed', error: 'timeout' };
    acquisitions[2] = ok('pai_dissesti', 0, false);
    const sections = buildSections(pack, acquisitions, [
      { theme: 'pgra_alluvioni', classKey: 'H', intersecting: 1, areaM2: 120, pctOfArea: 12, minDistanceM: 0 },
      { theme: 'natura2000', classKey: 'N2000:0', intersecting: 0, areaM2: 0, pctOfArea: 0, minDistanceM: 400 },
    ]);
    const byTheme = Object.fromEntries(sections.map((section) => [section.themeId, section]));
    expect(byTheme.pgra_alluvioni).toMatchObject({ verdict: 'presente', level: 'alta', id: 'S1' });
    expect(byTheme.pai_fasce).toMatchObject({ verdict: 'sconosciuto', level: 'da_verificare' });
    expect(byTheme.pai_dissesti).toMatchObject({ verdict: 'sconosciuto' });
    expect(byTheme.natura2000).toMatchObject({ verdict: 'vicino', level: 'attenzione' });
    expect(byTheme.boschi).toMatchObject({ verdict: 'assente', level: 'nessuna' });
    expect(byTheme.pgra_alluvioni!.sources[0]).toMatchObject({ licence: 'CC-BY-4.0', retrievedAt: '2026-10-20T00:00:00.000Z' });

    const facts = summaryFacts(sections, { label: 'Area', areaM2: 1000 }, 'it');
    const template = templateSummary(facts);
    expect(checkSummary({ summary: template.text, citations: template.citations }, facts)).toBeNull();
    expect(template.text).toContain('da verificare [S2]');
    expect(checkSummary({ summary: 'Alluvione sul 37% [S1].', citations: ['S1'] }, facts)).toMatch(/37/);
  });
});

const hasGdal = (() => { try { execFileSync('ogr2ogr', ['--version']); return true; } catch { return false; } })();

describe.skipIf(!hasGdal)('screening graph end to end (fake services, real GDAL)', () => {
  it('screens a parcel, writes the bundle and keeps unknown themes visible', async () => {
    const parcel = { reference: 'Z901_001200.345', label: '345', administrativeUnit: 'Z901', bbox: [9.05, 45.05, 9.051, 45.051] as [number, number, number, number],
      polygons: [[[[9.05, 45.05], [9.051, 45.05], [9.051, 45.051], [9.05, 45.051], [9.05, 45.05]]]] };
    const cadastre = { findSheet: vi.fn(), findParcel: vi.fn(async () => ({ parcel, sheet: parcel })) };
    const acquirer = { acquire: vi.fn(async (theme: { id: string }, area: { utmPolygons: number[][][][] }) => {
      if (theme.id === 'pai_fasce') return { ...ok('pai_fasce', 0), status: 'failed' as const };
      if (theme.id !== 'pgra_alluvioni') return ok(theme.id, 0);
      const [x, y] = area.utmPolygons[0]![0]![0]!;
      return { ...ok(theme.id, 0), features: [{ type: 'Feature' as const, properties: { theme: 'pgra_alluvioni', class_key: 'H', redistribute: true },
        geometry: { type: 'Polygon', coordinates: [[[x!, y!], [x! + 40, y!], [x! + 40, y! + 40], [x!, y! + 40], [x!, y!]]] } }] };
    }) };
    const definition = createScreeningVincoliDefinition({ pack, cadastre: cadastre as never, acquirer: acquirer as never });
    const input = resolveScreeningInput({ comune: '099001', foglio: '12', particella: '345' }, pack, index, codes);
    const files = new Map<string, Buffer>();
    const ctx: AgentJobContext = {
      job: { id: 'job_1', agentId: 'screening_vincoli', agentVersion: 1, input: input as never, approvedGates: [], prices: { flat: 10, llm: 6 }, createdAt: new Date('2026-10-20T00:00:00Z') },
      user: { id: 'user_1' } as never,
      signal: new AbortController().signal,
      op: (async (_key: string, _options: unknown, work: (op: OperationContext) => Promise<unknown>) =>
        work({ remainingCredits: 6, signal: new AbortController().signal, charge: () => undefined })) as never,
      model: { invoke: vi.fn(async (call: { messages: Array<{ content: string }> }) => {
        const facts = JSON.parse(call.messages[0]!.content.slice(call.messages[0]!.content.indexOf('{'))) as { sections: Array<{ id: string }> };
        return { text: JSON.stringify({ summary: `Area con aree allagabili ad alta pericolosità [S1]; ${facts.sections.length} temi analizzati, fasce PAI da verificare [S2].`, citations: ['S1', 'S2'] }),
          model: 'fake', credits: 1, usage: { input_tokens: 1, output_tokens: 1 } };
      }) },
      files: { put: vi.fn(async (name: string, content: Buffer | string) => { const bytes = Buffer.from(content); files.set(name, bytes);
        return { name, path: name, sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length, format: 'X', role: 'output' }; }),
        readJson: vi.fn(), spill: vi.fn() } as never,
      progress: vi.fn(async () => undefined),
      warn: vi.fn(async () => undefined),
    };
    const outcome = await definition.createRunner().run(ctx);
    expect(outcome).toMatchObject({ kind: 'completed', status: 'PARTIAL', result: { overall: 'alta', unknownSections: 1, summarySource: 'model' } });
    expect([...files.keys()].sort()).toEqual(['area.geojson', 'decision-case.json', 'layers.gpkg', 'report.html', 'result.json']);
    const result = JSON.parse(files.get('result.json')!.toString()) as { sections: Array<{ themeId: string; verdict: string; classes: Array<{ pctOfArea: number }> }> };
    const pgra = result.sections.find((section) => section.themeId === 'pgra_alluvioni')!;
    expect(pgra.verdict).toBe('presente');
    expect(pgra.classes[0]!.pctOfArea).toBeGreaterThan(5);
    expect(files.get('report.html')!.toString()).toContain('Criticità alta');
  });
});
