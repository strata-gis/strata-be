import type { Bbox } from '../spatial.js';
export interface Distribution {
  id: string; url: string; protocol: 'WFS' | 'WMS' | 'HTTP' | 'REFERENCE';
  format?: string; typeName?: string; nativeCrs?: string; estimatedBytes?: number;
  access?: 'authentication_required'; originalUrl?: string;
}
export interface HarvestedRecord {
  externalId: string; title: string; description?: string; keywords: string[];
  datasetUri?: string;
  format?: string; serviceUri?: string; downloadUrl?: string; distributions?: Distribution[];
  license?: string; bbox?: Bbox; updatedAt?: string; resolutionMeters?: number;
  metadataUpdatedAt?: string; observationPeriod?: { start?: string; end?: string };
  administrativeReferences?: string[]; publisher?: { name?: string; identifier?: string };
}
export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : value == null ? [] : [value];
export function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : typeof value === 'number' ? String(value) : undefined;
}
export function distribution(url: unknown, format?: unknown, id = 'default'): Distribution | undefined {
  if (typeof url !== 'string') return;
  let target: URL;
  try { target = new URL(url); } catch { return; }
  if (!['http:', 'https:'].includes(target.protocol)) return;
  const hint = `${string(format) ?? ''} ${target.search} ${target.pathname}`;
  const unsupported = /^(csv|json|jpe?g|png|pdf|xlsx?|application\/json)$/iu.test(string(format) ?? '') && !/\.geojson(?:$|[?])/iu.test(target.href);
  const protocol = /\bwfs\b/iu.test(hint) ? 'WFS' : /\bwms\b/iu.test(hint) ? 'WMS' : unsupported ? 'REFERENCE'
    : /\b(zip|geojson|gpkg|tiff?|geotiff|shp)\b/iu.test(hint) ? 'HTTP' : 'REFERENCE';
  return { id, url: target.href, protocol, format: string(format) };
}
