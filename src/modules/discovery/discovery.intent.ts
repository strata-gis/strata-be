import { resolveAoi, type AoiProvenance } from './discovery.aoi.js';
import { profileFor, profileHint, type GreenProfile } from './discovery.profiles.js';
import { asBbox } from '../datahub/spatial.js';
import { badRequest } from '../../core/errors.js';
import { isDiscoveryWorkflow, type DiscoveryWorkflow } from './playbooks.js';

export interface DiscoveryBrief {
  comune?: string;
  administrativeCode?: string;
  profile?: GreenProfile;
  profileVersion?: number;
  aoi?: AoiProvenance;
  aoiSource?: 'map' | 'explicit_bbox';
  aoiConflict?: boolean;
  aoiChoices?: Array<{ code: string; name: string; province: string; region: string }>;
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

const WORKFLOW_HINTS: Array<{ workflow: DiscoveryWorkflow; pattern: RegExp }> = [
  { workflow: 'verde_urbano', pattern: /\b(verde|alberi|tree|canopy|urban green|giardini|nbs|clima urbano)/iu },
  { workflow: 'vincoli', pattern: /\b(vincol|paesagg|\bpai\b|sic|zps|constraint)/iu },
  { workflow: 'fotovoltaico', pattern: /\b(fotovolta|photovolta|solare|\bpv\b)/iu },
  { workflow: 'forestale', pattern: /\b(forest|bosco|selvicolt)/iu },
  { workflow: 'inquadramento', pattern: /\b(inquadr|framing|confine|boundary|basemap)/iu },
];

export function extractDeterministicBrief(
  intent: string,
  hints: Partial<DiscoveryBrief>,
): Partial<DiscoveryBrief> {
  const area = resolveAoi(intent, hints);
  const workflows = WORKFLOW_HINTS.filter((item) => item.pattern.test(intent));
  const profile = hints.profile ?? profileHint(intent);
  return {
    ...hints,
    comune: area.place?.name ?? hints.comune,
    territory: area.place?.region ?? hints.territory,
    bbox: area.bbox,
    aoi: area.provenance,
    aoiConflict: area.conflict,
    aoiChoices: area.ambiguous ? area.choices : undefined,
    targetCrs: hints.targetCrs ?? 'EPSG:4326',
    workflow: hints.workflow ?? (profile ? 'verde_urbano' : workflows.length === 1 ? workflows[0]?.workflow : undefined),
    profile,
    trustedOnly: hints.trustedOnly ?? true,
  };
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
      prompt: partial.aoiConflict ? 'The named place and selected area conflict. Correct the place or area.'
        : partial.aoiChoices?.length ? `Choose an administrative code: ${partial.aoiChoices.map((p) => `${p.code} ${p.name} (${p.province}, ${p.region})`).join('; ')}`
        : 'Select the area on the map, provide an explicit bounding box, or an unambiguous municipality.',
    });
  }
  if (!partial.workflow || !isDiscoveryWorkflow(partial.workflow)) {
    missing.push('workflow');
    questions.push({
      id: 'workflow',
      prompt: 'Which project kit do you need: inquadramento, verde_urbano, vincoli, fotovoltaico, or forestale?',
    });
  }
  if (partial.workflow === 'verde_urbano' && !profileFor(partial.workflow, partial.profile)) {
    missing.push('profile');
    questions.push({ id: 'profile', prompt: 'Choose public_green_trees or nbs_urban_climate.' });
  }
  if (missing.length > 0) return { missing, questions };
  const workflow = partial.workflow as DiscoveryWorkflow;
  return {
    brief: {
      comune: partial.comune,
      administrativeCode: partial.aoi?.code ?? partial.administrativeCode,
      aoi: partial.aoi ?? { kind: 'explicit_bbox', crs: 'EPSG:4326' },
      profile: partial.profile,
      profileVersion: profileFor(workflow, partial.profile)?.version,
      territory: partial.territory,
      bbox: partial.bbox,
      targetCrs: partial.targetCrs ?? 'EPSG:4326',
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
    if (extra?.workflow && isDiscoveryWorkflow(extra.workflow) && !partial.workflow) {
      partial.workflow = extra.workflow;
    }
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
