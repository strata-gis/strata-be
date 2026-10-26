import { randomUUID } from 'node:crypto';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { payloadHash } from '../../core/idempotency.js';
import type {
  AuditReceipt,
  ConnectorContext,
  GreenAsset,
  Inspection,
  ManagedArea,
  SyncStatus,
  UrbanGreenConnector,
  WorkOrder,
} from './urban-green.connector.js';

export interface UrbanGreenMockFixture {
  workspaceId: string;
  managedAreas: ManagedArea[];
  assets: GreenAsset[];
  inspections: Inspection[];
  workOrders: WorkOrder[];
}

const copy = <T>(value: T): T => structuredClone(value);

/**
 * Deterministic, workspace-scoped connector used by the generic pilot and contract tests.
 * It never calls R3GIS and refuses cross-workspace access or unapproved submission.
 */
export function createUrbanGreenMockConnector(
  fixture: UrbanGreenMockFixture,
  options: { now?: () => Date; id?: () => string } = {},
): UrbanGreenConnector {
  const now = options.now ?? (() => new Date());
  const nextId = options.id ?? randomUUID;
  const workOrders = new Map(fixture.workOrders.map((item) => [item.id, copy(item)]));
  const receipts = new Map<string, AuditReceipt>();
  const receiptByKey = new Map<string, AuditReceipt>();

  function authorize(context: ConnectorContext) {
    if (context.workspaceId !== fixture.workspaceId) throw forbidden('Connector is bound to another workspace', 'connector_workspace_forbidden');
    if (!context.actorId) throw forbidden('Connector actor is required', 'connector_actor_required');
  }

  function validateIdempotencyKey(key: string) {
    if (!/^[\x21-\x7e]{1,128}$/u.test(key)) throw badRequest('Idempotency key is required', 'idempotency_key_required');
  }

  function receipt(context: ConnectorContext, operation: AuditReceipt['operation'], key: string, request: unknown,
    status: AuditReceipt['status'], objectIds: string[], expertDecisionId?: string): AuditReceipt {
    validateIdempotencyKey(key);
    const hash = payloadHash(operation, request);
    const scopedKey = `${context.workspaceId}:${operation}:${key}`;
    const previous = receiptByKey.get(scopedKey);
    if (previous) {
      if (previous.requestHash !== hash) throw conflict('Idempotency key already used with another payload', 'idempotency_conflict');
      return copy(previous);
    }
    const created: AuditReceipt = {
      id: `receipt_${nextId()}`,
      workspaceId: context.workspaceId,
      operation,
      idempotencyKey: key,
      requestHash: hash,
      status,
      objectIds: [...objectIds],
      ...(expertDecisionId ? { expertDecisionId } : {}),
      createdAt: now().toISOString(),
    };
    receipts.set(created.id, created);
    receiptByKey.set(scopedKey, created);
    return copy(created);
  }

  return {
    async listManagedAreas(context) {
      authorize(context);
      return copy(fixture.managedAreas);
    },
    async getAssetInventory(context, managedAreaId) {
      authorize(context);
      if (!fixture.managedAreas.some((area) => area.id === managedAreaId)) throw notFound('Managed area not found', 'managed_area_not_found');
      return copy(fixture.assets.filter((asset) => asset.managedAreaId === managedAreaId));
    },
    async getInspections(context, assetIds) {
      authorize(context);
      const allowed = new Set(fixture.assets.map((asset) => asset.id));
      if (assetIds.some((id) => !allowed.has(id))) throw notFound('Asset not found', 'green_asset_not_found');
      const wanted = new Set(assetIds);
      return copy(fixture.inspections.filter((inspection) => wanted.has(inspection.assetId)));
    },
    async getOpenWorkOrders(context, managedAreaId) {
      authorize(context);
      const assets = new Set(fixture.assets.filter((asset) => asset.managedAreaId === managedAreaId).map((asset) => asset.id));
      return copy([...workOrders.values()].filter((item) => assets.has(item.assetId) && item.status !== 'CLOSED'));
    },
    async getSyncStatus(context): Promise<SyncStatus> {
      authorize(context);
      const latest = [...receipts.values()].at(-1);
      return { connector: 'urban-green-mock', mode: 'mock', state: latest ? 'SUCCEEDED' : 'IDLE',
        ...(latest ? { lastReceiptId: latest.id } : {}), checkedAt: now().toISOString() };
    },
    async prepareInventoryImport(context, input) {
      authorize(context);
      validateIdempotencyKey(input.idempotencyKey);
      const ids = input.assets.map((asset) => asset.id);
      if (new Set(ids).size !== ids.length) throw badRequest('Inventory contains duplicate asset ids', 'inventory_duplicate_asset');
      return receipt(context, 'PREPARE_INVENTORY_IMPORT', input.idempotencyKey, input.assets, 'PREPARED', ids);
    },
    async createDraftWorkOrders(context, input) {
      authorize(context);
      validateIdempotencyKey(input.idempotencyKey);
      if (!input.proposals.length) throw badRequest('At least one work order proposal is required', 'work_order_proposals_required');
      const replay = receiptByKey.get(`${context.workspaceId}:CREATE_DRAFT_WORK_ORDERS:${input.idempotencyKey}`);
      if (replay) {
        const checked = receipt(context, 'CREATE_DRAFT_WORK_ORDERS', input.idempotencyKey, input.proposals, 'DRAFTED', replay.objectIds);
        return { workOrders: copy(checked.objectIds.map((id) => workOrders.get(id)!)), receipt: checked };
      }
      const assets = new Map(fixture.assets.map((asset) => [asset.id, asset]));
      const created = input.proposals.map((proposal) => {
        const asset = assets.get(proposal.assetId);
        if (!asset) throw notFound('Asset not found', 'green_asset_not_found');
        if (asset.version !== proposal.expectedVersion) throw conflict('Asset version changed', 'connector_version_conflict');
        if (!proposal.action.trim()) throw badRequest('Work order action is required', 'work_order_action_required');
        return { id: `work_${nextId()}`, assetId: asset.id, action: proposal.action.trim(), status: 'DRAFT' as const, version: '1' };
      });
      for (const item of created) workOrders.set(item.id, item);
      const createdReceipt = receipt(context, 'CREATE_DRAFT_WORK_ORDERS', input.idempotencyKey, input.proposals, 'DRAFTED', created.map((item) => item.id));
      return { workOrders: copy(created), receipt: createdReceipt };
    },
    async submitApprovedWorkOrders(context, input) {
      authorize(context);
      validateIdempotencyKey(input.idempotencyKey);
      if (!input.expertDecisionId.trim()) throw forbidden('Expert approval is required', 'expert_decision_required');
      if (!input.workOrderIds.length || new Set(input.workOrderIds).size !== input.workOrderIds.length) {
        throw badRequest('Work order ids must be non-empty and unique', 'work_order_ids_invalid');
      }
      const replay = receiptByKey.get(`${context.workspaceId}:SUBMIT_APPROVED_WORK_ORDERS:${input.idempotencyKey}`);
      if (replay) {
        const checked = receipt(context, 'SUBMIT_APPROVED_WORK_ORDERS', input.idempotencyKey,
          { workOrderIds: input.workOrderIds, expertDecisionId: input.expertDecisionId }, 'SUBMITTED', replay.objectIds, input.expertDecisionId);
        return { workOrders: copy(checked.objectIds.map((id) => workOrders.get(id)!)), receipt: checked };
      }
      const selected = input.workOrderIds.map((id) => {
        const item = workOrders.get(id);
        if (!item) throw notFound('Work order not found', 'work_order_not_found');
        if (item.status !== 'DRAFT') throw conflict('Only draft work orders can be submitted', 'work_order_not_draft');
        return item;
      });
      for (const item of selected) workOrders.set(item.id, { ...item, status: 'OPEN', version: String(Number(item.version) + 1) });
      const submitted = selected.map((item) => workOrders.get(item.id)!);
      const submittedReceipt = receipt(context, 'SUBMIT_APPROVED_WORK_ORDERS', input.idempotencyKey,
        { workOrderIds: input.workOrderIds, expertDecisionId: input.expertDecisionId }, 'SUBMITTED', input.workOrderIds, input.expertDecisionId);
      return { workOrders: copy(submitted), receipt: submittedReceipt };
    },
    async exportAuditReceipt(context, receiptId) {
      authorize(context);
      const value = receipts.get(receiptId);
      if (!value) throw notFound('Audit receipt not found', 'audit_receipt_not_found');
      return copy(value);
    },
  };
}

export const SYNTHETIC_URBAN_GREEN_FIXTURE: UrbanGreenMockFixture = {
  workspaceId: 'workspace_synthetic_green',
  managedAreas: [{ id: 'area_north', name: 'Synthetic North Park', version: '1' }],
  assets: [
    { id: 'tree_001', managedAreaId: 'area_north', kind: 'TREE', label: 'Synthetic oak 001', status: 'ACTIVE', version: '3' },
    { id: 'tree_002', managedAreaId: 'area_north', kind: 'TREE', label: 'Synthetic lime 002', status: 'NEEDS_REVIEW', version: '1' },
  ],
  inspections: [{ id: 'inspection_001', assetId: 'tree_002', inspectedAt: '2026-10-01T09:00:00.000Z', outcome: 'FOLLOW_UP', version: '1' }],
  workOrders: [],
};
