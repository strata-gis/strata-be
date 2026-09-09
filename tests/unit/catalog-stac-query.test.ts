import { expect, it } from 'vitest';
import { selectStacCollections } from '../../src/modules/datahub/catalog-stac-query.js';
const first = { url: 'https://catalog.example.test/search?bbox=1,1,2,2' };
it('uses declared compatible collections and keeps separate query cursors per requirement', () => {
  const collections = [
    { id: 'wrong', title: 'Optical', license: 'CC-BY-4.0', extent: { spatial: { bbox: [[10, 10, 12, 12]] } } },
    { id: 'optical', title: 'Optical imagery', license: 'CC-BY-4.0', summaries: { gsd: [10] } },
    { id: 'restricted', title: 'Optical', license: 'other', summaries: { gsd: [1] } },
    { id: 'thermal', title: 'Land surface temperature', license: 'CC-BY-4.0' },
  ];
  const selected = selectStacCollections(collections, { conformsTo: ['https://example.test/sort'] }, first, ['optical', 'thermal']);
  expect(selected.collections.map((c) => c.id)).toEqual(['optical', 'thermal']);
  expect(new URL(selected.request!.url).searchParams.get('collections')).toBe('optical');
  expect(new URL(selected.request!.pending![0]!.url).searchParams.get('collections')).toBe('thermal');
  expect(new URL(selected.request!.url).searchParams.get('sortby')).toBe('-datetime');
});
it('does not issue an unfiltered item search when no collection matches', () => {
  expect(selectStacCollections([{ id: 'weather', title: 'Rainfall' }], {}, first, ['trees']).request).toBeUndefined();
});
