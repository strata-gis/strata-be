import { classifyToolCalls } from '../../core/tools.js';
import type { UserContext } from '../auth/auth.types.js';
import { resolvePersistSessionId } from '../chat/chat.persist.js';
import type { ChatService } from '../chat/chat.service.js';
import type { EventsService } from '../events/events.service.js';
import type { ManagedModelRoute } from './gateway.model-routing.js';
import type { ProviderCompletion } from './gateway.providers.js';
import type { GatewayInput } from './gateway.service.js';

export function shouldPersist(input: GatewayInput): boolean {
  return input.persist !== false;
}

function lastUserMessage(input: GatewayInput) {
  const userMessages = input.messages.filter((message) => message.role === 'user');
  return userMessages.at(-1) ?? input.messages.at(-1)!;
}

export function createGatewayTelemetry(deps: {
  eventsService: Pick<EventsService, 'ingest'>;
  chatService?: Pick<ChatService, 'recordGatewayTurn' | 'recordErrorTurn'>;
}) {
  const { eventsService, chatService } = deps;

  function metadata(
    user: UserContext,
    requestId: string,
    input: GatewayInput,
    route: ManagedModelRoute,
    completion: ProviderCompletion,
    startedAt: number,
    outcome: 'ok' | 'error' | 'aborted',
    errorCode?: string,
  ) {
    const tools = [...new Set((input.tools ?? []).flatMap((tool) => {
      if (!tool || typeof tool !== 'object') return [];
      const record = tool as Record<string, unknown>;
      const functionName = record.function && typeof record.function === 'object'
        ? (record.function as Record<string, unknown>).name
        : undefined;
      const name = record.name ?? record.toolName ?? functionName;
      return typeof name === 'string' ? [name] : [];
    }))];
    const classified = classifyToolCalls(tools);
    return {
      requestId,
      requestedModel: route.requestedModel,
      primaryModel: route.primaryModel,
      fallbackCandidates: route.candidateModels,
      upstreamModel: completion.model,
      stream: input.stream,
      workspaceId: input.workspaceId,
      sessionExternalId: resolvePersistSessionId({ ...input, requestId }),
      agentMode: input.agent_mode ?? input.agentMode,
      agentRunId: input.agentRunId,
      agentClientSessionId: input.agentClientSessionId,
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

  return {
    async emit(
      user: UserContext,
      input: GatewayInput,
      route: ManagedModelRoute,
      requestId: string,
      completion: ProviderCompletion,
      startedAt: number,
      outcome: 'ok' | 'error' | 'aborted',
      errorCode?: string,
    ) {
      await eventsService.ingest(user, [{
        type: 'chat_request',
        provider: completion.provider,
        model: completion.model,
        tokens: completion.usage.input_tokens + completion.usage.output_tokens,
        metadata: metadata(user, requestId, input, route, completion, startedAt, outcome, errorCode),
      }]).catch(() => undefined);
    },

    async persist(user: UserContext, input: GatewayInput, requestId: string, startedAt: number, completion: ProviderCompletion) {
      if (!shouldPersist(input) || !chatService) return;
      await chatService.recordGatewayTurn(user, {
        workspaceId: input.workspaceId,
        sessionId: resolvePersistSessionId({ ...input, requestId }),
        requestId,
        model: completion.model,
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
      }).catch(() => undefined);
    },

    async persistError(user: UserContext, input: GatewayInput, requestId: string, errorCode: string) {
      if (!shouldPersist(input) || !chatService) return;
      await chatService.recordErrorTurn(user, {
        workspaceId: input.workspaceId,
        sessionId: resolvePersistSessionId({ ...input, requestId }),
        requestId,
        model: input.model || 'managed-plan',
        errorCode,
        agentMode: input.agent_mode ?? input.agentMode,
        agentRunId: input.agentRunId,
        ...(input.messages.length > 0 ? { userMessage: lastUserMessage(input) } : {}),
      }).catch(() => undefined);
    },
  };
}

export type GatewayTelemetry = ReturnType<typeof createGatewayTelemetry>;
