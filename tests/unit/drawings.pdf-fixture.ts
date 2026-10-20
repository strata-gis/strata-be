import { deflateSync } from 'node:zlib';

/**
 * Builds a synthetic PDF 1.7 laid out like the compressed schede: the catalog, the page tree
 * and every page live only inside a FlateDecode object stream, indexed by a cross-reference stream.
 */
export function compressedObjectStreamPdf(pageCount: number): Buffer {
  const pageNumbers = Array.from({ length: pageCount }, (_, index) => index + 3);
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Count ${pageCount}/Kids[${pageNumbers.map((number) => `${number} 0 R`).join(' ')}]>>`,
    ...pageNumbers.map(() => '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>'),
  ];
  const objectStreamNumber = objects.length + 1;
  const xrefNumber = objectStreamNumber + 1;
  const header = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1');
  const objectStream = packObjectStream(objects);
  const objectStreamObject = flateStreamObject(
    objectStreamNumber,
    `/Type/ObjStm/N ${objects.length}/First ${objectStream.first}`,
    objectStream.content,
  );
  const xrefOffset = header.length + objectStreamObject.length;
  const xrefRows = [
    [0, 0, 255],
    ...objects.map((_, index) => [2, objectStreamNumber, index]),
    [1, header.length, 0],
    [1, xrefOffset, 0],
  ];
  const xrefObject = flateStreamObject(
    xrefNumber,
    `/Type/XRef/Size ${xrefNumber + 1}/W[1 2 1]/Root 1 0 R`,
    Buffer.from(xrefRows.flatMap(([type = 0, field = 0, index = 0]) => [type, field >> 8, field & 0xff, index])),
  );
  return Buffer.concat([header, objectStreamObject, xrefObject, Buffer.from(`startxref\n${xrefOffset}\n%%EOF\n`, 'latin1')]);
}

function packObjectStream(objects: string[]): { first: number; content: Buffer } {
  const bodies = objects.map((object) => `${object}\n`);
  const offsets = bodies.map((_, index) => bodies.slice(0, index).join('').length);
  const index = `${offsets.map((offset, position) => `${position + 1} ${offset}`).join(' ')}\n`;
  return { first: index.length, content: Buffer.from(index + bodies.join(''), 'latin1') };
}

function flateStreamObject(number: number, dictionary: string, content: Buffer): Buffer {
  const data = deflateSync(content);
  return Buffer.concat([
    Buffer.from(`${number} 0 obj\n<<${dictionary}/Filter/FlateDecode/Length ${data.length}>>\nstream\r\n`, 'latin1'),
    data,
    Buffer.from('\r\nendstream\nendobj\n', 'latin1'),
  ]);
}
