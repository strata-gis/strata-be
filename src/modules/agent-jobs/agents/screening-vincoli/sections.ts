import type { ThemeAcquisition } from './acquire.js';
import type { ClassOverlay } from './overlay.js';
import type { ScreeningPack, ScreeningTheme } from './pack.js';

/** non_mappato: a source meant to cover the whole region has nothing on this area (not the same as absent). */
export type Verdict = 'presente' | 'vicino' | 'assente' | 'sconosciuto' | 'non_mappato';
export type SectionLevel = 'alta' | 'attenzione' | 'info' | 'nessuna' | 'da_verificare';

export interface SectionClass {
  key: string;
  code: string;
  label: string;
  severity: 'alta' | 'attenzione' | 'info';
  intersecting: number;
  areaM2: number;
  pctOfArea: number;
  minDistanceM: number;
}

/** One report section, shaped like a SiteScope section: verdict, classes, sources, limits, method. */
export interface Section {
  id: string;
  themeId: string;
  title: string;
  verdict: Verdict;
  level: SectionLevel;
  classes: SectionClass[];
  sources: Array<{ provider: string; dataset: string; endpoint: string; layers: string[]; licence: string; licenceUrl: string;
    attribution: string; metadata: string; retrievedAt: string }>;
  limitations: string[];
  legalBasis: string;
  method: string;
  truncated: boolean;
}

const RANK = { alta: 3, attenzione: 2, info: 1 } as const;
// A polygon that only touches the area (shared border, simplification slivers) is near it, not on it.
const CONTACT_MAX_M2 = 100;
const CONTACT_MAX_PCT = 0.1;
// Below this share a full-coverage source leaves part of the area unmapped.
const COVERED_MIN_PCT = 95;

function method(theme: ScreeningTheme): string {
  const how = theme.source.protocol === 'ARCGIS_REST' ? 'interrogazione ArcGIS REST con intersezione esatta' : 'interrogazione WFS per riquadro';
  return `${how}; intersezione, quota d'area e distanza calcolate con GDAL/SpatiaLite in EPSG:32632`
    + (theme.searchRadiusM > 0 ? `; elementi entro ${theme.searchRadiusM} m segnalati come vicini` : '');
}

function verdictOf(theme: ScreeningTheme, acquisition: ThemeAcquisition, classes: SectionClass[]): Verdict {
  if (acquisition.status === 'failed') return 'sconosciuto';
  if (classes.some((item) => item.intersecting > 0)) return 'presente';
  if (theme.searchRadiusM > 0 && classes.some((item) => item.minDistanceM <= theme.searchRadiusM)) return 'vicino';
  // A layer that did not answer may hold the constraint: without a positive finding it stays unknown.
  if (acquisition.status === 'partial') return 'sconosciuto';
  if (theme.coverage === 'completa') return 'non_mappato';
  if (acquisition.features.length === 0 && !acquisition.emptyVerified) return 'sconosciuto';
  return 'assente';
}

const worst = (items: SectionClass[]) =>
  items.reduce<SectionClass['severity']>((max, item) => (RANK[item.severity] > RANK[max] ? item.severity : max), 'info');

function levelOf(theme: ScreeningTheme, verdict: Verdict, classes: SectionClass[]): SectionLevel {
  if (verdict === 'sconosciuto' || verdict === 'non_mappato') return 'da_verificare';
  if (verdict === 'assente') return 'nessuna';
  const near = classes.filter((item) => item.intersecting === 0 && theme.searchRadiusM > 0 && item.minDistanceM <= theme.searchRadiusM);
  // A constraint near the area (not on it) asks for a check, it is never "high".
  const nearLevel = near.length ? (worst(near) === 'alta' ? 'attenzione' : worst(near)) : 'info';
  if (verdict === 'vicino') return nearLevel;
  // A minor class on the area does not hide a severe one next to it (e.g. a flood zone on it, an active landslide nearby).
  const onArea = worst(classes.filter((item) => item.intersecting > 0));
  return RANK[nearLevel] > RANK[onArea] ? nearLevel : onArea;
}

