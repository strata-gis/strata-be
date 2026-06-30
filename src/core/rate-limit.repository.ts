import type { Database } from './prisma.js';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export function createRateLimitRepository(prisma: Database) {
  return {
    async hit(key: string, limit: number, windowMs: number, now = new Date()): Promise<RateLimitResult> {
      const existing = await prisma.rateLimitBucket.findUnique({ where: { key } });
      const expiresAt = new Date(now.getTime() + windowMs);
      if (!existing || existing.expiresAt <= now) {
        await prisma.rateLimitBucket.upsert({
          where: { key },
          create: { key, windowStart: now, expiresAt, count: 1 },
          update: { windowStart: now, expiresAt, count: 1 },
        });
        return { allowed: true, retryAfterSeconds: Math.ceil(windowMs / 1000) };
      }

      if (existing.count >= limit) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((existing.expiresAt.getTime() - now.getTime()) / 1000)),
        };
      }

      await prisma.rateLimitBucket.update({
        where: { key },
        data: { count: { increment: 1 } },
      });
      return {
        allowed: true,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.expiresAt.getTime() - now.getTime()) / 1000)),
      };
    },
  };
}

export type RateLimitRepository = ReturnType<typeof createRateLimitRepository>;
