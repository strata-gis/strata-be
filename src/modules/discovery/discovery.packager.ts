import { crc32 } from 'node:zlib';

export interface ZipEntry {
  name: string;
  data: Buffer;
}

function dosDate(now = new Date()): { time: number; date: number } {
  const year = Math.max(now.getUTCFullYear() - 1980, 0);
  return {
    time: (now.getUTCHours() << 11) | (now.getUTCMinutes() << 5) | Math.floor(now.getUTCSeconds() / 2),
    date: (year << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate(),
  };
}

function u16(value: number): Buffer {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16LE(value);
  return buffer;
}

function u32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
}

/** Uncompressed ZIP (STORE) so QGIS kits can be built without extra dependencies. */
export function createStoreZip(entries: ZipEntry[], now = new Date()): Buffer {
  const { time, date } = dosDate(now);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const checksum = crc32(entry.data);
    const local = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      u16(20),
      u16(0),
      u16(0),
      u16(time),
      u16(date),
      u32(checksum),
      u32(entry.data.byteLength),
      u32(entry.data.byteLength),
      u16(name.byteLength),
      u16(0),
      name,
      entry.data,
    ]);
    const central = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x01, 0x02]),
      u16(20),
      u16(20),
      u16(0),
      u16(0),
      u16(time),
      u16(date),
      u32(checksum),
      u32(entry.data.byteLength),
      u32(entry.data.byteLength),
      u16(name.byteLength),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      name,
    ]);
    locals.push(local);
    centrals.push(central);
    offset += local.byteLength;
  }
  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x05, 0x06]),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(centralDir.byteLength),
    u32(offset),
    u16(0),
  ]);
  return Buffer.concat([...locals, centralDir, eocd]);
}

export function buildDiscoveryKit(input: {
  workflow: string;
  targetCrs: string;
  bbox?: [number, number, number, number] | null;
  layers: Array<{ title: string; format: 'geojson' | 'zip'; data: Buffer; sourceId: string; license: string; attribution: string; trustLevel: string; serviceUri: string }>;
}): Buffer {
  const files = input.layers.map((layer) => ({
    name: kitFileName(layer.title, layer.format),
    data: layer.data,
  }));
  files.push({
    name: 'manifest.json',
    data: Buffer.from(JSON.stringify({
      workflow: input.workflow,
      targetCrs: input.targetCrs,
      bbox: input.bbox ?? null,
      layerCount: input.layers.length,
    })),
  });
  files.push({
    name: 'provenance.json',
    data: Buffer.from(JSON.stringify(input.layers.map((layer) => ({
      title: layer.title,
      sourceId: layer.sourceId,
      license: layer.license,
      attribution: layer.attribution,
      trustLevel: layer.trustLevel,
      serviceUri: layer.serviceUri,
    })))),
  });
  files.push({
    name: 'README.md',
    data: Buffer.from(`# Strata discovery kit\n\nWorkflow: ${input.workflow}\nCRS: ${input.targetCrs}\n`),
  });
  return createStoreZip(files);
}

export function kitFileName(title: string, format: 'geojson' | 'zip'): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 48) || 'layer';
  return `layers/${slug}.${format === 'zip' ? 'zip' : 'geojson'}`;
}
