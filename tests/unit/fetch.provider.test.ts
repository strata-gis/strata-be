import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../src/core/config.js';
import { publicMetadata } from '../../src/core/public-http.js';
import { createWebFetchProvider, formatCapabilitiesPage, ogcCapabilitiesService } from '../../src/modules/fetch/fetch.provider.js';

vi.mock('../../src/core/public-http.js', () => ({ publicMetadata: vi.fn() }));

const jinaConfig = { WEB_FETCH_PROVIDER: 'jina' } as AppConfig;
const capabilitiesUrl = 'https://geoportale.example.test/geoserver/ows?service=WMS&request=GetCapabilities';
const wmsXml = `<?xml version="1.0"?>
<WMS_Capabilities>
  <Capability>
    <Layer>
      <Name>geonode:2023_AGEA</Name>
      <Title>Ortofoto AGEA 2023</Title>
      <EX_GeographicBoundingBox>
        <westBoundLongitude>11</westBoundLongitude>
        <southBoundLatitude>41</southBoundLatitude>
        <eastBoundLongitude>14</eastBoundLongitude>
        <northBoundLatitude>43</northBoundLatitude>
      </EX_GeographicBoundingBox>
    </Layer>
  </Capability>
</WMS_Capabilities>`;

describe('OGC capabilities fetch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(publicMetadata).mockReset();
  });

  it('recognizes a GetCapabilities URL and ignores ordinary pages', () => {
    expect(ogcCapabilitiesService(capabilitiesUrl)).toBe('WMS');
    expect(ogcCapabilitiesService('https://geoportale.example.test/geoserver/ows?SERVICE=WFS&REQUEST=GetCapabilities')).toBe('WFS');
    expect(ogcCapabilitiesService('https://geoportale.example.test/page')).toBeNull();
    expect(ogcCapabilitiesService('https://example.test/csw?service=CSW&request=GetCapabilities')).toBeNull();
  });

  it('summarizes WMS layers without sending the document to Jina', async () => {
    vi.mocked(publicMetadata).mockResolvedValue({ status: 200, headers: {}, text: wmsXml });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const page = await createWebFetchProvider(jinaConfig).fetchPage({ url: capabilitiesUrl });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(publicMetadata).toHaveBeenCalledWith(capabilitiesUrl, { signal: undefined });
    expect(page.title).toBe('WMS capabilities for geoportale.example.test');
    expect(page.content).toContain('- geonode:2023_AGEA — Ortofoto AGEA 2023 [11, 41, 14, 43]');
  });

  it('formats a capabilities document into a compact layer list', () => {
    const page = formatCapabilitiesPage(capabilitiesUrl, 'WMS', wmsXml);
    expect(page.content).toContain('Source: ' + capabilitiesUrl);
    expect(page.content).toContain('geonode:2023_AGEA');
  });

  it('says when the capabilities document is too large', async () => {
    vi.mocked(publicMetadata).mockRejectedValue(new Error('Metadata response exceeds 8 MiB'));
    await expect(createWebFetchProvider(jinaConfig).fetchPage({ url: capabilitiesUrl }))
      .rejects.toThrow('Capabilities document is too large to read (over 8 MiB).');
  });

  it('says when the capabilities service is unreachable', async () => {
    vi.mocked(publicMetadata).mockResolvedValue({ status: 502, headers: {}, text: '' });
    await expect(createWebFetchProvider(jinaConfig).fetchPage({ url: capabilitiesUrl }))
      .rejects.toThrow('Capabilities service is unreachable: HTTP 502');
  });

  it('still reads an ordinary page through Jina', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: { title: 'Page', content: 'Hello' } }), { status: 200 })));
    const page = await createWebFetchProvider(jinaConfig).fetchPage({ url: 'https://example.test/article' });
    expect(publicMetadata).not.toHaveBeenCalled();
    expect(page).toMatchObject({ title: 'Page', content: 'Hello' });
  });
});
