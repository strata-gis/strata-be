import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAppError } from '../../core/errors.js';
import type { DiscoveryDeps } from './discovery.dependencies.js';
import type { DiscoveryBrief } from './discovery.intent.js';
import { object } from '../datahub/connectors/catalog.types.js';
import { profileFor } from './discovery.profiles.js';
import { coverageFor, type DiscoveryCandidate } from './discovery.candidates.js';
import type { SelectionItem, DiscoveryPriceSnapshot } from './discovery.requests.repository.js';
import { createCandidateVerifier } from './discovery.verify.js';
import { acquireWithRetry } from './discovery.acquire.js';
import { storeAcquisition, cleanupRunObjects, kitManifest, type CandidateResult } from './discovery.acquisition-results.js';
import { MAX_KIT_BYTES, storeFile, verifiedStream } from './discovery.streams.js';
import { writeCheckedKit } from './discovery.zip.js';
import { assessEligibility } from './discovery.assessment.js';
import { verifyObservedExtents } from './discovery.observed-extent.js';

export function createSelectedExecution(deps: DiscoveryDeps) {
  return async (runId: string, stepId: string, token: string) => {
    const run = await deps.repo.findRunForProcessing(runId);
    if (!run?.planId) return;
    const brief = run.brief as unknown as DiscoveryBrief;
    const metadata = object(run.metadata);
    const candidates = metadata.candidates as Array<DiscoveryCandidate & { id: string }>;
    const prices = metadata.prices as DiscoveryPriceSnapshot;
    const selections = run.selection as unknown as SelectionItem[];
    const results: CandidateResult[] = [];
    const scratchRoot = deps.scratchPath ?? tmpdir();
    await mkdir(scratchRoot, { recursive: true });
    const directory = await mkdtemp(join(scratchRoot, 'strata-discovery-'));
    const controller = new AbortController();
    const monitor = setInterval(() => {
      void deps.repo.findRunForProcessing(runId).then((current) => {
        if (current?.cancelRequested || (current?.deadline && current.deadline < new Date())) controller.abort(new Error('Acquisition cancelled or expired'));
      }).catch(() => undefined);
    }, 3000);
    const worker = { id: stepId, token };
    let delivered = false;
    let terminal = false;
    try {
      for (const selection of selections) {
        const candidate = candidates.find((c) => c.id === selection.candidateId)!;
        const op = await deps.repo.beginRunOperation(runId, stepId, token, `acquire:${candidate.key}`, 'acquisition', selection);
        if (['SUCCEEDED', 'FAILED'].includes(op.status)) { results.push(op.output as unknown as CandidateResult); continue; }
        const result: CandidateResult = { candidateId: candidate.id, key: candidate.key, title: candidate.title, mode: selection.mode,
          status: 'FAILED', files: [], inspections: [], transferredBytes: 0, creditsCharged: 0, acquiredAt: new Date().toISOString(), issues: [] };
        const local = join(directory, candidate.key);
        try {
          const verified = await createCandidateVerifier({ localTest: deps.localTest, signal: controller.signal, inspectContent: false })(structuredClone(candidate));
          if (!verified.modes.includes(selection.mode)) throw new Error('Selected distribution is no longer available');
          if (selection.mode === 'file' && verified.distribution.protocol === 'HTTP' && verified.content?.status !== 'identified'
            && !selection.allowUnverifiedContent) throw new Error('Unverified content was not authorized');
          const acquired = await acquireWithRetry(candidate, selection, local, brief.bbox!, controller.signal, deps.localTest, result);
          result.inspections = acquired.inspections;
          await verifyObservedExtents(acquired.inspections, brief.bbox!, controller.signal);
          const existingBytes = results.flatMap((r) => r.files).reduce((n, f) => n + f.sizeBytes + Buffer.byteLength(f.name) * 2 + 128, 0);
          const addedBytes = acquired.files.reduce((n, f) => n + f.sizeBytes + Buffer.byteLength(`layers/${candidate.key}/${f.name}`) * 2 + 128, 0);
          if (existingBytes + addedBytes > MAX_KIT_BYTES - 2_097_152) throw new Error('Candidate exceeds remaining whole-kit byte budget');
          const charge = selection.mode === 'service' ? 0 : Math.ceil(acquired.transferredBytes / 1_048_576) * prices.datahub_extract;
          if (charge > selection.maxCredits) throw new Error('Candidate exceeds authorized credit budget');
          result.files = await storeAcquisition(deps, runId, acquired, candidate);
          result.inspections = acquired.inspections; result.transferredBytes = acquired.transferredBytes;
          result.creditsCharged = charge; result.acquiredAt = acquired.acquiredAt; result.originalSha256 = acquired.originalSha256;
          result.wfs = acquired.wfs;
          if (acquired.wfs?.envelopeOnlyFeatures) result.issues.push(`${acquired.wfs.envelopeOnlyFeatures} features match the reprojected native BBOX envelope outside the original geographic rectangle; no clipping performed`);
          result.status = acquired.truncated ? 'PARTIAL' : 'SUCCEEDED';
          result.content = { kind: selection.mode === 'service' ? 'service' : result.content?.hasUnlinkedTables ? 'mixed' : acquired.inspections.every((i) => i.kind === 'vector') ? 'vector'
            : acquired.inspections.every((i) => i.kind === 'raster') ? 'raster' : 'mixed', status: 'identified', bytesRead: acquired.transferredBytes,
            hasUnlinkedTables: result.content?.hasUnlinkedTables,
            reason: selection.mode === 'service' ? 'Capabilities checked; desktop validation pending' : result.content?.hasUnlinkedTables
              ? 'GIS files passed GDAL; accompanying tables require a geographic join and do not establish thematic coverage' : 'Full archive and GDAL inspection passed' };
          result.verifiedCandidate = assessEligibility({ ...verified, content: result.content, modes: [selection.mode] });
          if (acquired.truncated) result.issues.push('WFS feature cap reached; extraction incomplete');
        } catch (error) {
          if (isAppError(error) && error.code === 'discovery_lease_lost') throw error;
          if (controller.signal.aborted) result.status = 'CANCELLED';
          result.issues.push(String(error));
        } finally { await rm(local, { recursive: true, force: true }); }
        await deps.repo.finishAcquisition(op.id, result, result.creditsCharged, worker, result.status === 'FAILED' ? result.issues.join('; ') : undefined);
        results.push(result);
        await deps.repo.updateRunProgress(runId, token, { ...metadata, results });
      }
      const profile = profileFor(brief.workflow, brief.profile)!;
      const usable = results.filter((r) => r.status === 'SUCCEEDED' || r.status === 'PARTIAL');
      const complete = results.filter((r) => r.status === 'SUCCEEDED').map((r) => r.verifiedCandidate ?? candidates.find((c) => c.id === r.candidateId)!);
      const coverage = coverageFor(profile, complete);
      if (!usable.length) throw new Error('No selected candidate could be delivered');
      const packaging = await deps.repo.beginRunOperation(runId, stepId, token, 'package', 'packaging', { candidateIds: usable.map((r) => r.candidateId) });
      const manifest = kitManifest(brief, profile, candidates, results, coverage);
      let artifact = packaging.output as unknown as { storagePath: string; sha256: string; sizeBytes: number; expiresAt: string } | null;
      if (packaging.status !== 'SUCCEEDED' || !artifact) {
        const kitPath = join(directory, 'kit.zip');
        if (!deps.storage.readStream) throw new Error('Streaming storage is required');
        const files = usable.flatMap((r) => r.files).map((f) => ({ name: f.name, sizeBytes: f.sizeBytes,
          open: () => verifiedStream(deps.storage.readStream!(f.storagePath), f) }));
        const written = await writeCheckedKit(kitPath, files, manifest);
        const storagePath = `discovery/${run.id}/kit-${written.sha256}.zip`;
        const expiresAt = new Date(Date.now() + deps.artifactTtlSeconds * 1000);
        await deps.repo.registerObject({ path: storagePath, runId, kind: 'kit', ...written, expiresAt });
        await storeFile(deps.storage, kitPath, storagePath, written.sha256, 'application/zip');
        artifact = { storagePath, ...written, expiresAt: expiresAt.toISOString() };
        await deps.repo.finishAcquisition(packaging.id, artifact, 0, worker);
      }
      const published = await deps.repo.publishSelectedRun(runId, { ...artifact, expiresAt: new Date(artifact.expiresAt),
        status: results.every((r) => r.status === 'SUCCEEDED') ? 'SUCCEEDED' : 'PARTIAL', metadata: { ...metadata, coverage, results, manifest } }, worker);
      terminal = true; delivered = published.status === 'SUCCEEDED' || published.status === 'PARTIAL';
    } catch (error) {
      if (isAppError(error) && error.code === 'discovery_lease_lost') throw error;
      await deps.repo.publishSelectedRun(runId, { status: 'FAILED', error: String(error), metadata: { ...metadata, results, coverage: coverageFor(profileFor(brief.workflow, brief.profile)!, []) } }, worker);
      terminal = true;
    } finally {
      clearInterval(monitor); controller.abort();
      await rm(directory, { recursive: true, force: true });
      if (terminal) await cleanupRunObjects(deps, runId, delivered).catch(() => undefined); // Durable object retention retries failed deletions.
    }
  };
}
