import type { ProviderCooldownService } from './gateway.cooldown.service.js';
import type { ProviderLeaseService } from './gateway.lease.service.js';
import { randomUUID } from 'node:crypto';
import { badRequest, forbidden, isAppError, paymentRequired, tooManyRequests } from '../../core/errors.js';
import type { RateLimitRepository } from '../../core/rate-limit.repository.js';
import type { AgentsService } from '../agents/agents.service.js';
import type { ChatService } from '../chat/chat.service.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import { currentModelId } from '../pricing/curated-models.js';
import { resolveManagedModelRoute, type ManagedModelRoute } from './gateway.model-routing.js';
import type { GatewayProviderAdapter, ProviderCompletion } from './gateway.providers.js';
import { normalizeGatewayMessages } from './gateway.history.js';
import { createGatewayTelemetry } from './gateway.telemetry.js';
import { validateGatewayImages } from './gateway.images.js';
import type { WorkspaceAuthorizer } from '../workspaces/workspaces.authorizer.js';
import { isMutatingTool } from '../../core/tools.js';
import { parseMcpToolName } from '../mcp/mcp.namespace.js';
import { MIN_JOB_OUTPUT_TOKENS, type GatewayCallOptions } from './gateway.options.js';
import { applyManagedLimits, estimateGatewayInputTokens, INPUT_TOKEN_HOLD_CAP, requestedTools, toolName } from './gateway.request.js';

import type { GatewayInput, GatewayResult, GatewayStreamResult } from './gateway.types.js';
import { planAnthropicFallback, type AnthropicFallbackPlan } from './gateway.anthropic-policy.js';

export type { GatewayInput, GatewayResult, GatewayStreamResult } from './gateway.types.js';
export { estimateGatewayInputTokens } from './gateway.request.js';

