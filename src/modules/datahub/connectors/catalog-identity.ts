import { array, object, string } from './catalog.types.js';

export function ckanDatasetUri(record: Record<string, unknown>, endpointUrl?: string) {
  const extras = Object.fromEntries(array(record.extras).map(object).map((e) => [String(e.key), e.value]));
  for (const value of [extras.uri, extras.guid, record.url]) {
    try {
      const url = new URL(String(value));
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
      // A publisher homepage is not a dataset identity. ODS exposes both page and API identifiers.
      const dataset = url.pathname.match(/^\/(?:dataset|explore\/dataset|api\/(?:explore\/)?v2(?:\.1)?\/catalog\/datasets)\/([^/]+)\/?$/u);
      if (dataset) return `https://${url.host}/dataset/${dataset[1]}`;
    } catch { /* A catalog identifier may be an opaque string rather than a URL. */ }
  }
  const name = string(record.name ?? record.id);
  if (endpointUrl && name) {
    try { return `https://${new URL(endpointUrl).host}/dataset/${encodeURIComponent(name)}`; }
    catch { return undefined; }
  }
}
