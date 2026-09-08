export const THEME_PATTERNS: Record<string, RegExp> = {
  boundary: /confini|confine|boundar|limiti amministrativ|administrative/u,
  basemap: /basemap|topograf|carta tecnica|base cartograf/u,
  cadastre: /catast|cadastr|parcel/u,
  land_cover: /uso.{0,8}suolo|copertura.{0,8}suolo|land.?cover|impermeab|impervious/u,
  green: /verde pubblic|aree verdi|parchi|giardin|public green|green spaces/u,
  public_green: /verde pubblic|parchi pubblic|giardini pubblic|public green|public parks/u,
  accessible_green: /verde accessibil|parchi pubblic|accessible green|public parks/u,
  pedestrian: /pedonal|pedestrian|walking network/u,
  trees: /censimento.{0,12}arbor|censimento.{0,12}alber|localizzazione.{0,12}alber|tree inventory|alberature/u,
  ortho: /ortofoto|orthophoto|orthoimagery/u,
  canopy: /canopy|copertura arborea|tree.?cover/u,
  optical: /sentinel.?2|landsat|multispectral|ottich|optical/u,
  thermal: /termic|thermal|surface temperature|\btirs\b|\blwir|\bst_b10\b/u,
  population: /popolazione|population|demograf|censuar/u,
  roads: /strad|road|viabil|pedonal|pedestrian/u,
  constraints: /vincol|constraint|pericolosit|hazard|pgra|\bpai\b/u,
  protected: /protett|protected|natura.?2000|\bzps\b|\bsic\b/u,
  forest: /forest|boschi|bosco/u,
};

export function matchThemes(text: string, requested: string[]): string[] {
  const normalized = text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  if (/elezion|referendum|risultati elettoral/u.test(normalized)) return [];
  return requested.filter((theme) => THEME_PATTERNS[theme]?.test(normalized)
    && !(theme === 'thermal' && /impiant|caldai|stagione termica/u.test(normalized))
    && !(theme === 'cadastre' && /impiant/u.test(normalized))
    && !(theme === 'population' && /nascit|mortalita|parti gemellari|matrimoni/u.test(normalized)));
}
