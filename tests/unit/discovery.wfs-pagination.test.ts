import { beforeEach, expect, it, vi } from 'vitest';
const http = vi.hoisted(() => vi.fn());
vi.mock('../../src/core/public-http.js', () => ({ publicMetadata: http }));
import { wfsFeatureStream } from '../../src/modules/discovery/discovery.wfs-stream.js';
beforeEach(() => http.mockReset());
const feature = (id: number) => ({ type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates: [1.5, 1.5] } });
function page(ids: number[], matched: number | string = 2) {
  return { status: 200, text: JSON.stringify({ type: 'FeatureCollection', numberMatched: matched, numberReturned: ids.length,
    crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:CRS::84' } }, features: ids.map(feature) }) };
}
async function read() {
  const wfs = wfsFeatureStream('https://example.test/wfs', 'synthetic', [1, 1, 2, 2], new AbortController().signal);
  let result = ''; for await (const chunk of wfs.stream) result += chunk;
  return { collection: JSON.parse(result), summary: wfs.summary };
}
it('continues when the server returns fewer features than requested and checks numberMatched', async () => {
  http.mockResolvedValueOnce(page([1])).mockResolvedValueOnce(page([2]));
  const result = await read();
  expect(result.collection.features).toHaveLength(2);
  expect(result.summary).toMatchObject({ numberMatched: 2, featureCount: 2, pages: 2, truncated: false });
  expect(new URL(http.mock.calls[1]![0]).searchParams.get('startIndex')).toBe('1');
});
it('refuses premature empty pages and duplicate IDs', async () => {
  http.mockResolvedValueOnce(page([1])).mockResolvedValueOnce(page([]));
  await expect(read()).rejects.toThrow('pagination');
  http.mockResolvedValueOnce(page([1])).mockResolvedValueOnce(page([1]));
  await expect(read()).rejects.toThrow('duplicate');
});
it('requests an empty terminal page when numberMatched is unknown', async () => {
  http.mockResolvedValueOnce(page([1], 'unknown')).mockResolvedValueOnce(page([], 'unknown'));
  expect((await read()).summary.featureCount).toBe(1);
  expect(http).toHaveBeenCalledTimes(2);
});
it('rejects a changing count rather than publishing a complete extraction', async () => {
  http.mockResolvedValueOnce(page([1])).mockResolvedValueOnce(page([2], 3));
  await expect(read()).rejects.toThrow('count changed');
});
