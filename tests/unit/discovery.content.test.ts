import { describe, expect, it } from 'vitest';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { ZipFile } from 'yazl';
import { createContentProbe, PLAN_PROBE_LIMIT } from '../../src/modules/discovery/discovery.content.js';
import { validateWfsCrs, validateWfsGeometry } from '../../src/modules/discovery/discovery.wfs-crs.js';
import type { openPublicStream } from '../../src/core/public-http.js';

async function archive(names: string[]) {
  const zip = new ZipFile();
  const buffers: Buffer[] = [];
  const finished = (async () => { for await (const chunk of zip.outputStream) buffers.push(Buffer.from(chunk)); })();
  for (const name of names) zip.addBuffer(Buffer.from('synthetic content'), name);
  zip.end(); await finished;
  return Buffer.concat(buffers);
}
function server(data: Buffer, ignored = false) {
  let calls = 0;
  let read = 0;
  const open: typeof openPublicStream = async (_url, options) => {
    calls++;
    const match = /bytes=(\d+)-(\d+)/u.exec(options?.headers?.Range ?? '')!;
    const start = Number(match[1]); const end = Number(match[2]);
    const response = Readable.from((async function* () { read += end - start + 1; yield data.subarray(start, end + 1); })()) as IncomingMessage;
    response.statusCode = ignored ? 200 : 206;
    response.headers = { 'content-range': `bytes ${start}-${end}/${data.length}` };
    return response;
  };
  return { open, calls: () => calls, read: () => read };
}
describe('bounded content inspection', () => {
  it.each([
    [['population.csv', 'README.txt'], 'table'], [['population.json'], 'table'],
    [['layer.shp', 'layer.shx', 'layer.dbf', 'layer.prj'], 'vector'],
    [['layer.geojson', 'README.txt'], 'vector'], [['layer.tif', 'layer.gpkg'], 'mixed'],
    [['layer.geojson', 'population.csv'], 'mixed'],
    [['layer.shp'], 'unknown'],
  ])('identifies archive members %j as %s', async (names, kind) => {
    const data = await archive(names as string[]);
    const fixture = server(data);
    const result = await createContentProbe({ open: fixture.open })('https://example.test/data.zip', data.length);
    expect(result.kind).toBe(kind);
    expect(result.bytesRead).toBeLessThanOrEqual(1_048_576);
  });
  it('does not consume the response body when Range is ignored', async () => {
    const fixture = server(Buffer.alloc(1_048_576), true);
    expect(await createContentProbe({ open: fixture.open })('https://example.test/file.zip', 1_048_576)).toMatchObject({ status: 'unverified', bytesRead: 0 });
    expect(fixture.read()).toBe(0);
  });
  it('does not mistake a generic SQLite database or HTML page for GIS', async () => {
    for (const [text, status] of [['SQLite format 3\0', 'unverified'], ['<!DOCTYPE html><html>file.zip</html>', 'rejected'],
      ['<!DOCTYPE html><html>{"type":"FeatureCollection"}</html>', 'rejected'], ['{"description":"example", "example":{"type":"FeatureCollection"}}', 'unverified']]) {
      const data = Buffer.from(text!);
      expect((await createContentProbe({ open: server(data).open })('https://example.test/file', data.length)).status).toBe(status);
    }
  });
  it('retains a corrupt archive as unverified instead of claiming GIS', async () => {
    const data = Buffer.from('PK not an archive');
    expect((await createContentProbe({ open: server(data).open })('https://example.test/file.zip', data.length)).status).toBe('unverified');
  });
  it('reserves persistent bytes before contacting the host', async () => {
    const fixture = server(Buffer.alloc(512));
    expect(await createContentProbe({ open: fixture.open, reserve: async () => false })('https://example.test/file')).toMatchObject({ status: 'unverified', bytesRead: 0 });
    expect(fixture.calls()).toBe(0);
  });
  it('caps the total bytes reserved across distributions', async () => {
    const data = Buffer.alloc(512);
    const fixture = server(data);
    const inspect = createContentProbe({ open: fixture.open });
    for (let i = 0; i <= PLAN_PROBE_LIMIT / 512; i++) await inspect(`https://example.test/${i}`, 512);
    expect(fixture.read()).toBe(PLAN_PROBE_LIMIT);
  });
});
describe('WFS GeoJSON CRS and positions', () => {
  it.each(['urn:ogc:def:crs:CRS::84', 'urn:ogc:def:crs:OGC:1.3:CRS84', 'EPSG:4326'])('accepts the supported identifier %s', (name) => {
    expect(() => validateWfsCrs({ crs: { type: 'name', properties: { name } } })).not.toThrow();
    expect(() => validateWfsGeometry({ type: 'Point', coordinates: [2, 4] }, [1, 3, 3, 5])).not.toThrow();
  });
  it('rejects projected and misleading CRS identifiers', () => {
    for (const name of ['EPSG:32632', 'EPSG:43260', 'unknown-CRS84']) expect(() => validateWfsCrs({ crs: { type: 'name', properties: { name } } })).toThrow();
  });
  it('rejects flipped, out-of-area and non-finite coordinates', () => {
    for (const coordinates of [[4, 2], [40, 40], [Infinity, 4], [2, 100]]) {
      expect(() => validateWfsGeometry({ type: 'Point', coordinates }, [1, 3, 3, 5])).toThrow();
    }
  });
});
