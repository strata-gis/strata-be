import { registerFilesystemObjectRoutes } from './modules/projects/projects.filesystem-storage.js';
import { createProviderHealthCheck } from './modules/gateway/gateway.provider-health.js';
import { createProviderCooldownRepository } from './modules/gateway/gateway.cooldown.repository.js';
import { createProviderCooldownService, managedProviderKey } from './modules/gateway/gateway.cooldown.service.js';
import { createProviderLeaseRepository } from './modules/gateway/gateway.lease.repository.js';
import { createProviderLeaseService } from './modules/gateway/gateway.lease.service.js';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import formbody from '@fastify/formbody';
import Stripe from 'stripe';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { AppConfig } from './core/config.js';
import type { Database } from './core/prisma.js';
import { createRateLimitRepository } from './core/rate-limit.repository.js';
import { createTaskQueue, type BillingWebhookTask, type TaskQueue } from './core/tasks.js';
import { createHealthRoutes } from './core/health.routes.js';
import { registerCors } from './core/plugins/cors.js';
import { registerErrorHandler } from './core/plugins/error-handler.js';
import { registerRateLimit } from './core/plugins/rate-limit.js';
import { registerSwagger } from './core/plugins/swagger.js';
import { createAccountRepository } from './modules/account/account.repository.js';
import { createAccountRoutes } from './modules/account/account.routes.js';
import { createAccountService } from './modules/account/account.service.js';
import { createAuthGuard } from './modules/auth/auth.guard.js';
import { createAuthRepository } from './modules/auth/auth.repository.js';
import { createAuthRoutes } from './modules/auth/auth.routes.js';
import { createAuthService } from './modules/auth/auth.service.js';
import { createOAuthRegistry, type OAuthRegistry } from './modules/auth/oauth.providers.js';
import { createOAuthRoutes } from './modules/auth/oauth.routes.js';
import { createOAuthService } from './modules/auth/oauth.service.js';
import { createCreditsRepository } from './modules/credits/credits.repository.js';
import { createCreditsRoutes } from './modules/credits/credits.routes.js';
import { createCreditsService } from './modules/credits/credits.service.js';
import { createFeatureFlagsRepository } from './modules/feature-flags/feature-flags.repository.js';
import { createFeatureFlagsRoutes } from './modules/feature-flags/feature-flags.routes.js';
import { createFeatureFlagsService } from './modules/feature-flags/feature-flags.service.js';
import { createBillingRepository } from './modules/billing/billing.repository.js';
import { createBillingRoutes } from './modules/billing/billing.routes.js';
import { createBillingService } from './modules/billing/billing.service.js';
import { createBillingEventProcessor } from './modules/billing/billing.webhook.js';
import { createChatRetentionRunner } from './modules/chat/chat-retention.js';
import { createChatRepository } from './modules/chat/chat.repository.js';
import { createChatRoutes } from './modules/chat/chat.routes.js';
import { createChatService } from './modules/chat/chat.service.js';
import { createCreditsGrantRunner } from './modules/credits/credits-grant.js';
import { createTaskRoutes } from './modules/tasks/tasks.routes.js';
import { createPricingRepository } from './modules/pricing/pricing.repository.js';
import { createPricingSyncService } from './modules/pricing/pricing-sync.service.js';
import { fetchOpenRouterModels } from './modules/pricing/openrouter-catalog.client.js';
import { createModelsRepository } from './modules/models/models.repository.js';
import { createModelsRoutes } from './modules/models/models.routes.js';
import { createModelsService } from './modules/models/models.service.js';
import { createGatewayRoutes } from './modules/gateway/gateway.routes.js';
import { createGatewayService } from './modules/gateway/gateway.service.js';
import { createManagedProviderAdapter, type GatewayProviderAdapter } from './modules/gateway/gateway.providers.js';
import { createEventsRepository } from './modules/events/events.repository.js';
import { createEventsRoutes } from './modules/events/events.routes.js';
import { createEventsService } from './modules/events/events.service.js';
import { createWorkspacesRepository } from './modules/workspaces/workspaces.repository.js';
import { createWorkspacesRoutes } from './modules/workspaces/workspaces.routes.js';
import { createWorkspacesService } from './modules/workspaces/workspaces.service.js';
import { createWorkspaceAuthorizer } from './modules/workspaces/workspaces.authorizer.js';
import { createIndexRepository } from './modules/index/index.repository.js';
import { createIndexRoutes } from './modules/index/index.routes.js';
import { createIndexService } from './modules/index/index.service.js';
import { createEmbeddingProvider } from './modules/index/embedding.provider.js';
import { createChromaClient } from './modules/index/chroma.client.js';
import { createChromaVectorStore } from './modules/index/chroma-vector-store.js';
import { createPgvectorStore } from './modules/index/pgvector-store.js';
import { createInstructionsRepository } from './modules/instructions/instructions.repository.js';
import { createInstructionsRoutes } from './modules/instructions/instructions.routes.js';
import { createInstructionsService } from './modules/instructions/instructions.service.js';
import { createGalleryRepository } from './modules/gallery/gallery.repository.js';
import { createGalleryRoutes } from './modules/gallery/gallery.routes.js';
import { createGalleryService } from './modules/gallery/gallery.service.js';
import { createRequireStaff } from './modules/gallery/gallery.guard.js';
import { createAgentsRepository } from './modules/agents/agents.repository.js';
import { createAgentsRoutes } from './modules/agents/agents.routes.js';
import { createAgentsService } from './modules/agents/agents.service.js';
import { createMcpRepository } from './modules/mcp/mcp.repository.js';
import { createMcpRoutes } from './modules/mcp/mcp.routes.js';
import { createMcpService } from './modules/mcp/mcp.service.js';
import { createWebSearchProvider } from './modules/search/search.provider.js';
import { createSearchRoutes } from './modules/search/search.routes.js';
import { createSearchService } from './modules/search/search.service.js';
import { createWebFetchProvider } from './modules/fetch/fetch.provider.js';
import { createFetchRoutes } from './modules/fetch/fetch.routes.js';
import { createFetchService } from './modules/fetch/fetch.service.js';
import { createEnterpriseRepository } from './modules/enterprise/enterprise.repository.js';
import { createEnterpriseRoutes } from './modules/enterprise/enterprise.routes.js';
import { createEnterpriseService } from './modules/enterprise/enterprise.service.js';
import { createPublicApiRepository } from './modules/public-api/public-api.repository.js';
import { createPublicApiRoutes } from './modules/public-api/public-api.routes.js';
import { createPublicApiService } from './modules/public-api/public-api.service.js';
import type { AccessTokenPayload } from './modules/auth/auth.types.js';
import { createArtifactStorage, type ArtifactStorage } from './modules/datahub/artifact-storage.js';
import { formatContentType, type ArtifactResolver } from './modules/datahub/artifact-resolvers.js';
import { createDataHubRepository } from './modules/datahub/datahub.repository.js';
import { createDataJobCancellation } from './modules/datahub/datahub.cancel.js';
import { createDataHubRoutes } from './modules/datahub/datahub.routes.js';
import { createDataHubService } from './modules/datahub/datahub.service.js';
import { createHarvestService } from './modules/datahub/harvest.service.js';
import { createDiscoveryRepository } from './modules/discovery/discovery.repository.js';
import { createDiscoveryRoutes } from './modules/discovery/discovery.routes.js';
import { createOpenRouterIntentCompleter } from './modules/discovery/discovery.completer.js';
import { createDiscoveryService, type DiscoveryService } from './modules/discovery/discovery.service.js';
import { createTreesRoutes } from './modules/trees/trees.routes.js';
import { createTreesService } from './modules/trees/trees.service.js';
import { createLocalTestTreesRunner, createPythonTreesRunner, type TreesPipelineRunner } from './modules/trees/trees.pipeline.js';
import { createProjectsRepository } from './modules/projects/projects.repository.js';
import { createProjectsReconciler } from './modules/projects/projects.reconciler.js';
import { createProjectsRoutes } from './modules/projects/projects.routes.js';
import { createProjectsService } from './modules/projects/projects.service.js';
import { createProjectObjectStore, type ProjectObjectStore } from './modules/projects/projects.storage.js';
import { createDrawingsRepository } from './modules/drawings/drawings.repository.js';
import { createDrawingsRoutes } from './modules/drawings/drawings.routes.js';
import { createDrawingsService } from './modules/drawings/drawings.service.js';
import {
  createHttpDrawingConverter,
  createPythonDrawingConverter,
  type DrawingConverter,
} from './modules/drawings/drawings.pipeline.js';
import { createDrawingObjectStore, type DrawingObjectStore } from './modules/drawings/drawings.storage.js';
import { createFeedbackFactory } from './modules/feedback/feedback.factory.js';
import { createFeedbackRoutes } from './modules/feedback/feedback.routes.js';
import type { FeedbackService } from './modules/feedback/feedback.service.js';
import { createAgentJobsModule } from './modules/agent-jobs/agent-jobs.factory.js';
import type { AgentDefinition } from './modules/agent-jobs/agent-jobs.types.js';
import { DEFAULT_AGENT_DEFINITIONS } from './modules/agent-jobs/agents/index.js';
import type { McpExecutor } from './modules/mcp/mcp.types.js';
import { createRemoteRunnerRepository } from './modules/remote-runner/remote-runner.repository.js';
import { createRemoteRunnerService } from './modules/remote-runner/remote-runner.service.js';
import { createRemoteRunnerRoutes } from './modules/remote-runner/remote-runner.routes.js';
import { createHttpGisWorkerExecutor, createLocalTestGisWorkerExecutor, type GisWorkerExecutor } from './modules/public-api/gis-worker.executor.js';

