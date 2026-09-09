import { discoveryDecision } from './discovery.decision.js';
import { notFound } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import { object } from '../datahub/connectors/catalog.types.js';
import type { DiscoveryBrief } from './discovery.intent.js';
import type { DiscoveryDeps } from './discovery.dependencies.js';

export function createRunView(deps: DiscoveryDeps) {
  return {
    async getRun(user: UserContext, id: string) {
      const run = await deps.repo.findRunForUser(id, user.id);
      if (!run) throw notFound('Discovery run not found', 'discovery_run_not_found');
      const brief = run.brief as unknown as DiscoveryBrief;
      const metadata = object(run.metadata);
      const layers = run.childJobs.map((job) => ({
        title: job.catalogRecord?.title ?? job.dataSourceEndpoint.dataSource.name,
        trustLevel: job.dataSourceEndpoint.dataSource.trustLevel,
        format: job.format,
        childJobId: job.id,
      }));
      const first = run.childJobs[0];
      const downloadUrl = run.storagePath && run.expiresAt && run.expiresAt > new Date()
        ? await deps.storage.signedUrl(run.storagePath, run.expiresAt)
        : null;
      const plan = run.planId ? await deps.repo.findPlanForUser(run.planId, user.id) : null;
      const snapshot = Array.isArray(metadata.candidates) ? metadata.candidates.map((c) => ({ id: String(object(c).id), data: c })) : [];
      return {
        artifactExpired: Boolean(run.storagePath && run.expiresAt && run.expiresAt <= new Date()),
        decisionCase: plan ? discoveryDecision({ ...plan, version: run.planVersion!, candidates: snapshot }, run) : null,
        id: run.id,
        status: run.status,
        phase: run.phase,
        planId: run.planId,
        planVersion: run.planVersion,
        cancelRequested: run.cancelRequested,
        coverage: object(metadata.coverage),
        projectCoverage: object(metadata.projectCoverage),
        results: Array.isArray(metadata.results) ? metadata.results : [],
        progress: { completed: Array.isArray(metadata.results) ? metadata.results.length : 0, total: Array.isArray(run.selection) ? run.selection.length : run.expectedJobs },
        budget: { maxCredits: run.budgetCredits, creditsUsed: run.spentCredits,
          creditsCharged: ['QUEUED', 'RUNNING'].includes(run.status) ? 0 : run.spentCredits,
          reservedCredits: ['QUEUED', 'RUNNING'].includes(run.status) ? run.budgetCredits : 0 },
        selection: Array.isArray(run.selection) ? run.selection : [],
        desktopValidation: metadata.desktopValidation ?? null,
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
