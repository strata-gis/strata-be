import { randomUUID } from 'node:crypto';
import { badGateway, badRequest, forbidden } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { PricingRepository } from '../pricing/pricing.repository.js';
import type { AgentsService } from '../agents/agents.service.js';
import { authorizeManagedTool, type ManagedToolContext } from '../agents/agents.tool-policy.js';
import type { WebFetchProvider } from './fetch.provider.js';

// Fallback if the seeded ToolPrice row is missing; the seed keeps this in sync with
// docs/pricing/strata-pricing-catalog.csv.
const DEFAULT_WEB_FETCH_CREDITS = 3;
const DEFAULT_MAX_TOKENS = 4000;
// Rough chars-per-token heuristic; exact tokenization is model-specific and not worth the cost here.
const CHARS_PER_TOKEN = 4;

export function createFetchService(deps: {
  provider: WebFetchProvider;
  featureFlagsService: FeatureFlagsService;
  creditsService: CreditsService;
  eventsService: EventsService;
  pricingRepo: Pick<PricingRepository, 'findToolPrice'>;
  auditService?: Pick<AgentsService, 'authorizeGatewayRequest'>;
}) {
  const { provider, featureFlagsService, creditsService, eventsService, pricingRepo } = deps;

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
    async webFetch(user: UserContext, input: { url: string; maxTokens?: number } & ManagedToolContext) {
      const features = await featureFlagsService.getFeatures(user.tier);
      if (!features.allowedTools.includes('web_fetch')) {
        throw forbidden(`Tool web_fetch is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      await authorizeManagedTool(deps.auditService, user, 'web_fetch', input);
      const url = parseHttpUrl(input.url);
      const toolPrice = await pricingRepo.findToolPrice('web_fetch');
      const credits = toolPrice?.credits ?? DEFAULT_WEB_FETCH_CREDITS;

      const accountId = await creditsService.resolveAccountId(user.id);
      const holdId = await creditsService.hold(accountId, credits, {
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
      await creditsService.settle(holdId, credits);

      const maxChars = (input.maxTokens ?? DEFAULT_MAX_TOKENS) * CHARS_PER_TOKEN;
      const truncated = page.content.length > maxChars;

      await eventsService.ingest(user, [
        {
          type: 'tool_request',
          toolName: 'web_fetch',
          metadata: { creditsCharged: credits, truncated },
        },
      ]);

      return {
        tool: 'web_fetch' as const,
        url: url.toString(),
        title: page.title,
        content: truncated ? page.content.slice(0, maxChars) : page.content,
        truncated,
        creditsCharged: credits,
      };
    },
  };
}

export type FetchService = ReturnType<typeof createFetchService>;
