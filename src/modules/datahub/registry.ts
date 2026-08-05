import { readFile } from 'node:fs/promises';

export interface RegistryRow {
  slug: string;
  name: string;
  kind: string;
  territory: string;
  license: string;
  attribution: string;
  trustLevel: 'OFFICIAL' | 'CURATED' | 'COMMUNITY';
  enabled: boolean;
  protocol: 'WFS' | 'WMS' | 'ATOM' | 'HTTP' | 'CKAN' | 'CSW' | 'STAC' | 'OGC_API_RECORDS';
  url: string;
  version: string | null;
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      fields.push(value);
      value = '';
    } else {
      value += char;
    }
  }
  if (quoted) throw new Error('Malformed registry CSV: unterminated quoted field');
  fields.push(value);
  return fields;
}

export function parseRegistryCsv(csv: string): RegistryRow[] {
  const lines = csv.replace(/^\uFEFF/u, '').split(/\r?\n/u).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];
  const headers = parseCsvLine(lines[0]!);
  const required = [
    'slug', 'name', 'kind', 'territory', 'license', 'attribution',
    'trustLevel', 'enabled', 'protocol', 'url', 'version',
  ];
  if (required.some((header, index) => headers[index] !== header)) {
    throw new Error(`Invalid registry CSV header; expected ${required.join(',')}`);
  }
  return lines.slice(1).map((line, rowIndex) => {
    const values = parseCsvLine(line);
    if (values.length !== required.length) {
      throw new Error(`Invalid registry CSV row ${rowIndex + 2}: expected ${required.length} fields`);
    }
    const row = Object.fromEntries(required.map((key, index) => [key, values[index]])) as Record<string, string>;
    if (!['OFFICIAL', 'CURATED', 'COMMUNITY'].includes(row.trustLevel!)) {
      throw new Error(`Invalid trustLevel at registry row ${rowIndex + 2}`);
    }
    if (!['WFS', 'WMS', 'ATOM', 'HTTP', 'CKAN', 'CSW', 'STAC', 'OGC_API_RECORDS'].includes(row.protocol!)) {
      throw new Error(`Invalid protocol at registry row ${rowIndex + 2}`);
    }
    const enabled = row.enabled === 'true' ? true : row.enabled === 'false' ? false : null;
    if (enabled === null) throw new Error(`Invalid enabled flag at registry row ${rowIndex + 2}`);
    return {
      slug: row.slug!,
      name: row.name!,
      kind: row.kind!,
      territory: row.territory!,
      license: row.license!,
      attribution: row.attribution!,
      trustLevel: row.trustLevel as RegistryRow['trustLevel'],
      enabled,
      protocol: row.protocol as RegistryRow['protocol'],
      url: row.url!,
      version: row.version || null,
    };
  });
}

export async function loadRegistryCsv(path: URL): Promise<RegistryRow[]> {
  return parseRegistryCsv(await readFile(path, 'utf8'));
}
