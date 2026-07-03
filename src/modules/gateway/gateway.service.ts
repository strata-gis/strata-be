import { randomUUID } from 'node:crypto';
import { forbidden, tooManyRequests } from '../../core/errors.js';
import type { RateLimitRepository } from '../../core/rate-limit.repository.js';
import type { AgentsService } from '../agents/agents.service.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { GatewayProviderAdapter, ProviderCompletion, ProviderContentBlock, ProviderStreamEvent } from './gateway.providers.js';

export interface GatewayInput {
  model: string;
  stream: boolean;
  system?: string;
  messages: Array<{ role: string; content: string | ProviderContentBlock[] }>;
  tools?: unknown[];
  max_tokens?: number;
  agent_mode?: string;
  agentMode?: string;
  agentRunId?: string;
}

export interface GatewayResult {
  requestId: string;
  text: string;
  usage: { input_tokens: number; output_tokens: number };
  raw?: unknown;
  settle: () => Promise<void>;
  release: () => Promise<void>;
}

export interface GatewayStreamResult {
  requestId: string;
  stream: AsyncIterable<ProviderStreamEvent>;
  settle: (completion: ProviderCompletion) => Promise<void>;
  release: () => Promise<void>;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function contentText(content: string | ProviderContentBlock[]): string {
  if (typeof content === 'string') return content;
  return content
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const record = block as Record<string, unknown>;
      if (typeof record.text === 'string') return record.text;
      if (typeof record.content === 'string') return record.content;
      return '';
    })
    .join('');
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
  auditService?: Pick<AgentsService, 'audit' | 'authorizeGatewayRequest'>;
  provider: GatewayProviderAdapter;
}) {
  const { creditsService, featureFlagsService, rateLimitRepository, eventsService, auditService, provider } = deps;

  async function auditDenied(user: UserContext, metadata: Record<string, unknown>, tool?: string): Promise<void> {
    await auditService
      ?.audit(user, { type: 'policy_denied', toolName: tool, outcome: 'denied', metadata })
      .catch(() => undefined);
  }

  async function startRequest(user: UserContext, input: GatewayInput) {
    const model = input.model || 'managed-plan';
    const features = await featureFlagsService.getFeatures(user.tier);
    if (!features.allowedModels.includes(model)) {
      await auditDenied(user, { model, tier: user.tier, reason: 'model_not_allowed' });
      throw forbidden(`Model ${model} is not available for tier ${user.tier}`, 'model_not_allowed');
    }
    const tools = requestedTools(input.tools);
    const deniedTools = tools.filter((tool) => !features.allowedTools.includes(tool));
    if (deniedTools.length > 0) {
      await auditDenied(user, { model, tier: user.tier, deniedTools }, deniedTools[0]);
      throw forbidden(`Tool ${deniedTools[0]} is not available for tier ${user.tier}`, 'tool_not_allowed');
    }
    await auditService?.authorizeGatewayRequest(user, {
      mode: input.agent_mode ?? input.agentMode,
      runId: input.agentRunId,
      model,
      tools,
    });
    const rate = await rateLimitRepository.hit(`gateway:${user.id}:${model}`, features.rateLimitPerMin, 60_000);
    if (!rate.allowed) {
      throw tooManyRequests(`Gateway rate limit exceeded, retry in ${rate.retryAfterSeconds}s`);
    }

    const accountId = await creditsService.resolveAccountId(user.id);
    const inputTokens =
      input.messages.reduce((sum, message) => sum + estimateTokens(contentText(message.content)), 0) +
      (input.system ? estimateTokens(input.system) : 0);
    const estimatedCredits = await creditsService.quoteCredits(model, inputTokens, input.max_tokens ?? 1024);
    const requestId = randomUUID();
    const holdId = await creditsService.hold(accountId, Math.max(1, estimatedCredits), {
      refType: 'chat_request',
      refId: requestId,
    });
    return { model, requestId, holdId };
  }

  async function settleCompletion(holdId: string, user: UserContext, requestId: string, input: GatewayInput, completion: ProviderCompletion) {
    const actualCredits = await creditsService.quoteCredits(
      input.model || 'managed-plan',
      completion.usage.input_tokens,
      completion.usage.output_tokens,
    );
    await creditsService.settle(holdId, Math.max(1, actualCredits));
    await eventsService
      .ingest(user, [
        {
          type: 'chat_request',
          provider: completion.provider,
          model: input.model || 'managed-plan',
          tokens: completion.usage.input_tokens + completion.usage.output_tokens,
          metadata: { requestId, upstreamModel: completion.model, stream: input.stream },
        },
      ])
      .catch(() => undefined);
  }

  return {
    async prepare(user: UserContext, input: GatewayInput): Promise<GatewayResult> {
      const started = await startRequest(user, input);

      let completion: Awaited<ReturnType<GatewayProviderAdapter['complete']>>;
      try {
        completion = await provider.complete({ model: started.model, messages: input.messages, system: input.system, tools: input.tools, maxTokens: input.max_tokens });
      } catch (error) {
        await creditsService.release(started.holdId);
        throw error;
      }
      return {
        requestId: started.requestId,
        text: completion.text,
        usage: completion.usage,
        raw: completion.raw,
        settle: () => settleCompletion(started.holdId, user, started.requestId, input, completion),
        release: () => creditsService.release(started.holdId),
      };
    },

    async prepareStream(user: UserContext, input: GatewayInput): Promise<GatewayStreamResult> {
      const started = await startRequest(user, input);
      let stream: AsyncIterable<ProviderStreamEvent>;
      try {
        stream = provider.stream
          ? provider.stream({ model: started.model, messages: input.messages, system: input.system, tools: input.tools, maxTokens: input.max_tokens })
          : (async function* fallback() {
              const completion = await provider.complete({ model: started.model, messages: input.messages, system: input.system, tools: input.tools, maxTokens: input.max_tokens });
              yield { text: completion.text, provider: completion.provider, model: completion.model };
              yield { provider: completion.provider, model: completion.model, usage: completion.usage };
            })();
      } catch (error) {
        await creditsService.release(started.holdId);
        throw error;
      }
      return {
        requestId: started.requestId,
        stream,
        settle: (completion) => settleCompletion(started.holdId, user, started.requestId, input, completion),
        release: () => creditsService.release(started.holdId),
      };
    },
  };
}

export type GatewayService = ReturnType<typeof createGatewayService>;
