import type { ChatService } from './chat.service.js';

/**
 * Deletes chat sessions whose `updatedAt` is older than the configured retention window.
 * Messages cascade from `ChatSession` (`ON DELETE CASCADE`). Account deletion cascades
 * User → Workspace → ChatSession → ChatMessage the same way — no extra GDPR wipe path yet.
 */
export function createChatRetentionRunner(deps: { chatService: ChatService; retentionDays: number }) {
  return async function runChatRetention(now: Date = new Date()): Promise<{ deleted: number; cutoff: string }> {
    const cutoff = new Date(now.getTime() - deps.retentionDays * 24 * 60 * 60 * 1000);
    const result = await deps.chatService.purgeExpired(cutoff);
    return { deleted: result.count, cutoff: cutoff.toISOString() };
  };
}

export type ChatRetentionRunner = ReturnType<typeof createChatRetentionRunner>;
