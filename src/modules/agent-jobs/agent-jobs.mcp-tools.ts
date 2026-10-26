import type { AgentDefinition } from './agent-jobs.types.js';
import type { AgentJobEventView, AgentJobResultView, AgentJobView } from './agent-jobs.view-schema.js';

export const SERVER = 'strata-agents';
export const tool = (name: string) => `mcp__${SERVER}__${name}`;
const SUMMARY_LIMIT = 800;

const jobId = { type: 'string', minLength: 1, maxLength: 64, description: 'job_id returned by the start tool' };

export function startToolName(definition: AgentDefinition): string {
  return `${definition.id}_start`;
}

export function startTool(definition: AgentDefinition, maxCredits: number) {
  const schema = definition.inputSchema as unknown as { properties?: Record<string, unknown>; required?: string[] };
  return {
    name: startToolName(definition),
    credits: 0,
    description: [
      `Start the Strata Cloud agent "${definition.title}". ${definition.description}`,
      `It runs in the background and spends at most max_credits credits (currently ${maxCredits}; agent_job_quote gives the exact figure).`,
      'The reserved maximum is settled to what the job really uses. Start once per user request.',
      'The reply contains job_id and next: call next.tool with exactly next.args to follow progress.',
      'If the outcome of this call is uncertain, call agent_job_list instead of starting again.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: [...(schema.required ?? []), 'max_credits'],
      properties: { ...(schema.properties ?? {}),
        max_credits: { type: 'integer', minimum: 1, description: `Credit cap the user accepts for this job (at least ${maxCredits}).` } },
    },
  };
}

export const GENERIC_TOOLS = [
  { name: 'agent_job_status', credits: 0,
    description: 'Progress of a Strata agent job. Pass next.args from the previous reply unchanged: after_seq returns only new events and poll grows on every call. '
      + 'The call waits up to wait_seconds (max 12) for news. When approval is present, show approval.question to the user and call agent_job_approve only with their consent. '
      + 'When terminal is true the reply includes the result: download each layer with download_file(url, suggested_path, expected_sha256), then add_layer_from_file, and share the report link. '
      + 'After about six polls without completion, tell the user the job keeps running in the background and that they can ask about it later.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['job_id', 'after_seq', 'poll'], properties: { job_id: jobId,
      after_seq: { type: 'integer', minimum: 0, description: 'Last event sequence already seen (0 at first).' },
      poll: { type: 'integer', minimum: 1, description: 'Poll counter, 1 at first and +1 on every call.' },
      wait_seconds: { type: 'integer', minimum: 0, maximum: 12, default: 10 } } } },
  { name: 'agent_job_result', credits: 0,
    description: 'Result of a finished Strata agent job: summary, metrics, citations and files. Each file has a signed HTTPS url, sha256 and suggested_path. '
      + 'To load a layer: download_file(url, suggested_path, expected_sha256), then add_layer_from_file. Links expire: call again for fresh ones.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['job_id'], properties: { job_id: jobId } } },
  { name: 'agent_job_approve', credits: 0,
    description: 'Approve or reject the gate a Strata agent job is waiting on. Use it only after the user explicitly agreed to the question shown in the job status.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['job_id', 'gate', 'decision', 'motivation', 'diff'], properties: { job_id: jobId,
      gate: { type: 'string', minLength: 1, maxLength: 60 }, decision: { type: 'string', enum: ['approve', 'reject'] },
      motivation: { type: 'string', minLength: 3, maxLength: 2000 }, diff: { type: 'object', additionalProperties: true } } } },
  { name: 'agent_job_cancel', credits: 0,
    description: 'Cancel a Strata agent job. It stops, and only the credits already used are charged.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['job_id'], properties: { job_id: jobId } } },
  { name: 'agent_job_list', credits: 0,
    description: 'List the user\'s Strata agent jobs (active ones by default), e.g. to find a job after an interrupted or uncertain start.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { active_only: { type: 'boolean', default: true },
      limit: { type: 'integer', minimum: 1, maximum: 10, default: 5 } } } },
  { name: 'agent_job_quote', credits: 0,
    description: 'Quote the maximum credits a Strata agent job can spend, before starting it.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['agent_id', 'input'], properties: {
      agent_id: { type: 'string', minLength: 1, maxLength: 60 }, input: { type: 'object' } } } },
];

/** Compact, model-facing result: an object well under the desktop's 50k cap. */
export function compactResult(result: AgentJobResultView) {
  return {
    summary: result.summary.length > SUMMARY_LIMIT ? `${result.summary.slice(0, SUMMARY_LIMIT)}…` : result.summary,
    summary_source: result.summarySource,
    metrics: result.metrics,
    citations: result.citations,
    files: result.artifacts.filter((artifact) => !artifact.expired).map((artifact) => ({
      name: artifact.name, format: artifact.format, url: artifact.downloadUrl, sha256: artifact.sha256, size_bytes: artifact.sizeBytes,
      expires_at: artifact.expiresAt, suggested_path: `strata_agents/${result.jobId.slice(0, 8)}/${artifact.name.split('/').at(-1)}` })),
    provenance: result.provenance,
    disclaimer: result.disclaimer,
    next_step: 'download_file(url, suggested_path, expected_sha256) for layers, then add_layer_from_file; give the user the report link.',
  };
}

export function statusOutput(view: AgentJobView, events: AgentJobEventView[], nextAfterSeq: number, poll: number) {
  return {
    job_id: view.id,
    agent: view.agentId,
    status: view.status,
    terminal: view.terminal,
    phase: view.phase,
    progress: view.progress,
    events: events.slice(-8).map((event) => ({ seq: event.seq, type: event.type, label: event.label })),
    ...(view.approval ? { approval: { gate: view.approval.gate, question: view.approval.question, details: view.approval.details,
      expires_at: view.approval.expiresAt,
      approve_with: { tool: tool('agent_job_approve'), args: { job_id: view.id, gate: view.approval.gate, decision: 'approve',
        motivation: 'User confirmed after reviewing the proposal', diff: {} } } } } : {}),
    budget: { max_credits: view.budget.maxCredits, spent_credits: view.budget.spentCredits },
    ...(view.error ? { reason: view.error.code } : {}),
    ...(view.terminal ? {} : { next: { tool: tool('agent_job_status'), args: { job_id: view.id, after_seq: nextAfterSeq, poll: poll + 1, wait_seconds: 10 } } }),
  };
}
