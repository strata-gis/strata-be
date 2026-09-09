import { compareCandidates, stableId, type DiscoveryCandidate } from './discovery.candidates.js';
import type { DiscoveryProfile } from './discovery.profiles.js';

export const PREVIEW_CANDIDATES = 48;
export const MAX_VERIFICATIONS = 144;
export function distributionIdentity(candidate: DiscoveryCandidate) {
  const d = candidate.distribution;
  const url = new URL(d.url);
  url.hash = ''; url.searchParams.sort();
  return stableId(`${url.href}|${d.protocol}|${d.typeName ?? ''}`);
}
export function shortlist(candidates: DiscoveryCandidate[], profile: DiscoveryProfile, limit = PREVIEW_CANDIDATES) {
  const sorted = [...candidates].filter((c) => c.spatialStatus !== 'incompatible').sort(compareCandidates);
  const seen = new Set<string>();
  const unique = sorted.filter((c) => { const key = distributionIdentity(c); if (seen.has(key)) return false; seen.add(key); return true; });
  const chosen = new Map<string, DiscoveryCandidate>();
  const datasets = new Set<string>();
  function add(candidate: DiscoveryCandidate, distinct = true) {
    if (chosen.size >= limit || (distinct && datasets.has(candidate.datasetId))) return;
    chosen.set(candidate.key, candidate); datasets.add(candidate.datasetId);
  }
  for (const requirement of profile.required) {
    let count = 0;
    for (const c of unique.filter((c) => c.requirements.includes(requirement))) {
      if (datasets.has(c.datasetId)) continue;
      add(c); if (++count === 4) break;
    }
  }
  unique.forEach((c) => add(c));
  unique.forEach((c) => add(c, false));
  return [...chosen.values()];
}
