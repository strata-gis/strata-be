import { expect, it } from 'vitest';
import { referenceRecall, type EvaluationReferences } from '../../scripts/discovery-eval/references.js';

const refs: EvaluationReferences = [{ city: 'Synthetic City', id: 'trees', profile: 'public_green_trees', kind: 'CKAN',
  base: 'https://example.test/api/3', metadataUrl: 'https://example.test/dataset/trees', verifiedAt: '2026-01-01T00:00:00Z',
  metadataAvailable: true, title: 'Trees', resourceUrls: ['https://example.test/table.zip', 'https://example.test/geometry.zip'], evidenceSha256: 'synthetic' }];
const scenario = { city: 'Synthetic City', profile: 'public_green_trees' };

it('does not count a recovered tabular reference as acquirable or identified GIS', () => {
  const table = { distribution: { url: refs[0]!.resourceUrls[0] }, modes: ['reference'],
    content: { kind: 'table', status: 'identified' }, eligibleRequirementsByMode: { file: [], service: [] } };
  expect(referenceRecall(refs, scenario, [table])).toMatchObject({ referenceMetadataAvailable: 1, recalledDatasets: 1,
    recalledAcquirableDatasets: 0, recalledIdentifiedGisDatasets: 0, recalledCoveredDatasets: 0, missingDatasetIds: [] });
});

it('separates authorized attempts, content identification and coverage without counting a dataset twice', () => {
  const uncertain = { distribution: { url: refs[0]!.resourceUrls[1] }, modes: ['file'],
    content: { kind: 'unknown', status: 'unverified' }, eligibleRequirementsByMode: { file: [], service: [] } };
  expect(referenceRecall(refs, scenario, [uncertain])).toMatchObject({ recalledAcquirableDatasets: 1,
    recalledIdentifiedGisDatasets: 0, recalledCoveredDatasets: 0 });
  const gis = { ...uncertain, content: { kind: 'vector', status: 'identified' } };
  expect(referenceRecall(refs, scenario, [gis, gis])).toMatchObject({ recalledDatasets: 1, recalledAcquirableDatasets: 1,
    recalledIdentifiedGisDatasets: 1, recalledCoveredDatasets: 0 });
  const covered = { ...gis, eligibleRequirementsByMode: { file: ['trees'], service: [] } };
  expect(referenceRecall(refs, scenario, [covered, gis]).recalledCoveredDatasets).toBe(1);
});
