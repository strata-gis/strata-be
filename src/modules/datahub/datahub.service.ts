import { createHash, randomUUID } from 'node:crypto';
import { badGateway, forbidden, notFound, payloadTooLarge } from '../../core/errors.js';
import type { DataHubExtractTask, TaskQueue } from '../../core/tasks.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { PricingRepository } from '../pricing/pricing.repository.js';
import type { WebSearchProvider } from '../search/search.provider.js';
import type { AgentsService } from '../agents/agents.service.js';
import { authorizeManagedTool, type ManagedToolContext } from '../agents/agents.tool-policy.js';
import type { CatalogSearchItemResult, CatalogSearchResult } from '../search/search.service.js';
import type { ArtifactStorage } from './artifact-storage.js';
import { jobCancelled } from './datahub.cancel.js';
import { createHttpZipConnector, estimateHttpZipHoldCredits } from './connectors/http-zip.connector.js';
import { createWfsConnector, validateBbox, type Bbox } from './connectors/wfs.connector.js';
import type { DataHubRepository } from './datahub.repository.js';
import { formatSourceResults, type RankedCatalogItem } from './datahub.results.js';
import type { HarvestService } from './harvest.service.js';
import { formatContentType, resolveArtifact, type ArtifactResolver } from './artifact-resolvers.js';

const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_CATALOG_SEARCH_CREDITS = 1;
const DEFAULT_EXTRACT_CREDITS_PER_MIB = 1;

export function estimateExtractHoldCredits(bbox: Bbox, creditsPerMib: number): number {
  const area = (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]);
  return Math.min(2_048 * creditsPerMib, Math.max(creditsPerMib, Math.ceil(area * 4 * creditsPerMib)));
}

export function creditsForArtifact(sizeBytes: number, creditsPerMib: number): number {
  return Math.max(creditsPerMib, Math.ceil(sizeBytes / (1024 * 1024)) * creditsPerMib);
}

