import { createHash, randomUUID } from 'node:crypto';
import { badRequest, forbidden, notFound } from '../../core/errors.js';
import { toJsonValue } from '../../core/json.js';
import type { TaskQueue } from '../../core/tasks.js';
import type { UserContext } from '../auth/auth.types.js';
import type { AgentsService } from '../agents/agents.service.js';
import { authorizeManagedTool, type ManagedToolContext } from '../agents/agents.tool-policy.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { PricingRepository } from '../pricing/pricing.repository.js';
import type { ArtifactStorage } from '../datahub/artifact-storage.js';
import type { DataHubRepository } from '../datahub/datahub.repository.js';
import { estimateExtractHoldCredits } from '../datahub/datahub.service.js';
import type { HarvestService } from '../datahub/harvest.service.js';
import { validateBbox } from '../datahub/connectors/wfs.connector.js';
import {
  assertCompleteBrief,
  resolveDiscoveryIntent,
  type DiscoveryBrief,
  type IntentCompleter,
} from './discovery.intent.js';
import { buildDiscoveryKit } from './discovery.packager.js';
import type { DiscoveryRepository } from './discovery.repository.js';
import { defaultLayerTypes, scoutQuery, selectScoutLayers } from './discovery.scout.js';

const DEFAULT_RESOLVE_CREDITS = 1;
const DEFAULT_EXTRACT_CREDITS_PER_MIB = 1;
const FALLBACK_BBOX: [number, number, number, number] = [9, 44, 12, 46];