/** Polygon classes that only touch the area count as near it (distance 0), lines and points that cross it stay on it. */
function onlyTouches(item: ClassOverlay): boolean {
  return item.dimension === 2 && item.intersecting > 0 && item.areaM2 < CONTACT_MAX_M2 && item.pctOfArea < CONTACT_MAX_PCT;
}

function coverageLimitation(theme: ScreeningTheme, verdict: Verdict, classes: SectionClass[]): string[] {
  if (theme.coverage !== 'completa') return [];
  if (verdict === 'non_mappato') return ['La fonte regionale non copre quest\'area: verificare presso il comune (PGT) o la provincia.'];
  const covered = Math.min(100, Math.round(classes.reduce((sum, item) => sum + item.pctOfArea, 0)));
  return verdict === 'presente' && covered < COVERED_MIN_PCT
    ? [`La fonte regionale copre circa il ${covered}% dell'area: per il resto verificare presso il comune (PGT) o la provincia.`] : [];
}

/** Deterministic verdicts: a failed or unverifiable source is "sconosciuto", never "assente". */
export function buildSections(pack: ScreeningPack, acquisitions: ThemeAcquisition[], overlay: ClassOverlay[]): Section[] {
  return pack.themes.map((theme, index) => {
    const acquisition = acquisitions.find((item) => item.themeId === theme.id)
      ?? { themeId: theme.id, status: 'failed' as const, features: [], truncated: false, emptyVerified: false, retrievedAt: '' };
    const classes = overlay.filter((item) => item.theme === theme.id).flatMap((item) => {
      const def = theme.classes[item.classKey];
      return def ? [{ key: item.classKey, code: def.code, label: def.label, severity: def.severity, intersecting: onlyTouches(item) ? 0 : item.intersecting,
        areaM2: item.areaM2, pctOfArea: item.pctOfArea, minDistanceM: item.minDistanceM }] : [];
    }).sort((a, b) => RANK[b.severity] - RANK[a.severity] || b.pctOfArea - a.pctOfArea || a.minDistanceM - b.minDistanceM);
    const verdict = verdictOf(theme, acquisition, classes);
    return {
      id: `S${index + 1}`,
      themeId: theme.id,
      title: theme.title,
      verdict,
      level: levelOf(theme, verdict, classes),
      classes,
      sources: [{ provider: theme.source.provider, dataset: theme.source.dataset, endpoint: theme.source.endpoint,
        layers: theme.source.layers.map((layer) => layer.id), licence: theme.licence.id, licenceUrl: theme.licence.url,
        attribution: theme.licence.attribution, metadata: theme.licence.metadata, retrievedAt: acquisition.retrievedAt }],
      limitations: [...theme.limitations, ...coverageLimitation(theme, verdict, classes), ...(acquisition.truncated ? ['Risultati troncati al limite di elementi del servizio.'] : []),
        ...(acquisition.status === 'failed' ? ['Il servizio non ha risposto: verificare sul geoportale.'] : []),
        ...(acquisition.status === 'partial' ? [`Alcuni layer non hanno risposto (${acquisition.failedLayers?.join(', ')}): verificare sul geoportale.`] : [])],
      legalBasis: theme.legalBasis,
      method: method(theme),
      truncated: acquisition.truncated,
    };
  });
}

/** Overall level of the screening: the worst section, unknown sources called out separately. */
export function overallLevel(sections: Section[]): { level: 'alta' | 'attenzione' | 'info' | 'nessuna'; unknown: number } {
  const order = ['nessuna', 'info', 'attenzione', 'alta'] as const;
  const level = sections.reduce<(typeof order)[number]>((max, section) => {
    const value = section.level === 'da_verificare' ? 'nessuna' : section.level;
    return order.indexOf(value) > order.indexOf(max) ? value : max;
  }, 'nessuna');
  return { level, unknown: sections.filter((section) => section.verdict === 'sconosciuto' || section.verdict === 'non_mappato').length };
}
