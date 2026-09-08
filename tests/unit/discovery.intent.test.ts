import { describe, expect, it } from 'vitest';
import {
  extractDeterministicBrief,
  finalizeBrief,
  resolveDiscoveryIntent,
} from '../../src/modules/discovery/discovery.intent.js';

describe('discovery intent', () => {
  it('extracts comune, territory, and workflow from natural language', () => {
    const partial = extractDeterministicBrief('inquadramento urbanistico di Bologna', {});
    expect(partial).toMatchObject({
      comune: 'Bologna',
      territory: 'Emilia-Romagna',
      workflow: 'inquadramento',
      targetCrs: 'EPSG:25832',
    });
    expect(finalizeBrief(partial).brief).toMatchObject({
      territory: 'Emilia-Romagna',
      workflow: 'inquadramento',
    });
  });

  it('asks for AOI and workflow when the intent is too vague', async () => {
    const resolved = await resolveDiscoveryIntent({ intent: 'trova dati GIS', hints: {} });
    expect(resolved.status).toBe('needs_clarification');
    expect(resolved.missing).toEqual(expect.arrayContaining(['aoi', 'workflow']));
    expect(resolved.questions.length).toBeGreaterThan(0);
    expect(resolved.brief).toBeUndefined();
  });

  it('uses an optional completer only after deterministic extraction fails', async () => {
    const resolved = await resolveDiscoveryIntent({
      intent: 'serve un kit territoriale',
      hints: {},
      completer: {
        async complete() {
          return { territory: 'Lombardia', workflow: 'vincoli' };
        },
      },
    });
    expect(resolved.status).toBe('ready');
    expect(resolved.brief).toMatchObject({ territory: 'Lombardia', workflow: 'vincoli' });
  });
});
