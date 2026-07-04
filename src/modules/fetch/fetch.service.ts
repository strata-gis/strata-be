import { randomUUID } from 'node:crypto';
import { badGateway, badRequest, forbidden } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { WebFetchProvider } from './fetch.provider.js';

// Provisional flat per-call price; final tool pricing is tracked in issue #18.
const WEB_FETCH_CREDITS = 2;
const DEFAULT_MAX_TOKENS = 4000;
// Rough chars-per-token heuristic; exact tokenization is model-specific and not worth the cost here.
const CHARS_PER_TOKEN = 4;

export function createFetchService(deps: {
  provider: WebFetchProvider;
  featureFlagsService: FeatureFlagsService;
  creditsService: CreditsService;
  eventsService: EventsService;
}) {
  const { provider, featureFlagsService, creditsService, eventsService } = deps;

  function parseHttpUrl(urlText: string): URL {
    let url: URL;
    try {
      url = new URL(urlText);
    } catch {
      throw badRequest('URL is not parseable', 'invalid_url');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw badRequest('Only http(s) URLs can be fetched', 'invalid_url');
    }
    return url;
  }

  return {
    async webFetch(user: UserContext, input: { url: string; maxTokens?: number }) {
      const features = await featureFlagsService.getFeatures(user.tier);
      if (!features.allowedTools.includes('web_fetch')) {
        throw forbidden(`Tool web_fetch is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      const url = parseHttpUrl(input.url);

      const accountId = await creditsService.resolveAccountId(user.id);
      const holdId = await creditsService.hold(accountId, WEB_FETCH_CREDITS, {
        refType: 'tool_request',
        refId: randomUUID(),
      });

      let page;
      try {
        page = await provider.fetchPage({ url: url.toString() });
      } catch (error) {
        await creditsService.release(holdId);
        throw badGateway(`Web fetch failed: ${(error as Error).message}`, 'fetch_failed');
      }
      await creditsService.settle(holdId, WEB_FETCH_CREDITS);

      const maxChars = (input.maxTokens ?? DEFAULT_MAX_TOKENS) * CHARS_PER_TOKEN;
      const truncated = page.content.length > maxChars;

      await eventsService.ingest(user, [
        {
          type: 'tool_request',
          toolName: 'web_fetch',
          metadata: { creditsCharged: WEB_FETCH_CREDITS, truncated },
        },
      ]);

      return {
        tool: 'web_fetch' as const,
        url: url.toString(),
        title: page.title,
        content: truncated ? page.content.slice(0, maxChars) : page.content,
        truncated,
        creditsCharged: WEB_FETCH_CREDITS,
      };
    },
  };
}

export type FetchService = ReturnType<typeof createFetchService>;
