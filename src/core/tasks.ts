import { createFilesystemTaskQueue } from './filesystem-task-queue.js';
import { CloudTasksClient } from '@google-cloud/tasks';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from './config.js';

export interface BillingWebhookTask {
  eventId: string;
  type: string;
  object: unknown;
}

export type CreditsGrantTask = Record<string, never>;
export interface IndexEmbeddingTask {
  jobId: string;
}

export interface IndexPurgeTask {
  jobId: string;
}

export interface GisRunTask {
  runId: string;
}

export type PricingSyncTask = Record<string, never>;
export interface DataHubExtractTask {
  jobId: string;
  typeName: string;
}

export interface DataHubHarvestTask {
  endpointId: string;
  query?: string;
}

export interface DiscoveryPackTask {
  runId: string;
}

export interface TreesDetectTask {
  jobId: string;
  region: string;
  cadastreZipUrl?: string;
  cadastreWfsUrl?: string;
  cadastreWfsTypeName?: string;
  orthoUrl?: string;
  orthoProtocol?: string;
  imageryClass?: 'official_ortho' | 'basemap_fallback' | 'synthetic';
  roadsWfsUrl?: string;
  roadsTypeName?: string;
  regionInferred?: boolean;
  requestedRegion?: string | null;
}

export type ChatRetentionTask = Record<string, never>;

export interface DrawingConvertTask {
  drawingId: string;
}

export interface AgentJobRunTask {
  jobId: string;
}

export type TaskKind =
  | 'billing-webhook'
  | 'credits-grant'
  | 'index-embedding'
  | 'index-purge'
  | 'gis-run'
  | 'provider-health'
  | 'pricing-sync'
  | 'datahub-extract'
  | 'datahub-harvest'
  | 'discovery-pack'
  | 'discovery-step'
  | 'discovery-reconcile'
  | 'projects-reconcile'
  | 'trees-detect'
  | 'chat-retention'
  | 'drawing-convert'
  | 'agent-job-run'
  | 'agent-jobs-reconcile';

export type TaskPayloadByKind = {
  'billing-webhook': BillingWebhookTask;
  'credits-grant': CreditsGrantTask;
  'index-embedding': IndexEmbeddingTask;
  'index-purge': IndexPurgeTask;
  'gis-run': GisRunTask;
  'provider-health': Record<string, never>;
  'pricing-sync': PricingSyncTask;
  'datahub-extract': DataHubExtractTask;
  'datahub-harvest': DataHubHarvestTask;
  'discovery-pack': DiscoveryPackTask;
  'discovery-step': { stepId: string };
  'discovery-reconcile': Record<string, never>;
  'projects-reconcile': Record<string, never>;
  'trees-detect': TreesDetectTask;
  'chat-retention': ChatRetentionTask;
  'drawing-convert': DrawingConvertTask;
  'agent-job-run': AgentJobRunTask;
  'agent-jobs-reconcile': Record<string, never>;
};

export interface EnqueueTaskInput<K extends TaskKind = TaskKind> {
  kind: K;
  payload: TaskPayloadByKind[K];
  taskId?: string;
  scheduleAt?: Date;
}

export interface TaskQueue {
  enqueue<K extends TaskKind>(input: EnqueueTaskInput<K>): Promise<void>;
}

export interface LocalTaskQueue extends TaskQueue {
  pendingCount(): number;
  drain(app: FastifyInstance): Promise<void>;
}

const TASK_PATHS: Record<TaskKind, string> = {
  'billing-webhook': '/internal/tasks/billing-webhook',
  'credits-grant': '/internal/tasks/credits-grant',
  'index-embedding': '/internal/tasks/index-embedding',
  'index-purge': '/internal/tasks/index-purge',
  'gis-run': '/internal/tasks/gis-run',
  'provider-health': '/internal/tasks/provider-health',
  'pricing-sync': '/internal/tasks/pricing-sync',
  'datahub-extract': '/internal/tasks/datahub-extract',
  'datahub-harvest': '/internal/tasks/datahub-harvest',
  'discovery-pack': '/internal/tasks/discovery-pack',
  'discovery-step': '/internal/tasks/discovery-step',
  'discovery-reconcile': '/internal/tasks/discovery-reconcile',
  'projects-reconcile': '/internal/tasks/projects-reconcile',
  'trees-detect': '/internal/tasks/trees-detect',
  'chat-retention': '/internal/tasks/chat-retention',
  'drawing-convert': '/internal/tasks/drawing-convert',
  'agent-job-run': '/internal/tasks/agent-job-run',
  'agent-jobs-reconcile': '/internal/tasks/agent-jobs-reconcile',
};

