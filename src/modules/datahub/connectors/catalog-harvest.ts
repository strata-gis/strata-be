export interface HarvestedRecord {
  externalId: string;
  title: string;
  description?: string;
  keywords: string[];
  format?: string;
  serviceUri?: string;
  downloadUrl?: string;
}

const HARVEST_LIMIT = 25;

export function parseCswRecords(xml: string): HarvestedRecord[] {
  const titles = [...xml.matchAll(/<dc:title>([^<]+)<\/dc:title>/giu)].map((match) => match[1]!.trim());
  const ids = [...xml.matchAll(/<(?:dc:identifier|gmd:fileIdentifier)>([^<]+)<\//giu)].map((match) => match[1]!.trim());
  const abstracts = [...xml.matchAll(/<dct:abstract>([^<]+)<\/dct:abstract>/giu)].map((match) => match[1]!.trim());
  return titles.slice(0, HARVEST_LIMIT).map((title, index) => ({
    externalId: ids[index] ?? `csw-${index + 1}-${title.slice(0, 48)}`,
    title,
    description: abstracts[index],
    keywords: title.toLowerCase().split(/\s+/u).filter((token) => token.length > 2).slice(0, 8),
    format: 'CSW',
  }));
}

export function parseCkanPackages(payload: unknown): HarvestedRecord[] {
  const root = payload as { result?: { results?: unknown[] }; results?: unknown[] };
  const rows = root.result?.results ?? root.results ?? [];
  return rows.slice(0, HARVEST_LIMIT).flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    const record = row as {
      id?: unknown;
      name?: unknown;
      title?: unknown;
      notes?: unknown;
      tags?: Array<{ name?: unknown }>;
      resources?: Array<{ url?: unknown; format?: unknown }>;
    };
    const title = String(record.title ?? record.name ?? '').trim();
    const externalId = String(record.id ?? record.name ?? title).trim();
    if (!title || !externalId) return [];
    const resource = record.resources?.find((item) => typeof item.url === 'string');
    return [{
      externalId,
      title,
      description: typeof record.notes === 'string' ? record.notes : undefined,
      keywords: (record.tags ?? []).map((tag) => String(tag.name ?? '').toLowerCase()).filter(Boolean).slice(0, 8),
      format: typeof resource?.format === 'string' ? resource.format : 'CKAN',
      downloadUrl: typeof resource?.url === 'string' ? resource.url : undefined,
    }];
  });
}

export function parseStacItems(payload: unknown): HarvestedRecord[] {
  const root = payload as { features?: unknown[]; items?: unknown[] };
  const rows = root.features ?? root.items ?? [];
  return rows.slice(0, HARVEST_LIMIT).flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    const record = row as {
      id?: unknown;
      collection?: unknown;
      properties?: { title?: unknown; description?: unknown; datetime?: unknown };
      assets?: Record<string, { href?: unknown; type?: unknown }>;
      links?: Array<{ rel?: unknown; href?: unknown }>;
    };
    const externalId = String(record.id ?? '').trim();
    if (!externalId) return [];
    const asset = Object.values(record.assets ?? {}).find((item) => typeof item.href === 'string');
    const selfLink = record.links?.find((link) => link.rel === 'self' && typeof link.href === 'string');
    return [{
      externalId,
      title: String(record.properties?.title ?? record.collection ?? externalId),
      description: typeof record.properties?.description === 'string' ? record.properties.description : undefined,
      keywords: [String(record.collection ?? ''), 'stac'].filter((token) => token.length > 1),
      format: typeof asset?.type === 'string' ? asset.type : 'STAC',
      downloadUrl: typeof asset?.href === 'string' ? asset.href : undefined,
      serviceUri: typeof selfLink?.href === 'string' ? selfLink.href : undefined,
    }];
  });
}

export function parseWfsTypeNames(xml: string): HarvestedRecord[] {
  const names = [...xml.matchAll(/<(?:\w+:)?FeatureType>[\s\S]*?<(?:\w+:)?Name>([^<]+)<\//giu)]
    .map((match) => match[1]!.trim())
    .filter(Boolean);
  const unique = [...new Set(names)];
  return unique.slice(0, HARVEST_LIMIT).map((name) => ({
    externalId: name,
    title: name.split(':').at(-1) ?? name,
    keywords: name.toLowerCase().split(/[:_]/u).filter((token) => token.length > 2),
    format: 'WFS',
    serviceUri: undefined,
  }));
}

export function fakeHarvestRecords(endpointUrl: string, protocol: string): HarvestedRecord[] {
  const slug = endpointUrl.replace(/^local-test:\/\//u, '');
  return [{
    externalId: `${slug}-layer-1`,
    title: `${slug} ${protocol === 'WFS' ? 'boundary ' : ''}harvested layer`,
    description: `Synthetic ${protocol} harvest for local tests.`,
    keywords: [slug.toLowerCase(), protocol.toLowerCase(), 'harvest'],
    format: protocol,
    serviceUri: endpointUrl,
  }];
}
