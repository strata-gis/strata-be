const DEFAULT_FORBIDDEN_KEYS = new Set(['prompt', 'response', 'messages', 'content']);

export function hasForbiddenContent(value: unknown, extraKeys: Iterable<string> = []): boolean {
  const forbidden = new Set([...DEFAULT_FORBIDDEN_KEYS, ...extraKeys]);
  return scanForbidden(value, forbidden);
}

function scanForbidden(value: unknown, forbidden: Set<string>): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((child) => scanForbidden(child, forbidden));
  return Object.entries(value).some(([key, child]) => forbidden.has(key) || scanForbidden(child, forbidden));
}

export function hasForbiddenGisContent(value: unknown): boolean {
  return hasForbiddenContent(value, ['geometry', 'coordinates', 'datasourceUri', 'wkt']);
}
