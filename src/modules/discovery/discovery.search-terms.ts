import type { DiscoveryProfile } from './discovery.profiles.js';
const terms: Record<string, string[]> = {
  boundary: ['confini', 'confine', 'limiti amministrativi', 'boundary', 'boundaries'],
  public_green: ['verde pubblico', 'parchi', 'giardini', 'public green'], accessible_green: ['verde accessibile', 'parchi pubblici', 'accessible green'],
  trees: ['alberi', 'alberature', 'censimento arboreo', 'tree inventory'], ortho: ['ortofoto', 'orthophoto', 'orthoimagery'],
  land_cover: ['uso del suolo', 'land cover', 'impermeabili', 'impermeabilità', 'impervious'], canopy: ['copertura arborea', 'canopy', 'tree cover'],
  optical: ['sentinel', 'landsat', 'ottiche', 'optical'], thermal: ['immagini termiche', 'thermal', 'surface temperature', 'tirs'],
  population: ['popolazione', 'population', 'demografia'], pedestrian: ['pedonale', 'pedestrian'],
  cadastre: ['catasto', 'catastale', 'cadastre'], roads: ['strade', 'viabilità', 'roads'], basemap: ['carta tecnica', 'topografica', 'basemap'],
  forest: ['foreste', 'forestale', 'boschi', 'forest'], protected: ['aree protette', 'natura 2000', 'protected'],
  constraints: ['vincoli', 'pericolosità', 'pgra', 'pai', 'constraints'],
};
export function discoverySearchTerms(profile: DiscoveryProfile) {
  return [...new Set([...profile.required, ...profile.complementary].flatMap((theme) => terms[theme] ?? [theme]))];
}
