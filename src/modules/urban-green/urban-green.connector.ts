export interface ConnectorContext {
  workspaceId: string;
  actorId: string;
}

export interface ManagedArea {
  id: string;
  name: string;
  version: string;
}

export interface GreenAsset {
  id: string;
  managedAreaId: string;
  kind: 'TREE' | 'PLAY_EQUIPMENT' | 'SURFACE' | 'STREET_FURNITURE';
  label: string;
  status: 'ACTIVE' | 'NEEDS_REVIEW' | 'RETIRED';
  version: string;
}

export interface Inspection {
  id: string;
  assetId: string;
  inspectedAt: string;
  outcome: 'PASS' | 'FOLLOW_UP' | 'UNSAFE';
  version: string;
}

export interface WorkOrder {
  id: string;
  assetId: string;
  action: string;
  status: 'DRAFT' | 'OPEN' | 'CLOSED';
  version: string;
}

export interface SyncStatus {
  connector: string;
  mode: 'mock' | 'api' | 'file_exchange';
  state: 'IDLE' | 'PENDING' | 'SUCCEEDED' | 'FAILED';
  lastReceiptId?: string;
  checkedAt: string;
}

export interface AuditReceipt {
  id: string;
  workspaceId: string;
  operation: 'PREPARE_INVENTORY_IMPORT' | 'CREATE_DRAFT_WORK_ORDERS' | 'SUBMIT_APPROVED_WORK_ORDERS';
  idempotencyKey: string;
  requestHash: string;
  status: 'PREPARED' | 'DRAFTED' | 'SUBMITTED';
  objectIds: string[];
  expertDecisionId?: string;
  createdAt: string;
}

export interface UrbanGreenConnector {
  listManagedAreas(context: ConnectorContext): Promise<ManagedArea[]>;
  getAssetInventory(context: ConnectorContext, managedAreaId: string): Promise<GreenAsset[]>;
  getInspections(context: ConnectorContext, assetIds: string[]): Promise<Inspection[]>;
  getOpenWorkOrders(context: ConnectorContext, managedAreaId: string): Promise<WorkOrder[]>;
  getSyncStatus(context: ConnectorContext): Promise<SyncStatus>;
  prepareInventoryImport(context: ConnectorContext, input: { assets: GreenAsset[]; idempotencyKey: string }): Promise<AuditReceipt>;
  createDraftWorkOrders(context: ConnectorContext, input: {
    proposals: Array<{ assetId: string; action: string; expectedVersion: string }>;
    idempotencyKey: string;
  }): Promise<{ workOrders: WorkOrder[]; receipt: AuditReceipt }>;
  submitApprovedWorkOrders(context: ConnectorContext, input: {
    workOrderIds: string[];
    expertDecisionId: string;
    idempotencyKey: string;
  }): Promise<{ workOrders: WorkOrder[]; receipt: AuditReceipt }>;
  exportAuditReceipt(context: ConnectorContext, receiptId: string): Promise<AuditReceipt>;
}
