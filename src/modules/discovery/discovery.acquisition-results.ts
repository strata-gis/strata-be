import type { DiscoveryDeps } from './discovery.dependencies.js';
import type { DiscoveryCandidate } from './discovery.candidates.js';
import type { AcquiredCandidate } from './discovery.acquire.js';
import type { GisInspection } from './discovery.gdal.js';
import { storeFile } from './discovery.streams.js';
import type { ContentAssessment } from './discovery.assessment.js';
export interface StoredFile { name: string; storagePath: string; sha256: string; sizeBytes: number }
export interface CandidateResult {
  candidateId: string; key: string; title: string; mode: 'file' | 'service'; status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'CANCELLED';
  files: StoredFile[]; inspections: GisInspection[]; transferredBytes: number; creditsCharged: number;
  acquiredAt: string; issues: string[]; originalSha256?: string;
  content?: ContentAssessment;
  wfs?: AcquiredCandidate['wfs'];
  verifiedCandidate?: DiscoveryCandidate;
}
export async function storeAcquisition(deps: DiscoveryDeps, runId: string, acquired: AcquiredCandidate, candidate: DiscoveryCandidate) {
  const files: StoredFile[] = [];
  for (const file of acquired.files) {
    const storagePath = `discovery/${runId}/temporary/${candidate.key}/${file.sha256}/${file.name}`;
    await deps.repo.registerObject({ path: storagePath, runId, kind: 'temporary', sha256: file.sha256,
      sizeBytes: file.sizeBytes, expiresAt: new Date(Date.now() + 3 * 60 * 60_000) });
    await storeFile(deps.storage, file.path, storagePath, file.sha256, 'application/octet-stream');
    files.push({ name: `layers/${candidate.key}/${file.name}`, storagePath, sha256: file.sha256, sizeBytes: file.sizeBytes });
  }
  return files;
}
export async function cleanupRunObjects(deps: DiscoveryDeps, runId: string, delivered: boolean) {
  for (const object of await deps.repo.listObjects(runId, delivered ? 'temporary' : undefined)) {
    if (!deps.storage.delete) throw new Error('Artifact deletion is not configured');
    await deps.storage.delete(object.path);
    await deps.repo.markObjectDeleted(object.path);
  }
}
export function kitManifest(brief: unknown, profile: unknown, candidates: Array<DiscoveryCandidate & { id: string }>, results: CandidateResult[], coverage: unknown) {
  const layers = results.filter((r) => r.status === 'SUCCEEDED' || r.status === 'PARTIAL').flatMap<Record<string, unknown>>((result) => {
    const candidate = result.verifiedCandidate ?? candidates.find((c) => c.id === result.candidateId)!;
    const provenance = { sourceId: candidate.sourceId, publisher: candidate.publisher?.name ?? candidate.sourceName, catalog: candidate.sourceName, license: candidate.license,
      attribution: candidate.attribution, distribution: candidate.distribution, acquiredAt: result.acquiredAt,
      originalSha256: result.originalSha256, checks: candidate.checks };
    if (result.mode === 'service') return [{ id: candidate.key, title: candidate.title, mode: 'service',
      protocol: candidate.distribution.protocol, url: candidate.distribution.url, typeName: candidate.distribution.typeName,
      nativeCrs: candidate.distribution.nativeCrs ?? null, provenance, checks: ['capabilities_verified'] }];
    return result.inspections.map((layer, index) => ({ id: `${candidate.key}:${index}`, title: candidate.title, mode: 'file',
      path: `layers/${candidate.key}/${layer.path}`, kind: layer.kind, nativeCrs: layer.nativeCrs, extent: layer.extent,
      featureCount: layer.featureCount, sublayers: layer.layers, provenance, checks: layer.checks }));
  });
  return { schemaVersion: 'strata-discovery/1', brief, profile, coverage, layers,
    files: results.flatMap((r) => r.files).map(({ name: path, sha256, sizeBytes }) => ({ path, sha256, sizeBytes })),
    layerCount: layers.length, rasterClipPerformed: false, reprojectionPerformed: false, desktopValidation: 'pending' };
}
