/** Neutralize wrapper markers so untrusted model-visible text cannot close the block. */
export function wrapUntrusted(sourceLabel: string, value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const body = text.replace(/<(\/?)untrusted-data/gi, '&lt;$1untrusted-data');
  const label = sourceLabel.replace(/[\r\n<>[\]"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  return `<untrusted-data source="${label}">\n${body}\n</untrusted-data>`;
}
