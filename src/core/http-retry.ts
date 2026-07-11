const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export function isRetryableHttpStatus(status: number): boolean {
  return RETRYABLE_STATUS.has(status);
}

export async function fetchWithRetry(
  input: string | URL,
  init?: RequestInit,
  options?: { attempts?: number; baseDelayMs?: number; label?: string },
): Promise<Response> {
  const attempts = options?.attempts ?? 3;
  const baseDelayMs = options?.baseDelayMs ?? 300;
  const label = options?.label ?? 'upstream';

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(input, init);
      if (response.ok || !isRetryableHttpStatus(response.status) || attempt === attempts) {
        return response;
      }
      const body = await response.text().catch(() => '');
      console.warn(
        JSON.stringify({
          msg: `${label} request retryable failure`,
          status: response.status,
          attempt,
          bodyPreview: body.slice(0, 200),
        }),
      );
      lastError = new Error(`${label} failed with ${response.status}: ${body.slice(0, 500)}`);
    } catch (error) {
      lastError = error;
      console.warn(JSON.stringify({ msg: `${label} request network error`, attempt, err: String(error) }));
      if (attempt === attempts) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, baseDelayMs * attempt));
  }
  throw lastError instanceof Error ? lastError : new Error(`${label} request failed`);
}
