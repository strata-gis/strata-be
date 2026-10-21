import { VERDICT_TEXT } from './prompt.js';
import type { Section } from './sections.js';

const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/gu, (char) => `&#${char.charCodeAt(0)};`);
const BADGE: Record<string, string> = { alta: '#b42318', attenzione: '#b54708', info: '#175cd3', nessuna: '#067647', da_verificare: '#475467' };
const LEVEL: Record<string, string> = { alta: 'Criticità alta', attenzione: 'Attenzione', info: 'Informativo', nessuna: 'Nessun elemento', da_verificare: 'Da verificare' };

export interface ScreeningReport {
  title: string;
  areaLabel: string;
  areaM2: number;
  summary: string;
  summarySource: string;
  overall: { level: string; unknown: number };
  sections: Section[];
  severityStatus: string;
  sourceLevel: string;
  notCovered: string[];
  disclaimer: string;
  createdAt: string;
}

function sectionHtml(section: Section): string {
  const rows = section.classes.map((item) => `<tr><td>${escapeHtml(item.label)}</td><td>${escapeHtml(LEVEL[item.severity])}</td>`
    + `<td>${item.intersecting > 0 ? `${escapeHtml(item.pctOfArea)}% (${escapeHtml(item.areaM2)} m²)` : '—'}</td><td>${escapeHtml(item.minDistanceM)} m</td></tr>`).join('');
  const source = section.sources.map((item) => `${escapeHtml(item.provider)} – ${escapeHtml(item.dataset)}, ${escapeHtml(item.licence)}, accesso ${escapeHtml(item.retrievedAt)}`).join('<br>');
  return `<section><h2>${escapeHtml(section.id)} · ${escapeHtml(section.title)} <span class="badge" style="background:${BADGE[section.level]}">${escapeHtml(LEVEL[section.level])}</span></h2>
<p><b>Esito:</b> ${escapeHtml(VERDICT_TEXT[section.verdict])}</p>${rows ? `<table><tr><th>Classe</th><th>Gravità</th><th>Quota dell'area</th><th>Distanza</th></tr>${rows}</table>` : ''}
<p class="small"><b>Fonte:</b> ${source}<br><b>Metodo:</b> ${escapeHtml(section.method)}<br><b>Riferimenti:</b> ${escapeHtml(section.legalBasis)}</p>
${section.limitations.length ? `<ul class="small">${section.limitations.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : ''}</section>`;
}

/** Static, script-free HTML; every value escaped (served as an attachment from the API origin). */
export function reportHtml(input: ScreeningReport): string {
  return `<!doctype html><html lang="it"><head><meta charset="utf-8"><title>${escapeHtml(input.title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;color:#1d2433}table{border-collapse:collapse;width:100%;margin:.5rem 0}
td,th{border-bottom:1px solid #dde;padding:.35rem;text-align:left}.badge{color:#fff;border-radius:4px;padding:.1rem .45rem;font-size:.75rem;vertical-align:middle}
.small{font-size:.85rem;color:#475467}.level{background:#f2f4f7;border-radius:6px;padding:.5rem .75rem;font-size:.9rem}section{border-top:1px solid #eaecf0;padding-top:.5rem}</style></head><body>
<h1>${escapeHtml(input.title)}</h1><p class="small">${escapeHtml(input.areaLabel)} · ${escapeHtml(Math.round(input.areaM2))} m² · ${escapeHtml(input.createdAt)}</p>
<p><span class="badge" style="background:${BADGE[input.overall.level]}">${escapeHtml(LEVEL[input.overall.level])}</span>
${input.overall.unknown ? ` <span class="small">${escapeHtml(input.overall.unknown)} temi da verificare</span>` : ''}</p>
<p class="level"><b>Livello delle fonti: ${escapeHtml(input.sourceLevel)}.</b> Non coperti: ${input.notCovered.map(escapeHtml).join('; ')}.</p>
<p>${escapeHtml(input.summary)}</p><p class="small">Sintesi: ${escapeHtml(input.summarySource)} · ${escapeHtml(input.severityStatus)}</p>
${input.sections.map(sectionHtml).join('\n')}
<p class="small">${escapeHtml(input.disclaimer)}</p></body></html>`;
}
