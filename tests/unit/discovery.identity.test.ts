import { expect, it } from 'vitest';
import { ckanDatasetUri } from '../../src/modules/datahub/connectors/catalog-identity.js';
import { registryCandidates, type CandidateSource } from '../../src/modules/discovery/discovery.candidates.js';
import { parseCkanPackages } from '../../src/modules/datahub/connectors/catalog-harvest.json.js';
import { profileFor } from '../../src/modules/discovery/discovery.profiles.js';
import type { DiscoveryBrief } from '../../src/modules/discovery/discovery.intent.js';

it('shares dataset identity across the publisher catalog and an aggregator mirror', () => {
  const row = { id: 'original-id', name: 'tree-inventory', title: 'Tree inventory', resources: [{ id: 'shape', format: 'SHP', url: 'https://publisher.test/data.zip' }] };
  const direct = parseCkanPackages({ results: [row] }, 'https://publisher.test/api/3')[0]!;
  const mirror = parseCkanPackages({ results: [{ ...row, id: 'mirror-id', name: 'mirror-name',
    extras: [{ key: 'guid', value: 'http://publisher.test/dataset/tree-inventory' }] }] }, 'https://aggregator.test/api/3')[0]!;
  const source = (record: typeof direct, id: string): CandidateSource => ({ id, name: id, trustLevel: 'OFFICIAL', license: 'CC-BY-4.0', attribution: id,
    endpoints: [], catalogRecords: [{ ...record, id: record.externalId, metadata: record, harvestedAt: new Date() }] });
  const candidates = registryCandidates([source(direct, 'publisher'), source(mirror, 'aggregator')],
    { bbox: [0, 0, 1, 1], layerTypes: [] } as unknown as DiscoveryBrief, profileFor('verde_urbano', 'public_green_trees')!, 1);
  expect(candidates).toHaveLength(1);
  expect(direct.datasetUri).toEqual(mirror.datasetUri);
});
it('normalizes ODS identities but does not collapse datasets onto a publisher homepage', () => {
  expect(ckanDatasetUri({ extras: [{ key: 'guid', value: 'https://publisher.test/api/v2/catalog/datasets/trees' }] }))
    .toBe(ckanDatasetUri({ url: 'https://publisher.test/explore/dataset/trees/' }));
  expect(ckanDatasetUri({ url: 'https://publisher.test/', name: 'trees' }, 'https://aggregator.test/api/3'))
    .toBe('https://aggregator.test/dataset/trees');
});
