import type { DiscoveryCandidate } from './discovery.candidates.js';

export const VERIFICATION_POLICY = 'discovery-verification/2';
export type ResourceKind = 'vector' | 'raster' | 'service' | 'table' | 'mixed' | 'unknown';
export interface ContentAssessment {
  kind: ResourceKind;
  status: 'identified' | 'unverified' | 'rejected';
  reason: string;
  bytesRead: number;
  hasUnlinkedTables?: boolean;
}
export interface CandidateAssessment {
  verificationPolicy?: string;
  content?: ContentAssessment;
  spatialStatus?: 'covered' | 'partial' | 'incompatible' | 'unknown';
  spatialEvidence?: Array<{ kind: string; value: string; source?: string }>;
  observationPeriod?: { start?: string; end?: string };
  metadataUpdatedAt?: string;
  eligibleRequirementsByMode?: { file: string[]; service: string[] };
}
export function eligibleRequirements(candidate: DiscoveryCandidate, mode: 'file' | 'service'): string[] {
  const checked = ['publisher', 'license', 'coverage', 'protocol', 'freshness'].every(
    (id) => candidate.checks.some((check) => check.id === id && check.passed === true));
  if (!checked || !candidate.modes.includes(mode) || candidate.spatialStatus === 'incompatible') return [];
  if (mode === 'file' && candidate.distribution.protocol === 'HTTP' && candidate.content?.status !== 'identified') return [];
  if (candidate.content?.kind === 'table' || candidate.content?.status === 'rejected' || candidate.content?.hasUnlinkedTables) return [];
  return candidate.requirements;
}
export function refreshEligibility(candidate: DiscoveryCandidate) {
  candidate.eligibleRequirementsByMode = { file: eligibleRequirements(candidate, 'file'), service: eligibleRequirements(candidate, 'service') };
  return candidate;
}
export function assessEligibility(candidate: DiscoveryCandidate) {
  candidate.verificationPolicy = VERIFICATION_POLICY;
  return refreshEligibility(candidate);
}
