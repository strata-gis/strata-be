import { AsyncLocalStorage } from 'node:async_hooks';
export interface PublicHttpMetrics { requests: number; receivedSocketBytes: number; responseMs: number; failedResponses: number }
export const publicHttpMetrics = new AsyncLocalStorage<PublicHttpMetrics>();
export function withPublicHttpMetrics<T>(work: () => Promise<T>) {
  return publicHttpMetrics.run({ requests: 0, receivedSocketBytes: 0, responseMs: 0, failedResponses: 0 }, work);
}
