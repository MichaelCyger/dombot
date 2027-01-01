// WHOIS query entry. The host supplies the TCP port-43 client: Electron uses
// node:net, the Worker uses cloudflare:sockets. Core stays free of Node
// built-ins. Timeouts and a response cap live in those clients.

const GAP_MS = 1_000;

export type WhoisTransport = (server: string, query: string) => Promise<string>;

let transport: WhoisTransport | null = null;
let pacing = true;

/** Hosts and tests supply the TCP client. Null clears it. */
export function setWhoisTransport(next: WhoisTransport | null): void {
  transport = next;
}

/** Tests turn the one-second gap off so fixtures stay fast. */
export function setWhoisPacing(on: boolean): void {
  pacing = on;
}

/** Hostname only: letters, digits, dots, hyphens. No ports or paths. */
export function isWhoisHost(server: string): boolean {
  return /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(
    server,
  );
}

let liveChain: Promise<void> = Promise.resolve();
let lastLiveAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Live queries run one at a time, with a short gap between them. */
async function paceLive<T>(run: () => Promise<T>): Promise<T> {
  const previous = liveChain;
  let release: () => void = () => undefined;
  liveChain = new Promise((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    const wait = Math.max(0, GAP_MS - (Date.now() - lastLiveAt));
    if (wait > 0) await sleep(wait);
    return await run();
  } finally {
    lastLiveAt = Date.now();
    release();
  }
}

export async function queryWhois(
  server: string,
  query: string,
): Promise<string> {
  const host = server.trim().toLowerCase();
  if (!isWhoisHost(host)) throw new Error('WHOIS server is not a hostname');
  if (!transport) throw new Error('WHOIS transport is not configured');
  const send = transport;
  if (!pacing) return send(host, query);
  return paceLive(() => send(host, query));
}
