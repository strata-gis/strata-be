import { publicUrl } from '../../core/public-http.js';
export function discoveryPageLinks(base: string, content: string) {
  const text = content.slice(0, 100_000);
  const raw = [base, ...[...text.matchAll(/href\s*=\s*["']([^"']+)["']/giu)].map((m) => m[1]!),
    ...[...text.matchAll(/\]\(([^\s)]+)(?:\s+[^)]*)?\)/gu)].map((m) => m[1]!),
    ...[...text.matchAll(/https?:\/\/[^\s<>"'\])]+/gu)].map((m) => m[0])];
  const urls = new Set<string>();
  for (const value of raw) {
    try { const url = publicUrl(new URL(value.replaceAll('&amp;', '&'), base).href); url.hash = ''; urls.add(url.href); }
    catch { /* Untrusted links with unsupported schemes are not destinations. */ }
  }
  return [...urls].slice(0, 12);
}
