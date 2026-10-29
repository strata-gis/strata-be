import { Type } from 'typebox';

const Id = Type.String({ minLength: 1, maxLength: 64 });
const Capability = Type.Object({ name: Type.String({ minLength: 1, maxLength: 100 }),
  metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown())) }, { additionalProperties: false });

export const DeviceParams = Type.Object({ id: Id });
export const TaskParams = Type.Object({ id: Id });
export const DeviceListQuery = Type.Object({ workspaceId: Id });
export const TaskListQuery = Type.Object({ workspaceId: Id, status: Type.Optional(Type.String({ maxLength: 40 })) });
export const PairingCodeBody = Type.Object({ workspaceId: Id, name: Type.String({ minLength: 1, maxLength: 120 }) }, { additionalProperties: false });
export const PairBody = Type.Object({ code: Type.String({ minLength: 8, maxLength: 64 }), platform: Type.String({ minLength: 1, maxLength: 40 }),
  version: Type.String({ minLength: 1, maxLength: 40 }), machineName: Type.Optional(Type.String({ maxLength: 120 })),
  capabilities: Type.Array(Capability, { maxItems: 100 }) }, { additionalProperties: false });
export const RunnerHeartbeatBody = Type.Object({ installationId: Id, capabilities: Type.Optional(Type.Array(Capability, { maxItems: 100 })) },
  { additionalProperties: false });
export const CreateRemoteTaskBody = Type.Object({ workspaceId: Id, agentJobId: Id, deviceId: Id,
  capability: Type.String({ minLength: 1, maxLength: 100 }), projectFingerprint: Type.String({ minLength: 1, maxLength: 256 }),
  payload: Type.Record(Type.String(), Type.Unknown()) }, { additionalProperties: false });
export const ClaimBody = Type.Object({ installationId: Id }, { additionalProperties: false });
export const LeaseBody = Type.Object({ installationId: Id, leaseToken: Type.String({ minLength: 32, maxLength: 256 }),
  requestId: Type.String({ minLength: 8, maxLength: 128 }) });
export const ProgressBody = Type.Intersect([LeaseBody, Type.Object({ phase: Type.String({ minLength: 1, maxLength: 100 }),
  done: Type.Integer({ minimum: 0 }), total: Type.Integer({ minimum: 0 }), data: Type.Optional(Type.Record(Type.String(), Type.Unknown())) })]);
export const ResultBody = Type.Intersect([LeaseBody, Type.Object({ status: Type.Union([Type.Literal('SUCCEEDED'), Type.Literal('PARTIAL'), Type.Literal('FAILED')]),
  result: Type.Optional(Type.Record(Type.String(), Type.Unknown())), errorCode: Type.Optional(Type.String({ maxLength: 100 })) })]);

export const SuccessResponse = Type.Object({ success: Type.Boolean() });
export const PairingCodeResponse = Type.Object({ deviceId: Id, code: Type.String(), expiresAt: Type.String() });
export const PairResponse = Type.Object({ deviceId: Id, installationId: Id, credential: Type.String() });
export const CredentialResponse = Type.Object({ credential: Type.String() });
export const DeviceResponse = Type.Object({ id: Id, workspaceId: Id, name: Type.String(), status: Type.String(),
  lastSeenAt: Type.Union([Type.String(), Type.Null()]), revokedAt: Type.Union([Type.String(), Type.Null()]), capabilities: Type.Array(Type.String()) });
export const DevicesResponse = Type.Object({ items: Type.Array(DeviceResponse) });
export const RemoteTaskResponse = Type.Object({ id: Id, agentJobId: Id, workspaceId: Id, deviceId: Id, capability: Type.String(),
  projectFingerprint: Type.String(), status: Type.String(), cancelRequested: Type.Boolean(), createdAt: Type.String() });
export const RemoteTasksResponse = Type.Object({ items: Type.Array(RemoteTaskResponse) });
export const TaskDetailResponse = Type.Intersect([RemoteTaskResponse, Type.Object({ events: Type.Array(Type.Object({
  seq: Type.Integer(), type: Type.String(), data: Type.Record(Type.String(), Type.Unknown()), createdAt: Type.String(),
})) })]);
export const ClaimResponse = Type.Object({ task: Type.Union([Type.Intersect([RemoteTaskResponse,
  Type.Object({ payload: Type.Record(Type.String(), Type.Unknown()), leaseToken: Type.String(), leaseExpiresAt: Type.String() })]), Type.Null()]) });
