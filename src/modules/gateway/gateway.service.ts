import { randomUUID } from 'node:crypto';
import { forbidden, tooManyRequests } from '../../core/errors.js';
import type { RateLimitRepository } from '../../core/rate-limit.repository.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { GatewayProviderAdapter } from './gateway.providers.js';

export interface GatewayInput {
  model: string;
  stream: boolean;
  messages: Array<{ role: string; content: string }>;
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

export function createGatewayService(deps: {
  creditsService: CreditsService;
  featureFlagsService: FeatureFlagsService;
  rateLimitRepository: RateLimitRepository;
  eventsService: Pick<EventsService, 'ingest'>;
  provider: GatewayProviderAdapter;
}) {
  const { creditsService, featureFlagsService, rateLimitRepository, eventsService, provider } = deps;

  return {
    async prepare(user: UserContext, input: GatewayInput): Promise<GatewayResult> {
      const model = input.model || 'managed-plan';
      const features = await featureFlagsService.getFeatures(user.tier);
      if (!features.allowedModels.includes(model)) {
        throw forbidden(`Model ${model} is not available for tier ${user.tier}`, 'model_not_allowed');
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
