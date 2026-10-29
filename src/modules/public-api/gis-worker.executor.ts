import { createHash } from 'node:crypto';

export interface GisWorkerArtifact {
  name: string;
  role: 'output' | 'report' | 'layer' | 'decision_case';
  format: string;
  downloadable: boolean;
  content: Buffer;
}

export interface GisWorkerOutput {
  worker: string;
  summary: string;
  metrics: Record<string, unknown>;
  decisionCase: Record<string, unknown>;
  artifacts: GisWorkerArtifact[];
}

export interface GisWorkerExecutor {
  run(input: { runId: string; kind: string; payload: Record<string, unknown> }): Promise<GisWorkerOutput>;
}

type WireArtifact = Omit<GisWorkerArtifact, 'content'> & { contentBase64: string; sha256: string };
const ROLES = new Set<GisWorkerArtifact['role']>(['output', 'report', 'layer', 'decision_case']);

function decodeArtifact(artifact: WireArtifact): GisWorkerArtifact {
  if (!/^[a-z0-9][a-z0-9._-]{0,80}$/u.test(artifact.name)) throw new Error('GIS worker returned an invalid artifact name');
  if (artifact.name === 'result.json') throw new Error('GIS worker returned a reserved artifact name');
  if (!ROLES.has(artifact.role) || typeof artifact.format !== 'string' || artifact.format.length > 20 || artifact.downloadable !== true) {
    throw new Error('GIS worker returned invalid artifact metadata');
  }
  const content = Buffer.from(artifact.contentBase64, 'base64');
  if (content.length > 20 * 1024 * 1024) throw new Error('GIS worker artifact exceeds 20 MiB');
  const digest = createHash('sha256').update(content).digest('hex');
  if (digest !== artifact.sha256) throw new Error('GIS worker artifact hash mismatch');
  return { name: artifact.name, role: artifact.role, format: artifact.format, downloadable: artifact.downloadable, content };
}

export function createHttpGisWorkerExecutor(baseUrl: string, secret: string, fetchImpl: typeof fetch = fetch): GisWorkerExecutor {
  return {
    async run(input) {
      const response = await fetchImpl(new URL('/run', baseUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-strata-worker-secret': secret },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15 * 60_000),
      });
      if (!response.ok) throw new Error(`GIS worker failed with HTTP ${response.status}`);
      const body = await response.json() as Omit<GisWorkerOutput, 'artifacts'> & { artifacts: WireArtifact[] };
      if (!Array.isArray(body.artifacts) || typeof body.summary !== 'string') throw new Error('GIS worker returned an invalid response');
      if (body.artifacts.length > 20) throw new Error('GIS worker returned too many artifacts');
      const names = new Set(body.artifacts.map((artifact) => artifact.name));
      if (names.size !== body.artifacts.length) throw new Error('GIS worker returned duplicate artifact names');
      const artifacts = body.artifacts.map(decodeArtifact);
      if (artifacts.reduce((sum, artifact) => sum + artifact.content.length, 0) > 50 * 1024 * 1024) {
        throw new Error('GIS worker artifacts exceed 50 MiB in total');
      }
      return { ...body, artifacts };
    },
  };
}

export function createLocalTestGisWorkerExecutor(): GisWorkerExecutor {
  return {
    async run(input) {
      const report = Buffer.from(JSON.stringify({ runId: input.runId, kind: input.kind, checks: ['synthetic-fixture'], ok: true }), 'utf8');
      return {
        worker: 'local-gis-worker',
        summary: 'Synthetic GIS worker validation completed.',
        metrics: { checks: 1, failures: 0 },
        decisionCase: { scope: 'synthetic', requiresExpertReview: false },
        artifacts: [{ name: 'gis-worker-report.json', role: 'report', format: 'JSON', downloadable: true, content: report }],
      };
    },
  };
}
