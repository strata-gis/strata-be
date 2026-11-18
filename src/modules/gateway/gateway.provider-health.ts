/** Read-only provider account checks. These never purchase credits or alter account limits. */
export function createProviderHealthCheck(deps: {
  apiKey: string;
  log: (fields: Record<string, unknown>, message: string) => void;
  warn: (fields: Record<string, unknown>, message: string) => void;
  clearFunding?: () => Promise<void>;
  blockFunding?: () => Promise<void>;
}) {
  return async () => {
    if (!deps.apiKey) return;
    const get = async (path: string) => {
      const response = await fetch(`https://openrouter.ai/api/v1/${path}`, {
        headers: { authorization: `Bearer ${deps.apiKey}` }, signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Provider balance check failed (${response.status})`);
      return (await response.json() as { data: Record<string, number | null> }).data;
    };
    try {
      const [account, key] = await Promise.all([get('credits'), get('key')]);
      const balance = typeof account.total_credits === 'number' && typeof account.total_usage === 'number'
        ? account.total_credits - account.total_usage : null;
      const remaining = key.limit_remaining ?? null;
      const low = (balance !== null && balance < 10) || (remaining !== null && remaining < 5);
      const known = balance !== null || remaining !== null;
      (low ? deps.warn : deps.log)({ event: low ? 'managed_provider_balance_low' : 'managed_provider_balance',
        balanceUsd: balance, keyRemainingUsd: remaining }, 'Managed provider balance check');
      if (deps.blockFunding && ((balance !== null && balance <= 0) || (remaining !== null && remaining <= 0))) {
        await deps.blockFunding();
      } else if (known && (!low || (deps.blockFunding && (balance === null || balance > 0)
        && (remaining === null || remaining > 0)))) {
        await deps.clearFunding?.();
      }
    } catch (error) {
      deps.warn({ event: 'managed_provider_balance_check_failed', message: error instanceof Error ? error.message : 'Check failed' },
        'Unable to check managed provider budget');
      throw error;
    }
  };
}
