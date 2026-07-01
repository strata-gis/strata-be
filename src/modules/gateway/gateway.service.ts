import { randomUUID } from 'node:crypto';
import { forbidden, tooManyRequests } from '../../core/errors.js';
import type { RateLimitRepository } from '../../core/rate-limit.repository.js';
import type { AgentsService } from '../agents/agents.service.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { GatewayProviderAdapter } from './gateway.providers.js';

export interface GatewayInput {
  model: string;
  stream: boolean;
  messages: Array<{ role: string; content: string }>;
  tools?: unknown[];
  max_tokens?: number;
}

export interface GatewayResult {
  requestId: string;
  text: string;
  usage: { input_tokens: number; output_tokens: number };
  settle: () => Promise<void>;
  release: () => Promise<void>;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function toolName(tool: unknown): string | null {
  if (!tool || typeof tool !== 'object') return null;
  const record = tool as Record<string, unknown>;
  if (typeof record.name === 'string') return record.name;
  if (typeof record.toolName === 'string') return record.toolName;
  if (record.function && typeof record.function === 'object') {
    const fn = record.function as Record<string, unknown>;
    if (typeof fn.name === 'string') return fn.name;
  }
  return null;
}

function requestedTools(tools: unknown[] | undefined): string[] {
  return [...new Set((tools ?? []).map(toolName).filter((name): name is string => Boolean(name)))];
}

export function createGatewayService(deps: {
  creditsService: CreditsService;
  featureFlagsService: FeatureFlagsService;
  rateLimitRepository: RateLimitRepository;
  eventsService: Pick<EventsService, 'ingest'>;
  auditService?: Pick<AgentsService, 'audit'>;
  provider: GatewayProviderAdapter;
}) {
  const { creditsService, featureFlagsService, rateLimitRepository, eventsService, auditService, provider } = deps;

  async function auditDenied(user: UserContext, metadata: Record<string, unknown>, tool?: string): Promise<void> {
    await auditService
      ?.audit(user, { type: 'policy_denied', toolName: tool, outcome: 'denied', metadata })
      .catch(() => undefined);
  }

  return {
    async prepare(user: UserContext, input: GatewayInput): Promise<GatewayResult> {
      const model = input.model || 'managed-plan';
      const features = await featureFlagsService.getFeatures(user.tier);
      if (!features.allowedModels.includes(model)) {
        await auditDenied(user, { model, tier: user.tier, reason: 'model_not_allowed' });
        throw forbidden(`Model ${model} is not available for tier ${user.tier}`, 'model_not_allowed');
      }
      const deniedTools = requestedTools(input.tools).filter((tool) => !features.allowedTools.includes(tool));
      if (deniedTools.length > 0) {
        await auditDenied(user, { model, tier: user.tier, deniedTools }, deniedTools[0]);
        throw forbidden(`Tool ${deniedTools[0]} is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      const rate = await rateLimitRepository.hit(`gateway:${user.id}:${model}`, features.rateLimitPerMin, 60_000);
      if (!rate.allowed) {
        throw tooManyRequests(`Gateway rate limit exceeded, retry in ${rate.retryAfterSeconds}s`);
      }

      const accountId = await creditsService.resolveAccountId(user.id);
      const inputTokens = input.messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
      const estimatedCredits = await creditsService.quoteCredits(model, inputTokens, input.max_tokens ?? 1024);
      const requestId = randomUUID();
      const holdId = await creditsService.hold(accountId, Math.max(1, estimatedCredits), {
        refType: 'chat_request',
        refId: requestId,
      });

      let completion: Awaited<ReturnType<GatewayProviderAdapter['complete']>>;
      try {
        completion = await provider.complete({ model, messages: input.messages, maxTokens: input.max_tokens });
      } catch (error) {
        await creditsService.release(holdId);
        throw error;
      }
      const actualCredits = await creditsService.quoteCredits(
        model,
        completion.usage.input_tokens,
        completion.usage.output_tokens,
      );
      return {
        requestId,
        text: completion.text,
        usage: completion.usage,
        settle: async () => {
          await creditsService.settle(holdId, Math.max(1, actualCredits));
          await eventsService
            .ingest(user, [
              {
                type: 'chat_request',
                provider: completion.provider,
                model,
                tokens: completion.usage.input_tokens + completion.usage.output_tokens,
                metadata: { requestId, upstreamModel: completion.model, stream: input.stream },
              },
            ])
            .catch(() => undefined);
        },
        release: () => creditsService.release(holdId),
      };
    },
  };
}

export type GatewayService = ReturnType<typeof createGatewayService>;
