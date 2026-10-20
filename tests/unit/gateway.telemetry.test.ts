import { describe, expect, it, vi } from 'vitest';
import type { UserContext } from '../../src/modules/auth/auth.types.js';
import { createGatewayTelemetry, shouldPersist } from '../../src/modules/gateway/gateway.telemetry.js';

const user: UserContext = {
  id: 'user-1',
  email: 'free@example.com',
  tier: 'FREE',
  status: 'ACTIVE',
  role: 'USER',
};

describe('gateway.telemetry persist', () => {
  it('persists by default and skips only when persist is false', () => {
    expect(shouldPersist({ model: 'managed-plan', stream: false, messages: [] })).toBe(true);
    expect(shouldPersist({ model: 'managed-plan', stream: false, messages: [], persist: true })).toBe(true);
    expect(shouldPersist({ model: 'managed-plan', stream: false, messages: [], persist: false })).toBe(false);
  });

  it('records a turn with the resolved session key even without workspaceId', async () => {
    const recordGatewayTurn = vi.fn().mockResolvedValue(undefined);
    const telemetry = createGatewayTelemetry({
      eventsService: { ingest: vi.fn().mockResolvedValue(undefined) },
      chatService: { recordGatewayTurn, recordErrorTurn: vi.fn() },
    });
    await telemetry.persist(
      user,
      {
        model: 'managed-plan',
        stream: false,
        session_id: 'desktop-1',
        messages: [{ role: 'user', content: 'hello' }],
      },
      'req-1',
      Date.now() - 10,
      {
        text: 'ok',
        provider: 'fake',
        model: 'google/gemini-3.5-flash',
        usage: { input_tokens: 1, output_tokens: 2 },
      },
    );
    expect(recordGatewayTurn).toHaveBeenCalledWith(user, expect.objectContaining({
      sessionId: 'desktop-1',
      requestId: 'req-1',
      userMessage: { role: 'user', content: 'hello' },
    }));
  });

  it('keys success and error turns by conversation, not by desktop launch', async () => {
    const recordGatewayTurn = vi.fn().mockResolvedValue(undefined);
    const recordErrorTurn = vi.fn().mockResolvedValue(undefined);
    const ingest = vi.fn().mockResolvedValue(undefined);
    const telemetry = createGatewayTelemetry({ eventsService: { ingest }, chatService: { recordGatewayTurn, recordErrorTurn } });
    const input = {
      model: 'managed-plan',
      stream: false,
      agentClientSessionId: 'launch-uuid',
      session_id: 'strata:epoch:conversation-a',
      messages: [{ role: 'user', content: 'hello' }],
    };
    const completion = { text: 'ok', provider: 'fake', model: 'google/gemini-3.5-flash', usage: { input_tokens: 1, output_tokens: 2 } };
    const route = { requestedModel: 'managed-plan', primaryModel: completion.model, candidateModels: [completion.model], maxOutputTokens: 1024 };

    await telemetry.persist(user, input, 'req-3', Date.now(), completion);
    await telemetry.persistError(user, input, 'req-4', 'internal_error');
    await telemetry.emit(user, input, route, 'req-3', completion, Date.now(), 'ok');

    expect(recordGatewayTurn).toHaveBeenCalledWith(user, expect.objectContaining({ sessionId: 'strata:epoch:conversation-a' }));
    expect(recordErrorTurn).toHaveBeenCalledWith(user, expect.objectContaining({ sessionId: 'strata:epoch:conversation-a' }));
    expect(ingest.mock.calls[0]?.[1]?.[0]?.metadata).toMatchObject({
      sessionExternalId: 'strata:epoch:conversation-a',
      agentClientSessionId: 'launch-uuid',
    });
  });

  it('does not write when persist is false', async () => {
    const recordGatewayTurn = vi.fn();
    const recordErrorTurn = vi.fn();
    const telemetry = createGatewayTelemetry({
      eventsService: { ingest: vi.fn() },
      chatService: { recordGatewayTurn, recordErrorTurn },
    });
    await telemetry.persist(
      user,
      { model: 'managed-plan', stream: false, persist: false, messages: [{ role: 'user', content: 'nope' }] },
      'req-2',
      Date.now(),
      { text: 'ok', provider: 'fake', model: 'managed-plan', usage: { input_tokens: 1, output_tokens: 1 } },
    );
    await telemetry.persistError(
      user,
      { model: 'managed-plan', stream: false, persist: false, messages: [{ role: 'user', content: 'nope' }] },
      'req-2',
      'internal_error',
    );
    expect(recordGatewayTurn).not.toHaveBeenCalled();
    expect(recordErrorTurn).not.toHaveBeenCalled();
  });

  it('forwards the last user prompt when an error turn is persisted', async () => {
    const recordErrorTurn = vi.fn().mockResolvedValue(undefined);
    const telemetry = createGatewayTelemetry({
      eventsService: { ingest: vi.fn().mockResolvedValue(undefined) },
      chatService: { recordGatewayTurn: vi.fn(), recordErrorTurn },
    });
    await telemetry.persistError(
      user,
      {
        model: 'anthropic/claude-opus-4.7',
        stream: true,
        session_id: 'desktop-err',
        messages: [
          { role: 'user', content: 'first' },
          { role: 'assistant', content: 'earlier' },
          { role: 'user', content: 'Select the forest polygons' },
        ],
      },
      'req-err',
      'managed_provider_funding_required',
    );
    expect(recordErrorTurn).toHaveBeenCalledWith(user, expect.objectContaining({
      sessionId: 'desktop-err',
      requestId: 'req-err',
      errorCode: 'managed_provider_funding_required',
      userMessage: { role: 'user', content: 'Select the forest polygons' },
    }));
  });
});
