/** Minimal model port for agent graphs. Implemented over the managed gateway; faked in tests. */
export interface ChatModelMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatModelCall {
  system: string;
  messages: ChatModelMessage[];
  maxTokens: number;
  /** Hard ceiling for this call, taken from the job's remaining budget. */
  maxCredits: number;
  signal: AbortSignal;
  /** Defaults to `none`: agent outputs are short and fully checked, hidden reasoning only costs budget. */
  reasoning?: 'none' | 'minimal' | 'low' | 'medium' | 'high';
}

export interface ChatModelResult {
  text: string;
  /** Model actually served (recorded in provenance). */
  model: string;
  credits: number;
  usage: { input_tokens: number; output_tokens: number };
}

export interface ChatModelPort {
  invoke(call: ChatModelCall): Promise<ChatModelResult>;
}
