import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, stat, unlink, link, rm } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../../core/config.js';
import { digestReadable } from '../../core/object-digest.js';
import type { ProjectObjectStore } from './projects.storage.js';

type Grant = { key: string; method: string; expires: number; maxBytes: number; contentType: string };
const endpoint = '/v1/projects/objects/transfer';

function objectPath(config: AppConfig, key: string): string {
  const root = resolve(config.DATAHUB_LOCAL_STORAGE_PATH);
  const path = resolve(root, key);
  if (!key || path === root || !path.startsWith(root + sep)) throw new Error('Invalid object key');
  return path;
}
function signature(config: AppConfig, payload: string): string {
  return createHmac('sha256', config.TASK_HANDLER_SECRET).update(`project-object:${payload}`).digest('hex');
}
function signedUrl(config: AppConfig, grant: Grant): string {
  objectPath(config, grant.key);
  const payload = Buffer.from(JSON.stringify(grant)).toString('base64url');
  const url = new URL(endpoint, config.DATAHUB_PUBLIC_BASE_URL);
  url.searchParams.set('grant', payload);
  url.searchParams.set('signature', signature(config, payload));
  return url.toString();
}
export function createFilesystemProjectObjectStore(config: AppConfig): ProjectObjectStore {
  return {
    async signUpload({ key, contentType, maxBytes }) {
      const expires = Date.now() + config.PROJECT_UPLOAD_URL_TTL * 1000;
      return { url: signedUrl(config, { key, method: 'PUT', expires, maxBytes, contentType }),
        method: 'PUT', headers: { 'content-type': contentType }, expiresAt: new Date(expires).toISOString() };
    },
    async signDownload({ key }) {
      const expires = Date.now() + config.PROJECT_DOWNLOAD_URL_TTL * 1000;
      return { url: signedUrl(config, { key, method: 'GET', expires, maxBytes: 0, contentType: '' }),
        expiresAt: new Date(expires).toISOString() };
    },
    async inspectObject(key, maxBytes) {
      const path = objectPath(config, key);
      try {
        const metadata = await stat(path);
        if (metadata.size > maxBytes) return { exists: true, sizeBytes: metadata.size };
        return { exists: true, ...await digestReadable(createReadStream(path), maxBytes) };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false, sizeBytes: 0 };
        throw error;
      }
    },
    async deleteObject(key) { await rm(objectPath(config, key), { force: true }); },
  };
}

export async function registerFilesystemObjectRoutes(app: FastifyInstance, config: AppConfig): Promise<void> {
  if (config.DATAHUB_STORAGE_DRIVER !== 'filesystem') return;
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_request, stream, done) => done(null, stream));
    scope.route<{ Querystring: { grant: string; signature: string } }>({
      method: ['GET', 'PUT'], url: endpoint,
      schema: { tags: ['projects'], description: 'Time-limited signed transfer of a project object.',
        querystring: { type: 'object', required: ['grant', 'signature'], properties: {
          grant: { type: 'string', maxLength: 8192 }, signature: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        } } },
      handler: async (request, reply) => {
        const encoded = request.query.grant;
        const expected = Buffer.from(signature(config, encoded));
        const supplied = Buffer.from(request.query.signature);
        if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return reply.code(403).send();
        let grant: Grant;
        try {
          grant = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as Grant;
          if (grant.method !== request.method || grant.expires <= Date.now()) return reply.code(403).send();
          objectPath(config, grant.key);
        } catch { return reply.code(403).send(); }
        const path = objectPath(config, grant.key);
        if (request.method === 'GET') {
          try { await stat(path); } catch { return reply.code(404).send(); }
          return reply.type('application/octet-stream').header('cache-control', 'private, no-store').send(createReadStream(path));
        }
        if (request.headers['content-type'] !== grant.contentType) return reply.code(415).send();
        if (!Number.isSafeInteger(grant.maxBytes) || grant.maxBytes < 1) return reply.code(403).send();
        if (Number(request.headers['content-length'] ?? 0) > grant.maxBytes) return reply.code(413).send();
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        const temporary = `${path}.${randomUUID()}.partial`;
        let size = 0;
        const limit = new Transform({ transform(chunk: Buffer, _encoding, callback) {
          size += chunk.length;
          callback(size > grant.maxBytes ? new Error('Upload exceeds limit') : null, chunk);
        } });
        try {
          await pipeline(request.body as NodeJS.ReadableStream, limit, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
          await link(temporary, path);
          return reply.code(201).send();
        } catch (error) {
          return reply.code((error as NodeJS.ErrnoException).code === 'EEXIST' ? 409 : size > grant.maxBytes ? 413 : 500).send();
        } finally { await unlink(temporary).catch(() => undefined); }
      },
    });
  });
}
