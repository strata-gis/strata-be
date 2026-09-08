import { openPublicStream, publicMetadata } from '../../core/public-http.js';
import { parseWfsTypeNames } from '../datahub/connectors/catalog-harvest.js';
import { parseWmsLayers } from '../datahub/connectors/catalog-wms.js';
import type { DiscoveryCandidate } from './discovery.candidates.js';

export function createCandidateVerifier(options: { localTest?: boolean; signal?: AbortSignal } = {}) {
  const capabilities = new Map<string, Promise<Array<{ externalId: string }>>>();
  async function protocol(candidate: DiscoveryCandidate) {
    const d = candidate.distribution;
    if (d.access === 'authentication_required') return false;
    if (options.localTest && d.url.startsWith('local-test://')) return true;
    if (d.protocol === 'WFS' || d.protocol === 'WMS') {
      if (!d.typeName) return false;
      const target = new URL(d.url);
      target.searchParams.set('service', d.protocol); target.searchParams.set('request', 'GetCapabilities');
      const key = target.href;
      if (!capabilities.has(key)) capabilities.set(key, publicMetadata(key, { signal: options.signal }).then((result) => {
        if (result.status !== 200) throw new Error(`Capabilities HTTP ${result.status}`);
        return d.protocol === 'WFS' ? parseWfsTypeNames(result.text, d.url) : parseWmsLayers(result.text, d.url);
      }));
      return (await capabilities.get(key))?.some((record) => record.externalId === d.typeName) ?? false;
    }
    if (d.protocol !== 'HTTP') return false;
    const response = await openPublicStream(d.url, { method: 'HEAD', signal: options.signal });
    try {
      const contentType = response.headers['content-type'] ?? '';
      const size = Number(response.headers['content-length']);
      if (size > 0 && Number.isSafeInteger(size)) candidate.estimatedBytes = size;
      // HTML landing pages do not establish a file distribution even if the URL has a .zip suffix.
      const geoJson = /geojson|geo\+json/iu.test(d.format ?? '') && /application\/json/iu.test(contentType);
      return response.statusCode === 200 && (geoJson || /application\/(zip|x-zip-compressed|geo\+json|geopackage\+sqlite3|octet-stream)|image\/tiff/iu.test(contentType));
    } finally { response.destroy(); }
  }
  return async (candidate: DiscoveryCandidate): Promise<DiscoveryCandidate> => {
    let passed = false;
    let reason = candidate.distribution.access === 'authentication_required' ? 'Distribution requires provider authentication' : 'Distribution unavailable or not a supported GIS resource';
    try { passed = await protocol(candidate); if (passed) reason = 'Distribution protocol verified'; }
    catch (error) { reason = `Verification failed: ${(error as Error).message}`; }
    candidate.checks = candidate.checks.filter((c) => c.id !== 'protocol').concat({ id: 'protocol', passed, reason, level: 'L0', evidence: candidate.distribution.url });
    const authorized = ['publisher', 'license', 'freshness'].every((id) => candidate.checks.some((check) => check.id === id && check.passed === true));
    candidate.modes = passed && authorized ? candidate.distribution.protocol === 'WFS' ? ['file', 'service']
      : candidate.distribution.protocol === 'WMS' ? ['service'] : ['file'] : ['reference'];
    return candidate;
  };
}
