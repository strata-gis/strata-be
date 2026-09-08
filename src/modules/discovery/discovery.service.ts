import { randomUUID } from 'node:crypto';
import type { DiscoveryDeps } from './discovery.dependencies.js';
import { createRunView } from './discovery.run-view.js';
import { createDiscoveryExecution } from './discovery.execution.js';
import { badRequest, forbidden, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { UserContext } from '../auth/auth.types.js';
import { authorizeManagedTool, type ManagedToolContext } from '../agents/agents.tool-policy.js';
import { estimateExtractHoldCredits } from '../datahub/datahub.service.js';
import { validateBbox } from '../datahub/connectors/wfs.connector.js';
import {
  assertCompleteBrief,
  resolveDiscoveryIntent,
  type DiscoveryBrief,
  type IntentCompleter,
} from './discovery.intent.js';
import { profileFor } from './discovery.profiles.js';

const DEFAULT_RESOLVE_CREDITS = 1;
const DEFAULT_EXTRACT_CREDITS_PER_MIB = 1;

export function createDiscoveryService(deps: DiscoveryDeps) {
  async function toolCredits(name: string, fallback: number): Promise<number> {
    return (await deps.pricingRepo.findToolPrice(name))?.credits ?? fallback;
  }

  return {
    async resolve(user: UserContext, input: {
      intent: string;
      comune?: string; administrativeCode?: string; profile?: DiscoveryBrief['profile']; aoiSource?: DiscoveryBrief['aoiSource'];
      bbox?: number[];
      territory?: string;
      workflow?: DiscoveryBrief['workflow'];
      trustedOnly?: boolean;
    } & ManagedToolContext) {
      if (!(await deps.featureFlagsService.isToolAllowedForTier(user.tier, 'discovery_resolve'))) {
        throw forbidden(`Tool discovery_resolve is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      await authorizeManagedTool(deps.auditService, user, 'discovery_resolve', input);
      const credits = await toolCredits('discovery_resolve', DEFAULT_RESOLVE_CREDITS);
      const accountId = await deps.creditsService.resolveAccountId(user.id);
      const holdId = await deps.creditsService.hold(accountId, credits, {
        refType: 'tool_request',
        refId: randomUUID(),
      });
      try {
        const bbox = input.bbox ? validateBbox(input.bbox) : undefined;
        const resolved = await resolveDiscoveryIntent({
          intent: input.intent,
          hints: {
            comune: input.comune, administrativeCode: input.administrativeCode, profile: input.profile, aoiSource: input.aoiSource,
            bbox,
            territory: input.territory,
            workflow: input.workflow,
            trustedOnly: input.trustedOnly,
          },
          completer: deps.intentCompleter,
        });
        if (resolved.brief && resolved.brief.layerTypes.length === 0) {
          const profile = profileFor(resolved.brief.workflow, resolved.brief.profile)!;
          resolved.brief.layerTypes = [...profile.required, ...profile.complementary];
        }
        await deps.creditsService.settle(holdId, credits);
        await deps.eventsService.ingest(user, [{
          type: 'tool_request',
          toolName: 'discovery_resolve',
          metadata: { creditsCharged: credits, status: resolved.status },
        }]);
        return {
          tool: 'discovery_resolve' as const,
          status: resolved.status,
          brief: resolved.brief,
          missing: resolved.missing,
          questions: resolved.questions,
          creditsCharged: credits,
        };
      } catch (error) {
        await deps.creditsService.release(holdId);
        throw error;
      }
    },

    async requestRun(user: UserContext, input: { brief: unknown } & ManagedToolContext) {
      if (!(await deps.featureFlagsService.isToolAllowedForTier(user.tier, 'discovery_run'))) {
        throw forbidden(`Tool discovery_run is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      await authorizeManagedTool(deps.auditService, user, 'discovery_run', input);
      const brief = assertCompleteBrief(input.brief);
      if (brief.bbox) validateBbox(brief.bbox);
      const creditsPerMib = await toolCredits('datahub_extract', DEFAULT_EXTRACT_CREDITS_PER_MIB);
      const holdCredits = estimateExtractHoldCredits(validateBbox(brief.bbox ?? []), creditsPerMib) * 4;
      const accountId = await deps.creditsService.resolveAccountId(user.id);
      const holdId = await deps.creditsService.hold(accountId, holdCredits, {
        refType: 'discovery_run',
        refId: randomUUID(),
      });
      try {
        const run = await deps.repo.createRun({
          userId: user.id,
          brief: toJsonValue(brief),
          metadata: toJsonValue({ layerCount: 0 }),
          creditHoldId: holdId,
        });
        await deps.taskQueue.enqueue({
          kind: 'discovery-pack',
          payload: { runId: run.id },
          taskId: `discovery-pack-${run.id}`,
        });
        return { id: run.id, status: run.status, format: 'zip' as const, createdAt: run.createdAt.toISOString() };
      } catch (error) {
        await deps.creditsService.release(holdId);
        throw error;
      }
    },

    getRun: createRunView(deps),

    ...createDiscoveryExecution(deps),
  };
}

export type DiscoveryService = ReturnType<typeof createDiscoveryService>;
