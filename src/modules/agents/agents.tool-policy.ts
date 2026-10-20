import type { UserContext } from '../auth/auth.types.js';
import type { AgentsService } from './agents.service.js';
import { resolveManagedModelRoute } from '../gateway/gateway.model-routing.js';

export interface ManagedToolContext {
  agent_mode?: string;
  agentMode?: string;
  agentRunId?: string;
  agentClientSessionId?: string;
  workspaceId?: string;
  chatSessionId?: string;
}

export async function authorizeManagedTool(
  authorize: Pick<AgentsService, 'authorizeGatewayRequest'> | undefined,
  user: UserContext,
  tool: string,
  input: ManagedToolContext,
): Promise<void> {
  await authorize?.authorizeGatewayRequest(user, {
    mode: input.agent_mode ?? input.agentMode,
    runId: input.agentRunId,
    model: resolveManagedModelRoute(user.tier, 'managed-plan').primaryModel,
    tools: [tool],
    clientSessionId: input.agentClientSessionId,
    workspaceId: input.workspaceId,
    countToolRound: false,
  });
}
