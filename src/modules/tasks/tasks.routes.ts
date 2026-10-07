import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { unauthorized } from '../../core/errors.js';
import type { AppConfig } from '../../core/config.js';
import type { BillingEventProcessor } from '../billing/billing.webhook.js';
import type { BillingWebhookTask, DataHubExtractTask, DataHubHarvestTask, DiscoveryPackTask, DrawingConvertTask, GisRunTask, IndexEmbeddingTask, IndexPurgeTask, TreesDetectTask } from '../../core/tasks.js';
import type { ChatRetentionRunner } from '../chat/chat-retention.js';
import type { CreditsGrantRunner } from '../credits/credits-grant.js';
import type { PricingSyncService } from '../pricing/pricing-sync.service.js';

const TaskOkResponse = Type.Object({ ok: Type.Boolean() });
const BillingWebhookTaskBody = Type.Object({
  eventId: Type.String(),
  type: Type.String(),
  object: Type.Unknown(),
});

const EmptyTaskBody = Type.Object({});
const UnknownTaskBody = Type.Record(Type.String(), Type.Unknown());
const GisRunTaskBody = Type.Object({ runId: Type.String() });
const DataHubExtractTaskBody = Type.Object({ jobId: Type.String(), typeName: Type.String() });
const DataHubHarvestTaskBody = Type.Object({
  endpointId: Type.String(),
  query: Type.Optional(Type.String()),
});
const DiscoveryPackTaskBody = Type.Object({ runId: Type.String() });
const TreesDetectTaskBody = Type.Object({
  jobId: Type.String(),
  region: Type.String({ minLength: 1 }),
  cadastreZipUrl: Type.Optional(Type.String()),
  cadastreWfsUrl: Type.Optional(Type.String()),
  cadastreWfsTypeName: Type.Optional(Type.String()),
  orthoUrl: Type.Optional(Type.String()),
  orthoProtocol: Type.Optional(Type.String()),
  imageryClass: Type.Optional(Type.Union([
    Type.Literal('official_ortho'),
    Type.Literal('basemap_fallback'),
    Type.Literal('synthetic'),
  ])),
  roadsWfsUrl: Type.Optional(Type.String()),
  roadsTypeName: Type.Optional(Type.String()),
  regionInferred: Type.Optional(Type.Boolean()),
  requestedRegion: Type.Optional(Type.Union([Type.String(), Type.Null()])),
});

function requireTaskAuth(config: AppConfig) {
  return async (request: FastifyRequest): Promise<void> => {
    const secret = request.headers['x-strata-task-secret'];
    if (secret !== config.TASK_HANDLER_SECRET) {
      throw unauthorized('Invalid task authentication', 'invalid_task_auth');
    }
  };
}

