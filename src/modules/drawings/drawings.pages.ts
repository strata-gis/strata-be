const PAGE_OBJECT = /\/Type\s*\/Page(?!s)/g;

/** Counts PDF page objects. Returns 0 when the buffer is not a PDF. */
export function countPdfPages(pdf: Buffer): number {
  if (pdf.length < 5 || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') return 0;
  const matches = pdf.toString('latin1').match(PAGE_OBJECT);
  return matches?.length ?? 0;
}
