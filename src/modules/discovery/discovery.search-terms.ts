import type { DiscoveryProfile } from './discovery.profiles.js';
import { THEME_SEARCH_TERMS } from './discovery.themes.js';
export function discoverySearchTerms(profile: DiscoveryProfile) {
  return [...new Set([...profile.required, ...profile.complementary].flatMap((theme) => THEME_SEARCH_TERMS[theme] ?? [theme]))];
}
export function discoveryCatalogQuery(terms: string[]) {
  // Explicit fields work with CKAN catalogs whose default query parser treats a bare OR as text.
  return `(${terms.flatMap((term) => ['title', 'notes', 'tags'].map((field) => `${field}:${JSON.stringify(term)}`)).join(' OR ')})`;
}
