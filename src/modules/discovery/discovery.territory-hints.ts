import { administrativeIndex, type PlaceIndex } from './discovery.aoi.js';
import { array, object, string } from '../datahub/connectors/catalog.types.js';
import { asBbox, intersects } from '../datahub/spatial.js';
import type { DiscoveryBrief } from './discovery.intent.js';
const normalized = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const indexes = new WeakMap<PlaceIndex, Map<string, PlaceIndex['places']>>();
export function conflictingTerritorialHint(metadata: Record<string, unknown>, title: string, brief: DiscoveryBrief, data = administrativeIndex()) {
  let names = indexes.get(data);
  if (!names) {
    names = new Map();
    for (const place of data.places) { const key = normalized(place.name); names.set(key, [...(names.get(key) ?? []), place]); }
    indexes.set(data, names);
  }
  const publisher = string(object(metadata.publisher).name) ?? '';
  const statements = [title, publisher];
  const aoi = asBbox(brief.bbox);
  if (!aoi) return;
  const outside = (name: string) => names!.get(normalized(name))?.every((p) => !intersects(p.bbox, aoi));
  if (outside(publisher)) return publisher;
  for (const reference of array(metadata.administrativeReferences)) {
    if (typeof reference !== 'string') continue;
    try {
      const url = new URL(reference);
      const name = /^(?:www\.|sws\.)?geonames\.org$/u.test(url.hostname)
        ? url.pathname.match(/^\/\d+\/([^/]+?)(?:\.html)?\/?$/u)?.[1] : undefined;
      if (name && outside(decodeURIComponent(name))) return reference;
    } catch { /* An unresolved reference is an untrusted hint, never an inferred geometry. */ }
  }
  for (const text of statements) {
    const hint = normalized(text).match(/\bcomune (?:di |del |della )?(.+)$/u)?.[1];
    if (!hint) continue;
    const words = hint.split(' ');
    for (let end = words.length; end > 0; end--) {
      const matches = names.get(words.slice(0, end).join(' '));
      if (!matches) continue;
      if (matches.every((p) => !intersects(p.bbox, aoi))) return text;
      break;
    }
  }
}
