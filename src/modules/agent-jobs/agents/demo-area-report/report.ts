import type { Bbox } from '../../../datahub/spatial.js';
import type { MunicipalityEvidence } from './overlay.js';

const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/gu, (char) => `&#${char.charCodeAt(0)};`);

function ring([west, south, east, north]: Bbox): number[][][] {
  return [[[west, south], [east, south], [east, north], [west, north], [west, south]]];
}

export function aoiGeoJson(bbox: Bbox, title: string): string {
  return JSON.stringify({ type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { kind: 'aoi', title }, geometry: { type: 'Polygon', coordinates: ring(bbox) } },
  ] });
}

/** AOI plus municipality envelopes, loadable as a layer in QGIS. */
export function layersGeoJson(bbox: Bbox, title: string, municipalities: MunicipalityEvidence[]): string {
  return JSON.stringify({ type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { kind: 'aoi', title }, geometry: { type: 'Polygon', coordinates: ring(bbox) } },
    ...municipalities.map((item) => ({ type: 'Feature',
      properties: { kind: 'municipality_envelope', evidence: item.id, istat: item.code, name: item.name, overlapPct: item.overlapPct },
      geometry: { type: 'Polygon', coordinates: ring(item.bbox) } })),
  ] });
}

export interface ReportInput {
  title: string;
  summary: string;
  summarySource: string;
  areaKm2: number;
  perimeterKm: number;
  municipalities: MunicipalityEvidence[];
  municipalitiesTotal: number;
  sources: string[];
  disclaimer: string;
  createdAt: string;
}

/** Static, script-free HTML; every value is escaped (served from the API origin as an attachment). */
export function reportHtml(input: ReportInput): string {
  const rows = input.municipalities.map((item) =>
    `<tr><td>${escapeHtml(item.id)}</td><td>${escapeHtml(item.name)}</td><td>${escapeHtml(item.province)}</td><td>${escapeHtml(item.overlapPct)}%</td></tr>`).join('');
  return `<!doctype html><html lang="it"><head><meta charset="utf-8"><title>${escapeHtml(input.title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#1d2433}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #dde;padding:.35rem;text-align:left}small{color:#5b6475}</style></head><body>
<h1>${escapeHtml(input.title)}</h1><p>${escapeHtml(input.summary)}</p>
<p><small>Sintesi: ${escapeHtml(input.summarySource)} · creato ${escapeHtml(input.createdAt)}</small></p>
<h2>Misure</h2><p>Area ${escapeHtml(input.areaKm2)} km² · perimetro ${escapeHtml(input.perimeterKm)} km · comuni ${escapeHtml(input.municipalitiesTotal)}</p>
<h2>Comuni (involucri ISTAT)</h2><table><tr><th>Evidenza</th><th>Comune</th><th>Provincia</th><th>Quota area</th></tr>${rows}</table>
<h2>Fonti</h2><ul>${input.sources.map((source) => `<li>${escapeHtml(source)}</li>`).join('')}</ul>
<p><small>${escapeHtml(input.disclaimer)}</small></p></body></html>`;
}
