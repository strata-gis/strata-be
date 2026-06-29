import { notFound } from '../../core/errors.js';
import type { AccountRepository } from './account.repository.js';

type AccountWithUser = NonNullable<Awaited<ReturnType<AccountRepository['findByUserId']>>>;

export interface Profile {
  id: string;
  userId: string;
  email: string;
  displayName: string | null;
  tier: AccountWithUser['tier'];
  createdAt: string;
  updatedAt: string;
}

const toProfile = (account: AccountWithUser): Profile => ({
  id: account.id,
  userId: account.userId,
  email: account.user.email,
  displayName: account.displayName,
  tier: account.tier,
  createdAt: account.createdAt.toISOString(),
  updatedAt: account.updatedAt.toISOString(),
});

export function createAccountService(deps: { repo: AccountRepository }) {
  const { repo } = deps;
  return {
    async getProfile(userId: string): Promise<Profile> {
      const account = await repo.findByUserId(userId);
      if (!account) {
        throw notFound('Account not found', 'account_not_found');
      }
      return toProfile(account);
    },

    async updateProfile(userId: string, input: { displayName?: string }): Promise<Profile> {
      try {
        const updated = await repo.updateByUserId(userId, { displayName: input.displayName ?? null });
        return toProfile(updated);
      } catch (error) {
        if ((error as { code?: string }).code === 'P2025') {
          throw notFound('Account not found', 'account_not_found');
        }
        throw error;
      }
    },
  };
}

export type AccountService = ReturnType<typeof createAccountService>;
