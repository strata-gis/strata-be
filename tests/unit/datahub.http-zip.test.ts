import { describe, expect, it, vi } from 'vitest';
import { inspectLayerZip } from '../../src/modules/discovery/qgis-kit.js';
import {
  catalogFormatForEndpoint,
  createHttpZipConnector,
  EMPTY_ZIP,
  estimateHttpZipHoldCredits,
  isZipBuffer,
} from '../../src/modules/datahub/connectors/http-zip.connector.js';

describe('HTTP zip connector', () => {
  it('classifies AdE GetDataset URLs as zip without host-specific rules', () => {
    expect(catalogFormatForEndpoint(
      'HTTP',
      'https://wfs.cartografia.agenziaentrate.gov.it/inspire/wfs/GetDataset.php?dataset=LOMBARDIA.zip',
    )).toBe('zip');
    expect(catalogFormatForEndpoint('WFS', 'https://example.test/wfs')).toBe('WFS');
  });

  it('holds zip extracts by a conservative MiB reserve', () => {
    expect(estimateHttpZipHoldCredits(1)).toBe(512);
    expect(estimateHttpZipHoldCredits(2)).toBe(1024);
  });

  it('returns a deterministic local-test zip without network access', async () => {
    const connector = createHttpZipConnector('local-test://ade-lombardia-zip');
    const first = await connector.download();
    const second = await connector.download();
    expect(first.equals(second)).toBe(true);
    expect(isZipBuffer(first)).toBe(true);
    expect(inspectLayerZip('local-test.zip', first)).toMatchObject({
      kind: 'shapefile_zip',
      qgisOpenable: true,
    });
    expect(first.equals(EMPTY_ZIP)).toBe(false);
  });

  it('downloads a zip from an HTTP endpoint without following host-specific rules', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(EMPTY_ZIP, {
      status: 200,
      headers: { 'content-type': 'application/zip', 'content-length': String(EMPTY_ZIP.byteLength) },
    }));
    const result = await createHttpZipConnector(
      'https://example.test/inspire/wfs/GetDataset.php?dataset=LOMBARDIA.zip',
      fetcher,
    ).download();
    expect(isZipBuffer(result)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const request = fetcher.mock.calls[0]![0] as string;
    expect(request).toBe('https://example.test/inspire/wfs/GetDataset.php?dataset=LOMBARDIA.zip');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({
      headers: expect.objectContaining({ 'user-agent': 'Strata-DataHub/1.0' }),
    });
  });

  it('rejects non-HTTPS remote endpoints', async () => {
    await expect(createHttpZipConnector('http://example.test/cadastre.zip').download())
      .rejects.toMatchObject({ code: 'invalid_http_endpoint' });
  });
});
