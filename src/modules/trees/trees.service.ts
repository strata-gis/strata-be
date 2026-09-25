import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/index.js';
import { forbidden, notFound, payloadTooLarge } from '../../core/errors.js';
import type { TaskQueue, TreesDetectTask } from '../../core/tasks.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { PricingRepository } from '../pricing/pricing.repository.js';
import type { AgentsService } from '../agents/agents.service.js';
import { authorizeManagedTool, type ManagedToolContext } from '../agents/agents.tool-policy.js';
import type { ArtifactStorage } from '../datahub/artifact-storage.js';
import { jobCancelled, type DataJobCancellation } from '../datahub/datahub.cancel.js';
import type { DataHubRepository } from '../datahub/datahub.repository.js';
import { creditsForArtifact, estimateExtractHoldCredits } from '../datahub/datahub.service.js';
import { validateBbox } from '../datahub/connectors/wfs.connector.js';
import { resolveTreesCoverage } from './trees.coverage.js';
import type { TreesPipelineRunner } from './trees.pipeline.js';
import type { TreesQuality } from './trees.quality.js';

const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_EXTRACT_CREDITS_PER_MIB = 1;

export function createTreesService(deps: {
  repo: DataHubRepository;
  storage: ArtifactStorage;
  taskQueue: TaskQueue;
  creditsService: CreditsService;
  featureFlagsService: FeatureFlagsService;
  pricingRepo: Pick<PricingRepository, 'findToolPrice'>;
  eventsService?: EventsService;
  artifactTtlSeconds: number;
  pipelineRunner: TreesPipelineRunner;
  pipelineMode: 'local-test' | 'live';
  auditService?: Pick<AgentsService, 'authorizeGatewayRequest'>;
  jobCancellation?: Pick<DataJobCancellation, 'watch'>;
}) {
  const { repo, storage, taskQueue, creditsService, featureFlagsService, pricingRepo } = deps;

  async function toolCredits(name: string, fallback: number): Promise<number> {
    return (await pricingRepo.findToolPrice(name))?.credits ?? fallback;
  }

  async function artifactView(artifact: {
    id: string; storagePath: string; format: string; sizeBytes: bigint; sha256: string;
    version: number; expiresAt: Date; createdAt: Date;
  }) {
    return {
      id: artifact.id,
      format: artifact.format,
      sizeBytes: artifact.sizeBytes.toString(),
      sha256: artifact.sha256,
      version: artifact.version,
      expiresAt: artifact.expiresAt.toISOString(),
      createdAt: artifact.createdAt.toISOString(),
      downloadUrl: await storage.signedUrl(artifact.storagePath, artifact.expiresAt),
    };
  }

  return {
    async requestDetect(user: UserContext, input: {
      bbox: number[]; region?: string; format: 'geojson';
    } & ManagedToolContext) {
      if (!(await featureFlagsService.isToolAllowedForTier(user.tier, 'trees_detect'))) {
        throw forbidden(`Tool trees_detect is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      await authorizeManagedTool(deps.auditService, user, 'trees_detect', input);
      const bbox = validateBbox(input.bbox);
      const coverage = resolveTreesCoverage(bbox, input.region);
      const endpoint = await repo.findHttpEndpointBySourceSlug(coverage.cadastreSlug);
      if (!endpoint) throw notFound('AdE cadastral zip endpoint is not seeded', 'trees_cadastre_missing');
      const cadastreWfs = await repo.findEndpointBySourceSlug(coverage.cadastreWfsSlug, 'WFS');
      const roads = coverage.roadsSlug
        ? await repo.findEndpointBySourceSlug(coverage.roadsSlug, 'WFS')
        : null;
      const creditsPerMib = await toolCredits('trees_detect', DEFAULT_EXTRACT_CREDITS_PER_MIB);
      const accountId = await creditsService.resolveAccountId(user.id);
      const holdId = await creditsService.hold(accountId, estimateExtractHoldCredits(bbox, creditsPerMib), {
        refType: 'datahub_job',
        refId: randomUUID(),
      });
      try {
        const job = await repo.createJob({
          userId: user.id,
          endpointId: endpoint.id,
          bbox,
          creditHoldId: holdId,
          format: 'GEOJSON',
          kind: 'TREES_DETECT',
        });
        await taskQueue.enqueue({
          kind: 'trees-detect',
          payload: {
            jobId: job.id,
            region: coverage.region,
            cadastreZipUrl: endpoint.url,
            cadastreWfsUrl: cadastreWfs?.url,
            cadastreWfsTypeName: coverage.cadastreWfsTypeName,
            orthoUrl: coverage.ortho.url,
            orthoProtocol: coverage.ortho.protocol,
            imageryClass: coverage.imageryClass,
            roadsWfsUrl: roads?.url,
            roadsTypeName: coverage.roadsTypeName ?? undefined,
            regionInferred: coverage.inferred,
            requestedRegion: coverage.requested,
          },
          taskId: `trees-detect-${job.id}`,
        });
        return {
          id: job.id,
          status: job.status,
          format: 'geojson' as const,
          region: coverage.region,
          createdAt: job.createdAt.toISOString(),
        };
      } catch (error) {
        await creditsService.release(holdId);
        throw error;
      }
    },

    async getJob(user: UserContext, id: string) {
      const job = await repo.findJobForUser(id, user.id);
      if (!job || job.kind !== 'TREES_DETECT') throw notFound('Trees job not found', 'trees_job_not_found');
      return {
        id: job.id,
        status: job.status,
        error: job.error,
        createdAt: job.createdAt.toISOString(),
        finishedAt: job.finishedAt?.toISOString() ?? null,
        artifact: job.artifacts[0] ? await artifactView(job.artifacts[0]) : null,
        provenance: {
          sourceId: job.dataSourceEndpoint.dataSource.id,
          endpointId: job.dataSourceEndpoint.id,
          sourceName: job.dataSourceEndpoint.dataSource.name,
          serviceUri: job.dataSourceEndpoint.url,
          license: job.dataSourceEndpoint.dataSource.license,
          attribution: job.dataSourceEndpoint.dataSource.attribution,
          trustLevel: job.dataSourceEndpoint.dataSource.trustLevel,
        },
        quality: (job.quality as TreesQuality | null) ?? null,
      };
    },

    async processDetect(task: TreesDetectTask) {
      const claimed = await repo.markJobRunning(task.jobId);
      if (claimed.count === 0) return;
      const job = await repo.findJobForProcessing(task.jobId);
      if (!job) return;
      // Cancelling the job stops the pipeline instead of letting it spend quota for nobody.
      const cancellation = deps.jobCancellation?.watch(job.id);
      try {
        const bbox = validateBbox(job.bbox as number[]);
        const geojson = await deps.pipelineRunner.run({
          bbox,
          region: task.region,
          mode: deps.pipelineMode,
          cadastreUrl: task.cadastreZipUrl ?? job.dataSourceEndpoint.url,
          cadastreWfsUrl: task.cadastreWfsUrl,
          cadastreWfsTypeName: task.cadastreWfsTypeName,
          orthoUrl: task.orthoUrl,
          orthoProtocol: task.orthoProtocol,
          imageryClass: task.imageryClass,
          roadsWfsUrl: task.roadsWfsUrl,
          roadsTypeName: task.roadsTypeName,
          regionInferred: task.regionInferred,
          requestedRegion: task.requestedRegion,
          mismatch: Boolean(task.requestedRegion && task.requestedRegion !== task.region),
        }, cancellation?.signal);
        const content = Buffer.from(JSON.stringify(geojson));
        if (content.byteLength > MAX_ARTIFACT_BYTES) throw payloadTooLarge('Trees artifact exceeds 2 GiB', 'artifact_too_large');
        const sha256 = createHash('sha256').update(content).digest('hex');
        const storagePath = `trees/${job.userId}/${job.id}/v1-${sha256.slice(0, 12)}.geojson`;
        await storage.put(storagePath, content, 'application/geo+json');
        const quality = geojson.provenance?.quality;
        const artifact = await repo.completeJob({
          jobId: job.id,
          userId: job.userId,
          storagePath,
          sizeBytes: BigInt(content.byteLength),
          sha256,
          expiresAt: new Date(Date.now() + deps.artifactTtlSeconds * 1000),
          format: 'GEOJSON',
          quality: quality ? (JSON.parse(JSON.stringify(quality)) as Prisma.InputJsonValue) : undefined,
        });
        if (!artifact) throw jobCancelled();
        const creditsPerMib = await toolCredits('trees_detect', DEFAULT_EXTRACT_CREDITS_PER_MIB);
        if (job.creditHoldId) await creditsService.settle(job.creditHoldId, creditsForArtifact(content.byteLength, creditsPerMib));
      } catch (error) {
        if (job.creditHoldId) await creditsService.release(job.creditHoldId);
        await repo.failJob(job.id, (error as Error).message);
      } finally {
        cancellation?.stop();
      }
    },
  };
}

export type TreesService = ReturnType<typeof createTreesService>;
