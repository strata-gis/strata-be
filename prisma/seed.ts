import { createPrisma } from '../src/core/prisma.js';
import { ALL_TOOL_IDS, READ_ONLY_TOOL_IDS } from '../src/core/tools.js';
import { allowedModelsForTier, CURATED_MODELS } from '../src/modules/pricing/curated-models.js';
import { DEFAULT_PRICING_CONSTANTS } from '../src/modules/pricing/pricing-converter.js';
import { CURATED_MCP_SERVERS } from '../src/modules/mcp/mcp.service.js';
import { seedDiscovery } from './seed-discovery.js';
import { loadRegistryCsv } from '../src/modules/datahub/registry.js';
import { applyRegistryOverrides } from '../src/modules/datahub/registry-overrides.repository.js';

/**
 * Seeds the tier catalog (`Plan`), the curated model catalog (`ModelPrice`), tool flat rates
 * (`ToolPrice`), and the pricing formula constants (`PricingConfig`). DB-driven config is the
 * source of truth for feature-flags and the gateway's per-request cost lookup. Idempotent (upsert
 * by unique key) so it is safe to re-run after any catalog tweak. Runs over DIRECT_URL.
 *
 * `creditsPerInput`/`creditsPerOutput` below are initial estimates for OpenRouter-priced models —
 * the pricing-sync background job (src/modules/pricing/pricing-sync.service.ts) overwrites them with
 * live upstream pricing converted via the documented markup formula. Manual models (`managed-plan`,
 * `openrouter/auto`, `strata-embedding-384`) keep these seeded values indefinitely.
 */
const READ_TOOLS = [...READ_ONLY_TOOL_IDS];
const ALL_TOOLS = [...ALL_TOOL_IDS];
const FREE_TOOLS = ALL_TOOLS.filter((tool) => tool !== 'datahub_extract' && tool !== 'trees_detect' && tool !== 'discovery_run');

// Prepaid credit packs, not subscriptions: priceCents is the one-off purchase price, monthlyCredits
// is the credits it grants at the €0.001/credit peg (creditsForCents). FREE grants nothing monthly —
// new accounts get the one-off signup starter instead. PRO=€20 pack, ULTRA=€50 pack; buying either
// unlocks Standard/Pro models. ENTERPRISE is "contact us" (not purchasable via checkout).
const PLANS = [
  { tier: 'FREE' as const, name: 'Free', priceCents: 0, monthlyCredits: 0, rateLimitPerMin: 20, allowedModels: allowedModelsForTier('FREE'), allowedTools: FREE_TOOLS, storageQuotaMiB: 0, maxVersionsRetained: 0 },
  { tier: 'PRO' as const, name: 'Pacchetto €20', priceCents: 2000, monthlyCredits: 20_000, rateLimitPerMin: 120, allowedModels: allowedModelsForTier('PRO'), allowedTools: ALL_TOOLS, storageQuotaMiB: 5_120, maxVersionsRetained: 5 },
  { tier: 'ULTRA' as const, name: 'Pacchetto €50', priceCents: 5000, monthlyCredits: 50_000, rateLimitPerMin: 240, allowedModels: allowedModelsForTier('ULTRA'), allowedTools: ALL_TOOLS, storageQuotaMiB: 51_200, maxVersionsRetained: 20 },
  { tier: 'ENTERPRISE' as const, name: 'Enterprise', priceCents: 0, monthlyCredits: 0, rateLimitPerMin: 600, allowedModels: allowedModelsForTier('ENTERPRISE'), allowedTools: ALL_TOOLS, storageQuotaMiB: 5_242_880, maxVersionsRetained: 0 },
];

// modelId -> [creditsPerInput, creditsPerOutput] per 1000 tokens (initial estimate at markup 1.5 /
// ref $0.00109 ≈ usdPer1m × 1.376; see file header). openrouter models are overwritten live by
// pricing-sync; manual models keep these.
const SEED_CREDITS: Record<string, [number, number]> = {
  'managed-plan': [1, 3], // routes to Lite (google/gemini-3.5-flash) — priced to match it
  'google/gemini-3.5-flash': [1, 1],
  'openrouter/auto': [4, 21],
  'anthropic/claude-sonnet-4.6': [4, 21],
  'anthropic/claude-opus-4.7': [21, 103],
  'strata-embedding-384': [1, 0],
};

const MODEL_PRICES = CURATED_MODELS.map((model) => {
  const [creditsPerInput, creditsPerOutput] = SEED_CREDITS[model.modelId] ?? [1, 2];
  return {
    modelId: model.modelId,
    label: model.label,
    provider: model.modelId === 'strata-embedding-384' ? 'strata' : 'openrouter',
    creditsPerInput,
    creditsPerOutput,
    contextWindow: 0,
    capabilities: model.capabilities,
    category: model.category,
    tierMin: model.tierMin,
    // Manual models are skipped by pricing-sync, so the seed owns their price and must re-apply it
    // on existing rows (synced models keep their live values — see the upsert update block below).
    manual: model.kind === 'manual',
  };
});

