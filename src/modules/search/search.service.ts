import { randomUUID } from 'node:crypto';
import { badGateway, forbidden } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { CreditsService } from '../credits/credits.service.js';
import type { EventsService } from '../events/events.service.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { PricingRepository } from '../pricing/pricing.repository.js';
import type { AgentsService } from '../agents/agents.service.js';
import { authorizeManagedTool, type ManagedToolContext } from '../agents/agents.tool-policy.js';
import type { WebSearchProvider } from './search.provider.js';

// Fallbacks if the seeded ToolPrice row is missing; the seed keeps these in sync with
// docs/pricing/strata-pricing-catalog.csv.
const DEFAULT_WEB_SEARCH_CREDITS = 2;
const DEFAULT_CATALOG_SEARCH_CREDITS = 1;

export interface CatalogSearchItemResult {
  title: string;
  url: string;
  snippet: string;
  sourceHost: string;
  trustLevel: 'official' | 'known_catalog' | 'unknown';
  format?: string;
  license?: string;
  attribution?: string;
  serviceUri?: string;
  sourceId?: string;
  endpointId?: string;
  catalogRecordId?: string;
  typeName?: string;
  registryFirst?: boolean;
  reason: string;
  publishedAt?: string;
}

export interface CatalogSearchResult {
  tool: 'catalog_search';
  items: CatalogSearchItemResult[];
  creditsCharged: number;
}

export function createSearchService(deps: {
  provider: WebSearchProvider;
  featureFlagsService: FeatureFlagsService;
  creditsService: CreditsService;
  eventsService: EventsService;
  pricingRepo: Pick<PricingRepository, 'findToolPrice'>;
  auditService?: Pick<AgentsService, 'authorizeGatewayRequest'>;
  dataHubSearch?: (
    user: UserContext,
    input: { query: string; limit?: number; trustedOnly?: boolean; territory?: string; bbox?: number[] } & ManagedToolContext,
  ) => Promise<CatalogSearchResult>;
}) {
  const { provider, featureFlagsService, creditsService, eventsService, pricingRepo } = deps;

  async function toolCredits(toolName: string, fallback: number): Promise<number> {
    const price = await pricingRepo.findToolPrice(toolName);
    return price?.credits ?? fallback;
  }

  const trustedHosts = [
    'data.europa.eu',
    'catalog.data.gov',
    'dati.gov.it',
    'geodati.gov.it',
    'inspire-geoportal.ec.europa.eu',
    'earthdata.nasa.gov',
    'copernicus.eu',
    'gadm.org',
    'naturalearthdata.com',
    'overpass-api.de',
  ];

  function classify(urlText: string) {
    let host = '';
    try {
      host = new URL(urlText).hostname.toLowerCase();
    } catch {
      return { sourceHost: '', trustLevel: 'unknown' as const, reason: 'URL is not parseable as an HTTPS catalog result.' };
    }

    const matched = trustedHosts.find((candidate) => host === candidate || host.endsWith(`.${candidate}`));
    if (!matched) return { sourceHost: host, trustLevel: 'unknown' as const, reason: 'Source host is not in the Strata trusted catalog allowlist.' };
    const official = /\.(gov|gouv|europa)\./u.test(host) || host.endsWith('.gov') || host.endsWith('.gov.it') || host.endsWith('.europa.eu');
    return {
      sourceHost: host,
      trustLevel: official ? ('official' as const) : ('known_catalog' as const),
      reason: `Source host matches trusted catalog allowlist entry ${matched}.`,
    };
  }

  function inferFormat(urlText: string, snippet: string): string | undefined {
    const text = `${urlText} ${snippet}`.toLowerCase();
    if (text.includes('geojson')) return 'GeoJSON';
    if (text.includes('shp') || text.includes('shapefile')) return 'Shapefile';
    if (text.includes('gpkg') || text.includes('geopackage')) return 'GeoPackage';
    if (text.includes('wfs')) return 'WFS';
    if (text.includes('wms')) return 'WMS';
    if (text.includes('stac')) return 'STAC';
    if (text.includes('ckan')) return 'CKAN';
    if (text.includes('arcgis')) return 'ArcGIS REST';
    return undefined;
  }

  /** Charges flat credits around a provider search: hold → search → settle, release on failure. */
  async function meteredSearch(user: UserContext, toolName: string, credits: number, query: { query: string; limit?: number }) {
    const accountId = await creditsService.resolveAccountId(user.id);
    const holdId = await creditsService.hold(accountId, credits, {
      refType: 'tool_request',
      refId: randomUUID(),
    });

    let result;
    try {
      result = await provider.search(query);
    } catch (error) {
      await creditsService.release(holdId);
      throw badGateway(`Web search failed: ${(error as Error).message}`, 'search_failed');
    }
    await creditsService.settle(holdId, credits);

    await eventsService.ingest(user, [
      { type: 'tool_request', toolName, metadata: { creditsCharged: credits } },
    ]);
    return result;
  }

  return {
    async webSearch(user: UserContext, input: { query: string; limit?: number } & ManagedToolContext) {
      const features = await featureFlagsService.getFeatures(user.tier);
      if (!features.allowedTools.includes('web_search')) {
        throw forbidden(`Tool web_search is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      await authorizeManagedTool(deps.auditService, user, 'web_search', input);
      const credits = await toolCredits('web_search', DEFAULT_WEB_SEARCH_CREDITS);
      const result = await meteredSearch(user, 'web_search', credits, { query: input.query, limit: input.limit });
      return {
        tool: 'web_search' as const,
        items: result.items.map((item) => ({
          title: item.title,
          url: item.url,
          snippet: item.snippet,
          publishedAt: item.publishedAt,
        })),
        creditsCharged: credits,
      };
    },

    async catalogSearch(user: UserContext, input: { query: string; limit?: number; trustedOnly?: boolean; territory?: string; bbox?: number[] } & ManagedToolContext) {
      if (deps.dataHubSearch) {
        return deps.dataHubSearch(user, input);
      }
      const features = await featureFlagsService.getFeatures(user.tier);
      if (!features.allowedTools.includes('catalog_search')) {
        throw forbidden(`Tool catalog_search is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      await authorizeManagedTool(deps.auditService, user, 'catalog_search', input);
      const trustedOnly = input.trustedOnly ?? true;
      const credits = await toolCredits('catalog_search', DEFAULT_CATALOG_SEARCH_CREDITS);
      const result = await meteredSearch(user, 'catalog_search', credits, {
        query: `${input.query} GIS data catalog layer download`,
        limit: input.limit,
      });
      const items = result.items
        .map((item) => {
          const source = classify(item.url);
          return {
            title: item.title,
            url: item.url,
            snippet: item.snippet,
            sourceHost: source.sourceHost,
            trustLevel: source.trustLevel,
            format: inferFormat(item.url, item.snippet),
            reason: source.reason,
            publishedAt: item.publishedAt,
          };
        })
        .filter((item) => !trustedOnly || item.trustLevel !== 'unknown');
      return { tool: 'catalog_search' as const, items, creditsCharged: credits };
    },
  };
}

export type SearchService = ReturnType<typeof createSearchService>;
