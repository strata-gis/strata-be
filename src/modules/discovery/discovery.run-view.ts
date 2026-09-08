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

export function createRunView(deps: DiscoveryDeps) {
  return {
    async getRun(user: UserContext, id: string) {
      const run = await deps.repo.findRunForUser(id, user.id);
      if (!run) throw notFound('Discovery run not found', 'discovery_run_not_found');
      const brief = assertCompleteBrief(run.brief);
      const layers = run.childJobs.map((job) => ({
        title: job.catalogRecord?.title ?? job.dataSourceEndpoint.dataSource.name,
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
    }
  }.getRun;
}
