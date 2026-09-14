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

function makeService(
  allowedTools = ['run_python', 'web_search', 'echo'],
  options: { sessionTtlMs?: number; sessionMaxAgeMs?: number; now?: () => Date } = {},
) {
  const repo = {
    listPresets: vi.fn(async () => PRESETS),
    findRun: vi.fn(async () => null),
    listSessionRuns: vi.fn(async () => []),
    createAuditEvent: vi.fn(async (input: { type: string }) => ({ id: 'audit_1', ...input })),
    createRun: vi.fn(async (input: {
      requestedTools: string[];
      status: string;
      mode: string;
      metadata: unknown;
      expiresAt?: Date;
      maxExpiresAt?: Date;
      clientSessionId?: string;
      maxToolRounds?: number;
    }) => ({
      id: 'run_1',
      workspaceId: null,
      mode: input.mode,
      status: input.status,
      model: 'google/gemini-3.5-flash',
      requestedTools: input.requestedTools,
      approvedAt: null,
      clientSessionId: input.clientSessionId ?? null,
      expiresAt: input.expiresAt ?? null,
      maxExpiresAt: input.maxExpiresAt ?? null,
      completedAt: null,
      revokedAt: null,
      roundCount: 0,
      maxToolRounds: input.maxToolRounds ?? 6,
    })),
    updateRun: vi.fn(async (id: string, data: Record<string, unknown>) => ({
      id,
      workspaceId: null,
      mode: 'ask_before_edits',
      status: data.status ?? 'expired',
      model: 'google/gemini-3.5-flash',
      requestedTools: ['run_python'],
      approvedAt: data.approvedAt ?? null,
      clientSessionId: 'desktop_1',
      expiresAt: data.expiresAt ?? null,
      maxExpiresAt: null,
      completedAt: data.completedAt ?? null,
      revokedAt: data.revokedAt ?? null,
    })),
    extendSessionRuns: vi.fn(),
    revokeSessionRuns: vi.fn(),
    incrementRound: vi.fn(async () => ({ count: 1 })),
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
    ...options,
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

  it('allows query_sql and denies execute_sql when mode is omitted', async () => {
    const { service, repo } = makeService();
    await expect(
      service.authorizeGatewayRequest(user, {
        model: 'managed-plan',
        tools: ['query_sql'],
      }),
    ).resolves.toEqual({ mode: 'ask', runId: undefined });
    await expect(
      service.authorizeGatewayRequest(user, {
        model: 'managed-plan',
        tools: ['execute_sql'],
      }),
    ).rejects.toSatisfy(
      (error: unknown) => isAppError(error) && error.statusCode === 403 && error.code === 'agent_mode_forbids_edits',
    );
    expect(repo.createAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'policy_denied', toolName: 'execute_sql', outcome: 'denied' }),
    );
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

  it('allows read-only MCP tools when mode is omitted', async () => {
    const { service } = makeService();
    await expect(
      service.authorizeGatewayRequest(user, {
        model: 'managed-plan',
        tools: ['mcp__nominatim__geocode'],
      }),
    ).resolves.toEqual({ mode: 'ask', runId: undefined });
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
      maxToolRounds: 6,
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

describe('agents.service run lifecycle', () => {
  it('rejects approve after complete', async () => {
    const { service, repo } = makeService();
    repo.findRun.mockResolvedValue({
      id: 'run_1',
      workspaceId: null,
      mode: 'ask_before_edits',
      status: 'completed',
      model: 'google/gemini-3.5-flash',
      requestedTools: ['run_python'],
      approvedAt: new Date(),
      clientSessionId: 'desktop_1',
      expiresAt: new Date(Date.now() + 60_000),
      maxExpiresAt: new Date(Date.now() + 3_600_000),
      completedAt: new Date(),
      revokedAt: null,
    });
    await expect(service.approveRun(user, 'run_1', 'desktop_1')).rejects.toSatisfy(
      (error: unknown) => isAppError(error) && error.statusCode === 409 && error.code === 'agent_run_invalid_transition',
    );
  });

  it('expires the session on heartbeat after max age', async () => {
    let now = new Date('2026-01-01T00:00:00Z');
    const { service, repo } = makeService(['run_python', 'web_search', 'echo'], {
      sessionTtlMs: 500,
      sessionMaxAgeMs: 1_000,
      now: () => now,
    });
    repo.listSessionRuns.mockResolvedValue([
      {
        id: 'run_1',
        workspaceId: null,
        mode: 'ask_before_edits',
        status: 'approved',
        model: 'google/gemini-3.5-flash',
        requestedTools: ['run_python'],
        approvedAt: now,
        clientSessionId: 'desktop_1',
        expiresAt: new Date(now.getTime() + 500),
        maxExpiresAt: new Date(now.getTime() + 1_000),
        completedAt: null,
        revokedAt: null,
      },
    ]);
    now = new Date(now.getTime() + 2_000);
    await expect(service.heartbeatSession(user, 'desktop_1')).rejects.toSatisfy(
      (error: unknown) => isAppError(error) && error.statusCode === 403 && error.code === 'agent_run_expired',
    );
    expect(repo.updateRun).toHaveBeenCalledWith('run_1', expect.objectContaining({ status: 'expired' }));
  });
});

function approvedRun(overrides: Record<string, unknown> = {}) {
  return {
    id: 'run_1',
    userId: user.id,
    workspaceId: null,
    mode: 'auto_edit',
    status: 'approved',
    model: 'google/gemini-3.5-flash',
    requestedTools: ['run_python', 'web_search'],
    approvedAt: new Date(),
    clientSessionId: 'desktop_1',
    expiresAt: new Date(Date.now() + 60_000),
    maxExpiresAt: new Date(Date.now() + 3_600_000),
    completedAt: null,
    revokedAt: null,
    roundCount: 0,
    maxToolRounds: 2,
    ...overrides,
  };
}

describe('agents.service tool rounds', () => {
  it('increments gateway tool rounds and denies when the snapshot is exhausted', async () => {
    const { service, repo } = makeService();
    repo.findRun.mockResolvedValue(approvedRun());
    repo.incrementRound
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const input = {
      runId: 'run_1',
      mode: 'auto_edit',
      model: 'google/gemini-3.5-flash',
      tools: ['run_python'],
      countToolRound: true,
    };
    await expect(service.authorizeGatewayRequest(user, input)).resolves.toEqual({ mode: 'auto_edit', runId: 'run_1' });
    await expect(service.authorizeGatewayRequest(user, input)).resolves.toEqual({ mode: 'auto_edit', runId: 'run_1' });
    await expect(service.authorizeGatewayRequest(user, input)).rejects.toSatisfy(
      (error: unknown) => isAppError(error) && error.statusCode === 403 && error.code === 'agent_tool_rounds_exhausted',
    );
    expect(repo.incrementRound).toHaveBeenCalledTimes(3);
    expect(repo.incrementRound).toHaveBeenCalledWith('run_1', 2);
  });

  it('does not count extract/search HTTP tool execution as a gateway round', async () => {
    const { service, repo } = makeService();
    repo.findRun.mockResolvedValue(approvedRun());
    await expect(
      service.authorizeGatewayRequest(user, {
        runId: 'run_1',
        mode: 'auto_edit',
        model: 'google/gemini-3.5-flash',
        tools: ['run_python'],
        countToolRound: false,
      }),
    ).resolves.toEqual({ mode: 'auto_edit', runId: 'run_1' });
    expect(repo.incrementRound).not.toHaveBeenCalled();
  });
});
