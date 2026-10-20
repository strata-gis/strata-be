import type { Static, TSchema } from 'typebox';
import { Value } from 'typebox/value';
import type { ChatModelMessage, ChatModelPort } from './chat-model.port.js';

export interface StructuredCall {
  system: string;
  prompt: string;
  maxTokens: number;
  signal: AbortSignal;
  /** Credits the job can still spend on this operation. */
  remainingCredits: number;
  charge(credits: number): void;
  /** Semantic check after the schema (citations, numbers); returns the problem or null. */
  check?(value: unknown): string | null;
}

export interface StructuredResult<T> {
  value: T;
  model: string;
  repaired: boolean;
}

/** Reads the first JSON object in a reply, tolerating code fences and surrounding prose. */
export function parseJsonObject(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return undefined; }
}

function problems(schema: TSchema, value: unknown): string {
  if (value === undefined) return 'the reply contained no JSON object';
  return [...Value.Errors(schema, value)].slice(0, 5).map((error) => `${error.instancePath || '/'} ${error.message}`).join('; ');
}

/**
 * Asks for JSON matching `schema`, validates it, and allows one repair round. Returns null when
 * the model cannot produce a valid object, so callers fall back to a deterministic template.
 */
export async function invokeStructured<S extends TSchema>(model: ChatModelPort, schema: S, call: StructuredCall): Promise<StructuredResult<Static<S>> | null> {
  let remaining = call.remainingCredits;
  const messages: ChatModelMessage[] = [{ role: 'user', content: call.prompt }];
  for (let attempt = 0; attempt < 2 && remaining > 0; attempt += 1) {
    const reply = await model.invoke({ system: call.system, messages, maxTokens: call.maxTokens, maxCredits: remaining, signal: call.signal });
    call.charge(reply.credits);
    remaining -= reply.credits;
    const value = parseJsonObject(reply.text);
    const problem = value !== undefined && Value.Check(schema, value) ? call.check?.(value) ?? null : problems(schema, value);
    if (problem === null) return { value: value as Static<S>, model: reply.model, repaired: attempt > 0 };
    messages.push({ role: 'assistant', content: reply.text.slice(0, 4000) },
      { role: 'user', content: `That reply was not valid: ${problem}. Reply with only the corrected JSON object.` });
  }
  return null;
}
