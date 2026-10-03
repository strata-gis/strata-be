export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  async function* flushEvents(text: string, final = false): AsyncIterable<string> {
    buffer += text;
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = raw
        .split(/\r?\n/u)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (data) yield data;
      boundary = buffer.indexOf('\n\n');
    }
    if (final && buffer.trim()) {
      const data = buffer
        .split(/\r?\n/u)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (data) yield data;
      buffer = '';
    }
  }

  try {
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    yield* flushEvents(decoder.decode(value, { stream: true }));
  }
  yield* flushEvents(decoder.decode(), true);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
