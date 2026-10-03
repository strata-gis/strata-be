import type { ProviderCooldownService } from './gateway.cooldown.service.js';
import { randomUUID } from 'node:crypto';
import { badRequest, forbidden, isAppError, tooManyRequests } from '../../core/errors.js';
import type { RateLimitRepository } from '../../core/rate-limit.repository.js';
import type { AgentsService } from '../agents/agents.service.js';
import type { ChatService } from '../chat/chat.service.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import { resolveManagedModelRoute, type ManagedModelRoute } from './gateway.model-routing.js';
import type { GatewayProviderAdapter, ProviderCompletion, ProviderContentBlock, ProviderStreamEvent } from './gateway.providers.js';
import { normalizeGatewayMessages } from './gateway.history.js';
import { createGatewayTelemetry } from './gateway.telemetry.js';
import { validateGatewayImages } from './gateway.images.js';
import type { WorkspaceAuthorizer } from '../workspaces/workspaces.authorizer.js';
import { isMutatingTool } from '../../core/tools.js';
import { parseMcpToolName } from '../mcp/mcp.namespace.js';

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
  agentClientSessionId?: string;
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
  fail: (error: unknown, partial?: ProviderCompletion) => Promise<void>;
  requestId: string;
  stream: AsyncIterable<ProviderStreamEvent>;
  settle: (completion: ProviderCompletion) => Promise<void>;
  release: () => Promise<void>;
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

export function estimateGatewayInputTokens(input: Pick<GatewayInput, 'system' | 'messages' | 'tools'>): number {
  const bytes = Buffer.byteLength(JSON.stringify({ system: input.system, messages: input.messages, tools: input.tools }), 'utf8');
  return Math.max(1, Math.ceil(bytes / 4) + 512);
}

const INPUT_TOKEN_HOLD_CAP = 128_000;

function applyManagedLimits(input: GatewayInput, route: ManagedModelRoute): GatewayInput {
  const requested = input.max_tokens ?? 1024;
  return { ...input, max_tokens: Math.min(requested, route.maxOutputTokens) };
}

