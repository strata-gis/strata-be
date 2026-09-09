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

import type { DiscoveryDeps } from './discovery.dependencies.js';

export function createDiscoveryExecution(deps: DiscoveryDeps) {
  async function toolCredits(name: string, fallback: number) { return (await deps.pricingRepo.findToolPrice(name))?.credits ?? fallback; }
  const DEFAULT_EXTRACT_CREDITS_PER_MIB = 1;
  return {
    async processPack(task: { runId: string }) {
      const claimed = await deps.repo.markRunning(task.runId);
      if (claimed.count === 0) return;
      const run = await deps.repo.findRunForProcessing(task.runId);
      if (!run) return;
      try {
        const brief = assertCompleteBrief(run.brief);
        const query = scoutQuery(brief);
        let sources = await deps.dataHubRepo.findSourceMatches(query.query, 12, {
          territory: query.territory,
          kinds: query.kinds, discovery: true, bbox: brief.bbox, trustedOnly: brief.trustedOnly,
        });
        for (const source of sources) {
          for (const endpoint of source.endpoints.filter((item) => ['WFS', 'CSW', 'CKAN', 'STAC'].includes(item.protocol))) {
            if (deps.harvestService) await deps.harvestService.processHarvest({ endpointId: endpoint.id, query: query.query });
          }
        }
        sources = await deps.dataHubRepo.findSourceMatches(query.query, 12, {
          territory: query.territory, kinds: query.kinds, discovery: true, bbox: brief.bbox, trustedOnly: brief.trustedOnly,
        });
        const layers = selectScoutLayers(brief, sources);
        if (layers.length === 0) throw badRequest('No trusted extractable sources matched the brief', 'discovery_no_sources');
        const bbox = validateBbox(brief.bbox ?? []);
        const dispatches = [];
        for (const layer of layers) {
          const job = await deps.dataHubRepo.createJob({
            userId: run.userId,
            endpointId: layer.endpointId,
            catalogRecordId: layer.catalogRecordId,
            bbox,
            format: layer.format === 'zip' ? 'ZIP' : 'GEOJSON',
            discoveryRunId: run.id,
          });
          dispatches.push({
            kind: 'datahub-extract' as const,
            payload: { jobId: job.id, typeName: layer.typeName },
            taskId: `datahub-extract-${job.id}`,
          });
        }
        await deps.repo.closePlanning(run.id, dispatches.length);
        for (const dispatch of dispatches) await deps.taskQueue.enqueue(dispatch);
      } catch (error) {
        if (run.creditHoldId) await deps.creditsService.release(run.creditHoldId);
        await deps.repo.failRun(run.id, (error as Error).message);
      }
    },

    async onExtractSettled(job: { discoveryRunId: string | null }) {
      if (!job.discoveryRunId) return;
      const run = await deps.repo.findRunForProcessing(job.discoveryRunId);
      if (!run || run.status !== 'RUNNING' || !run.planningComplete || run.childJobs.length !== run.expectedJobs) return;
      const pending = run.childJobs.filter((child) => child.status === 'QUEUED' || child.status === 'RUNNING');
      if (pending.length > 0) return;
      const failed = run.childJobs.filter((child) => child.status === 'FAILED');
      if (failed.length > 0 || run.childJobs.length === 0) {
        if (run.creditHoldId) await deps.creditsService.release(run.creditHoldId);
        await deps.repo.failRun(run.id, failed[0]?.error ?? 'Discovery extracts failed');
        return;
      }
      if ((await deps.repo.claimPackaging(run.id)).count === 0) return;
      const brief = assertCompleteBrief(run.brief);
      const kitLayers = [];
      for (const child of run.childJobs) {
        const artifact = child.artifacts[0];
        if (!artifact) continue;
        kitLayers.push({
          datasetId: child.catalogRecordId ?? child.id,
          title: child.catalogRecord?.title ?? child.dataSourceEndpoint.dataSource.name,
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
      await deps.repo.registerObject({ path: storagePath, runId: run.id, kind: 'kit', sha256, sizeBytes: zip.byteLength, expiresAt });
      await deps.storage.put(storagePath, zip, 'application/zip');
      if (run.creditHoldId) {
        const creditsPerMib = await toolCredits('datahub_extract', DEFAULT_EXTRACT_CREDITS_PER_MIB);
        const charged = Math.max(creditsPerMib, Math.ceil(zip.byteLength / (1024 * 1024)) * creditsPerMib);
        await deps.creditsService.settle(run.creditHoldId, charged);
      }
      await deps.repo.completeRun({
        id: run.id,
        storagePath,
        sizeBytes: BigInt(zip.byteLength),
        sha256,
        expiresAt,
        metadata: toJsonValue({ layerCount: kitLayers.length }),
      });

    },

    async findArtifact(path: string) {
      const run = await deps.repo.findByStoragePath(path);
      if (!run?.storagePath || !run.expiresAt) return null;
      return { storagePath: run.storagePath, expiresAt: run.expiresAt, format: 'ZIP' as const };
    },
  };
}
