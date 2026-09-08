import { createStoreZip } from '../../../core/zip.js';

const SHAPE_POINT = 1;
const WGS84_PRJ = 'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]]';

function be32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeInt32BE(value);
  return buffer;
}

function le32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeInt32LE(value);
  return buffer;
}

function le64(value: number): Buffer {
  const buffer = Buffer.alloc(8);
  buffer.writeDoubleLE(value);
  return buffer;
}

function shapeHeader(fileWords: number, xmin: number, ymin: number, xmax: number, ymax: number): Buffer {
  const header = Buffer.alloc(100);
  header.writeInt32BE(9994, 0);
  header.writeInt32BE(fileWords, 24);
  header.writeInt32LE(1000, 28);
  header.writeInt32LE(SHAPE_POINT, 32);
  header.writeDoubleLE(xmin, 36);
  header.writeDoubleLE(ymin, 44);
  header.writeDoubleLE(xmax, 52);
  header.writeDoubleLE(ymax, 60);
  return header;
}

function pointShp(x: number, y: number): Buffer {
  const record = Buffer.concat([be32(1), be32(10), le32(SHAPE_POINT), le64(x), le64(y)]);
  return Buffer.concat([shapeHeader(64, x, y, x, y), record]);
}

function pointShx(x: number, y: number): Buffer {
  return Buffer.concat([shapeHeader(54, x, y, x, y), be32(50), be32(10)]);
}

function pointDbf(name: string): Buffer {
  const padded = name.slice(0, 32).padEnd(32, ' ');
  const header = Buffer.alloc(32);
  header[0] = 0x03;
  const now = new Date();
  header[1] = now.getUTCFullYear() - 1900;
  header[2] = now.getUTCMonth() + 1;
  header[3] = now.getUTCDate();
  header.writeUInt32LE(1, 4);
  header.writeUInt16LE(65, 8);
  header.writeUInt16LE(33, 10);
  const field = Buffer.alloc(32);
  Buffer.from('NAME').copy(field);
  field[11] = 0x43;
  field[16] = 32;
  const record = Buffer.concat([Buffer.from([0x20]), Buffer.from(padded, 'ascii')]);
  return Buffer.concat([header, field, Buffer.from([0x0d]), record, Buffer.from([0x1a])]);
}

/** Minimal Point shapefile ZIP that QGIS/GDAL can add as a vector layer. */
export function createPointShapefileZip(input: { name: string; x: number; y: number }): Buffer {
  const base = input.name.toLowerCase().replace(/[^a-z0-9]+/gu, '_').replace(/^-|-$/gu, '') || 'layer';
  return createStoreZip([
    { name: `${base}.shp`, data: pointShp(input.x, input.y) },
    { name: `${base}.shx`, data: pointShx(input.x, input.y) },
    { name: `${base}.dbf`, data: pointDbf(input.name) },
    { name: `${base}.prj`, data: Buffer.from(WGS84_PRJ) },
  ]);
}