export function createTaskRoutes(deps: {
  config: AppConfig;
  processBillingEvent: BillingEventProcessor;
  runCreditsGrant: CreditsGrantRunner;
  processIndexEmbedding: (task: IndexEmbeddingTask) => Promise<void>;
  processIndexPurge: (task: IndexPurgeTask) => Promise<void>;
  processGisRun: (task: GisRunTask) => Promise<void>;
  runPricingSync: PricingSyncService['run'];
  runProviderHealth: () => Promise<void>;
  processDataHubExtract: (task: DataHubExtractTask) => Promise<void>;
  processDataHubHarvest: (task: DataHubHarvestTask) => Promise<unknown>;
  runDiscoveryReconcile: () => Promise<void>;
  runProjectsReconcile: () => Promise<void>;
  processDiscoveryStep: (task: { stepId: string }) => Promise<void>;
  processDiscoveryPack: (task: DiscoveryPackTask) => Promise<void>;
  processTreesDetect: (task: TreesDetectTask) => Promise<void>;
  processDrawingConvert: (task: DrawingConvertTask) => Promise<void>;
  runChatRetention: ChatRetentionRunner;
}): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    const taskAuth = requireTaskAuth(deps.config);

    app.post(
      '/billing-webhook',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Process a verified Stripe webhook Cloud Task',
          body: BillingWebhookTaskBody,
          response: { 200: TaskOkResponse },
        },
      },
      async (request) => {
        await deps.processBillingEvent(request.body as BillingWebhookTask);
        return { ok: true };
      },
    );

    app.post(
      '/credits-grant',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Run the periodic monthly credits grant Cloud Task',
          body: EmptyTaskBody,
          response: { 200: TaskOkResponse },
        },
      },
      async () => {
        await deps.runCreditsGrant();
        return { ok: true };
      },
    );

    app.post(
      '/index-embedding',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Reserved Cloud Task endpoint for async index embedding work',
          body: UnknownTaskBody,
          response: { 200: TaskOkResponse },
        },
      },
      async (request) => {
        await deps.processIndexEmbedding(request.body as unknown as IndexEmbeddingTask);
        return { ok: true };
      },
    );

    app.post(
      '/index-purge',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Purge an indexed file or tombstoned workspace',
          body: UnknownTaskBody,
          response: { 200: TaskOkResponse },
        },
      },
      async (request) => {
        await deps.processIndexPurge(request.body as unknown as IndexPurgeTask);
        return { ok: true };
      },
    );

    app.post(
      '/pricing-sync',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Run the background OpenRouter pricing-sync Cloud Task',
          body: EmptyTaskBody,
          response: { 200: TaskOkResponse },
        },
      },
      async () => {
        await deps.runPricingSync();
        return { ok: true };
      },
    );

    app.post(
      '/datahub-extract',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Process an asynchronous Data Hub WFS extraction',
          body: DataHubExtractTaskBody,
          response: { 200: TaskOkResponse },
        },
      },
      async (request) => {
        await deps.processDataHubExtract(request.body);
        return { ok: true };
      },
    );

    app.post(
      '/datahub-harvest',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Harvest CSW, CKAN, STAC or WFS catalog metadata',
          body: DataHubHarvestTaskBody,
          response: { 200: TaskOkResponse },
        },
      },
      async (request) => {
        await deps.processDataHubHarvest(request.body);
        return { ok: true };
      },
    );

    app.post('/provider-health', { preHandler: taskAuth, config: { rateLimit: false },
      schema: { tags: ['internal'], summary: 'Check managed provider balances without purchasing credits',
        body: EmptyTaskBody, response: { 200: TaskOkResponse } } },
    async () => { await deps.runProviderHealth(); return { ok: true }; });

    app.post('/discovery-reconcile', { preHandler: taskAuth, config: { rateLimit: false },
      schema: { tags: ['internal'], summary: 'Reconcile discovery leases, outbox and retention',
        body: EmptyTaskBody, response: { 200: TaskOkResponse } } },
    async () => { await deps.runDiscoveryReconcile(); return { ok: true }; });

    app.post('/projects-reconcile', { preHandler: taskAuth, config: { rateLimit: false },
      schema: { tags: ['internal'], summary: 'Reconcile project uploads and object retention',
        body: EmptyTaskBody, response: { 200: TaskOkResponse } } },
    async () => { await deps.runProjectsReconcile(); return { ok: true }; });

    app.post('/discovery-step', { preHandler: taskAuth, config: { rateLimit: false },
      schema: { tags: ['internal'], summary: 'Process a persisted discovery step',
        body: Type.Object({ stepId: Type.String() }), response: { 200: TaskOkResponse } } },
    async (request) => { await deps.processDiscoveryStep(request.body); return { ok: true }; });

    app.post(
      '/discovery-pack',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Scout sources and enqueue discovery extract jobs',
          body: DiscoveryPackTaskBody,
          response: { 200: TaskOkResponse },
        },
      },
      async (request) => {
        await deps.processDiscoveryPack(request.body);
        return { ok: true };
      },
    );

    app.post(
      '/trees-detect',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Process an asynchronous public-tree detection job',
          body: TreesDetectTaskBody,
          response: { 200: TaskOkResponse },
        },
      },
      async (request) => {
        await deps.processTreesDetect(request.body);
        return { ok: true };
      },
    );

    app.post(
      '/drawing-convert',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Convert an uploaded PDF sheet to DXF',
          body: Type.Object({ drawingId: Type.String({ minLength: 1 }) }),
          response: { 200: TaskOkResponse },
        },
      },
      async (request) => {
        await deps.processDrawingConvert(request.body);
        return { ok: true };
      },
    );

    app.post(
      '/chat-retention',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Delete chat sessions older than CHAT_RETENTION_DAYS',
          body: EmptyTaskBody,
          response: { 200: TaskOkResponse },
        },
      },
      async () => {
        await deps.runChatRetention();
        return { ok: true };
      },
    );

    app.post(
      '/gis-run',
      {
        preHandler: taskAuth,
        config: { rateLimit: false },
        schema: {
          tags: ['internal'],
          summary: 'Process a queued GIS worker run Cloud Task',
          body: GisRunTaskBody,
          response: { 200: TaskOkResponse },
        },
      },
      async (request) => {
        await deps.processGisRun(request.body);
        return { ok: true };
      },
    );
  };
}
