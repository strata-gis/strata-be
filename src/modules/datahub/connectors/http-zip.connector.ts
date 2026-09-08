import { badGateway, badRequest, payloadTooLarge } from '../../../core/errors.js';
import { createPointShapefileZip } from './shapefile-zip.js';

export const MAX_HTTP_ZIP_BYTES = 2 * 1024 * 1024 * 1024;
export const HTTP_ZIP_HOLD_MIB = 512;

/** Empty zip (EOCD only) used by local-test:// extract jobs. */
export const EMPTY_ZIP = Buffer.from([
  0x50, 0x4b, 0x05, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

export interface HttpZipConnector {
  download(): Promise<Buffer>;
}

export function isZipBuffer(content: Buffer): boolean {
  return content.length >= 4 && content[0] === 0x50 && content[1] === 0x4b
    && (content[2] === 0x03 || content[2] === 0x05 || content[2] === 0x07);
}

export function catalogFormatForEndpoint(protocol: string, url: string): string {
  if (protocol === 'HTTP' && /[.]zip(?:$|[?#])/i.test(url)) return 'zip';
  return protocol;
}

export function estimateHttpZipHoldCredits(creditsPerMib: number): number {
  return Math.max(creditsPerMib, HTTP_ZIP_HOLD_MIB * creditsPerMib);
}

function assertDownloadUrl(endpointUrl: string): void {
  if (endpointUrl.startsWith('local-test://')) return;
  let parsed: URL;
  try {
    parsed = new URL(endpointUrl);
  } catch {
    throw badRequest('HTTP zip endpoint URL is invalid', 'invalid_http_endpoint');
  }
  if (parsed.protocol !== 'https:') {
    throw badRequest('HTTP zip endpoints must use HTTPS', 'invalid_http_endpoint');
  }
}

async function readCapped(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw payloadTooLarge('Data Hub artifact exceeds 2 GiB', 'artifact_too_large');
  }
  if (!response.body) {
    const content = Buffer.from(await response.arrayBuffer());
    if (content.byteLength > maxBytes) throw payloadTooLarge('Data Hub artifact exceeds 2 GiB', 'artifact_too_large');
    return content;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw payloadTooLarge('Data Hub artifact exceeds 2 GiB', 'artifact_too_large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export function createHttpZipConnector(endpointUrl: string, fetcher: typeof fetch = fetch): HttpZipConnector {
  return {
    async download() {
      assertDownloadUrl(endpointUrl);
      if (endpointUrl.startsWith('local-test://')) {
        return createPointShapefileZip({ name: 'sample', x: 9.5, y: 45.5 });
      }

      const response = await fetcher(endpointUrl, {
        headers: {
          accept: 'application/zip,application/octet-stream,*/*',
          'user-agent': 'Strata-DataHub/1.0',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(180_000),
      });
      if (!response.ok) throw badGateway(`HTTP zip download returned HTTP ${response.status}`, 'http_zip_extract_failed');
      const content = await readCapped(response, MAX_HTTP_ZIP_BYTES);
      if (!isZipBuffer(content)) {
        throw badGateway('HTTP zip download is not a ZIP archive', 'invalid_http_zip');
      }
      return content;
    },
  };
}
