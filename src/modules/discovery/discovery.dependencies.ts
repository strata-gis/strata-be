import type { TaskQueue } from '../../core/tasks.js';
import type { UserContext } from '../auth/auth.types.js';
import type { AgentsService } from '../agents/agents.service.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { PricingRepository } from '../pricing/pricing.repository.js';
import type { ArtifactStorage } from '../datahub/artifact-storage.js';
import type { DataHubRepository } from '../datahub/datahub.repository.js';
import type { HarvestService } from '../datahub/harvest.service.js';
import type { IntentCompleter } from './discovery.intent.js';
import type { DiscoveryRepository } from './discovery.repository.js';

export type DiscoveryDeps = {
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
};
