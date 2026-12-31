import net from 'node:net';
import type { WhoisTransport } from '../core/services/whois-client';

// Desktop WHOIS: TCP port 43, write the query, read until the server closes.

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 256_000;

export const desktopWhois: WhoisTransport = (server, query) =>
  new Promise((resolve, reject) => {
    const socket = net.connect({ host: server, port: 43 });
    const chunks: Uint8Array[] = [];
    let size = 0;
    let settled = false;

    const finish = (err: Error | null, text?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(text ?? '');
    };

    socket.setTimeout(TIMEOUT_MS);
    socket.on('timeout', () => finish(new Error('WHOIS lookup timed out')));
    socket.on('error', (err) => finish(err));
    socket.on('connect', () => {
      socket.write(`${query}\r\n`);
    });
    socket.on('data', (chunk: Uint8Array) => {
      size += chunk.length;
      if (size > MAX_BYTES) {
        finish(new Error('WHOIS response too large'));
        return;
      }
      chunks.push(chunk);
    });
    const read = () => {
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      finish(null, new TextDecoder().decode(bytes));
    };
    socket.on('end', read);
    socket.on('close', read);
  });
