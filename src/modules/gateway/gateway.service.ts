import { randomUUID } from 'node:crypto';
import { forbidden } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';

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

function lastUserMessage(messages: GatewayInput['messages']): string {
  return [...messages].reverse().find((message) => message.role === 'user')?.content ?? messages.at(-1)?.content ?? '';
}

export function createGatewayService(deps: {
  creditsService: CreditsService;
  featureFlagsService: FeatureFlagsService;
}) {
  const { creditsService, featureFlagsService } = deps;

  return {
    async prepare(user: UserContext, input: GatewayInput): Promise<GatewayResult> {
      const model = input.model || 'managed-plan';
      if (!(await featureFlagsService.isModelAllowedForTier(user.tier, model))) {
        throw forbidden(`Model ${model} is not available for tier ${user.tier}`, 'model_not_allowed');
      }
      const accountId = await creditsService.resolveAccountId(user.id);
      const prompt = lastUserMessage(input.messages);
      const text = `Strata managed response: ${prompt}`;
      const inputTokens = input.messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
      const outputTokens = estimateTokens(text);
      const estimatedCredits = await creditsService.quoteCredits(model, inputTokens, input.max_tokens ?? outputTokens);
      const requestId = randomUUID();
      const holdId = await creditsService.hold(accountId, Math.max(1, estimatedCredits), {
        refType: 'chat_request',
        refId: requestId,
      });
      const actualCredits = await creditsService.quoteCredits(model, inputTokens, outputTokens);
      return {
        requestId,
        text,
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
        settle: () => creditsService.settle(holdId, Math.max(1, actualCredits)),
        release: () => creditsService.release(holdId),
      };
    },
  };
}

export type GatewayService = ReturnType<typeof createGatewayService>;
