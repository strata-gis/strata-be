import { describe, expect, it } from 'vitest';
import { isAppError } from '../../src/core/errors.js';
import { createAccountService } from '../../src/modules/account/account.service.js';
import type { AccountRepository } from '../../src/modules/account/account.repository.js';

function makeFakeRepo(seed?: { displayName?: string | null }) {
  const now = new Date('2026-01-01T00:00:00.000Z');
  const account = seed
    ? {
        id: 'acct_1',
        userId: 'user_1',
        displayName: seed.displayName ?? null,
        tier: 'FREE',
        createdAt: now,
        updatedAt: now,
        user: { email: 'a@example.com' },
      }
    : null;

  const repo = {
    async findByUserId(userId: string) {
      return account && account.userId === userId ? account : null;
    },
    async updateByUserId(_userId: string, data: { displayName: string | null }) {
      if (!account) {
        throw Object.assign(new Error('not found'), { code: 'P2025' });
      }
      account.displayName = data.displayName;
      account.updatedAt = new Date('2026-02-02T00:00:00.000Z');
      return account;
    },
  };
  return repo as unknown as AccountRepository;
}

describe('account.service', () => {
  it('returns a profile with ISO date strings', async () => {
    const service = createAccountService({ repo: makeFakeRepo({ displayName: null }) });
    const profile = await service.getProfile('user_1');
    expect(profile.email).toBe('a@example.com');
    expect(profile.tier).toBe('FREE');
    expect(profile.createdAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('throws 404 when the account does not exist', async () => {
    const service = createAccountService({ repo: makeFakeRepo() });
    await expect(service.getProfile('user_1')).rejects.toSatisfy(
      (e: unknown) => isAppError(e) && e.statusCode === 404 && e.code === 'account_not_found',
    );
  });

  it('updates the display name', async () => {
    const service = createAccountService({ repo: makeFakeRepo({ displayName: null }) });
    const updated = await service.updateProfile('user_1', { displayName: 'Francesco' });
    expect(updated.displayName).toBe('Francesco');
    expect(updated.updatedAt).toBe('2026-02-02T00:00:00.000Z');
  });
});
