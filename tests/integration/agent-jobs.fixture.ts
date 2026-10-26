import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { Type } from 'typebox';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import { createConfig, type AppConfig } from '../../src/core/config.js';
import { createPrisma, type Database } from '../../src/core/prisma.js';
import { createLocalTaskQueue, type LocalTaskQueue } from '../../src/core/tasks.js';
import { createCreditsRepository } from '../../src/modules/credits/credits.repository.js';
import { createCreditsService } from '../../src/modules/credits/credits.service.js';
import { createLocalArtifactStorage } from '../../src/modules/datahub/artifact-storage.js';
import type { GatewayProviderAdapter } from '../../src/modules/gateway/gateway.providers.js';
import { invokeStructured } from '../../src/modules/agent-jobs/ai/structured-output.js';
import { CURATED_MCP_SERVERS } from '../../src/modules/mcp/mcp.service.js';
import type { AgentDefinition, AgentJobContext } from '../../src/modules/agent-jobs/agent-jobs.types.js';

export interface EchoControls {
  step1: number;
  step2: number;
  /** When set, the first step2 execution waits until it is released (simulates a worker that dies). */
  hang?: { wait: Promise<void>; release: () => void };
}

const Summary = Type.Object({ summary: Type.String({ minLength: 1 }) });

/** Small LangGraph agent exercising a flat-priced step, a gate, a model call and downloadable files. */
export function createEchoDefinition(controls: EchoControls): AgentDefinition {
  return {
    id: 'echo_graph', version: 1, title: 'Echo', description: 'Integration-test agent',
    inputSchema: Type.Object({ word: Type.String({ minLength: 1, maxLength: 40 }), gate: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
    tiers: [],
    pricing: { flatToolPrice: 'agent_echo_graph', flatFallbackCredits: 1, llmMaxCredits: 4 },
    gates: [{ id: 'confirm', title: 'Confirm the summary' }],
    phases: [{ id: 'step1', label: 'Upper-case' }, { id: 'step2', label: 'Summary' }, { id: 'bundle', label: 'Files' }],
    deadlineMs: 60_000,
    promptVersion: 'echo/1',
    validateInput: (input) => { const value = input as { word: string; gate?: boolean }; return { word: value.word, gate: value.gate ?? false }; },
    createRunner: () => ({
      async run(ctx: AgentJobContext) {
        const State = Annotation.Root({
          upper: Annotation<string>(),
          summary: Annotation<string>(),
          halted: Annotation<boolean>(),
        });
        const word = String(ctx.job.input.word);
        const graph = new StateGraph(State)
          .addNode('step1', async () => ({ upper: await ctx.op('step1', { kind: 'compute', input: { word }, cost: 1 }, async () => {
            controls.step1 += 1;
            return word.toUpperCase();
          }) }))
          .addNode('gate', async () => ({ halted: ctx.job.input.gate === true && !ctx.job.approvedGates.includes('confirm') }))
          .addNode('step2', async (state) => ({ summary: await ctx.op('step2', { kind: 'llm', input: { upper: state.upper } }, async (op) => {
            controls.step2 += 1;
            if (controls.hang && controls.step2 === 1) await controls.hang.wait;
            const reply = await invokeStructured(ctx.model, Summary, { system: 'Reply with JSON {"summary": string}.',
              prompt: `Summarize ${state.upper}`, maxTokens: 200, signal: op.signal, remainingCredits: op.remainingCredits, charge: op.charge });
            return reply?.value.summary ?? `Template for ${state.upper}`;
          }) }))
          .addNode('bundle', async (state) => {
            await ctx.files.put('result.json', JSON.stringify({ summary: state.summary, summarySource: 'model', metrics: { length: word.length },
              citations: [], provenance: { sourceId: 'agent:echo_graph', endpointId: 'agent:echo_graph:v1', sourceName: 'Echo',
                serviceUri: `strata:agent-jobs/${ctx.job.id}`, license: 'CC-BY-4.0', attribution: 'Strata', trustLevel: 'derived' },
              decisionCase: {}, disclaimer: 'Test only' }), { role: 'output', format: 'JSON', downloadable: true });
            await ctx.files.put('report.html', `<h1>${state.upper}</h1>`, { role: 'report', format: 'HTML', downloadable: true });
            return {};
          })
          .addEdge(START, 'step1').addEdge('step1', 'gate')
          .addConditionalEdges('gate', (state) => (state.halted ? END : 'step2'))
          .addEdge('step2', 'bundle').addEdge('bundle', END)
          .compile();
        const state = await graph.invoke({}, { signal: ctx.signal, recursionLimit: 25 });
        if (state.halted) return { kind: 'awaiting_approval', gate: 'confirm', question: `Summarize ${state.upper}?`, details: { length: word.length } };
        return { kind: 'completed', status: 'SUCCEEDED', result: { length: word.length } };
      },
    }),
  };
}

export const summaryProvider: GatewayProviderAdapter = {
  async complete(input) {
    return { text: '{"summary":"ECHO done"}', provider: 'fake-provider', model: input.model, usage: { input_tokens: 3, output_tokens: 3 } };
  },
};

export interface AgentJobsHarness {
  app: FastifyInstance;
  prisma: Database;
  config: AppConfig;
  taskQueue: LocalTaskQueue;
  token: string;
  accountId: string;
  workspaceId: string;
  controls: EchoControls;
}

export async function createAgentJobsHarness(email: string, overrides: Partial<AppConfig> = {},
  options: { definitions?: (controls: EchoControls) => AgentDefinition[]; provider?: GatewayProviderAdapter } = {}): Promise<AgentJobsHarness> {
  const base = createConfig();
  if (!base.isTest) throw new Error(`Refusing integration with NODE_ENV=${base.NODE_ENV}`);
  const config: AppConfig = { ...base, AGENT_JOBS_ENABLED: true, DATAHUB_LOCAL_STORAGE_PATH: await mkdtemp(join(tmpdir(), 'agent-jobs-')), ...overrides };
  const prisma = createPrisma(config.DATABASE_URL);
  await prisma.$executeRawUnsafe('TRUNCATE TABLE users, audit_events, rate_limit_buckets, user_mcp_servers, mcp_servers CASCADE');
  for (const server of CURATED_MCP_SERVERS) await prisma.mcpServer.upsert({ where: { slug: server.slug }, create: server, update: server });
  const taskQueue = createLocalTaskQueue(config);
  const controls: EchoControls = { step1: 0, step2: 0 };
  const app = await createApp({ config, prisma, taskQueue, gatewayProviderAdapter: options.provider ?? summaryProvider,
    artifactStorage: createLocalArtifactStorage(config),
    agentDefinitions: options.definitions?.(controls) ?? [createEchoDefinition(controls)] });
  const register = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { email, password: 'supersecret123' } });
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { account: true } });
  const accountId = user.account!.id;
  const workspace = await prisma.workspace.create({ data: { ownerId: user.id, fingerprint: `agent-jobs-${user.id}`, name: 'Agent jobs test' } });
  await createCreditsService({ repo: createCreditsRepository(prisma), prisma, purchaseUrl: config.CREDITS_PURCHASE_URL })
    .grant({ accountId, amount: 50, reason: 'agent-jobs-test' });
  return { app, prisma, config, taskQueue, token: register.json().accessToken, accountId, workspaceId: workspace.id, controls };
}
