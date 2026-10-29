import type { TSchema } from 'typebox';
import type { AgentJobStatus } from '../../generated/prisma/index.js';
import type { UserContext } from '../auth/auth.types.js';
import type { ChatModelPort } from './ai/chat-model.port.js';
import type { JobFiles } from './agent-jobs.files.js';

export type AgentJobOrigin = 'rest' | 'mcp' | 'public_api' | 'schedule';
export type OperationKind = 'node' | 'compute' | 'llm' | 'artifact' | 'fetch';

export const TERMINAL_STATUSES: readonly AgentJobStatus[] = ['SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED', 'EXPIRED'];
export const ACTIVE_STATUSES: readonly AgentJobStatus[] = ['QUEUED', 'RUNNING', 'AWAITING_APPROVAL'];

export function isTerminal(status: AgentJobStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export interface AgentGate {
  id: string;
  title: string;
}

export interface AgentPhase {
  id: string;
  label: string;
}

export interface AgentPricing {
  /** ToolPrice row charged once per job by the first deterministic operation. */
  flatToolPrice: string;
  flatFallbackCredits: number;
  /** Ceiling for all model calls of one job. */
  llmMaxCredits: number;
}

export interface OperationOptions {
  kind: OperationKind;
  /** Hashed to detect a replay that diverges from the journal; never stored. */
  input?: unknown;
  /** Credits charged when the operation starts (flat prices). Model calls charge as they go. */
  cost?: number;
}

export interface OperationContext {
  remainingCredits: number;
  signal: AbortSignal;
  /** Adds credits actually spent inside the operation (model calls). */
  charge(credits: number): void;
}

export type JobOperation = <T>(key: string, options: OperationOptions, work: (ctx: OperationContext) => Promise<T>) => Promise<T>;

export interface AgentJobSnapshot {
  id: string;
  workspaceId: string;
  agentId: string;
  agentVersion: number;
  input: Record<string, unknown>;
  approvedGates: string[];
  /** Price snapshot taken at creation (`flat`, `llm`): what the job charges, whatever the catalog says later. */
  prices: Record<string, number>;
  /** Fixed per job: use it instead of the clock so replays produce identical artifacts. */
  createdAt: Date;
}

export interface AgentJobContext {
  job: AgentJobSnapshot;
  user: UserContext;
  signal: AbortSignal;
  op: JobOperation;
  model: ChatModelPort;
  files: JobFiles;
  progress(phase: string, done: number, total: number): Promise<void>;
  warn(code: string, data?: Record<string, unknown>): Promise<void>;
}

export type RunnerOutcome =
  | { kind: 'completed'; status: 'SUCCEEDED' | 'PARTIAL'; result: Record<string, unknown> }
  | { kind: 'awaiting_approval'; gate: string; question: string; details: Record<string, unknown> };

export interface AgentRunner {
  run(ctx: AgentJobContext): Promise<RunnerOutcome>;
}

export interface AgentDefinition {
  id: string;
  version: number;
  title: string;
  description: string;
  /** Validated with TypeBox before `validateInput`. */
  inputSchema: TSchema;
  /** Tiers allowed to run the agent; empty means every tier. */
  tiers: readonly string[];
  pricing: AgentPricing;
  gates: readonly AgentGate[];
  phases: readonly AgentPhase[];
  deadlineMs: number;
  promptVersion: string;
  /** Optional execution boundary. Definitions without it retain the legacy all-executors behavior. */
  executorKinds?: readonly ('SERVER' | 'DEVICE' | 'GIS_WORKER')[];
  /** Domain checks beyond the schema; returns the metadata-only input persisted on the job. */
  validateInput(input: unknown): Record<string, unknown>;
  createRunner(): AgentRunner;
}
