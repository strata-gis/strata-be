import type { Prisma } from '../../generated/prisma/index.js';
import type { Database } from '../../core/prisma.js';

export function createMcpRepository(prisma: Database) {
  return {
    listServers() {
      return prisma.mcpServer.findMany({ orderBy: { slug: 'asc' } });
    },
    listEnabledServers() {
      return prisma.mcpServer.findMany({ where: { enabled: true, scanStatus: { not: 'blocked' } }, orderBy: { slug: 'asc' } });
    },
    findBySlug(slug: string) {
      return prisma.mcpServer.findUnique({ where: { slug } });
    },
    upsertServer(data: {
      slug: string; name: string; description: string; url: string;
      transport: 'builtin' | 'http'; versionPin: string; mutating: boolean; enabled: boolean; scanStatus: 'pending' | 'passed' | 'blocked';
    }) {
      return prisma.mcpServer.upsert({ where: { slug: data.slug }, create: data, update: data });
    },
    setScanStatus(slug: string, scanStatus: 'pending' | 'passed' | 'blocked') {
      return prisma.mcpServer.update({ where: { slug }, data: { scanStatus } });
    },
    listUserToggles(userId: string) {
      return prisma.userMcpServer.findMany({ where: { userId } });
    },
    upsertUserToggle(userId: string, serverId: string, enabled: boolean) {
      return prisma.userMcpServer.upsert({
        where: { userId_serverId: { userId, serverId } },
        create: { userId, serverId, enabled },
        update: { enabled },
      });
    },
    /** Inserts a PENDING receipt; false when the key already has one. */
    async claimReceipt(data: { userId: string; idempotencyKey: string; toolName: string; expiresAt: Date }) {
      try {
        await prisma.mcpCallReceipt.create({ data });
        return true;
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002') return false;
        throw error;
      }
    },
    findReceipt(userId: string, idempotencyKey: string) {
      return prisma.mcpCallReceipt.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } } });
    },
    completeReceipt(userId: string, idempotencyKey: string, response: Prisma.InputJsonValue) {
      return prisma.mcpCallReceipt.update({
        where: { userId_idempotencyKey: { userId, idempotencyKey } },
        data: { status: 'SUCCEEDED', response },
      });
    },
    releaseReceipt(userId: string, idempotencyKey: string) {
      return prisma.mcpCallReceipt.deleteMany({ where: { userId, idempotencyKey, status: 'PENDING' } });
    },
    deleteExpiredReceipts(now: Date) {
      return prisma.mcpCallReceipt.deleteMany({ where: { expiresAt: { lt: now } } });
    },
  };
}

export type McpRepository = ReturnType<typeof createMcpRepository>;
