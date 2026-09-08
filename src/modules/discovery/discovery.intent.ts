import { asBbox } from '../datahub/spatial.js';
import { badRequest } from '../../core/errors.js';
import { isDiscoveryWorkflow, type DiscoveryWorkflow } from './playbooks.js';

export interface DiscoveryBrief {
  comune?: string;
  territory?: string;
  bbox?: [number, number, number, number];
  targetCrs: string;
  workflow: DiscoveryWorkflow;
  layerTypes: string[];
  trustedOnly: boolean;
}

export interface DiscoveryQuestion {
  id: string;
  prompt: string;
}

export interface IntentCompleter {
  complete(input: { intent: string; hints: Partial<DiscoveryBrief> }): Promise<Partial<DiscoveryBrief> | null>;
}

const REGIONS: Array<{ name: string; crs: string }> = [
  { name: 'Abruzzo', crs: 'EPSG:25833' },
  { name: 'Basilicata', crs: 'EPSG:25833' },
  { name: 'Calabria', crs: 'EPSG:25833' },
  { name: 'Campania', crs: 'EPSG:25833' },
  { name: 'Emilia-Romagna', crs: 'EPSG:25832' },
  { name: 'Friuli Venezia Giulia', crs: 'EPSG:25833' },
  { name: 'Lazio', crs: 'EPSG:25833' },
  { name: 'Liguria', crs: 'EPSG:25832' },
  { name: 'Lombardia', crs: 'EPSG:25832' },
  { name: 'Marche', crs: 'EPSG:25833' },
  { name: 'Molise', crs: 'EPSG:25833' },
  { name: 'Piemonte', crs: 'EPSG:25832' },
  { name: 'Puglia', crs: 'EPSG:25833' },
  { name: 'Sardegna', crs: 'EPSG:25832' },
  { name: 'Sicilia', crs: 'EPSG:25833' },
  { name: 'Toscana', crs: 'EPSG:25832' },
  { name: 'Trentino-Alto Adige', crs: 'EPSG:25832' },
  { name: 'Umbria', crs: 'EPSG:25833' },
  { name: "Valle d'Aosta", crs: 'EPSG:25832' },
  { name: 'Veneto', crs: 'EPSG:25832' },
];

const COMUNE_TERRITORY: Record<string, string> = {
  bologna: 'Emilia-Romagna',
  milano: 'Lombardia',
  brescia: 'Lombardia',
  parma: 'Emilia-Romagna',
  modena: 'Emilia-Romagna',
  roma: 'Lazio',
  firenze: 'Toscana',
  torino: 'Piemonte',
  genova: 'Liguria',
  venezia: 'Veneto',
  napoli: 'Campania',
  bari: 'Puglia',
  palermo: 'Sicilia',
  cagliari: 'Sardegna',
  arezzo: 'Toscana',
  ferrara: 'Emilia-Romagna',
};

const WORKFLOW_HINTS: Array<{ workflow: DiscoveryWorkflow; pattern: RegExp }> = [
  { workflow: 'verde_urbano', pattern: /\b(verde|alberi|tree|canopy|urban green|giardini)/iu },
  { workflow: 'vincoli', pattern: /\b(vincol|paesagg|\bpai\b|sic|zps|constraint)/iu },
  { workflow: 'fotovoltaico', pattern: /\b(fotovolta|photovolta|solare|\bpv\b)/iu },
  { workflow: 'forestale', pattern: /\b(forest|bosco|selvicolt)/iu },
  { workflow: 'inquadramento', pattern: /\b(inquadr|framing|confine|boundary|basemap)/iu },
];

export function extractDeterministicBrief(
  intent: string,
  hints: Partial<DiscoveryBrief>,
): Partial<DiscoveryBrief> {
  const text = intent.normalize('NFC');
  const lower = text.toLowerCase();
  const region = REGIONS.find((item) => lower.includes(item.name.toLowerCase()));
  const comuneEntry = Object.entries(COMUNE_TERRITORY).find(([comune]) => lower.includes(comune));
  const workflowHint = WORKFLOW_HINTS.find((item) => item.pattern.test(text));
  const comune = hints.comune ?? (comuneEntry ? capitalize(comuneEntry[0]) : undefined);
  const territory = hints.territory ?? region?.name ?? (comuneEntry ? comuneEntry[1] : undefined);
  const targetCrs = hints.targetCrs
    ?? REGIONS.find((item) => item.name === territory)?.crs
    ?? 'EPSG:25832';
  return {
    comune,
    territory,
    bbox: hints.bbox,
    targetCrs,
    workflow: hints.workflow ?? workflowHint?.workflow,
    trustedOnly: hints.trustedOnly ?? true,
  };
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function finalizeBrief(partial: Partial<DiscoveryBrief>): {
  brief?: DiscoveryBrief;
  missing: string[];
  questions: DiscoveryQuestion[];
} {
  const missing: string[] = [];
  const questions: DiscoveryQuestion[] = [];
  const hasAoi = Boolean(asBbox(partial.bbox));
  if (!hasAoi) {
    missing.push('aoi');
    questions.push({
      id: 'aoi',
      prompt: 'Select the area on the map or provide a verified bounding box.',
    });
  }
  if (!partial.workflow || !isDiscoveryWorkflow(partial.workflow)) {
    missing.push('workflow');
    questions.push({
      id: 'workflow',
      prompt: 'Which project kit do you need: inquadramento, verde_urbano, vincoli, fotovoltaico, or forestale?',
    });
  }
  if (missing.length > 0) return { missing, questions };
  const workflow = partial.workflow as DiscoveryWorkflow;
  return {
    brief: {
      comune: partial.comune,
      territory: partial.territory,
      bbox: partial.bbox,
      targetCrs: partial.targetCrs ?? 'EPSG:25832',
      workflow,
      layerTypes: partial.layerTypes ?? [],
      trustedOnly: partial.trustedOnly ?? true,
    },
    missing: [],
    questions: [],
  };
}

export async function resolveDiscoveryIntent(input: {
  intent: string;
  hints: Partial<DiscoveryBrief>;
  completer?: IntentCompleter;
}): Promise<ReturnType<typeof finalizeBrief> & { status: 'ready' | 'needs_clarification' }> {
  let partial = extractDeterministicBrief(input.intent, input.hints);
  const first = finalizeBrief(partial);
  if (first.brief) return { ...first, status: 'ready' };
  if (input.completer) {
    const extra = await input.completer.complete({ intent: input.intent, hints: partial }).catch(() => null);
    if (extra) partial = { ...partial, ...Object.fromEntries(Object.entries(extra).filter(([, value]) => value !== undefined)), ...input.hints, bbox: partial.bbox };
  }
  const resolved = finalizeBrief(partial);
  return { ...resolved, status: resolved.brief ? 'ready' : 'needs_clarification' };
}

export function assertCompleteBrief(value: unknown): DiscoveryBrief {
  if (!value || typeof value !== 'object') {
    throw badRequest('Discovery brief is incomplete', 'discovery_brief_incomplete');
  }
  const brief = value as Partial<DiscoveryBrief>;
  const resolved = finalizeBrief(brief);
  if (!resolved.brief) {
    throw badRequest('Discovery brief is incomplete', 'discovery_brief_incomplete');
  }
  return resolved.brief;
}
