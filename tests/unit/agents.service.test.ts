import { describe, expect, it, vi } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { ALL_TOOL_IDS, READ_ONLY_TOOL_IDS } from '../../src/core/tools.js';
import { createAgentsService } from '../../src/modules/agents/agents.service.js';
import type { UserContext } from '../../src/modules/auth/auth.types.js';

const user = {
  id: 'user_1',
  email: 'user@example.com',
  tier: 'FREE',
  status: 'ACTIVE',
  role: 'USER',
} as UserContext;

const PRESETS = [
  { mode: 'reviewer', label: 'Reviewer', allowedTools: [...READ_ONLY_TOOL_IDS], allowedModels: [], scope: 'global' },
  { mode: 'planner', label: 'Planner', allowedTools: [], allowedModels: [], scope: 'global' },
  { mode: 'editor', label: 'Editor', allowedTools: [...ALL_TOOL_IDS], allowedModels: [], scope: 'global' },
];

function makeService(allowedTools = ['run_python', 'web_search', 'echo']) {
  const repo = {
    listPresets: vi.fn(async () => PRESETS),
    findRun: vi.fn(async () => null),
    createAuditEvent: vi.fn(async (input: { type: string }) => ({ id: 'audit_1', ...input })),
    createRun: vi.fn(async (input: { requestedTools: string[]; status: string; mode: string; metadata: unknown }) => ({
      id: 'run_1',
      workspaceId: null,
      mode: input.mode,
      status: input.status,
      model: 'google/gemini-3.5-flash',
      requestedTools: input.requestedTools,
      approvedAt: null,
      clientSessionId: null,
      expiresAt: null,
      completedAt: null,
      revokedAt: null,
    })),
    updateRun: vi.fn(),
    extendSessionRuns: vi.fn(),
    revokeSessionRuns: vi.fn(),
  };
  const featureFlagsService = {
    getFeatures: vi.fn(async () => ({
      allowedTools,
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

describe('agents.service createRun', () => {
  it('derives ask_before_edits tools from the editor preset and ignores client tools', async () => {
    const { service, repo } = makeService(['run_python', 'web_search', 'echo', 'datahub_extract']);
    const run = await service.createRun(user, {
      mode: 'ask_before_edits',
      model: 'managed-plan',
      tools: ['echo'],
      clientSessionId: 'desktop_1',
    });
    expect(run.requestedTools).toEqual(expect.arrayContaining(['run_python', 'web_search', 'echo', 'datahub_extract']));
    expect(run.requestedTools).not.toEqual(['echo']);
    expect(run.status).toBe('approval_required');
    expect(repo.createRun).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ presetMode: 'editor' }),
    }));
  });

  it('uses an empty planner preset even if the client sends tools', async () => {
    const { service } = makeService();
    const run = await service.createRun(user, {
      mode: 'plan',
      model: 'managed-plan',
      tools: ['search_workspace'],
    });
    expect(run.requestedTools).toEqual([]);
    expect(run.status).toBe('approved');
  });

  it('uses reviewer tools for ask and does not block on client mutating tools', async () => {
    const { service } = makeService();
    const run = await service.createRun(user, {
      mode: 'ask',
      model: 'managed-plan',
      tools: ['run_python'],
    });
    expect(run.requestedTools).toContain('web_search');
    expect(run.requestedTools).not.toContain('run_python');
    expect(run.status).toBe('approved');
  });
});
