import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { array, object, string } from './catalog.types.js';
export const MAX_METADATA_BYTES = 8 * 1024 * 1024;
export function parseCatalogXml(xml: string): Record<string, unknown> {
  if (Buffer.byteLength(xml) > MAX_METADATA_BYTES) throw new Error('Metadata response exceeds 8 MiB');
  if (/<!\s*(DOCTYPE|ENTITY)\b/iu.test(xml)) throw new Error('XML declarations and external entities are forbidden');
  if (XMLValidator.validate(xml) !== true) throw new Error('Invalid catalog XML');
  const root = object(new XMLParser({ ignoreAttributes: false, removeNSPrefix: true,
    parseTagValue: false, parseAttributeValue: false, processEntities: true, htmlEntities: false, maxNestedTags: 64 }).parse(xml));
  let nodes = 0;
  function check(value: unknown, depth: number) {
    if (++nodes > 100_000 || depth > 64) throw new Error('XML structure limit exceeded');
    if (value && typeof value === 'object') for (const item of Object.values(value)) check(item, depth + 1);
  }
  check(root, 0);
  return root;
}
export function descendants(value: unknown, name: string): unknown[] {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => key === name ? array(child) : descendants(child, name));
}
export function xmlText(value: unknown): string | undefined {
  const direct = string(value);
  if (direct) return direct;
  const node = object(value);
  return string(node['#text']) ?? Object.entries(node).filter(([key]) => !key.startsWith('@'))
    .map(([, child]) => array(child).map(xmlText).filter(Boolean).join(' ')).find(Boolean);
}
export const firstText = (node: unknown, name: string) => descendants(node, name).map(xmlText).find(Boolean);
