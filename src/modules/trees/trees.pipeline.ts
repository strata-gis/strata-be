import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { badGateway } from '../../core/errors.js';
import { jobCancelled } from '../datahub/datahub.cancel.js';
import { placeholderTreesQuality, type TreesQuality } from './trees.quality.js';

export interface TreesPipelineInput {
  bbox: [number, number, number, number];
  region: string;
  mode: 'local-test' | 'live';
  cadastreUrl?: string;
  cadastreWfsUrl?: string;
  cadastreWfsTypeName?: string;
  orthoUrl?: string;
  orthoProtocol?: string;
  imageryClass?: TreesQuality['imageryClass'];
  roadsWfsUrl?: string;
  roadsTypeName?: string;
  regionInferred?: boolean;
  requestedRegion?: string | null;
  mismatch?: boolean;
}

export interface TreesFeatureCollection {
  type: 'FeatureCollection';
  features: Array<Record<string, unknown>>;
  provenance?: Record<string, unknown> & { quality?: TreesQuality };
}

export interface TreesPipelineRunner {
  /** Runs the pipeline; aborting `signal` stops it and rejects. */
  run(input: TreesPipelineInput, signal?: AbortSignal): Promise<TreesFeatureCollection>;
}

const WORKER_ROOT = fileURLToPath(new URL('../../../python/alberi_pubblici', import.meta.url));

function interpolate(bbox: [number, number, number, number], fx: number, fy: number): [number, number] {
  return [bbox[0] + (bbox[2] - bbox[0]) * fx, bbox[1] + (bbox[3] - bbox[1]) * fy];
}

export function createLocalTestTreesRunner(): TreesPipelineRunner {
  return {
    async run(input) {
      const street = interpolate(input.bbox, 0.75, 0.35);
      const park = interpolate(input.bbox, 0.55, 0.8);
      const quality = placeholderTreesQuality({
        region: input.region,
        inferred: input.regionInferred ?? true,
        requested: input.requestedRegion ?? null,
        mismatch: input.mismatch ?? false,
        imageryClass: 'synthetic',
        imagerySource: input.cadastreUrl ?? 'local-test://synthetic',
        imageryAttribution: 'local-test runner',
        confidenceKind: 'placeholder',
        counts: { detected: 2, privateExcluded: 0, closedCanopyExcluded: 0, belowThreshold: 0, kept: 2 },
      });
      return {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'street-significant',
            geometry: { type: 'Point', coordinates: street },
            properties: {
              crown_m: 8, height_m_est: 8.8, dbh_cm_est: 56, method: 'crown_allometry',
              estimate: true, context: 'street_row', closed_canopy: false, confidence: 0.6,
              confidence_kind: 'placeholder', region: input.region,
            },
          },
          {
            type: 'Feature',
            id: 'park-significant',
            geometry: { type: 'Point', coordinates: park },
            properties: {
              crown_m: 9, height_m_est: 9.9, dbh_cm_est: 63, method: 'crown_allometry',
              estimate: true, context: 'park', closed_canopy: false, confidence: 0.6,
              confidence_kind: 'placeholder', region: input.region,
            },
          },
        ],
        provenance: {
          region: input.region,
          cadastreDataset: input.cadastreUrl ?? 'local-test',
          cadastreUrl: input.cadastreUrl,
          minHeightM: 6,
          minDbhCm: 45,
          mode: 'local-test',
          count: 2,
          quality,
        },
      };
    },
  };
}

export function createPythonTreesRunner(): TreesPipelineRunner {
  return {
    run(input, signal) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(jobCancelled());
          return;
        }
        const child = spawn('python3', ['-m', 'alberi_pubblici'], {
          cwd: WORKER_ROOT,
          env: { ...process.env, PYTHONPATH: WORKER_ROOT },
        });
        signal?.addEventListener('abort', () => {
          child.kill('SIGTERM');
          reject(jobCancelled());
        }, { once: true });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
        child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
        child.on('error', (error) => reject(badGateway(`Trees worker failed to start: ${error.message}`, 'trees_worker_failed')));
        child.on('close', (code) => {
          if (code !== 0) {
            reject(badGateway(`Trees worker exited ${code}: ${Buffer.concat(stderr).toString()}`, 'trees_worker_failed'));
            return;
          }
          try {
            resolve(JSON.parse(Buffer.concat(stdout).toString()) as TreesFeatureCollection);
          } catch {
            reject(badGateway('Trees worker returned invalid JSON', 'trees_worker_failed'));
          }
        });
        child.stdin.end(JSON.stringify(input));
      });
    },
  };
}
