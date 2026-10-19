import { inflateRawSync, inflateSync } from 'node:zlib';

const PAGE_OBJECT = /\/Type\s*\/Page(?!s)/g;
const MAX_STREAM_BYTES = 8 * 1024 * 1024;

/** Counts PDF page objects, including those stored in compressed streams. Returns 0 when the buffer is not a PDF. */
export function countPdfPages(pdf: Buffer): number {
  if (pdf.length < 5 || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') return 0;
  const matches = Buffer.concat([pdf, ...inflatePdfStreams(pdf)]).toString('latin1').match(PAGE_OBJECT);
  return matches?.length ?? 0;
}

function inflatePdfStreams(pdf: Buffer): Buffer[] {
  const decoded: Buffer[] = [];
  let cursor = 0;
  while (cursor < pdf.length) {
    const marker = pdf.indexOf('stream', cursor);
    if (marker < 0) break;
    let start = marker + 'stream'.length;
    if (pdf[start] === 0x0d && pdf[start + 1] === 0x0a) start += 2;
    else if (pdf[start] === 0x0a) start += 1;
    const end = pdf.indexOf('endstream', start);
    if (end < 0) break;
    let data = pdf.subarray(start, end);
    if (data.at(-1) === 0x0a) data = data.subarray(0, -1);
    if (data.at(-1) === 0x0d) data = data.subarray(0, -1);
    if (data.length > 0 && data.length <= MAX_STREAM_BYTES) {
      const inflated = inflateStream(data);
      if (inflated) decoded.push(inflated);
    }
    cursor = end + 'endstream'.length;
  }
  return decoded;
}

function inflateStream(data: Buffer): Buffer | null {
  try {
    return inflateSync(data);
  } catch {
    try {
      return inflateRawSync(data);
    } catch {
      return null;
    }
  }
}