export function createDiscoveryService(deps: {
  repo: DiscoveryRepository;
  dataHubRepo: DataHubRepository;
  storage: ArtifactStorage;
  taskQueue: TaskQueue;
  creditsService: CreditsService;
  featureFlagsService: FeatureFlagsService;
  pricingRepo: Pick<PricingRepository, 'findToolPrice'>;
  eventsService: EventsService;
  artifactTtlSeconds: number;
  auditService?: Pick<AgentsService, 'authorizeGatewayRequest'>;
  harvestService?: Pick<HarvestService, 'enqueueMissing' | 'processHarvest'>;
  intentCompleter?: IntentCompleter;
}) {
  async function toolCredits(name: string, fallback: number): Promise<number> {
    return (await deps.pricingRepo.findToolPrice(name))?.credits ?? fallback;
  }

  return {
    async resolve(user: UserContext, input: {
      intent: string;
      bbox?: number[];
      territory?: string;
      workflow?: DiscoveryBrief['workflow'];
      trustedOnly?: boolean;
    } & ManagedToolContext) {
      if (!(await deps.featureFlagsService.isToolAllowedForTier(user.tier, 'discovery_resolve'))) {
        throw forbidden(`Tool discovery_resolve is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      await authorizeManagedTool(deps.auditService, user, 'discovery_resolve', input);
      const credits = await toolCredits('discovery_resolve', DEFAULT_RESOLVE_CREDITS);
      const accountId = await deps.creditsService.resolveAccountId(user.id);
      const holdId = await deps.creditsService.hold(accountId, credits, {
        refType: 'tool_request',
        refId: randomUUID(),
      });
      try {
        const bbox = input.bbox ? validateBbox(input.bbox) : undefined;
        const resolved = await resolveDiscoveryIntent({
          intent: input.intent,
          hints: {
            bbox,
            territory: input.territory,
            workflow: input.workflow,
            trustedOnly: input.trustedOnly,
          },
          completer: deps.intentCompleter,
        });
        if (resolved.brief && resolved.brief.layerTypes.length === 0) {
          resolved.brief.layerTypes = defaultLayerTypes(resolved.brief.workflow);
        }
        await deps.creditsService.settle(holdId, credits);
        await deps.eventsService.ingest(user, [{
          type: 'tool_request',
          toolName: 'discovery_resolve',
          metadata: { creditsCharged: credits, status: resolved.status },
        }]);
        return {
          tool: 'discovery_resolve' as const,
          status: resolved.status,
          brief: resolved.brief,
          missing: resolved.missing,
          questions: resolved.questions,
          creditsCharged: credits,
        };
      } catch (error) {
        await deps.creditsService.release(holdId);
        throw error;
      }
    },

    async requestRun(user: UserContext, input: { brief: unknown } & ManagedToolContext) {
      if (!(await deps.featureFlagsService.isToolAllowedForTier(user.tier, 'discovery_run'))) {
        throw forbidden(`Tool discovery_run is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      await authorizeManagedTool(deps.auditService, user, 'discovery_run', input);
      const brief = assertCompleteBrief(input.brief);
      if (brief.bbox) validateBbox(brief.bbox);
      const creditsPerMib = await toolCredits('datahub_extract', DEFAULT_EXTRACT_CREDITS_PER_MIB);
      const holdCredits = estimateExtractHoldCredits(brief.bbox ?? FALLBACK_BBOX, creditsPerMib) * 4;
      const accountId = await deps.creditsService.resolveAccountId(user.id);
      const holdId = await deps.creditsService.hold(accountId, holdCredits, {
        refType: 'discovery_run',
        refId: randomUUID(),
      });
      try {
        const run = await deps.repo.createRun({
          userId: user.id,
          brief: toJsonValue(brief),
          metadata: toJsonValue({ layerCount: 0 }),
          creditHoldId: holdId,
        });
        await deps.taskQueue.enqueue({
          kind: 'discovery-pack',
          payload: { runId: run.id },
          taskId: `discovery-pack-${run.id}`,
        });
        return { id: run.id, status: run.status, format: 'zip' as const, createdAt: run.createdAt.toISOString() };
      } catch (error) {
        await deps.creditsService.release(holdId);
        throw error;
      }
    },

    async getRun(user: UserContext, id: string) {
      const run = await deps.repo.findRunForUser(id, user.id);
      if (!run) throw notFound('Discovery run not found', 'discovery_run_not_found');
      const brief = assertCompleteBrief(run.brief);
      const layers = run.childJobs.map((job) => ({
        title: job.catalogRecordId ?? job.dataSourceEndpoint.dataSource.name,
        trustLevel: job.dataSourceEndpoint.dataSource.trustLevel,
        format: job.format,
        childJobId: job.id,
      }));
      const first = run.childJobs[0];
      const downloadUrl = run.storagePath && run.expiresAt
        ? await deps.storage.signedUrl(run.storagePath, run.expiresAt)
        : null;
      return {
        id: run.id,
        status: run.status,
        error: run.error,
        createdAt: run.createdAt.toISOString(),
        finishedAt: run.finishedAt?.toISOString() ?? null,
        artifact: run.storagePath && run.sha256 && run.sizeBytes && run.expiresAt && downloadUrl
          ? {
            id: run.id,
            format: 'ZIP',
            sizeBytes: run.sizeBytes.toString(),
            sha256: run.sha256,
            version: 1,
            expiresAt: run.expiresAt.toISOString(),
            createdAt: run.createdAt.toISOString(),
            downloadUrl,
          }
          : null,
        provenance: {
          sourceId: first?.dataSourceEndpoint.dataSource.id ?? '',
          endpointId: first?.dataSourceEndpoint.id ?? '',
          sourceName: first?.dataSourceEndpoint.dataSource.name ?? 'discovery-kit',
          serviceUri: first?.dataSourceEndpoint.url ?? '',
          license: [...new Set(run.childJobs.map((job) => job.dataSourceEndpoint.dataSource.license))].join('; '),
          attribution: [...new Set(run.childJobs.map((job) => job.dataSourceEndpoint.dataSource.attribution))].join('; '),
          trustLevel: first?.dataSourceEndpoint.dataSource.trustLevel ?? 'CURATED',
        },
        brief,
        layers,
      };
    },

    async processPack(task: { runId: string }) {
      const claimed = await deps.repo.markRunning(task.runId);
      if (claimed.count === 0) return;
      const run = await deps.repo.findRunForProcessing(task.runId);
      if (!run) return;
      try {
        const brief = assertCompleteBrief(run.brief);
        const query = scoutQuery(brief);
        const sources = await deps.dataHubRepo.findSourceMatches(query.query, 12, {
          territory: query.territory,
          kinds: query.kinds,
        });
        await deps.harvestService?.enqueueMissing(sources, query.query).catch(() => undefined);
        const layers = selectScoutLayers(brief, sources);
        if (layers.length === 0) throw badRequest('No trusted extractable sources matched the brief', 'discovery_no_sources');
        const bbox = brief.bbox ?? FALLBACK_BBOX;
        for (const layer of layers) {
          const job = await deps.dataHubRepo.createJob({
            userId: run.userId,
            endpointId: layer.endpointId,
            catalogRecordId: layer.catalogRecordId,
            bbox,
            format: layer.format === 'zip' ? 'ZIP' : 'GEOJSON',
            discoveryRunId: run.id,
          });
          await deps.taskQueue.enqueue({
            kind: 'datahub-extract',
            payload: { jobId: job.id, typeName: layer.typeName },
            taskId: `datahub-extract-${job.id}`,
          });
        }
      } catch (error) {
        if (run.creditHoldId) await deps.creditsService.release(run.creditHoldId);
        await deps.repo.failRun(run.id, (error as Error).message);
      }
    },

    async onExtractSettled(job: { discoveryRunId: string | null }) {
      if (!job.discoveryRunId) return;
      const run = await deps.repo.findRunForProcessing(job.discoveryRunId);
      if (!run || run.status !== 'RUNNING') return;
      const pending = run.childJobs.filter((child) => child.status === 'QUEUED' || child.status === 'RUNNING');
      if (pending.length > 0) return;
      const failed = run.childJobs.filter((child) => child.status === 'FAILED');
      if (failed.length > 0 || run.childJobs.length === 0) {
        if (run.creditHoldId) await deps.creditsService.release(run.creditHoldId);
        await deps.repo.failRun(run.id, failed[0]?.error ?? 'Discovery extracts failed');
        return;
      }
      const brief = assertCompleteBrief(run.brief);
      const kitLayers = [];
      for (const child of run.childJobs) {
        const artifact = child.artifacts[0];
        if (!artifact) continue;
        kitLayers.push({
          title: child.dataSourceEndpoint.dataSource.name,
          format: child.format === 'ZIP' ? 'zip' as const : 'geojson' as const,
          data: await deps.storage.read(artifact.storagePath),
          sourceId: child.dataSourceEndpoint.dataSource.id,
          license: child.dataSourceEndpoint.dataSource.license,
          attribution: child.dataSourceEndpoint.dataSource.attribution,
          trustLevel: child.dataSourceEndpoint.dataSource.trustLevel === 'OFFICIAL' ? 'official' : 'known_catalog',
          serviceUri: child.dataSourceEndpoint.url,
        });
      }
      const zip = buildDiscoveryKit({
        workflow: brief.workflow,
        targetCrs: brief.targetCrs,
        bbox: brief.bbox,
        layers: kitLayers,
      });
      const sha256 = createHash('sha256').update(zip).digest('hex');
      const storagePath = `discovery/${run.userId}/${run.id}/v1-${sha256.slice(0, 12)}.zip`;
      const expiresAt = new Date(Date.now() + deps.artifactTtlSeconds * 1000);
      await deps.storage.put(storagePath, zip, 'application/zip');
      await deps.repo.completeRun({
        id: run.id,
        storagePath,
        sizeBytes: BigInt(zip.byteLength),
        sha256,
        expiresAt,
        metadata: toJsonValue({ layerCount: kitLayers.length }),
      });
      if (run.creditHoldId) {
        const creditsPerMib = await toolCredits('datahub_extract', DEFAULT_EXTRACT_CREDITS_PER_MIB);
        const charged = Math.max(creditsPerMib, Math.ceil(zip.byteLength / (1024 * 1024)) * creditsPerMib);
        await deps.creditsService.settle(run.creditHoldId, charged);
      }
    },

    async findArtifact(path: string) {
      const run = await deps.repo.findByStoragePath(path);
      if (!run?.storagePath || !run.expiresAt) return null;
      return { storagePath: run.storagePath, expiresAt: run.expiresAt, format: 'ZIP' as const };
    },
  };
}

export type DiscoveryService = ReturnType<typeof createDiscoveryService>;
