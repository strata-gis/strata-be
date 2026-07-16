import { randomUUID } from 'node:crypto';
import { forbidden, isAppError, tooManyRequests } from '../../core/errors.js';
import { classifyToolCalls } from '../../core/tools.js';
import type { RateLimitRepository } from '../../core/rate-limit.repository.js';
import type { AgentsService } from '../agents/agents.service.js';
import type { ChatService } from '../chat/chat.service.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import { CURATED_MODELS } from '../pricing/curated-models.js';
import type { GatewayProviderAdapter, ProviderCompletion, ProviderContentBlock, ProviderStreamEvent } from './gateway.providers.js';
import { normalizeGatewayMessages } from './gateway.history.js';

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
  workspaceId?: string;
  sessionId?: string;
  session_id?: string;
  persist?: boolean;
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

function applyAgentModelDefaults(input: GatewayInput): GatewayInput {
  if ((input.tools?.length ?? 0) === 0) return input;
  const profile = CURATED_MODELS.find((model) => model.modelId === (input.model || 'managed-plan'));
  if (!profile?.agentMaxTokens) return input;
  // Tool call JSON must never be cut short by a legacy 4k desktop default.
  // The curated profile is authoritative for managed tool agents.
  return { ...input, max_tokens: profile.agentMaxTokens };
}