export function createGatewayService(deps: {
  cooldown?: ProviderCooldownService;
  creditsService: CreditsService;
  featureFlagsService: FeatureFlagsService;
  rateLimitRepository: RateLimitRepository;
  eventsService: Pick<EventsService, 'ingest'>;
  auditService?: Pick<AgentsService, 'audit' | 'authorizeGatewayRequest'>;
  chatService?: Pick<ChatService, 'recordGatewayTurn' | 'recordErrorTurn'>;
  provider: GatewayProviderAdapter;
  authorizeWorkspace: WorkspaceAuthorizer;
}) {
  const { creditsService, featureFlagsService, rateLimitRepository, eventsService, auditService, chatService, provider, authorizeWorkspace } = deps;
  const telemetry = createGatewayTelemetry({ eventsService, chatService });

  async function auditDenied(user: UserContext, metadata: Record<string, unknown>, tool?: string): Promise<void> {
    await auditService
      ?.audit(user, { type: 'policy_denied', toolName: tool, outcome: 'denied', metadata })
      .catch(() => undefined);
  }

  async function startRequest(user: UserContext, input: GatewayInput) {
    const tools = requestedTools(input.tools);
    if (input.workspaceId) {
      const persistsSession = Boolean(input.sessionId && input.persist !== false);
      await authorizeWorkspace(user, input.workspaceId, persistsSession || tools.some(isMutatingTool) ? 'write' : 'read');
    }
    validateGatewayImages(input.messages);
    const requestedModel = input.model || 'managed-plan';
    const features = await featureFlagsService.getFeatures(user.tier);
    if (!features.allowedModels.includes(requestedModel) || requestedModel === 'openrouter/auto') {
      await auditDenied(user, { model: requestedModel, tier: user.tier, reason: 'model_not_allowed' });
      throw forbidden(`Model ${requestedModel} is not available for tier ${user.tier}`, 'model_not_allowed');
    }
    const route = resolveManagedModelRoute(user.tier, requestedModel);
    if (!route.candidateModels.every((candidate) => features.allowedModels.includes(candidate))) {
      throw forbidden('Managed model route exceeds account entitlement', 'model_not_allowed');
    }
    // Namespaced MCP tools are entitled through the MCP catalog, not Plan.allowedTools.
    const deniedTools = tools.filter((tool) => !parseMcpToolName(tool) && !features.allowedTools.includes(tool));
    if (deniedTools.length > 0) {
      await auditDenied(user, { model: requestedModel, tier: user.tier, deniedTools }, deniedTools[0]);
      throw forbidden(`Tool ${deniedTools[0]} is not available for tier ${user.tier}`, 'tool_not_allowed');
    }
    await deps.cooldown?.check();
    await auditService?.authorizeGatewayRequest(user, {
      mode: input.agent_mode ?? input.agentMode,
      runId: input.agentRunId,
      model: route.primaryModel,
      tools,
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
    const outputTokens = await creditsService.affordableOutputTokens(
      accountId, route.primaryModel, inputTokens, Math.min(input.max_tokens ?? 1024, route.maxOutputTokens),
    );
    const quotes = await Promise.all(
      route.candidateModels.map((candidate) => creditsService.quoteCredits(candidate, inputTokens, outputTokens)),
    );
    const estimatedCredits = quotes[route.candidateModels.indexOf(route.primaryModel)]!;
    // An expensive fallback must never inflate the selected model's reservation.
    route.candidateModels = route.candidateModels.filter((_, index) => quotes[index]! <= estimatedCredits);
    const requestId = randomUUID();
    await deps.cooldown?.check();
    const holdId = await creditsService.hold(accountId, Math.max(1, estimatedCredits), {
      refType: 'chat_request',
      refId: requestId,
    });
    return { route, requestId, holdId, outputTokens, startedAt: Date.now() };
  }

  async function settleCompletion(
    holdId: string,
    user: UserContext,
    requestId: string,
    input: GatewayInput,
    route: ManagedModelRoute,
    completion: ProviderCompletion,
    startedAt: number,
  ) {
    if (!route.candidateModels.includes(completion.model)) {
      await creditsService.settle(holdId, Number.MAX_SAFE_INTEGER);
      await telemetry.emit(user, input, route, requestId, completion, startedAt, 'error', 'upstream_model_not_allowed');
      throw badRequest('Upstream selected a model outside the managed route', 'upstream_model_not_allowed');
    }
    const actualCredits = await creditsService.quoteCredits(
      completion.model,
      completion.usage.input_tokens,
      completion.usage.output_tokens,
    );
    await creditsService.settle(holdId, Math.max(1, actualCredits));
    await telemetry.emit(user, input, route, requestId, completion, startedAt, 'ok');
    await telemetry.persist(user, input, requestId, startedAt, completion);
  }

  async function releaseWithError(
    holdId: string,
    user: UserContext,
    requestId: string,
    input: GatewayInput,
    route: ManagedModelRoute,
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
    await telemetry.emit(user, input, route, requestId, emptyCompletion, startedAt, 'error', errorCode);
    await telemetry.persistError(user, input, requestId, errorCode);
    await deps.cooldown?.record(error);
    throw error;
  }

  return {
    async prepare(user: UserContext, input: GatewayInput): Promise<GatewayResult> {
      const route = resolveManagedModelRoute(user.tier, input.model || 'managed-plan');
      const normalizedInput = applyManagedLimits({ ...input, messages: normalizeGatewayMessages(input.messages) }, route);
      const started = await startRequest(user, normalizedInput);

      try {
        await deps.cooldown?.check();
        const completion = await provider.complete({
          model: started.route.primaryModel,
          fallbackModels: started.route.candidateModels,
          messages: normalizedInput.messages,
          system: normalizedInput.system,
          tools: normalizedInput.tools,
          maxTokens: started.outputTokens,
          sessionId: normalizedInput.session_id,
        });
        return {
          requestId: started.requestId,
          text: completion.text,
          usage: completion.usage,
          raw: completion.raw,
          settle: () => settleCompletion(started.holdId, user, started.requestId, normalizedInput, started.route, completion, started.startedAt),
          release: () => creditsService.release(started.holdId),
        };
      } catch (error) {
        return releaseWithError(started.holdId, user, started.requestId, normalizedInput, started.route, started.startedAt, error);
      }
    },

    async prepareStream(user: UserContext, input: GatewayInput): Promise<GatewayStreamResult> {
      const route = resolveManagedModelRoute(user.tier, input.model || 'managed-plan');
      const normalizedInput = applyManagedLimits({ ...input, messages: normalizeGatewayMessages(input.messages) }, route);
      const started = await startRequest(user, normalizedInput);
      try {
        await deps.cooldown?.check();
        const stream = provider.stream
          ? provider.stream({ model: started.route.primaryModel, fallbackModels: started.route.candidateModels, messages: normalizedInput.messages, system: normalizedInput.system, tools: normalizedInput.tools, maxTokens: started.outputTokens, sessionId: normalizedInput.session_id })
          : (async function* fallback() {
              const completion = await provider.complete({ model: started.route.primaryModel, fallbackModels: started.route.candidateModels, messages: normalizedInput.messages, system: normalizedInput.system, tools: normalizedInput.tools, maxTokens: started.outputTokens, sessionId: normalizedInput.session_id });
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
            if (partial) {
              const actual = await creditsService.quoteCredits(partial.model, partial.usage.input_tokens, partial.usage.output_tokens);
              await creditsService.settle(started.holdId, Math.max(1, actual));
            } else await creditsService.release(started.holdId);
            const code = isAppError(error) ? error.code : 'upstream_stream_error';
            await telemetry.emit(user, normalizedInput, started.route, started.requestId,
              partial ?? { text: '', model: started.route.primaryModel, provider: 'openrouter', usage: { input_tokens: 0, output_tokens: 0 } },
              started.startedAt, 'error', code);
            await telemetry.persistError(user, normalizedInput, started.requestId, code);
            await deps.cooldown?.record(error);
          },
          settle: async (completion) => {
            if (finalized) return;
            finalized = true;
            await settleCompletion(started.holdId, user, started.requestId, normalizedInput, started.route, completion, started.startedAt);
          },
          release: () => creditsService.release(started.holdId),
        };
      } catch (error) {
        return releaseWithError(started.holdId, user, started.requestId, normalizedInput, started.route, started.startedAt, error);
      }
    },
  };
}

export type GatewayService = ReturnType<typeof createGatewayService>;
