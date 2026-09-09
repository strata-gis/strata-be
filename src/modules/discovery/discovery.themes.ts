export const THEME_SEARCH_TERMS: Record<string, string[]> = {
  boundary: ['confini', 'confine', 'limiti amministrativi', 'boundary', 'boundaries'],
  public_green: ['verde pubblico', 'parchi', 'giardini', 'public green', 'public parks'], accessible_green: ['verde accessibile', 'parchi pubblici', 'accessible green'],
  trees: ['alberi', 'alberate', 'alberature', 'censimento arboreo', 'tree inventory'], ortho: ['ortofoto', 'orthophoto', 'orthoimagery'],
  land_cover: ['uso del suolo', 'land cover', 'impermeabili', 'impermeabilità', 'impervious'], canopy: ['copertura arborea', 'canopy', 'tree cover'],
  optical: ['sentinel', 'landsat', 'ottiche', 'optical'], thermal: ['immagini termiche', 'thermal', 'surface temperature', 'tirs'],
  population: ['popolazione', 'population', 'demografia'], pedestrian: ['pedonale', 'pedestrian'],
  cadastre: ['catasto', 'catastale', 'cadastre'], roads: ['strade', 'viabilità', 'roads'], basemap: ['carta tecnica', 'topografica', 'basemap'],
  forest: ['foreste', 'forestale', 'boschi', 'forest'], protected: ['aree protette', 'natura 2000', 'protected'],
  constraints: ['vincoli', 'pericolosità', 'pgra', 'pai', 'constraints'],
};

export const THEME_PATTERNS: Record<string, RegExp> = {
  boundary: /confini|confine|boundar|limiti amministrativ|administrative/u,
  basemap: /basemap|topograf|carta tecnica|base cartograf/u,
  cadastre: /catast|cadastr|parcel/u,
  land_cover: /uso.{0,8}suolo|copertura.{0,8}suolo|land.?cover|impermeab|impervious/u,
  green: /verde pubblic|aree verdi|parchi|giardin|public green|green spaces/u,
  public_green: /verde pubblic|parchi pubblic|giardini pubblic|public green|public parks/u,
  accessible_green: /verde accessibil|parchi pubblic|accessible green|public parks/u,
  pedestrian: /pedonal|pedestrian|walking network/u,
  trees: /censimento.{0,12}arbor|censimento.{0,12}alber|localizzazione.{0,12}alber|tree inventory|alberature|alberate|alberi in manutenzione/u,
  ortho: /ortofoto|orthophoto|orthoimagery/u,
  canopy: /canopy|copertura arborea|tree.?cover/u,
  optical: /sentinel.?2|landsat|multispectral|ottich|optical/u,
  thermal: /termic|thermal|surface temperature|\btirs\b|\blwir|\bst_b10\b/u,
  population: /popolazione|population|demograf/u,
  roads: /strad|road|viabil|pedonal|pedestrian/u,
  constraints: /vincol|constraint|pericolosit|hazard|pgra|\bpai\b/u,
  protected: /protett|protected|natura.?2000|\bzps\b|\bsic\b/u,
  forest: /forest|boschi|bosco/u,
};

export function matchThemes(text: string, requested: string[], subject = text): string[] {
  const normalized = text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const title = subject.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const censusGeometry = /(?:sezion[ei]|are[ae]|unit[ae]|zon[ae]).{0,30}(?:censiment|censuar)|census (?:tracts|areas|boundaries)/u.test(title)
    && !/(?:^|:\s*)(?:popolazione|population)|resident|abitant|densit|contegg|population counts/u.test(title);
  const nonAdministrativeBoundary = /\bparco\b|\bparchi\b|\bparks?\b|protected|protett|catast|cadastr|parcel|census|censiment|censuar|proprieta/u.test(title)
    && !/amministrativ|administrativ|comunal|municipal/u.test(title);
  if (/elezion|referendum|risultati elettoral/u.test(normalized)) return [];
  return requested.filter((theme) => THEME_PATTERNS[theme]?.test(normalized)
    && !(theme === 'boundary' && nonAdministrativeBoundary)
    && !(theme === 'thermal' && /impiant|caldai|stagione termica/u.test(normalized))
    && !(theme === 'cadastre' && /impiant/u.test(normalized))
    && !(theme === 'population' && censusGeometry)
    && !(theme === 'population' && /nascit|mortalita|parti gemellari|matrimoni/u.test(normalized)));
}
