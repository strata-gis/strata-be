import { createHash } from 'node:crypto';

const baseUrl = process.env.PROJECT_SMOKE_BASE_URL;
const token = process.env.PROJECT_SMOKE_TOKEN;
if (!baseUrl || !token || process.env.PROJECT_SMOKE_ALLOW_WRITE !== 'true') {
  throw new Error('PROJECT_SMOKE_BASE_URL, PROJECT_SMOKE_TOKEN and PROJECT_SMOKE_ALLOW_WRITE=true are required');
}
if (!/staging|localhost|127\.0\.0\.1/i.test(new URL(baseUrl).hostname)) {
  throw new Error('Project storage smoke writes are restricted to staging or localhost');
}

const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
const content = Buffer.from(`synthetic cloud project smoke ${new Date().toISOString()}`);
const contentHash = `sha256:${createHash('sha256').update(content).digest('hex')}`;
let projectId;

async function api(path, init = {}) {
  const response = await fetch(new URL(path, baseUrl), { ...init, headers: { ...headers, ...init.headers } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

try {
  const project = await api('/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ name: `__test_cloud_storage_smoke_${Date.now()}` }),
  });
  projectId = project.id;
  const pending = await api(`/v1/projects/${projectId}/versions`, {
    method: 'POST',
    body: JSON.stringify({ sizeBytes: content.length, contentHash }),
  });
  const upload = await fetch(pending.upload.url, {
    method: pending.upload.method,
    headers: pending.upload.headers,
    body: content,
  });
  if (!upload.ok) throw new Error(`signed upload failed: ${upload.status}`);

  const completed = await api(`/v1/projects/${projectId}/versions/${pending.version.id}/complete`, {
    method: 'POST',
  });
  if (completed.version.contentHash !== contentHash) throw new Error('committed hash mismatch');

  const download = await api(`/v1/projects/${projectId}/download`);
  const downloaded = Buffer.from(await (await fetch(download.url)).arrayBuffer());
  if (createHash('sha256').update(downloaded).digest('hex') !== contentHash.slice(7)) {
    throw new Error('downloaded hash mismatch');
  }
  process.stdout.write(`[projects-smoke] upload/commit/download ok project=${projectId}\n`);
} finally {
  if (projectId) {
    await api(`/v1/projects/${projectId}`, { method: 'DELETE' }).catch(() => undefined);
  }
}
