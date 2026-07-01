import { forbidden } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { WebSearchProvider } from './search.provider.js';

export function createSearchService(deps: { provider: WebSearchProvider; featureFlagsService: FeatureFlagsService }) {
  const { provider, featureFlagsService } = deps;

  return {
    async webSearch(user: UserContext, input: { query: string; limit?: number }) {
      const features = await featureFlagsService.getFeatures(user.tier);
      if (!features.allowedTools.includes('web_search')) {
        throw forbidden(`Tool web_search is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      const result = await provider.search({ query: input.query, limit: input.limit });
      return {
        tool: 'web_search' as const,
        items: result.items.map((item) => ({
          title: item.title,
          url: item.url,
          snippet: item.snippet,
          publishedAt: item.publishedAt,
        })),
      };
    },
  };
}

export type SearchService = ReturnType<typeof createSearchService>;
