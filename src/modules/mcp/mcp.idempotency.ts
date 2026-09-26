import { conflict, unprocessable } from '../../core/errors.js';
import type { Prisma } from '../../generated/prisma/index.js';
import type { McpRepository } from './mcp.repository.js';

/** How long a key replays its first outcome. */
export const MCP_RECEIPT_TTL_MS = 24 * 60 * 60_000;

export interface McpCallResult {
  tool: string;
  output: string;
  creditsCharged: number;
  replayed?: boolean;
}

type ReceiptRepository = Pick<
  McpRepository,
  'claimReceipt' | 'findReceipt' | 'completeReceipt' | 'releaseReceipt' | 'deleteExpiredReceipts'
>;

/**
 * Runs an MCP call at most once per (user, idempotency key). A client that timed out and sends
 * the same key again gets the first outcome back instead of a second write, send or creation.
 */
export function createMcpIdempotency(deps: { repo: ReceiptRepository; now: () => number }) {
  return {
    async run(
      userId: string,
      idempotencyKey: string | undefined,
      toolName: string,
      execute: () => Promise<McpCallResult>,
    ): Promise<McpCallResult> {
      if (!idempotencyKey) return execute();
      const now = deps.now();
      await deps.repo.deleteExpiredReceipts(new Date(now)).catch(() => undefined);
      const claimed = await deps.repo.claimReceipt({
        userId,
        idempotencyKey,
        toolName,
        expiresAt: new Date(now + MCP_RECEIPT_TTL_MS),
      });
      if (!claimed) {
        const receipt = await deps.repo.findReceipt(userId, idempotencyKey);
        if (receipt && receipt.toolName !== toolName) {
          throw unprocessable('This idempotency key belongs to another tool call', 'idempotency_key_reused');
        }
        if (receipt?.status === 'SUCCEEDED' && receipt.response) {
          return { ...(receipt.response as unknown as McpCallResult), creditsCharged: 0, replayed: true };
        }
        // Still running, or its process died mid-call: the outcome is unknown, never run it again.
        throw conflict(
          'The same MCP call is still running or its outcome is unknown; check its effect before retrying',
          'mcp_call_in_progress',
        );
      }
      try {
        const result = await execute();
        await deps.repo.completeReceipt(userId, idempotencyKey, result as unknown as Prisma.InputJsonValue);
        return result;
      } catch (error) {
        // A failed call changed nothing on our side: the same key may run again.
        await deps.repo.releaseReceipt(userId, idempotencyKey).catch(() => undefined);
        throw error;
      }
    },
  };
}
