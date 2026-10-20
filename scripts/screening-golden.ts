/**
 * Runs the screening agent against the live geoportals for sample areas and prints a verdict table
 * (theme × site) for expert review. No database, no model (template summary), nothing persisted.
 *
 *   DYLD_LIBRARY_PATH=… node node_modules/tsx/dist/cli.mjs scripts/screening-golden.ts [siteId…]
 */
import { createHash } from 'node:crypto';
import { createAppError } from '../src/core/errors.js';
import type { AgentJobContext, OperationContext } from '../src/modules/agent-jobs/agent-jobs.types.js';
import { createScreeningVincoliDefinition } from '../src/modules/agent-jobs/agents/screening-vincoli/definition.js';

// Public reference areas (~300 m boxes) chosen to exercise each theme; not user data.
const SITES: Record<string, { label: string; bbox: [number, number, number, number] }> = {
  po_cremona: { label: 'Po a Cremona (golena)', bbox: [10.005, 45.115, 10.009, 45.118] },
  valtellina: { label: 'Valtellina, versante a Sondrio', bbox: [9.86, 46.175, 9.864, 46.178] },
  ticino: { label: 'Valle del Ticino a Bereguardo', bbox: [9.005, 45.255, 9.009, 45.258] },
  bellagio: { label: 'Lago di Como a Bellagio', bbox: [9.255, 45.985, 9.259, 45.988] },
  adda_lodi: { label: 'Adda a Lodi', bbox: [9.505, 45.31, 9.509, 45.313] },
  milano: { label: 'Milano, area urbana', bbox: [9.185, 45.462, 9.189, 45.465] },
  bergamo: { label: 'Bergamo, colli', bbox: [9.655, 45.705, 9.659, 45.708] },
  mantova: { label: 'Mantova, laghi del Mincio', bbox: [10.79, 45.16, 10.794, 45.163] },
  pianura: { label: 'Pianura agricola a Crema', bbox: [9.7, 45.37, 9.704, 45.373] },
  varese: { label: 'Varese, Campo dei Fiori', bbox: [8.77, 45.86, 8.774, 45.863] },
};

const definition = createScreeningVincoliDefinition();
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SITES);
const rows: string[][] = [];
for (const id of wanted) {
  const site = SITES[id];
  if (!site) throw new Error(`Unknown site ${id}`);
  const files = new Map<string, Buffer>();
  const started = Date.now();
  const ctx: AgentJobContext = {
    job: { id: `golden-${id}`, agentId: definition.id, agentVersion: definition.version, input: definition.validateInput({ bbox: site.bbox, title: site.label }),
      approvedGates: [], prices: { flat: 0, llm: 0 }, createdAt: new Date() },
    user: { id: 'golden' } as never,
    signal: new AbortController().signal,
    op: (async (_key: string, _options: unknown, work: (op: OperationContext) => Promise<unknown>) =>
      work({ remainingCredits: 0, signal: AbortSignal.timeout(300_000), charge: () => undefined })) as never,
    model: { invoke: async () => { throw createAppError({ code: 'managed_upstream_not_configured', statusCode: 502, message: 'golden run: template only' }); } },
    files: { put: async (name: string, content: Buffer | string) => { const bytes = Buffer.from(content); files.set(name, bytes);
      return { name, path: name, sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length, format: 'X', role: 'output' as const }; },
    readJson: async () => null, spill: async () => { throw new Error('unused'); } } as never,
    progress: async () => undefined,
    warn: async () => undefined,
  };
  try {
    await definition.createRunner().run(ctx);
    const result = JSON.parse(files.get('result.json')!.toString()) as { sections: Array<{ themeId: string; verdict: string; level: string; classes: Array<{ code: string; pctOfArea: number; minDistanceM: number }> }> };
    for (const section of result.sections) {
      const top = section.classes[0];
      rows.push([id, section.themeId, section.verdict, section.level, top ? `${top.code} ${top.pctOfArea}% d=${top.minDistanceM}m` : '']);
    }
    process.stderr.write(`${id}: ${Math.round((Date.now() - started) / 1000)} s\n`);
  } catch (error) {
    rows.push([id, '*', 'errore', '', (error as Error).message.slice(0, 120)]);
  }
}
process.stdout.write(['site\ttheme\tverdict\tlevel\ttop class', ...rows.map((row) => row.join('\t'))].join('\n') + '\n');
