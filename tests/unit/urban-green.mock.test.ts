import { describe, expect, it } from 'vitest';
import { createUrbanGreenMockConnector, SYNTHETIC_URBAN_GREEN_FIXTURE } from '../../src/modules/urban-green/urban-green.mock.js';

const context = { workspaceId: 'workspace_synthetic_green', actorId: 'user_reviewer' };

function connector() {
  let id = 0;
  return createUrbanGreenMockConnector(SYNTHETIC_URBAN_GREEN_FIXTURE, {
    now: () => new Date('2026-10-26T12:00:00.000Z'),
    id: () => String(++id).padStart(3, '0'),
  });
}

describe('canonical Urban Green connector mock', () => {
  it('reads workspace-scoped inventory, inspections, work orders and sync state', async () => {
    const mock = connector();
    await expect(mock.listManagedAreas(context)).resolves.toEqual([
      { id: 'area_north', name: 'Synthetic North Park', version: '1' },
    ]);
    await expect(mock.getAssetInventory(context, 'area_north')).resolves.toHaveLength(2);
    await expect(mock.getInspections(context, ['tree_002'])).resolves.toMatchObject([{ outcome: 'FOLLOW_UP' }]);
    await expect(mock.getOpenWorkOrders(context, 'area_north')).resolves.toEqual([]);
    await expect(mock.getSyncStatus(context)).resolves.toMatchObject({ mode: 'mock', state: 'IDLE' });
    await expect(mock.listManagedAreas({ ...context, workspaceId: 'workspace_other' }))
      .rejects.toMatchObject({ code: 'connector_workspace_forbidden' });
  });

  it('creates drafts idempotently and rejects changed payloads or stale versions', async () => {
    const mock = connector();
    const input = { idempotencyKey: 'draft-1', proposals: [{ assetId: 'tree_002', action: 'Inspect crown', expectedVersion: '1' }] };
    const first = await mock.createDraftWorkOrders(context, input);
    const replay = await mock.createDraftWorkOrders(context, input);
    expect(replay).toEqual(first);
    await expect(mock.createDraftWorkOrders(context, { ...input, proposals: [{ ...input.proposals[0]!, action: 'Different action' }] }))
      .rejects.toMatchObject({ code: 'idempotency_conflict' });
    await expect(mock.createDraftWorkOrders(context, { idempotencyKey: 'draft-2',
      proposals: [{ assetId: 'tree_002', action: 'Inspect crown', expectedVersion: '0' }] }))
      .rejects.toMatchObject({ code: 'connector_version_conflict' });
  });

  it('submits only approved drafts and exports a stable audit receipt', async () => {
    const mock = connector();
    const draft = await mock.createDraftWorkOrders(context, { idempotencyKey: 'draft-1',
      proposals: [{ assetId: 'tree_001', action: 'Schedule synthetic inspection', expectedVersion: '3' }] });
    await expect(mock.submitApprovedWorkOrders(context, { workOrderIds: [draft.workOrders[0]!.id], expertDecisionId: '', idempotencyKey: 'submit-1' }))
      .rejects.toMatchObject({ code: 'expert_decision_required' });
    const submitted = await mock.submitApprovedWorkOrders(context, {
      workOrderIds: [draft.workOrders[0]!.id], expertDecisionId: 'decision_001', idempotencyKey: 'submit-1',
    });
    expect(submitted.workOrders[0]).toMatchObject({ status: 'OPEN', version: '2' });
    await expect(mock.submitApprovedWorkOrders(context, {
      workOrderIds: [draft.workOrders[0]!.id], expertDecisionId: 'decision_001', idempotencyKey: 'submit-1',
    })).resolves.toEqual(submitted);
    await expect(mock.exportAuditReceipt(context, submitted.receipt.id)).resolves.toEqual(submitted.receipt);
  });

  it('prepares inventory without applying it and rejects duplicate ids', async () => {
    const mock = connector();
    const assets = await mock.getAssetInventory(context, 'area_north');
    await expect(mock.prepareInventoryImport(context, { assets, idempotencyKey: 'inventory-1' }))
      .resolves.toMatchObject({ status: 'PREPARED', objectIds: ['tree_001', 'tree_002'] });
    await expect(mock.prepareInventoryImport(context, { assets: [assets[0]!, assets[0]!], idempotencyKey: 'inventory-2' }))
      .rejects.toMatchObject({ code: 'inventory_duplicate_asset' });
  });
});
