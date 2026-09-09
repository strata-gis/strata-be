import { openPublicStream, publicMetadata } from '../../core/public-http.js';
import { parseWfsTypeNames } from '../datahub/connectors/catalog-harvest.js';
import { parseWmsLayers } from '../datahub/connectors/catalog-wms.js';
import type { DiscoveryCandidate } from './discovery.candidates.js';
import { createContentProbe } from './discovery.content.js';
import { assessEligibility } from './discovery.assessment.js';

export function createCandidateVerifier(options: { localTest?: boolean; signal?: AbortSignal; inspectContent?: boolean; reserve?: (key: string, bytes: number) => Promise<boolean> } = {}) {
  const capabilities = new Map<string, Promise<Array<{ externalId: string }>>>();
  async function protocol(candidate: DiscoveryCandidate) {
    const d = candidate.distribution;
    if (candidate.checks.some((c) => c.id === 'territory_review' && c.passed === false)) return false;
    if (d.access === 'authentication_required') return false;
    if (options.localTest && d.url.startsWith('local-test://')) {
      candidate.content = { kind: d.protocol === 'WMS' ? 'service' : 'vector', status: 'identified', bytesRead: 0, reason: 'Synthetic fixture' };
      return true;
    }
    if (d.protocol === 'WFS' || d.protocol === 'WMS') {
      if (!d.typeName) return false;
      const target = new URL(d.url);
      target.searchParams.set('service', d.protocol); target.searchParams.set('request', 'GetCapabilities');
      const key = target.href;
      if (!capabilities.has(key)) capabilities.set(key, publicMetadata(key, { signal: options.signal }).then((result) => {
        if (result.status !== 200) throw new Error(`Capabilities HTTP ${result.status}`);
        return d.protocol === 'WFS' ? parseWfsTypeNames(result.text, d.url) : parseWmsLayers(result.text, d.url);
      }));
      const found = (await capabilities.get(key))?.some((record) => record.externalId === d.typeName) ?? false;
      candidate.content = { kind: 'service', status: found ? 'identified' : 'rejected', bytesRead: 0, reason: 'Capabilities identifier check' };
      return found;
    }
    if (d.protocol !== 'HTTP') {
      if (/\b(csv|xlsx?|parquet|json)\b/iu.test(`${d.format ?? ''} ${d.url}`) && !/geojson/iu.test(`${d.format ?? ''} ${d.url}`)) {
        candidate.content = { kind: 'table', status: 'unverified', bytesRead: 0, reason: 'Declared tabular reference; requires geographic join' };
      }
      return false;
    }
    const response = await openPublicStream(d.url, { method: 'HEAD', signal: options.signal });
    try {
      const contentType = response.headers['content-type'] ?? '';
      const size = Number(response.headers['content-length']);
      if (response.statusCode === 200 && size > 0 && Number.isSafeInteger(size)) candidate.estimatedBytes = size;
      const reachable = response.statusCode === 200 || response.statusCode === 405 || response.statusCode === 501;
      if (!reachable) return false;
      if (response.statusCode === 200 && /text\/html/iu.test(contentType)) candidate.content = { kind: 'unknown', status: 'rejected', bytesRead: 0, reason: 'HTML landing page' };
      else if (options.inspectContent !== false) {
        const etag = response.headers.etag;
        response.destroy();
        candidate.content = await createContentProbe({ signal: options.signal,
          reserve: options.reserve ? (bytes) => options.reserve!(candidate.key, bytes) : undefined })(d.url, candidate.estimatedBytes, etag);
      }
      return true;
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
    if (candidate.content?.kind === 'table' || candidate.content?.status === 'rejected' || candidate.spatialStatus === 'incompatible') candidate.modes = ['reference'];
    return assessEligibility(candidate);
  };
}