export interface AppDeps {
  config: AppConfig;
  prisma: Database;
  /** Test seam: inject a fake OAuth provider registry so callbacks never hit Google/Apple. */
  oauthRegistry?: OAuthRegistry;
  /** Async task queue. Tests inject a local fake; production uses Google Cloud Tasks. */
  taskQueue?: TaskQueue;
  /** Test seam: inject a fake managed AI provider so gateway tests never hit upstream APIs. */
  gatewayProviderAdapter?: GatewayProviderAdapter;
  /** Test seam: inject a fake Stripe client (or null to force "not configured"). */
  stripe?: Stripe | null;
  /** Test seam: override how verified webhook events are dispatched (e.g. process inline). */
  onWebhookEnqueue?: (job: BillingWebhookTask) => Promise<void>;
  /** Test seam: override the OpenRouter catalog fetch so pricing-sync tests never hit the network. */
  fetchOpenRouterModels?: typeof fetchOpenRouterModels;
  /** Test seam for deterministic in-memory or filesystem Data Hub artifacts. */
  artifactStorage?: ArtifactStorage;
  /** Test seam for the public-tree detection worker. */
  treesPipelineRunner?: TreesPipelineRunner;
  /** Test seam for cloud project object storage (defaults to DATAHUB_STORAGE_DRIVER). */
  projectObjectStore?: ProjectObjectStore;
  /** Test seam for PDF to DXF conversion. */
  drawingConverter?: DrawingConverter;
  /** Test seam for drawing object storage (defaults to DATAHUB_STORAGE_DRIVER). */
  drawingObjectStore?: DrawingObjectStore;
  /** Test seam for landing feedback publishers (GitHub + Frasma). */
  feedbackService?: FeedbackService;
  /** Test seam: override fetch used by builtin MCP servers (Nominatim/STAC). */
  mcpFetch?: typeof fetch;
  /** Test seam: server-side agent definitions (defaults to the agents shipped with the backend). */
  agentDefinitions?: readonly AgentDefinition[];
  /** Test seam for the isolated QGIS headless worker. */
  gisWorkerExecutor?: GisWorkerExecutor;
}

