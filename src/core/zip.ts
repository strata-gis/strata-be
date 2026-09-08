import { crc32, inflateRawSync } from 'node:zlib';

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

function findEocd(buffer: Buffer): { entryCount: number; centralOffset: number } | null {
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 22 - 0xffff); i -= 1) {
    if (buffer.readUInt32LE(i) !== 0x06054b50) continue;
    return {
      entryCount: buffer.readUInt16LE(i + 10),
      centralOffset: buffer.readUInt32LE(i + 16),
    };
  }
  return null;
}

function inflateEntry(method: number, raw: Buffer, uncompressed: number): Buffer {
  if (method === 0) return Buffer.from(raw);
  if (method === 8) return inflateRawSync(raw);
  throw new Error(`Unsupported ZIP compression method ${method}`);
}

/** Reads STORE and DEFLATE entries. Used to verify kits QGIS can unzip. */
export function readZipEntries(buffer: Buffer): ZipEntry[] {
  const eocd = findEocd(buffer);
  if (!eocd) throw new Error('ZIP end-of-central-directory not found');
  const entries: ZipEntry[] = [];
  let offset = eocd.centralOffset;
  for (let index = 0; index < eocd.entryCount; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid ZIP central directory');
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const uncompressed = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOff = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    if (buffer.readUInt32LE(localOff) !== 0x04034b50) throw new Error(`Invalid local header for ${name}`);
    const localNameLen = buffer.readUInt16LE(localOff + 26);
    const localExtra = buffer.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + localNameLen + localExtra;
    const data = inflateEntry(method, buffer.subarray(dataStart, dataStart + compressed), uncompressed);
    if (data.byteLength !== uncompressed) throw new Error(`ZIP size mismatch for ${name}`);
    entries.push({ name, data });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