export function taskPath(kind: TaskKind): string {
  return TASK_PATHS[kind];
}

function taskUrl(config: AppConfig, kind: TaskKind): string {
  return new URL(taskPath(kind), config.CLOUD_TASKS_HANDLER_BASE_URL).toString();
}

function isAlreadyExistsError(error: unknown): boolean {
  const code = (error as { code?: unknown }).code;
  return code === 6 || code === 'ALREADY_EXISTS';
}

export function createCloudTaskQueue(config: AppConfig): TaskQueue {
  const client = new CloudTasksClient();
  // Agent jobs may use a low-concurrency queue of their own (protects geoportals and memory).
  const queueName = (kind: TaskKind) => (kind === 'agent-job-run' && config.CLOUD_TASKS_AGENT_QUEUE_NAME) || config.CLOUD_TASKS_QUEUE_NAME;

  return {
    async enqueue(input) {
      const body = Buffer.from(JSON.stringify(input.payload)).toString('base64');
      const queue = queueName(input.kind);
      const parent = client.queuePath(config.GCP_PROJECT_ID, config.CLOUD_TASKS_LOCATION, queue);
      const taskName = input.taskId
        ? client.taskPath(config.GCP_PROJECT_ID, config.CLOUD_TASKS_LOCATION, queue, input.taskId)
        : undefined;
      try {
        await client.createTask({
          parent,
          task: {
            name: taskName,
            ...(input.kind === 'discovery-step' ? { dispatchDeadline: { seconds: 1800 } } : {}),
            ...(input.kind === 'drawing-convert' ? { dispatchDeadline: { seconds: 600 } } : {}),
            ...(input.kind === 'agent-job-run' ? { dispatchDeadline: { seconds: 1800 } } : {}),
            scheduleTime: input.scheduleAt
              ? {
                  seconds: Math.floor(input.scheduleAt.getTime() / 1000),
                  nanos: (input.scheduleAt.getTime() % 1000) * 1_000_000,
                }
              : undefined,
            httpRequest: {
              httpMethod: 'POST',
              url: taskUrl(config, input.kind),
              headers: {
                'content-type': 'application/json',
                'x-strata-task-secret': config.TASK_HANDLER_SECRET,
              },
              body,
              oidcToken: config.CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL
                ? { serviceAccountEmail: config.CLOUD_TASKS_SERVICE_ACCOUNT_EMAIL }
                : undefined,
            },
          },
        });
      } catch (error) {
        if (input.taskId && isAlreadyExistsError(error)) {
          return;
        }
        throw error;
      }
    },
  };
}

export function createLocalTaskQueue(config: AppConfig): LocalTaskQueue {
  const tasks: Array<EnqueueTaskInput> = [];

  return {
    async enqueue(input) {
      if (input.taskId && tasks.some((task) => task.taskId === input.taskId)) {
        return;
      }
      tasks.push(input as EnqueueTaskInput);
    },

    pendingCount() {
      return tasks.length;
    },

    async drain(app: FastifyInstance) {
      while (tasks.length > 0) {
        const task = tasks.shift()!;
        const res = await app.inject({
          method: 'POST',
          url: taskPath(task.kind),
          headers: {
            'content-type': 'application/json',
            'x-strata-task-secret': config.TASK_HANDLER_SECRET,
          },
          payload: task.payload,
        });
        if (res.statusCode >= 400) {
          throw new Error(`Task ${task.kind} failed with ${res.statusCode}: ${res.body}`);
        }
      }
    },
  };
}

export function createTaskQueue(config: AppConfig): TaskQueue {
  if (config.TASK_QUEUE_DRIVER === 'filesystem') return createFilesystemTaskQueue(config);
  return config.TASK_QUEUE_DRIVER === 'cloud' ? createCloudTaskQueue(config) : createLocalTaskQueue(config);
}