function buildLoggerOptions(config: AppConfig) {
  if (config.isTest) {
    return false;
  }
  if (config.isProduction) {
    return { level: 'info' };
  }
  return {
    level: 'debug',
    transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } },
  };
}

/**
 * Builds and wires the Fastify app. Dependencies are injected (functional DI) so integration
 * tests can construct an app against an isolated database. Plugins are registered on the root
 * instance; routes are child plugins that inherit the JWT and `authenticate` decorators.
 */
export async function createApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, prisma } = deps;

  const app = Fastify({ logger: buildLoggerOptions(config) }).withTypeProvider<TypeBoxTypeProvider>();

  registerErrorHandler(app);
  await registerCors(app, config);
  await registerSwagger(app);
  const rateLimitRepository = createRateLimitRepository(prisma);
  await registerRateLimit(app, rateLimitRepository);
  // Apple posts its OAuth callback as application/x-www-form-urlencoded — Fastify needs this parser.
  await app.register(formbody);
  await app.register(jwt, {
    secret: config.JWT_SECRET,
    sign: { expiresIn: config.ACCESS_TOKEN_TTL },
  });

  const authRepository = createAuthRepository(prisma);
  // creditsService is built first: auth/oauth grant the one-off signup starter through it.
  const creditsService = createCreditsService({
    repo: createCreditsRepository(prisma),
    prisma,
    purchaseUrl: config.CREDITS_PURCHASE_URL,
  });
  const authService = createAuthService({
    repo: authRepository,
    config,
    signAccessToken: (payload: AccessTokenPayload) => app.jwt.sign(payload),
    creditsService,
  });
  const accountService = createAccountService({ repo: createAccountRepository(prisma) });
  const oauthService = createOAuthService({
    authService,
    repo: authRepository,
    creditsService,
    registry: deps.oauthRegistry ?? createOAuthRegistry(config),
  });
  const runCreditsGrant = createCreditsGrantRunner({
    repo: createCreditsRepository(prisma),
    creditsService,
  });
  const pricingRepo = createPricingRepository(prisma);
  const pricingSyncService = createPricingSyncService({
    repo: pricingRepo,
    fetchCatalog: deps.fetchOpenRouterModels ?? fetchOpenRouterModels,
  });
  const featureFlagsService = createFeatureFlagsService({ repo: createFeatureFlagsRepository(prisma) });
  const modelsService = createModelsService({ repo: createModelsRepository(prisma) });
  const eventsService = createEventsService({ repo: createEventsRepository(prisma) });
  const workspacesRepository = createWorkspacesRepository(prisma);
  const authorizeWorkspace = createWorkspaceAuthorizer({ repo: workspacesRepository });
  const taskQueue = deps.taskQueue ?? createTaskQueue(config);
  const indexRepository = createIndexRepository(prisma);
  const chromaClient = createChromaClient(config);
  const chromaStore = createChromaVectorStore(chromaClient);
  const vectorStore = config.INDEX_VECTOR_STORE === 'chroma' ? chromaStore : createPgvectorStore(indexRepository);
  const indexService = createIndexService({
    repo: indexRepository,
    creditsService,
    taskQueue,
    embeddingProvider: createEmbeddingProvider(config),
    authorize: authorizeWorkspace,
    vectorStore,
    chromaStore,
  });
  const mcpRef: { current?: ReturnType<typeof createMcpService> } = {};
  const mcpExecutors: Record<string, McpExecutor> = {};
  const agentsService = createAgentsService({
    repo: createAgentsRepository(prisma),
    featureFlagsService,
    authorize: authorizeWorkspace,
    sessionTtlMs: config.AGENT_SESSION_TTL_MS,
    sessionMaxAgeMs: config.AGENT_SESSION_MAX_AGE_MS,
    listMcpTools: (user) => mcpRef.current?.listToolsForUser(user) ?? Promise.resolve([]),
  });
  const mcpService = createMcpService({
    repo: createMcpRepository(prisma),
    creditsService,
    eventsService,
    pricingRepo,
    auditService: agentsService,
    fetchImpl: deps.mcpFetch,
    executors: mcpExecutors,
  });
  mcpRef.current = mcpService;
  const workspacesService = createWorkspacesService({
    repo: workspacesRepository,
    authorize: authorizeWorkspace,
    requestDeletion: indexService.requestWorkspaceDeletion,
  });
  const requireStaff = createRequireStaff();
  const chatService = createChatService({
    repo: createChatRepository(prisma),
    authorize: authorizeWorkspace,
    upsertInbox: (input) => workspacesRepository.upsertWorkspace(input),
  });
  const providerApiKey = config.OPENROUTER_API_KEY ?? '';
  const cooldownRepository = createProviderCooldownRepository(prisma);
  const gatewayService = createGatewayService({
    cooldown: createProviderCooldownService({ repository: cooldownRepository,
      apiKey: providerApiKey, alert: (fields, message) => app.log.error(fields, message) }),
    leases: createProviderLeaseService({ repository: createProviderLeaseRepository(prisma), apiKey: providerApiKey }),
    creditsService,
    featureFlagsService,
    rateLimitRepository,
    eventsService,
    auditService: agentsService,
    chatService,
    provider: deps.gatewayProviderAdapter ?? createManagedProviderAdapter(config),
    authorizeWorkspace,
  });
  const instructionsService = createInstructionsService({
    repo: createInstructionsRepository(prisma),
    authorize: authorizeWorkspace,
  });
  const galleryService = createGalleryService({
    repo: createGalleryRepository(prisma),
    authorize: authorizeWorkspace,
    enableConnectors: (user, connectors) => mcpService.enableConnectors(user, connectors),
  });
  const webSearchProvider = createWebSearchProvider(config);
  const dataHubRepo = createDataHubRepository(prisma);
  const artifactStorage = deps.artifactStorage ?? createArtifactStorage(config);
  const harvestService = createHarvestService({ repo: dataHubRepo, queryRepo: dataHubRepo, taskQueue });
  const jobCancellation = createDataJobCancellation({ repo: dataHubRepo, creditsService });
  const discoveryRef: { current?: DiscoveryService } = {};
  const artifactResolvers: ArtifactResolver[] = [async (path) => {
    const artifact = await discoveryRef.current?.findArtifact(path);
    return artifact ? { expiresAt: artifact.expiresAt, contentType: formatContentType(artifact.format) } : null;
  }];
  const dataHubService = createDataHubService({
    repo: dataHubRepo,
    storage: artifactStorage,
    taskQueue,
    creditsService,
    featureFlagsService,
    pricingRepo,
    eventsService,
    fallbackSearch: webSearchProvider,
    artifactTtlSeconds: config.DATAHUB_ARTIFACT_TTL_SECONDS,
    auditService: agentsService,
    harvestService,
    onExtractSettled: (job) => discoveryRef.current?.onExtractSettled(job) ?? Promise.resolve(),
    artifactResolvers,
  });
  const discoveryService = createDiscoveryService({
    enabled: config.DISCOVERY_ENABLED, localTest: config.isTest, scratchPath: config.DISCOVERY_SCRATCH_PATH,
    webSearchProvider, webFetchProvider: createWebFetchProvider(config),
    repo: createDiscoveryRepository(prisma),
    dataHubRepo,
    storage: artifactStorage,
    taskQueue,
    creditsService,
    featureFlagsService,
    pricingRepo,
    eventsService,
    artifactTtlSeconds: config.DATAHUB_ARTIFACT_TTL_SECONDS,
    auditService: agentsService,
    harvestService,
    intentCompleter: config.OPENROUTER_API_KEY ? createOpenRouterIntentCompleter(config.OPENROUTER_API_KEY) : undefined,
  });
  discoveryRef.current = discoveryService;
  const agentJobs = createAgentJobsModule({ config, prisma, taskQueue, storage: artifactStorage, pricingRepo, creditsService,
    gatewayService, authService, authorizeWorkspace, definitions: deps.agentDefinitions ?? DEFAULT_AGENT_DEFINITIONS });
  const remoteRunnerService = createRemoteRunnerService({ enabled: config.REMOTE_RUNNER_ENABLED,
    repo: createRemoteRunnerRepository(prisma), authorizeWorkspace, agentJobs: agentJobs.service, agentLease: agentJobs.lease });
  artifactResolvers.push(agentJobs.artifactResolver);
  if (config.AGENT_JOBS_ENABLED) mcpExecutors['strata-agents'] = agentJobs.mcpExecutor;
  const treesService = createTreesService({
    repo: dataHubRepo,
    storage: artifactStorage,
    taskQueue,
    creditsService,
    featureFlagsService,
    pricingRepo,
    eventsService,
    artifactTtlSeconds: config.DATAHUB_ARTIFACT_TTL_SECONDS,
    pipelineRunner: deps.treesPipelineRunner ?? (config.isTest ? createLocalTestTreesRunner() : createPythonTreesRunner()),
    pipelineMode: config.isTest ? 'local-test' : 'live',
    auditService: agentsService,
    jobCancellation,
  });
  const searchService = createSearchService({
    provider: webSearchProvider,
    featureFlagsService,
    creditsService,
    eventsService,
    pricingRepo,
    auditService: agentsService,
    dataHubSearch: dataHubService.search,
  });
  const fetchService = createFetchService({
    provider: createWebFetchProvider(config),
    featureFlagsService,
    creditsService,
    eventsService,
    pricingRepo,
    auditService: agentsService,
  });
  const enterpriseService = createEnterpriseService({ repo: createEnterpriseRepository(prisma) });
  const publicApiService = createPublicApiService({ enabled: config.GIS_WORKER_ENABLED,
    repo: createPublicApiRepository(prisma), taskQueue, authorizeWorkspace, agentJobs: agentJobs.service, agentLease: agentJobs.lease,
    createFiles: agentJobs.createFiles,
    worker: deps.gisWorkerExecutor ?? (config.GIS_WORKER_URL
      ? createHttpGisWorkerExecutor(config.GIS_WORKER_URL, config.TASK_HANDLER_SECRET)
      : createLocalTestGisWorkerExecutor()) });
  const feedbackService = deps.feedbackService ?? createFeedbackFactory(config);
  const projectObjectStore = deps.projectObjectStore ?? createProjectObjectStore(config);
  const projectsRepository = createProjectsRepository(prisma);
  const projectsService = createProjectsService({
    repo: projectsRepository,
    storage: projectObjectStore,
    config,
    authorizeWorkspace,
  });
  const runProjectsReconcile = createProjectsReconciler({
    repo: projectsRepository,
    storage: projectObjectStore,
  });
  const drawingObjectStore = deps.drawingObjectStore ?? createDrawingObjectStore(config);
  const drawingConverter = deps.drawingConverter
    ?? (config.DRAWING_WORKER_URL
      ? createHttpDrawingConverter(config.DRAWING_WORKER_URL, config.TASK_HANDLER_SECRET)
      : createPythonDrawingConverter());
  const drawingsService = createDrawingsService({
    repo: createDrawingsRepository(prisma),
    storage: drawingObjectStore,
    taskQueue,
    creditsService,
    authorizeWorkspace,
    converter: drawingConverter,
    limits: {
      maxBytes: config.DRAWING_MAX_BYTES,
      maxPages: config.DRAWING_MAX_PAGES,
      retentionSeconds: config.DRAWING_RETENTION_SECONDS,
      vectorCreditsPerPage: config.DRAWING_VECTOR_CREDITS_PER_PAGE,
      rasterCreditsPerPage: config.DRAWING_RASTER_CREDITS_PER_PAGE,
      dwgConverter: config.DRAWING_DWG_CONVERTER,
    },
  });

  const stripe =
    deps.stripe !== undefined ? deps.stripe : config.STRIPE_SECRET_KEY ? new Stripe(config.STRIPE_SECRET_KEY) : null;
  const enqueueWebhook =
    deps.onWebhookEnqueue ??
    (async (job: BillingWebhookTask): Promise<void> => {
      await taskQueue.enqueue({ kind: 'billing-webhook', payload: job, taskId: `billing-webhook-${job.eventId}` });
    });
  const billingService = createBillingService({
    repo: createBillingRepository(prisma),
    stripe,
    config,
    enqueueWebhook,
  });
  const processBillingEvent = createBillingEventProcessor({
    repo: createBillingRepository(prisma),
    creditsService,
  });

  app.decorate('authenticate', createAuthGuard(authService));

  await registerFilesystemObjectRoutes(app, config);
  await app.register(createHealthRoutes({ prisma, config, chromaClient }));
  await app.register(createAuthRoutes({ authService }), { prefix: '/v1/auth' });
  await app.register(createOAuthRoutes({ oauthService }), { prefix: '/v1/auth/oauth' });
  await app.register(createAccountRoutes({ accountService }), { prefix: '/v1/account' });
  await app.register(createCreditsRoutes({ creditsService }), { prefix: '/v1/credits' });
  await app.register(createFeatureFlagsRoutes({ featureFlagsService }), { prefix: '/v1' });
  await app.register(createBillingRoutes({ billingService }), { prefix: '/v1/billing' });
  await app.register(createModelsRoutes({ modelsService }), { prefix: '/v1' });
  await app.register(createGatewayRoutes({ gatewayService }));
  await app.register(createEventsRoutes({ eventsService }), { prefix: '/v1' });
  await app.register(createWorkspacesRoutes({ workspacesService }), { prefix: '/v1' });
  await app.register(createChatRoutes({ chatService, requireStaff }), { prefix: '/v1' });
  await app.register(createInstructionsRoutes({ instructionsService }), { prefix: '/v1' });
  await app.register(createGalleryRoutes({ galleryService, requireStaff }), { prefix: '/v1' });
  await app.register(createIndexRoutes({ indexService }), { prefix: '/v1' });
  await app.register(createAgentsRoutes({ agentsService }), { prefix: '/v1' });
  await app.register(createMcpRoutes({ mcpService }), { prefix: '/v1' });
  await app.register(createSearchRoutes({ searchService }), { prefix: '/v1' });
  await app.register(createFetchRoutes({ fetchService }), { prefix: '/v1' });
  await app.register(createEnterpriseRoutes({ enterpriseService }), { prefix: '/v1' });
  await app.register(createPublicApiRoutes({ publicApiService }), { prefix: '/v1' });
  await app.register(createDataHubRoutes({ dataHubService, jobCancellation }), { prefix: '/v1/datahub' });
  await app.register(createDiscoveryRoutes({ discoveryService }), { prefix: '/v1' });
  await app.register(createTreesRoutes({ treesService, jobCancellation }), { prefix: '/v1/trees' });
  await app.register(createProjectsRoutes({ projectsService }), { prefix: '/v1' });
  await app.register(createDrawingsRoutes({ drawingsService }), { prefix: '/v1' });
  await app.register(createFeedbackRoutes({ feedbackService }), { prefix: '/v1' });
  await app.register(agentJobs.routes, { prefix: '/v1' });
  await app.register(createRemoteRunnerRoutes(remoteRunnerService), { prefix: '/v1' });
  await app.register(agentJobs.taskRoutes, { prefix: '/internal/tasks' });
  await app.register(
    createTaskRoutes({
      config,
      processBillingEvent,
      runCreditsGrant,
      processIndexEmbedding: indexService.processEmbeddingTask,
      processIndexPurge: indexService.processPurgeTask,
      processGisRun: publicApiService.processGisRun,
      runPricingSync: pricingSyncService.run,
      runProviderHealth: createProviderHealthCheck({ apiKey: providerApiKey,
        log: (fields, message) => app.log.info(fields, message), warn: (fields, message) => app.log.error(fields, message),
        clearFunding: () => cooldownRepository.clearFunding(managedProviderKey(providerApiKey)) }),
      processDataHubExtract: dataHubService.processExtract,
      processDataHubHarvest: harvestService.processHarvest,
      processDiscoveryPack: discoveryService.processPack,
      processDiscoveryStep: discoveryService.processStep,
      runDiscoveryReconcile: discoveryService.reconcile,
      runProjectsReconcile,
      processTreesDetect: treesService.processDetect,
      processDrawingConvert: drawingsService.processConvert,
      runChatRetention: createChatRetentionRunner({
        chatService,
        retentionDays: config.CHAT_RETENTION_DAYS,
      }),
    }),
    { prefix: '/internal/tasks' },
  );

  await app.ready();
  return app;
}
