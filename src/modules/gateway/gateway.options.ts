/** Internal call options for server-side callers (agent jobs). Never part of the HTTP schema. */
export interface GatewayCallOptions {
  /** Aborts the upstream request on job cancellation or deadline. */
  signal?: AbortSignal;
  /**
   * Bill the call against an agent job's own credit hold instead of a per-request hold: the gateway
   * reserves nothing, caps the response to fit `maxCredits`, and `settle()` returns the credits used
   * so the job can add them to its spend. One hold and one ledger debit per job.
   */
  billing?: { kind: 'agent_job'; jobId: string; maxCredits: number };
}

/** Below this response ceiling a job call would only produce truncated output. */
export const MIN_JOB_OUTPUT_TOKENS = 64;
