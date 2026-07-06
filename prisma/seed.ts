import { createPrisma } from '../src/core/prisma.js';

/**
 * Seeds the tier catalog (`Plan`) and the token→credit pricing (`ModelPrice`). DB-driven config is
 * the source of truth for feature-flags and the gateway's per-request cost lookup. Idempotent
 * (upsert by unique key) so it is safe to re-run after any catalog tweak. Runs over DIRECT_URL.
 */
const ALL_MODELS = [
  'managed-plan',
  'gpt-4o-mini',
  'gpt-4o',
  'claude-3-5-sonnet',
  'openrouter/auto',
  'anthropic/claude-sonnet-4.6',
  'deepseek/deepseek-v4-flash',
  'strata-embedding-384',
];
const READ_TOOLS = [
  'read_file',
  'search_files',
  'list_files',
  'list_project_layers',
  'get_active_canvas_extent',
  'capture_map_canvas',
  'read_message_log',
  'describe_layer',
  'query_features',
  'identify_features_at',
  'index_status',
  'search_workspace',
  'web_search',
  'web_fetch',
  'catalog_search',
];
const MUTATING_TOOLS = [
  'set_canvas_extent',
  'add_layer_from_file',
  'add_layer_from_service',
  'run_processing_algorithm',
  'edit_feature_geometry',
  'update_feature_attributes',
  'calculate_field',
  'batch_update_attributes',
  'select_features',
  'manage_project',
  'configure_snapping',
  'style_layer',
  'style_layer_advanced',
  'create_print_layout',
  'edit_print_layout',
  'export_map',
  'propose_edit',
  'propose_create_file',
  'propose_delete_file',
  'propose_multi_edit',
  'run_python',
  'install_python_package',
  'download_file',
  'reindex_workspace',
  'reindex_layers',
];
const ALL_TOOLS = [...READ_TOOLS, ...MUTATING_TOOLS];

const PLANS = [
  { tier: 'FREE' as const, name: 'Free', priceCents: 0, monthlyCredits: 100_000, rateLimitPerMin: 20, allowedModels: ['managed-plan', 'gpt-4o-mini'], allowedTools: READ_TOOLS },
  { tier: 'PRO' as const, name: 'Pro', priceCents: 2000, monthlyCredits: 5_000_000, rateLimitPerMin: 120, allowedModels: ['managed-plan', 'gpt-4o-mini', 'gpt-4o', 'claude-3-5-sonnet', 'openrouter/auto', 'deepseek/deepseek-v4-flash'], allowedTools: ALL_TOOLS },
  { tier: 'ULTRA' as const, name: 'Ultra', priceCents: 5000, monthlyCredits: 20_000_000, rateLimitPerMin: 240, allowedModels: ALL_MODELS, allowedTools: ALL_TOOLS },
  { tier: 'ENTERPRISE' as const, name: 'Enterprise', priceCents: 0, monthlyCredits: 0, rateLimitPerMin: 600, allowedModels: ALL_MODELS, allowedTools: ALL_TOOLS },
];

// Credits per 1000 tokens, weighted input/output.
const MODEL_PRICES = [
  { modelId: 'managed-plan', label: 'Strata Managed', provider: 'anthropic', creditsPerInput: 3, creditsPerOutput: 15, contextWindow: 200_000, capabilities: ['chat', 'streaming', 'tools', 'vision'] },
  { modelId: 'gpt-4o-mini', label: 'GPT-4o mini', provider: 'openai', creditsPerInput: 1, creditsPerOutput: 2, contextWindow: 128_000, capabilities: ['chat', 'streaming', 'tools', 'vision'] },
  { modelId: 'gpt-4o', label: 'GPT-4o', provider: 'openai', creditsPerInput: 5, creditsPerOutput: 15, contextWindow: 128_000, capabilities: ['chat', 'streaming', 'tools', 'vision'] },
  { modelId: 'claude-3-5-sonnet', label: 'Claude 3.5 Sonnet', provider: 'anthropic', creditsPerInput: 3, creditsPerOutput: 15, contextWindow: 200_000, capabilities: ['chat', 'streaming', 'tools', 'vision'] },
  { modelId: 'openrouter/auto', label: 'OpenRouter Auto', provider: 'openrouter', creditsPerInput: 2, creditsPerOutput: 8, contextWindow: 128_000, capabilities: ['chat', 'streaming', 'tools'] },
  { modelId: 'anthropic/claude-sonnet-4.6', label: 'Claude Sonnet via OpenRouter', provider: 'openrouter', creditsPerInput: 4, creditsPerOutput: 18, contextWindow: 200_000, capabilities: ['chat', 'streaming', 'tools', 'vision'] },
  { modelId: 'deepseek/deepseek-v4-flash', label: 'DeepSeek V4 Flash via OpenRouter', provider: 'openrouter', creditsPerInput: 1, creditsPerOutput: 2, contextWindow: 64_000, capabilities: ['chat', 'streaming', 'tools'] },
  { modelId: 'strata-embedding-384', label: 'Strata Embeddings 384', provider: 'strata', creditsPerInput: 1, creditsPerOutput: 0, contextWindow: 8_192, capabilities: ['embeddings'] },
];

const AGENT_PRESETS = [
  { mode: 'reviewer', label: 'Reviewer', allowedTools: READ_TOOLS, allowedModels: ['managed-plan', 'gpt-4o-mini'], scope: 'global' },
  { mode: 'planner', label: 'Planner', allowedTools: [], allowedModels: ['managed-plan', 'gpt-4o-mini', 'gpt-4o'], scope: 'global' },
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
      const { modelId, ...rest } = price;
      await prisma.modelPrice.upsert({ where: { modelId }, create: { modelId, ...rest }, update: rest });
    }
    for (const preset of AGENT_PRESETS) {
      const { mode, scope, ...rest } = preset;
      const updated = await prisma.agentPreset.updateMany({ where: { mode, scope }, data: rest });
      if (updated.count === 0) {
        await prisma.agentPreset.create({ data: { mode, scope, ...rest } });
      }
    }
    process.stdout.write(
      `[seed] upserted ${PLANS.length} plans, ${MODEL_PRICES.length} model prices, ${AGENT_PRESETS.length} agent presets\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main();