function providerInput(route: ManagedModelRoute, input: GatewayInput, outputTokens: number, signal?: AbortSignal,
  reasoningEffort?: GatewayCallOptions['reasoningEffort'], requestId?: string, fallback?: AnthropicFallbackPlan) {
  return {
    model: route.primaryModel,
    fallbackModels: route.candidateModels,
    messages: input.messages,
    system: input.system,
    tools: input.tools,
    maxTokens: outputTokens,
    sessionId: input.session_id,
    signal,
    requestId,
    anthropicFallback: fallback,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

export function createGatewayService(deps: {
  cooldown?: ProviderCooldownService;
  leases?: ProviderLeaseService;
  creditsService: CreditsService;
  featureFlagsService: FeatureFlagsService;
  rateLimitRepository: RateLimitRepository;
  eventsService: Pick<EventsService, 'ingest'>;
  auditService?: Pick<AgentsService, 'audit' | 'authorizeGatewayRequest'>;
  chatService?: Pick<ChatService, 'recordGatewayTurn' | 'recordErrorTurn'>;
  provider: GatewayProviderAdapter;
  anthropicFallbackEnabled?: boolean;
  authorizeWorkspace: WorkspaceAuthorizer;
}) {
  const { creditsService, featureFlagsService, rateLimitRepository, eventsService, auditService, chatService, provider, authorizeWorkspace } = deps;
  const telemetry = createGatewayTelemetry({ eventsService, chatService });

  async function releaseLease(requestId: string): Promise<void> {
    await deps.leases?.release(requestId);
  }

  async function auditDenied(user: UserContext, metadata: Record<string, unknown>, tool?: string): Promise<void> {
    await auditService
      ?.audit(user, { type: 'policy_denied', toolName: tool, outcome: 'denied', metadata })
      .catch(() => undefined);
  }

  async function startRequest(user: UserContext, input: GatewayInput, options: GatewayCallOptions = {}) {
    const tools = requestedTools(input.tools);
    if (input.workspaceId) {
      const persistsSession = Boolean(input.sessionId && input.persist !== false);
      await authorizeWorkspace(user, input.workspaceId, persistsSession || tools.some(isMutatingTool) ? 'write' : 'read');
    }
    validateGatewayImages(input.messages);
    const requestedModel = currentModelId(input.model || 'managed-plan');
    const features = await featureFlagsService.getFeatures(user.tier);
    if (!features.allowedModels.includes(requestedModel) || requestedModel === 'openrouter/auto') {
      await auditDenied(user, { model: requestedModel, tier: user.tier, reason: 'model_not_allowed' });
      throw forbidden(`Model ${requestedModel} is not available for tier ${user.tier}`, 'model_not_allowed');
    }
    const route = resolveManagedModelRoute(requestedModel);
    if (!route.candidateModels.every((candidate) => features.allowedModels.includes(candidate))) {
      throw forbidden('Managed model route exceeds account entitlement', 'model_not_allowed');
    }
    // Namespaced MCP tools are entitled through the MCP catalog, not Plan.allowedTools.
    const deniedTools = tools.filter((tool) => !parseMcpToolName(tool) && !features.allowedTools.includes(tool));
    // Desktop clients send their whole catalog: drop what the tier lacks instead of failing the turn.
    // The tool endpoints (datahub, trees, discovery) still enforce the tier if the model calls one anyway.
    if (deniedTools.length > 0) {
      await auditDenied(user, { model: requestedModel, tier: user.tier, deniedTools }, deniedTools[0]);
      input = { ...input, tools: input.tools?.filter((tool) => !deniedTools.includes(toolName(tool) ?? '')) };
    }
    await deps.cooldown?.check();
    const authorization = await auditService?.authorizeGatewayRequest(user, {
      mode: input.agent_mode ?? input.agentMode,
      runId: input.agentRunId,
      model: route.primaryModel,
      tools: tools.filter((tool) => !deniedTools.includes(tool)),
      clientSessionId: input.agentClientSessionId,
      workspaceId: input.workspaceId,
      countToolRound: true,
    });
    const rate = await rateLimitRepository.hit(`gateway:${user.id}`, features.rateLimitPerMin, 60_000);
    if (!rate.allowed) {
      throw tooManyRequests(`Gateway rate limit exceeded, retry in ${rate.retryAfterSeconds}s`);
    }

    const accountId = await creditsService.resolveAccountId(user.id);
    const inputTokens = Math.min(INPUT_TOKEN_HOLD_CAP, estimateGatewayInputTokens(input));
    const requestedOutput = Math.min(input.max_tokens ?? 1024, route.maxOutputTokens);
    const outputTokens = options.billing
      ? await creditsService.outputTokensWithinBudget(route.primaryModel, inputTokens, requestedOutput, options.billing.maxCredits)
      : await creditsService.affordableOutputTokens(accountId, route.primaryModel, inputTokens, requestedOutput);
    if (options.billing && outputTokens < MIN_JOB_OUTPUT_TOKENS) {
      throw paymentRequired('Agent job budget too low for this model call', 'agent_job_budget_exhausted');
    }
    const fallback = deps.anthropicFallbackEnabled
      ? planAnthropicFallback(route, user.tier, features.allowedModels,
        Boolean(authorization?.runId && authorization.mode === 'ask_before_edits'))
      : undefined;
    const quotes = await Promise.all(
      route.candidateModels.map((candidate) => creditsService.quoteCredits(candidate, inputTokens, outputTokens)),
    );
    const estimatedCredits = quotes[route.candidateModels.indexOf(route.primaryModel)]!;
    // An expensive fallback must never inflate the selected model's reservation.
    route.candidateModels = route.candidateModels.filter((_, index) => quotes[index]! <= estimatedCredits);
    // Keep the OpenRouter model list unchanged. Anthropic may serve a cheaper model
    // for the automatic option, but its quote still has to fit the original hold.
    const fallbackCredits = fallback && await creditsService.quoteCredits(
      fallback.model, inputTokens, Math.min(outputTokens, fallback.maxTokens),
    );
    const allowedFallback = fallback && fallbackCredits !== undefined && fallbackCredits <= estimatedCredits ? fallback : undefined;
    const requestId = randomUUID();
    await deps.cooldown?.check();
    await deps.leases?.acquire(requestId);
    // Job calls draw on the job's own hold; only interactive requests reserve per request.
    let holdId: string | null = null;
    try {
      holdId = options.billing ? null : await creditsService.hold(accountId, Math.max(1, estimatedCredits), {
        refType: 'chat_request',
        refId: requestId,
      });
    } catch (error) {
      await releaseLease(requestId);
      throw error;
    }
    return { input, route, requestId, holdId, outputTokens, fallback: allowedFallback, startedAt: Date.now() };
  }

  async function settleCompletion(
    holdId: string | null,
    user: UserContext,
    requestId: string,
    input: GatewayInput,
    route: ManagedModelRoute,
    completion: ProviderCompletion,
    startedAt: number,
    maxCredits?: number,
    fallback?: AnthropicFallbackPlan,
  ): Promise<number> {
    try {
      const modelAllowed = completion.provider === 'anthropic'
        ? completion.model === fallback?.model
        : route.candidateModels.includes(completion.model);
      if (!modelAllowed) {
        if (holdId) await creditsService.settle(holdId, Number.MAX_SAFE_INTEGER);
        await telemetry.emit(user, input, route, requestId, completion, startedAt, 'error', 'upstream_model_not_allowed');
        throw badRequest('Upstream selected a model outside the managed route', 'upstream_model_not_allowed');
      }
      const actualCredits = await creditsService.quoteCredits(
        completion.model,
        completion.usage.input_tokens,
        completion.usage.output_tokens,
      );
      const charged = Math.min(Math.max(1, actualCredits), maxCredits ?? Number.MAX_SAFE_INTEGER);
      if (holdId) await creditsService.settle(holdId, charged);
      await telemetry.emit(user, input, route, requestId, completion, startedAt, 'ok');
      await telemetry.persist(user, input, requestId, startedAt, completion);
      return charged;
    } finally {
      await releaseLease(requestId);
    }
  }

  async function releaseWithError(
    holdId: string | null,
    user: UserContext,
    requestId: string,
    input: GatewayInput,
    route: ManagedModelRoute,
    startedAt: number,
    error: unknown,
  ): Promise<never> {
    try {
      if (holdId) await creditsService.release(holdId);
      const errorCode = isAppError(error) ? error.code : 'internal_error';
      const emptyCompletion: ProviderCompletion = {
        text: '',
        provider: 'unknown',
        model: input.model || 'managed-plan',
        usage: { input_tokens: 0, output_tokens: 0 },
      };
      await telemetry.emit(user, input, route, requestId, emptyCompletion, startedAt, 'error', errorCode);
      await telemetry.persistError(user, input, requestId, errorCode);
      await deps.cooldown?.record(error);
      throw error;
    } finally {
      await releaseLease(requestId);
    }
  }

  async function releaseHold(holdId: string | null, requestId: string): Promise<void> {
    if (holdId) await creditsService.release(holdId);
    await releaseLease(requestId);
  }

  return {
    async prepare(user: UserContext, input: GatewayInput, options: GatewayCallOptions = {}): Promise<GatewayResult> {
      const route = resolveManagedModelRoute(input.model || 'managed-plan');
      const started = await startRequest(user, applyManagedLimits({ ...input, messages: normalizeGatewayMessages(input.messages) }, route), options);
      const normalizedInput = started.input;

      try {
        await deps.cooldown?.check();
        const completion = await provider.complete(providerInput(started.route, normalizedInput, started.outputTokens, options.signal, options.reasoningEffort, started.requestId, started.fallback));
        return {
          requestId: started.requestId,
          text: completion.text,
          model: completion.model,
          usage: completion.usage,
          raw: completion.raw,
          settle: () => settleCompletion(started.holdId, user, started.requestId, normalizedInput, started.route, completion,
            started.startedAt, options.billing?.maxCredits, started.fallback),
          release: () => releaseHold(started.holdId, started.requestId),
        };
      } catch (error) {
        return releaseWithError(started.holdId, user, started.requestId, normalizedInput, started.route, started.startedAt, error);
      }
    },

    async prepareStream(user: UserContext, input: GatewayInput, signal?: AbortSignal): Promise<GatewayStreamResult> {
      const route = resolveManagedModelRoute(input.model || 'managed-plan');
      const started = await startRequest(user, applyManagedLimits({ ...input, messages: normalizeGatewayMessages(input.messages) }, route));
      const normalizedInput = started.input;
      // Streaming is interactive only: it always reserves a per-request hold.
      const holdId = started.holdId as string;
      try {
        await deps.cooldown?.check();
        const request = providerInput(started.route, normalizedInput, started.outputTokens, signal, undefined, started.requestId, started.fallback);
        const stream = provider.stream
          ? provider.stream(request)
          : (async function* fallback() {
              const completion = await provider.complete(request);
              yield { text: completion.text, provider: completion.provider, model: completion.model };
              yield { provider: completion.provider, model: completion.model, usage: completion.usage };
            })();
        let finalized = false;
        return {
          requestId: started.requestId,
          stream,
          fail: async (error, partial) => {
            if (finalized) return;
            finalized = true;
            try {
              if (partial) {
                const actual = await creditsService.quoteCredits(partial.model, partial.usage.input_tokens, partial.usage.output_tokens);
                await creditsService.settle(holdId, Math.max(1, actual));
              } else await creditsService.release(holdId);
              const code = isAppError(error) ? error.code : 'upstream_stream_error';
              await telemetry.emit(user, normalizedInput, started.route, started.requestId,
                partial ?? { text: '', model: started.route.primaryModel, provider: 'openrouter', usage: { input_tokens: 0, output_tokens: 0 } },
                started.startedAt, 'error', code);
              await telemetry.persistError(user, normalizedInput, started.requestId, code);
              await deps.cooldown?.record(error);
            } finally {
              await releaseLease(started.requestId);
            }
          },
          settle: async (completion) => {
            if (finalized) return;
            finalized = true;
            await settleCompletion(holdId, user, started.requestId, normalizedInput, started.route, completion, started.startedAt, undefined, started.fallback);
          },
          release: () => releaseHold(holdId, started.requestId),
        };
      } catch (error) {
        return releaseWithError(started.holdId, user, started.requestId, normalizedInput, started.route, started.startedAt, error);
      }
    },
  };
}

export type GatewayService = ReturnType<typeof createGatewayService>;
