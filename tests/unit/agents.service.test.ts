import { describe, expect, it, vi } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createAgentsService } from '../../src/modules/agents/agents.service.js';
import type { UserContext } from '../../src/modules/auth/auth.types.js';

const user = {
  id: 'user_1',
  email: 'user@example.com',
  tier: 'FREE',
  status: 'ACTIVE',
  role: 'USER',
} as UserContext;

function makeService() {
  const repo = {
    listPresets: vi.fn(async () => []),
    findRun: vi.fn(async () => null),
    createAuditEvent: vi.fn(async (input: { type: string }) => ({ id: 'audit_1', ...input })),
    createRun: vi.fn(),
    updateRun: vi.fn(),
    extendSessionRuns: vi.fn(),
    revokeSessionRuns: vi.fn(),
  };
  const featureFlagsService = {
    getFeatures: vi.fn(async () => ({
      allowedTools: ['run_python', 'web_search', 'echo'],
      allowedModels: ['managed-plan', 'google/gemini-3.5-flash'],
    })),
  };
  const authorize = vi.fn(async () => ({ role: 'owner', workspace: { id: 'ws_1' } }));
  const service = createAgentsService({
    repo: repo as never,
    featureFlagsService: featureFlagsService as never,
    authorize: authorize as never,
  });
  return { service, repo };
}

describe('agents.service authorizeGatewayRequest', () => {
  it('defaults an omitted mode to ask and denies mutating tools', async () => {
    const { service, repo } = makeService();
    await expect(
      service.authorizeGatewayRequest(user, {
        model: 'managed-plan',
        tools: ['run_python'],
      }),
    ).rejects.toSatisfy(
      (error: unknown) => isAppError(error) && error.statusCode === 403 && error.code === 'agent_mode_forbids_edits',
    );
    expect(repo.createAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'policy_denied', toolName: 'run_python', outcome: 'denied' }),
    );
  });

  it('allows read-only tools when mode is omitted', async () => {
    const { service } = makeService();
    await expect(
      service.authorizeGatewayRequest(user, {
        model: 'managed-plan',
        tools: ['web_search'],
      }),
    ).resolves.toEqual({ mode: 'ask', runId: undefined });
  });

  it('allows mutating tools when auto_edit is explicit', async () => {
    const { service } = makeService();
    await expect(
      service.authorizeGatewayRequest(user, {
        mode: 'auto_edit',
        model: 'managed-plan',
        tools: ['run_python'],
      }),
    ).resolves.toEqual({ mode: 'auto_edit', runId: undefined });
  });

  it('maps editor to auto_edit', async () => {
    const { service } = makeService();
    await expect(
      service.authorizeGatewayRequest(user, {
        mode: 'editor',
        model: 'managed-plan',
        tools: ['run_python'],
      }),
    ).resolves.toEqual({ mode: 'auto_edit', runId: undefined });
  });
});
