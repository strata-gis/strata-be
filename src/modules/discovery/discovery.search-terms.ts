import type { DiscoveryProfile } from './discovery.profiles.js';
import { THEME_SEARCH_TERMS } from './discovery.themes.js';
export function discoverySearchTerms(profile: DiscoveryProfile) {
  return [...new Set([...profile.required, ...profile.complementary].flatMap((theme) => THEME_SEARCH_TERMS[theme] ?? [theme]))];
}
