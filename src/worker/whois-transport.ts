import { connect } from 'cloudflare:sockets';
import type { WhoisTransport } from '../core/services/whois-client';

// Worker WHOIS: TCP port 43 through cloudflare:sockets. Same timeout and
// response cap as the desktop client.

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 256_000;

export const workerWhois: WhoisTransport = async (server, query) => {
  const socket = connect(
    { hostname: server, port: 43 },
    { allowHalfOpen: false },
  );
  const timer = setTimeout(() => {
    void socket.close();
  }, TIMEOUT_MS);
  try {
    const writer = socket.writable.getWriter();
    await writer.write(new TextEncoder().encode(`${query}\r\n`));
    writer.releaseLock();

    const reader = socket.readable.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error('WHOIS response too large');
      chunks.push(value);
    }

    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(bytes);
  } catch (err) {
    if (err instanceof Error && err.message === 'WHOIS response too large') {
      throw err;
    }
    throw new Error('WHOIS lookup failed');
  } finally {
    clearTimeout(timer);
    try {
      await socket.close();
    } catch {
      // Already closed by the timeout or the remote side.
    }
  }
};
