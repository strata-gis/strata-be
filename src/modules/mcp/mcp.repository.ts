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
  };
}

export type McpRepository = ReturnType<typeof createMcpRepository>;
