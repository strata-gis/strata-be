import { forbidden } from '../../core/errors.js';
import type { UserContext } from '../auth/auth.types.js';
import type { FeatureFlagsService } from '../feature-flags/feature-flags.service.js';
import type { WebSearchProvider } from './search.provider.js';

export function createSearchService(deps: { provider: WebSearchProvider; featureFlagsService: FeatureFlagsService }) {
  const { provider, featureFlagsService } = deps;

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

    async catalogSearch(user: UserContext, input: { query: string; limit?: number; trustedOnly?: boolean }) {
      const features = await featureFlagsService.getFeatures(user.tier);
      if (!features.allowedTools.includes('catalog_search')) {
        throw forbidden(`Tool catalog_search is not available for tier ${user.tier}`, 'tool_not_allowed');
      }
      const trustedOnly = input.trustedOnly ?? true;
      const result = await provider.search({ query: `${input.query} GIS data catalog layer download`, limit: input.limit });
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
      return { tool: 'catalog_search' as const, items };
    },
  };
}

export type SearchService = ReturnType<typeof createSearchService>;