export function createGatewayService(deps: {
  creditsService: CreditsService;
  featureFlagsService: FeatureFlagsService;
  rateLimitRepository: RateLimitRepository;
  eventsService: Pick<EventsService, 'ingest'>;
  auditService?: Pick<AgentsService, 'audit' | 'authorizeGatewayRequest'>;
  chatService?: Pick<ChatService, 'recordGatewayTurn' | 'recordErrorTurn'>;
  provider: GatewayProviderAdapter;
}) {
  const { creditsService, featureFlagsService, rateLimitRepository, eventsService, auditService, chatService, provider } = deps;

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
    return { model, requestId, holdId, startedAt: Date.now() };
  }

  function shouldPersist(input: GatewayInput): boolean {
    if (!input.workspaceId || !input.sessionId) return false;
    if (input.persist === false) return false;
    return true;
  }

  function lastUserMessage(input: GatewayInput) {
    const userMessages = input.messages.filter((message) => message.role === 'user');
    return userMessages.at(-1) ?? input.messages.at(-1)!;
  }

  function buildEventMetadata(
    user: UserContext,
    requestId: string,
    input: GatewayInput,
    completion: ProviderCompletion,
    startedAt: number,
    outcome: 'ok' | 'error' | 'aborted',
    errorCode?: string,
  ) {
    const tools = requestedTools(input.tools);
    const classified = classifyToolCalls(tools);
    return {
      requestId,
      upstreamModel: completion.model,
      stream: input.stream,
      workspaceId: input.workspaceId,
      sessionExternalId: input.sessionId,
      agentMode: input.agent_mode ?? input.agentMode,
      agentRunId: input.agentRunId,
      toolCount: tools.length,
      toolNames: tools,
      readOnlyToolCount: classified.readOnly.length,
      mutatingToolCount: classified.mutating.length,
      outcome,
      errorCode,
      inputTokens: completion.usage.input_tokens,
      outputTokens: completion.usage.output_tokens,
      cachedInputTokens: completion.usage.cache_read_input_tokens ?? 0,
      cacheCreationInputTokens: completion.usage.cache_creation_input_tokens ?? 0,
      latencyMs: Date.now() - startedAt,
      tier: user.tier,
    };
  }

  async function emitChatEvent(
    user: UserContext,
    input: GatewayInput,
    requestId: string,
    completion: ProviderCompletion,
    startedAt: number,
    outcome: 'ok' | 'error' | 'aborted',
    errorCode?: string,
  ) {
    await eventsService
      .ingest(user, [
        {
          type: 'chat_request',
          provider: completion.provider,
          model: input.model || 'managed-plan',
          tokens: completion.usage.input_tokens + completion.usage.output_tokens,
          metadata: buildEventMetadata(user, requestId, input, completion, startedAt, outcome, errorCode),
        },
      ])
      .catch(() => undefined);
  }

  async function persistTurn(
    user: UserContext,
    input: GatewayInput,
    requestId: string,
    startedAt: number,
    completion: ProviderCompletion,
  ) {
    if (!shouldPersist(input) || !chatService) return;
    await chatService
      .recordGatewayTurn(user, {
        workspaceId: input.workspaceId!,
        sessionId: input.sessionId!,
        requestId,
        model: input.model || 'managed-plan',
        provider: completion.provider,
        agentMode: input.agent_mode ?? input.agentMode,
        agentRunId: input.agentRunId,
        latencyMs: Date.now() - startedAt,
        userMessage: lastUserMessage(input),
        completion: {
          text: completion.text,
          usage: completion.usage,
          raw: completion.raw,
          stopReason: typeof completion.raw === 'object' && completion.raw && 'stop_reason' in (completion.raw as object)
            ? String((completion.raw as Record<string, unknown>).stop_reason)
            : undefined,
        },
      })
      .catch(() => undefined);
  }

  async function persistErrorTurn(user: UserContext, input: GatewayInput, requestId: string, errorCode: string) {
    if (!shouldPersist(input) || !chatService) return;
    await chatService
      .recordErrorTurn(user, {
        workspaceId: input.workspaceId!,
        sessionId: input.sessionId!,
        requestId,
        model: input.model || 'managed-plan',
        errorCode,
        agentMode: input.agent_mode ?? input.agentMode,
        agentRunId: input.agentRunId,
      })
      .catch(() => undefined);
  }

  async function settleCompletion(
    holdId: string,
    user: UserContext,
    requestId: string,
    input: GatewayInput,
    completion: ProviderCompletion,
    startedAt: number,
  ) {
    const actualCredits = await creditsService.quoteCredits(
      input.model || 'managed-plan',
      completion.usage.input_tokens,
      completion.usage.output_tokens,
    );
    await creditsService.settle(holdId, Math.max(1, actualCredits));
    await emitChatEvent(user, input, requestId, completion, startedAt, 'ok');
    await persistTurn(user, input, requestId, startedAt, completion);
  }

  async function releaseWithError(
    holdId: string,
    user: UserContext,
    requestId: string,
    input: GatewayInput,
    startedAt: number,
    error: unknown,
  ): Promise<never> {
    await creditsService.release(holdId);
    const errorCode = isAppError(error) ? error.code : 'internal_error';
    const emptyCompletion: ProviderCompletion = {
      text: '',
      provider: 'unknown',
      model: input.model || 'managed-plan',
      usage: { input_tokens: 0, output_tokens: 0 },
    };
    await emitChatEvent(user, input, requestId, emptyCompletion, startedAt, 'error', errorCode);
    await persistErrorTurn(user, input, requestId, errorCode);
    throw error;
  }

  return {
    async prepare(user: UserContext, input: GatewayInput): Promise<GatewayResult> {
      const normalizedInput = applyAgentModelDefaults({ ...input, messages: normalizeGatewayMessages(input.messages) });
      const started = await startRequest(user, normalizedInput);

      try {
        const completion = await provider.complete({
          model: started.model,
          messages: normalizedInput.messages,
          system: normalizedInput.system,
          tools: normalizedInput.tools,
          maxTokens: normalizedInput.max_tokens,
          sessionId: normalizedInput.session_id,
        });
        return {
          requestId: started.requestId,
          text: completion.text,
          usage: completion.usage,
          raw: completion.raw,
          settle: () => settleCompletion(started.holdId, user, started.requestId, normalizedInput, completion, started.startedAt),
          release: () => creditsService.release(started.holdId),
        };
      } catch (error) {
        return releaseWithError(started.holdId, user, started.requestId, normalizedInput, started.startedAt, error);
      }
    },

    async prepareStream(user: UserContext, input: GatewayInput): Promise<GatewayStreamResult> {
      const normalizedInput = applyAgentModelDefaults({ ...input, messages: normalizeGatewayMessages(input.messages) });
      const started = await startRequest(user, normalizedInput);
      try {
        const stream = provider.stream
          ? provider.stream({ model: started.model, messages: normalizedInput.messages, system: normalizedInput.system, tools: normalizedInput.tools, maxTokens: normalizedInput.max_tokens, sessionId: normalizedInput.session_id })
          : (async function* fallback() {
              const completion = await provider.complete({ model: started.model, messages: normalizedInput.messages, system: normalizedInput.system, tools: normalizedInput.tools, maxTokens: normalizedInput.max_tokens, sessionId: normalizedInput.session_id });
              yield { text: completion.text, provider: completion.provider, model: completion.model };
              yield { provider: completion.provider, model: completion.model, usage: completion.usage };
            })();
        return {
          requestId: started.requestId,
          stream,
          settle: (completion) => settleCompletion(started.holdId, user, started.requestId, normalizedInput, completion, started.startedAt),
          release: () => creditsService.release(started.holdId),
        };
      } catch (error) {
        return releaseWithError(started.holdId, user, started.requestId, normalizedInput, started.startedAt, error);
      }
    },
  };
}

export type GatewayService = ReturnType<typeof createGatewayService>;
