import type { UserContext } from '../../auth/auth.types.js';
import type { GatewayService } from '../../gateway/gateway.service.js';
import type { ChatModelPort } from './chat-model.port.js';

/**
 * Agent model calls go through the managed gateway: entitlement, rate limits and pricing stay in
 * one place, the call is billed against the job's hold, and nothing is persisted as chat history.
 */
export function createGatewayChatModel(deps: {
  gateway: Pick<GatewayService, 'prepare'>;
  user: UserContext;
  jobId: string;
  timeoutMs: number;
  model?: string;
}): ChatModelPort {
  return {
    async invoke(call) {
      const signal = AbortSignal.any([call.signal, AbortSignal.timeout(deps.timeoutMs)]);
      const result = await deps.gateway.prepare(deps.user, {
        model: deps.model ?? 'managed-plan',
        stream: false,
        persist: false,
        system: call.system,
        messages: call.messages,
        max_tokens: call.maxTokens,
      }, { signal, billing: { kind: 'agent_job', jobId: deps.jobId, maxCredits: call.maxCredits }, reasoningEffort: call.reasoning ?? 'minimal' });
      const credits = await result.settle();
      return { text: result.text, model: result.model, credits, usage: result.usage };
    },
  };
}
