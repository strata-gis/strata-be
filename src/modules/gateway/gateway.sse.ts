export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  async function* flushEvents(text: string, final = false): AsyncIterable<string> {
    buffer += text;
    let boundary = /\r?\n\r?\n/u.exec(buffer);
    while (boundary) {
      const raw = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary[0].length);
      const data = raw
        .split(/\r?\n/u)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (data) yield data;
      boundary = /\r?\n\r?\n/u.exec(buffer);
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