// Flat per-call credits for non-token tools (docs/pricing/strata-pricing-catalog.csv `tool` rows).
const TOOL_PRICES = [
  { toolName: 'web_search', credits: 2 },
  { toolName: 'catalog_search', credits: 1 },
  { toolName: 'web_fetch', credits: 3 },
  { toolName: 'datahub_extract', credits: 1 },
  { toolName: 'discovery_resolve', credits: 1 },
  { toolName: 'discovery_run', credits: 1 },
  { toolName: 'trees_detect', credits: 1 },
  { toolName: 'mcp_call', credits: 1 },
  // Agent jobs: flat part of the quote; model calls are billed on top within the job budget.
  { toolName: 'agent_demo_area_report', credits: 1 },
  // Launch price (€0.50 at the €0.001/credit peg): one screening fits the 1000-credit signup starter.
  // Revisit after the severities are validated and the PDF report ships.
  { toolName: 'agent_screening_vincoli', credits: 500 },
];

const PRICING_CONFIG = [
  { key: 'markup_multiplier', value: String(DEFAULT_PRICING_CONSTANTS.markupMultiplier), description: 'Applied to upstream USD cost; 1 / (1 - target_gross_margin_pct).' },
  { key: 'credit_reference_usd', value: String(DEFAULT_PRICING_CONSTANTS.creditReferenceUsd), description: 'Internal anchor USD value of one credit, before markup.' },
];

const ALL_MODELS = allowedModelsForTier('ENTERPRISE');

const AGENT_PRESETS = [
  { mode: 'reviewer', label: 'Reviewer', allowedTools: READ_TOOLS, allowedModels: ALL_MODELS, scope: 'global' },
  { mode: 'planner', label: 'Planner', allowedTools: [], allowedModels: ALL_MODELS, scope: 'global' },
  { mode: 'editor', label: 'Editor', allowedTools: ALL_TOOLS, allowedModels: ALL_MODELS, scope: 'global' },
];

async function main(): Promise<void> {
  const directUrl = process.env.DIRECT_URL;
  if (!directUrl) {
    throw new Error('DIRECT_URL is required to seed');
  }
  const prisma = createPrisma(directUrl);
  try {
    for (const plan of PLANS) {
      const { tier, ...rest } = plan;
      await prisma.plan.upsert({ where: { tier }, create: { tier, ...rest }, update: rest });
    }
    for (const price of MODEL_PRICES) {
      const { modelId, manual, ...rest } = price;
      await prisma.modelPrice.upsert({
        where: { modelId },
        create: { modelId, ...rest, active: true },
        // Synced models keep their live creditsPerInput/creditsPerOutput (pricing-sync owns them);
        // manual models are skipped by sync, so the seed re-applies their price on existing rows too.
        update: {
          label: rest.label,
          provider: rest.provider,
          contextWindow: rest.contextWindow,
          capabilities: rest.capabilities,
          category: rest.category,
          tierMin: rest.tierMin,
          active: true,
          ...(manual ? { creditsPerInput: rest.creditsPerInput, creditsPerOutput: rest.creditsPerOutput } : {}),
        },
      });
    }
    // Deprecate any previously-seeded model no longer in the curated allowlist (e.g. legacy direct
    // OpenAI/Anthropic ids) instead of deleting, so historical Event/CreditLedger rows stay valid.
    const curatedModelIds = CURATED_MODELS.map((model) => model.modelId);
    await prisma.modelPrice.updateMany({
      where: { modelId: { notIn: curatedModelIds } },
      data: { active: false },
    });
    for (const tool of TOOL_PRICES) {
      const { toolName, ...rest } = tool;
      await prisma.toolPrice.upsert({ where: { toolName }, create: { toolName, ...rest }, update: rest });
    }
    for (const config of PRICING_CONFIG) {
      const { key, ...rest } = config;
      await prisma.pricingConfig.upsert({ where: { key }, create: { key, ...rest }, update: rest });
    }
    for (const preset of AGENT_PRESETS) {
      const { mode, scope, ...rest } = preset;
      const updated = await prisma.agentPreset.updateMany({ where: { mode, scope }, data: rest });
      if (updated.count === 0) {
        await prisma.agentPreset.create({ data: { mode, scope, ...rest } });
      }
    }
    const registryRows = await loadRegistryCsv(new URL('../docs/datahub/sources-registry.csv', import.meta.url));
    for (const row of registryRows) {
      const { protocol, url, version, ...sourceData } = row;
      const source = await prisma.dataSource.upsert({
        where: { slug: row.slug },
        create: sourceData,
        update: sourceData,
      });
      await prisma.dataSourceEndpoint.upsert({
        where: {
          dataSourceId_protocol_url: { dataSourceId: source.id, protocol, url },
        },
        create: { dataSourceId: source.id, protocol, url, version },
        update: { version },
      });
    }
    await applyRegistryOverrides(prisma);
    await seedDiscovery(prisma);
    for (const server of CURATED_MCP_SERVERS) {
      await prisma.mcpServer.upsert({ where: { slug: server.slug }, create: server, update: server });
    }
    process.stdout.write(
      `[seed] upserted ${PLANS.length} plans, ${MODEL_PRICES.length} model prices, ${TOOL_PRICES.length} tool prices, ${AGENT_PRESETS.length} agent presets, ${registryRows.length} data sources, ${CURATED_MCP_SERVERS.length} mcp servers\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main();
