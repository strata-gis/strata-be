import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { errorResponses } from '../../core/schemas.js';
import { ClaimBody, ClaimResponse, CreateRemoteTaskBody, CredentialResponse, DeviceListQuery, DeviceParams, DevicesResponse,
  PairBody, PairingCodeBody, PairingCodeResponse, PairResponse, ProgressBody, RemoteTaskResponse, RemoteTasksResponse, ResultBody,
  RunnerHeartbeatBody, SuccessResponse, TaskDetailResponse, TaskListQuery, TaskParams } from './remote-runner.schema.js';
import type { RemoteRunnerService } from './remote-runner.service.js';

function bearer(request: FastifyRequest): string | null {
  const value = request.headers.authorization;
  return value?.startsWith('Bearer ') ? value.slice(7).trim() : null;
}

export function createRemoteRunnerRoutes(service: RemoteRunnerService): FastifyPluginAsync {
  return async (fastify) => {
    const app = fastify.withTypeProvider<TypeBoxTypeProvider>();
    const user = { preHandler: app.authenticate };
    const base = { tags: ['remote-runner'] };

    app.post('/remote-runner/pairing-codes', { ...user, schema: { ...base, security: [{ bearerAuth: [] }], body: PairingCodeBody,
      response: { 200: PairingCodeResponse, ...errorResponses } } }, (request) => service.createPairing(request.user, request.body));
    app.post('/remote-runner/pair', { schema: { ...base, body: PairBody, response: { 200: PairResponse, ...errorResponses } } },
      (request) => service.pair(request.body));
    app.post('/remote-runner/heartbeat', { schema: { ...base, security: [{ bearerAuth: [] }], body: RunnerHeartbeatBody,
      response: { 200: SuccessResponse, ...errorResponses } } }, (request) => service.heartbeat(bearer(request), request.body));
    app.post('/remote-runner/credentials/rotate', { schema: { ...base, security: [{ bearerAuth: [] }], body: ClaimBody,
      response: { 200: CredentialResponse, ...errorResponses } } }, (request) => service.rotateCredential(bearer(request), request.body.installationId));
    app.get('/remote-runner/devices', { ...user, schema: { ...base, security: [{ bearerAuth: [] }], querystring: DeviceListQuery,
      response: { 200: DevicesResponse, ...errorResponses } } }, (request) => service.listDevices(request.user, request.query.workspaceId));
    app.delete('/remote-runner/devices/:id', { ...user, schema: { ...base, security: [{ bearerAuth: [] }], params: DeviceParams,
      response: { 200: SuccessResponse, ...errorResponses } } }, (request) => service.revoke(request.user, request.params.id));
    app.post('/remote-runner/tasks', { ...user, schema: { ...base, security: [{ bearerAuth: [] }], body: CreateRemoteTaskBody,
      response: { 202: RemoteTaskResponse, ...errorResponses } } }, async (request, reply) => reply.code(202).send(
      await service.createTask(request.user, request.body, request.headers['idempotency-key'])));
    app.get('/remote-runner/tasks', { ...user, schema: { ...base, security: [{ bearerAuth: [] }], querystring: TaskListQuery,
      response: { 200: RemoteTasksResponse, ...errorResponses } } },
    (request) => service.listTasks(request.user, request.query.workspaceId, request.query.status));
    app.get('/remote-runner/tasks/:id', { ...user, schema: { ...base, security: [{ bearerAuth: [] }], params: TaskParams,
      response: { 200: TaskDetailResponse, ...errorResponses } } }, (request) => service.getTask(request.user, request.params.id));
    app.post('/remote-runner/tasks/claim', { schema: { ...base, security: [{ bearerAuth: [] }], body: ClaimBody,
      response: { 200: ClaimResponse, ...errorResponses } } }, (request) => service.claim(bearer(request), request.body.installationId));
    app.post('/remote-runner/tasks/:id/progress', { schema: { ...base, security: [{ bearerAuth: [] }], params: TaskParams,
      body: ProgressBody, response: { 200: SuccessResponse, ...errorResponses } } },
    (request) => service.progress(bearer(request), request.params.id, request.body));
    app.post('/remote-runner/tasks/:id/result', { schema: { ...base, security: [{ bearerAuth: [] }], params: TaskParams,
      body: ResultBody, response: { 200: SuccessResponse, ...errorResponses } } },
    (request) => service.result(bearer(request), request.params.id, request.body));
    app.post('/remote-runner/tasks/:id/cancel', { ...user, schema: { ...base, security: [{ bearerAuth: [] }], params: TaskParams,
      response: { 200: SuccessResponse, ...errorResponses } } }, (request) => service.cancel(request.user, request.params.id));
  };
}