export function createDataHubService(deps: {
  repo: DataHubRepository;
  storage: ArtifactStorage;
  taskQueue: TaskQueue;
  creditsService: CreditsService;
  featureFlagsService: FeatureFlagsService;
  pricingRepo: Pick<PricingRepository, 'findToolPrice'>;
  eventsService: EventsService;
  fallbackSearch: WebSearchProvider;
  artifactTtlSeconds: number;
  auditService?: Pick<AgentsService, 'authorizeGatewayRequest'>;
  harvestService?: Pick<HarvestService, 'enqueueMissing'>;
  onExtractSettled?: (job: { id: string; discoveryRunId: string | null; status: 'SUCCEEDED' | 'FAILED' }) => Promise<void>;
  /** Other owners of artifacts served through the local signed-URL route (discovery, agent jobs). */
  artifactResolvers?: readonly ArtifactResolver[];
}) {
  const { repo, storage, taskQueue, creditsService, featureFlagsService, pricingRepo, eventsService, fallbackSearch } = deps;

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
    async listSources() {
      const sources = await repo.listSources();
      return {
        items: sources.map((source) => ({
          ...source,
          createdAt: source.createdAt.toISOString(),
          updatedAt: source.updatedAt.toISOString(),
          endpoints: source.endpoints.map((endpoint) => ({
            ...endpoint,
            lastCheckedAt: endpoint.lastCheckedAt?.toISOString() ?? null,
            createdAt: endpoint.createdAt.toISOString(),
            updatedAt: endpoint.updatedAt.toISOString(),
          })),
        })),
      };
    },

    async search(
      user: UserContext,
      input: { query: string; limit?: number; trustedOnly?: boolean; territory?: string; bbox?: number[] } & ManagedToolContext,
    ): Promise<CatalogSearchResult> {
      if (!(await featureFlagsService.isToolAllowedForTier(user.tier, 'catalog_search'))) {
        throw forbidden(`Tool catalog_search is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      await authorizeManagedTool(deps.auditService, user, 'catalog_search', input);
      const limit = Math.min(input.limit ?? 10, 50);
      const credits = await toolCredits('catalog_search', DEFAULT_CATALOG_SEARCH_CREDITS);
      const accountId = await creditsService.resolveAccountId(user.id);
      const holdId = await creditsService.hold(accountId, credits, { refType: 'tool_request', refId: randomUUID() });
      try {
        const sources = await repo.findSourceMatches(input.query, limit, {
          territory: input.territory, bbox: input.bbox, trustedOnly: input.trustedOnly ?? true,
        });
        await deps.harvestService?.enqueueMissing(sources, input.query).catch(() => undefined);
        const registryItems = formatSourceResults(sources);
        const seen = new Set(registryItems.map((item) => item.url));
        const items: RankedCatalogItem[] = [...registryItems];
        if (items.length < limit) {
          try {
            const fallback = await fallbackSearch.search({
              query: `${input.query} GIS data catalog layer download`,
              limit: limit - items.length,
            });
            for (const item of fallback.items) {
              if (seen.has(item.url)) continue;
              seen.add(item.url);
              items.push({
                ...item,
                sourceHost: new URL(item.url).hostname,
                trustLevel: 'unknown',
                reason: 'Web-search fallback; source is not in the curated registry.',
                registryFirst: false,
                rank: 0,
              });
            }
          } catch (error) {
            if (items.length === 0) throw error;
          }
        }
        const filtered: CatalogSearchItemResult[] = items
          .filter((item) => !(input.trustedOnly ?? true) || item.trustLevel !== 'unknown')
          .sort((left, right) => Number(right.rank) - Number(left.rank))
          .slice(0, limit)
          .map(({ rank: _rank, ...item }) => item);
        await creditsService.settle(holdId, credits);
        await eventsService.ingest(user, [{ type: 'tool_request', toolName: 'catalog_search', metadata: { creditsCharged: credits } }]);
        return { tool: 'catalog_search' as const, items: filtered, creditsCharged: credits };
      } catch (error) {
        await creditsService.release(holdId);
        throw badGateway(`Data Hub search failed: ${(error as Error).message}`, 'datahub_search_failed');
      }
    },

    async requestExtract(user: UserContext, input: {
      endpointId: string; catalogRecordId?: string; typeName: string; bbox: number[]; format: 'geojson' | 'zip';
    } & ManagedToolContext) {
      if (!(await featureFlagsService.isToolAllowedForTier(user.tier, 'datahub_extract'))) {
        throw forbidden(`Tool datahub_extract is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      await authorizeManagedTool(deps.auditService, user, 'datahub_extract', input);
      const bbox = validateBbox(input.bbox);
      const endpoint = await repo.findEndpoint(input.endpointId);
      if (!endpoint) throw notFound('Data source endpoint not found', 'datahub_endpoint_not_found');
      if (endpoint.protocol === 'WFS') {
        if (input.format !== 'geojson') throw forbidden('WFS extraction supports geojson only', 'unsupported_format');
      } else if (endpoint.protocol === 'HTTP') {
        if (input.format !== 'zip') throw forbidden('HTTP extraction supports zip only', 'unsupported_format');
      } else {
        throw forbidden('Extraction supports WFS and HTTP zip endpoints only', 'unsupported_endpoint');
      }
      const creditsPerMib = await toolCredits('datahub_extract', DEFAULT_EXTRACT_CREDITS_PER_MIB);
      const accountId = await creditsService.resolveAccountId(user.id);
      const holdCredits = endpoint.protocol === 'HTTP'
        ? estimateHttpZipHoldCredits(creditsPerMib)
        : estimateExtractHoldCredits(bbox, creditsPerMib);
      const holdId = await creditsService.hold(accountId, holdCredits, {
        refType: 'datahub_job',
        refId: randomUUID(),
      });
      try {
        const job = await repo.createJob({
          userId: user.id,
          endpointId: endpoint.id,
          catalogRecordId: input.catalogRecordId,
          bbox,
          creditHoldId: holdId,
          format: input.format === 'zip' ? 'ZIP' : 'GEOJSON',
        });
        await taskQueue.enqueue({
          kind: 'datahub-extract',
          payload: { jobId: job.id, typeName: input.typeName },
          taskId: `datahub-extract-${job.id}`,
        });
        return { id: job.id, status: job.status, format: input.format, createdAt: job.createdAt.toISOString() };
      } catch (error) {
        await creditsService.release(holdId);
        throw error;
      }
    },

    async getJob(user: UserContext, id: string) {
      const job = await repo.findJobForUser(id, user.id);
      if (!job) throw notFound('Data Hub job not found', 'datahub_job_not_found');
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
      };
    },

    async listArtifacts(user: UserContext, limit = 20) {
      const artifacts = await repo.listArtifacts(user.id, Math.min(limit, 100));
      return { items: await Promise.all(artifacts.map(artifactView)) };
    },

    async processExtract(task: DataHubExtractTask) {
      const claimed = await repo.markJobRunning(task.jobId);
      if (claimed.count === 0) return;
      const job = await repo.findJobForProcessing(task.jobId);
      if (!job) return;
      try {
        const protocol = job.dataSourceEndpoint.protocol;
        let content: Buffer;
        let storagePath: string;
        let contentType: string;
        let format: 'GEOJSON' | 'ZIP';
        if (protocol === 'HTTP') {
          content = await createHttpZipConnector(job.dataSourceEndpoint.url).download();
          format = 'ZIP';
          contentType = 'application/zip';
          const sha = createHash('sha256').update(content).digest('hex');
          storagePath = `datahub/${job.userId}/${job.id}/v1-${sha.slice(0, 12)}.zip`;
          await storage.put(storagePath, content, contentType);
          const artifact = await repo.completeJob({
            jobId: job.id,
            userId: job.userId,
            storagePath,
            sizeBytes: BigInt(content.byteLength),
            sha256: sha,
            expiresAt: new Date(Date.now() + deps.artifactTtlSeconds * 1000),
            format,
          });
          if (!artifact) throw jobCancelled();
        } else {
          const bbox = validateBbox(job.bbox as number[]);
          const geojson = await createWfsConnector(job.dataSourceEndpoint.url).extract({ typeName: task.typeName, bbox });
          content = Buffer.from(JSON.stringify(geojson));
          if (content.byteLength > MAX_ARTIFACT_BYTES) throw payloadTooLarge('Data Hub artifact exceeds 2 GiB', 'artifact_too_large');
          format = 'GEOJSON';
          contentType = 'application/geo+json';
          const sha256 = createHash('sha256').update(content).digest('hex');
          storagePath = `datahub/${job.userId}/${job.id}/v1-${sha256.slice(0, 12)}.geojson`;
          await storage.put(storagePath, content, contentType);
          const artifact = await repo.completeJob({
            jobId: job.id,
            userId: job.userId,
            storagePath,
            sizeBytes: BigInt(content.byteLength),
            sha256,
            expiresAt: new Date(Date.now() + deps.artifactTtlSeconds * 1000),
            format,
          });
          if (!artifact) throw jobCancelled();
        }
        const creditsPerMib = await toolCredits('datahub_extract', DEFAULT_EXTRACT_CREDITS_PER_MIB);
        if (job.creditHoldId) await creditsService.settle(job.creditHoldId, creditsForArtifact(content.byteLength, creditsPerMib));
        await deps.onExtractSettled?.({ id: job.id, discoveryRunId: job.discoveryRunId ?? null, status: 'SUCCEEDED' });
      } catch (error) {
        if (job.creditHoldId) await creditsService.release(job.creditHoldId);
        await repo.failJob(job.id, (error as Error).message);
        await deps.onExtractSettled?.({ id: job.id, discoveryRunId: job.discoveryRunId ?? null, status: 'FAILED' });
      }
    },

    async download(path: string, expires: number, token: string) {
      if (!storage.verifyLocalToken?.(path, expires, token)) {
        throw forbidden('Invalid or expired artifact URL', 'invalid_artifact_url');
      }
      const own = await repo.findArtifactByPath(path);
      const artifact = own
        ? { expiresAt: own.expiresAt, contentType: formatContentType(own.format) }
        : await resolveArtifact(deps.artifactResolvers ?? [], path);
      if (!artifact || artifact.expiresAt.getTime() <= Date.now()) {
        throw notFound('Artifact not found or expired', 'artifact_not_found');
      }
      return {
        content: storage.readStream ? storage.readStream(path) : await storage.read(path),
        contentType: artifact.contentType,
        fileName: artifact.fileName,
      };
    },
  };
}

export type DataHubService = ReturnType<typeof createDataHubService>;
