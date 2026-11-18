import type { AppConfig } from '../../core/config.js';
import type { Database } from '../../core/prisma.js';
import { createAnthropicBudgetRepository } from './gateway.anthropic-budget.repository.js';
import { createAnthropicFallback } from './gateway.anthropic.js';
import { createProviderCooldownRepository } from './gateway.cooldown.repository.js';
import { createProviderCooldownService, managedProviderKey, PROVIDER_FUNDING_REASON } from './gateway.cooldown.service.js';
import { createPriorityProvider } from './gateway.failover.js';
import { createProviderLeaseRepository } from './gateway.lease.repository.js';
import { createProviderLeaseService } from './gateway.lease.service.js';
import { createProviderHealthCheck } from './gateway.provider-health.js';
import { createManagedProviderAdapter, type GatewayProviderAdapter } from './gateway.providers.js';

type Log = (fields: Record<string, unknown>, message: string) => void;

export function createGatewayRuntime(config: AppConfig, prisma: Database, logs: { info: Log; warn: Log; error: Log },
  primary: GatewayProviderAdapter = createManagedProviderAdapter(config)) {
  const apiKey = config.OPENROUTER_API_KEY ?? '';
  const enabled = config.MANAGED_ANTHROPIC_FALLBACK_ENABLED;
  const cooldownRepository = createProviderCooldownRepository(prisma);
  const leaseRepository = createProviderLeaseRepository(prisma);
  const cooldown = createProviderCooldownService({ repository: cooldownRepository, apiKey, alert: logs.error, enableAvailabilityCooldown: enabled });
  const leases = createProviderLeaseService({ repository: leaseRepository, apiKey });
  const key = managedProviderKey(apiKey);
  const runProviderHealth = createProviderHealthCheck({
    apiKey, log: logs.info, warn: logs.warn,
    clearFunding: () => cooldownRepository.clearFunding(key),
    ...(enabled ? { blockFunding: () => cooldownRepository.defer(key, 15 * 60, 'openrouter_credits', PROVIDER_FUNDING_REASON) } : {}),
  });
  if (!enabled) return { gateway: { cooldown, leases, provider: primary }, runProviderHealth };

  const claudeKey = config.ANTHROPIC_API_KEY!;
  const fallback = createAnthropicFallback({
    apiKey: claudeKey,
    dailyLimitMicros: Math.floor(config.MANAGED_ANTHROPIC_DAILY_BUDGET_USD * 1_000_000),
    monthlyLimitMicros: Math.floor(config.MANAGED_ANTHROPIC_MONTHLY_BUDGET_USD * 1_000_000),
    budget: createAnthropicBudgetRepository(prisma),
    lease: createProviderLeaseService({ repository: leaseRepository, apiKey: claudeKey, provider: 'anthropic' }),
    log: logs.info,
  });
  return { gateway: { provider: createPriorityProvider({ primary, cooldown, leases, fallback }), anthropicFallbackEnabled: true }, runProviderHealth };
}
