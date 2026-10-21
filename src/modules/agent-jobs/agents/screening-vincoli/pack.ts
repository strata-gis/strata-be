import { readFileSync } from 'node:fs';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';

const Severity = Type.Union([Type.Literal('alta'), Type.Literal('attenzione'), Type.Literal('info')]);
const Envelope = Type.Tuple([Type.Number(), Type.Number(), Type.Number(), Type.Number()]);

const ClassDef = Type.Object({ code: Type.String(), label: Type.String(), severity: Severity }, { additionalProperties: false });

const Layer = Type.Object({
  id: Type.String({ minLength: 1 }),
  /** The whole layer is one class (e.g. one ArcGIS layer per category). */
  class: Type.Optional(Type.String()),
  classField: Type.Optional(Type.String()),
}, { additionalProperties: false });

const Source = Type.Object({
  provider: Type.String(),
  dataset: Type.String(),
  protocol: Type.Union([Type.Literal('WFS'), Type.Literal('ARCGIS_REST')]),
  endpoint: Type.String({ pattern: '^https://' }),
  layers: Type.Array(Layer, { minItems: 1 }),
  classField: Type.Optional(Type.String()),
  /** Regex with one group that extracts the class code from `classField`. */
  classPattern: Type.Optional(Type.String()),
  where: Type.Optional(Type.String()),
  /** GeoServer CQL INTERSECTS works on this service (otherwise BBOX plus client-side overlay). */
  exactFilter: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });

const Licence = Type.Object({
  id: Type.String(),
  url: Type.String(),
  commercial: Type.Union([Type.Literal('yes'), Type.Literal('no'), Type.Literal('unknown')]),
  redistributeGeometry: Type.Boolean(),
  attribution: Type.String(),
  metadata: Type.String(),
}, { additionalProperties: false });

const Theme = Type.Object({
  id: Type.String({ pattern: '^[a-z][a-z0-9_]{2,40}$' }),
  title: Type.String(),
  source: Source,
  /** Keys are class values; a trailing `*` matches by prefix (e.g. DUSAF `311*`). */
  classes: Type.Record(Type.String(), ClassDef),
  searchRadiusM: Type.Integer({ minimum: 0, maximum: 5000 }),
  /** `completa`: the source should cover every point of the region, so an empty answer means "not mapped", not "absent". */
  coverage: Type.Optional(Type.Literal('completa')),
  limitations: Type.Array(Type.String()),
  legalBasis: Type.String(),
  licence: Licence,
  /** Area (EPSG:32632) where the layer must answer with features: an empty answer elsewhere is then credible. */
  health: Type.Object({ layer: Type.String(), bbox: Envelope }, { additionalProperties: false }),
}, { additionalProperties: false });

export const ScreeningPack = Type.Object({
  id: Type.String(),
  version: Type.Integer({ minimum: 1 }),
  region: Type.Object({ name: Type.String(), regionCode: Type.String() }),
  /** Planning level of every source in the pack, stated in the report: start regional and say so. */
  sourceLevel: Type.Union([Type.Literal('regionale'), Type.Literal('provinciale'), Type.Literal('comunale')]),
  /** What a report at this level does not cover (provincial and municipal plans, forest plans, ...). */
  notCovered: Type.Array(Type.String(), { minItems: 1 }),
  severityStatus: Type.String(),
  /** Human reviews of severities and sources (who, when, what and why), kept with the pack they changed. */
  reviews: Type.Optional(Type.Array(Type.Object({ date: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }), reviewer: Type.String(), scope: Type.String(),
    note: Type.String() }, { additionalProperties: false }))),
  limits: Type.Object({ maxAreaKm2: Type.Number({ exclusiveMinimum: 0 }), approvalAboveKm2: Type.Number({ exclusiveMinimum: 0 }) }),
  disclaimer: Type.String(),
  themes: Type.Array(Theme, { minItems: 1 }),
}, { additionalProperties: false });

export type ScreeningPack = Static<typeof ScreeningPack>;
export type ScreeningTheme = ScreeningPack['themes'][number];
export type ThemeClass = Static<typeof ClassDef>;

/** Loads and validates a pack; a broken pack stops the agent from registering instead of failing per job. */
export function loadScreeningPack(path: URL): ScreeningPack {
  const pack = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (!Value.Check(ScreeningPack, pack)) {
    const errors = [...Value.Errors(ScreeningPack, pack)].slice(0, 5).map((error) => `${error.instancePath} ${error.message}`);
    throw new Error(`Invalid screening pack ${path.pathname}: ${errors.join('; ')}`);
  }
  for (const theme of pack.themes) {
    for (const layer of theme.source.layers) {
      if (layer.class && !theme.classes[layer.class]) throw new Error(`Pack ${pack.id}: layer class ${layer.class} missing in ${theme.id}`);
    }
    if (!theme.source.layers.some((layer) => layer.id === theme.health.layer)) throw new Error(`Pack ${pack.id}: health layer missing in ${theme.id}`);
  }
  return pack;
}

/** Class of one feature: fixed per layer, exact value, or the longest matching `prefix*`. */
export function classify(theme: ScreeningTheme, layerId: string, attributes: Record<string, unknown>): { key: string; def: ThemeClass } | null {
  const layer = theme.source.layers.find((item) => item.id === layerId);
  if (layer?.class) return { key: layer.class, def: theme.classes[layer.class]! };
  const field = layer?.classField ?? theme.source.classField;
  if (!field) return null;
  let value = String(attributes[field] ?? '').trim();
  if (theme.source.classPattern) value = new RegExp(theme.source.classPattern, 'u').exec(value)?.[1] ?? '';
  if (!value) return null;
  if (theme.classes[value]) return { key: value, def: theme.classes[value]! };
  const prefix = Object.keys(theme.classes).filter((key) => key.endsWith('*') && value.startsWith(key.slice(0, -1)))
    .sort((a, b) => b.length - a.length)[0];
  return prefix ? { key: prefix, def: theme.classes[prefix]! } : null;
}
