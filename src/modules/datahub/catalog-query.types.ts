import { createHash } from 'node:crypto';
export interface CatalogQueryScope { userId: string; workspaceId?: string | null; profileId: string; profileVersion: number; requirements?: string[] }
export interface CatalogPageRequest { url: string; method?: 'GET' | 'POST'; body?: Record<string, unknown>; pending?: CatalogPageRequest[] }
export interface CatalogQueryInput extends CatalogQueryScope {
  endpointId: string; endpointUrl: string; endpointVersion?: string | null; protocol: string;
  bbox?: number[]; datasetQuery?: string; collections?: string[];
}
export function catalogQueryKey(input: CatalogQueryInput) {
  return createHash('sha256').update(JSON.stringify({ user: input.userId, workspace: input.workspaceId ?? null,
    endpoint: input.endpointId, url: input.endpointUrl, version: input.endpointVersion ?? null,
    protocol: input.protocol, bbox: input.bbox ?? null, query: input.datasetQuery ?? '',
    collections: [...(input.collections ?? ['auto'])].sort(), profile: input.profileId, profileVersion: input.profileVersion,
    requirements: [...(input.requirements ?? [])].sort(),
    normalizer: 'catalog-normalizer/2' })).digest('hex');
}
