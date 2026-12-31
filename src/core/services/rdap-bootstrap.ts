import { userAgentHeaders } from '../app-info';
import { Namespace } from '../storage/namespace';

// IANA's RDAP bootstrap: which server answers for each TLD.
// https://data.iana.org/rdap/dns.json
// Cached for a day. A failed refresh keeps the previous list.

const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';
const FRESH_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;

interface BootstrapCache {
  fetchedAt: number;
  /** TLD (lowercase, no dot) → RDAP base URL. */
  servers: Record<string, string>;
}

const store = new Namespace<BootstrapCache>('rdap-bootstrap', { cache: true });

let memory: BootstrapCache | null = null;

interface DnsJson {
  services?: [string[], string[]][];
}

function parseBootstrap(doc: DnsJson): Record<string, string> {
  const servers: Record<string, string> = {};
  for (const entry of doc.services ?? []) {
    const tlds = entry[0] ?? [];
    const urls = entry[1] ?? [];
    const base = urls.find((url) => url.startsWith('https://')) ?? urls[0];
    if (!base) continue;
    for (const tld of tlds) {
      const key = tld.trim().toLowerCase().replace(/^\./, '');
      if (key) servers[key] = base.endsWith('/') ? base : `${base}/`;
    }
  }
  return servers;
}

function cached(): BootstrapCache | null {
  if (memory) return memory;
  const row = store.get('dns');
  if (row?.servers) {
    memory = row;
    return row;
  }
  return null;
}

/** Drop the in-memory bootstrap (tests). */
export function resetRdapBootstrap(): void {
  memory = null;
}

/**
 * RDAP base URL for a TLD, or null when IANA lists no server.
 * Refreshes the bootstrap when the cache is older than a day.
 */
export async function rdapServerForTld(tld: string): Promise<string | null> {
  const key = tld.trim().toLowerCase().replace(/^\./, '');
  if (!key) return null;
  const now = Date.now();
  let row = cached();
  if (!row || now - row.fetchedAt >= FRESH_MS) {
    try {
      const response = await fetch(BOOTSTRAP_URL, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          accept: 'application/json',
          ...userAgentHeaders(),
        },
      });
      if (response.ok) {
        const doc = (await response.json()) as DnsJson;
        row = { fetchedAt: now, servers: parseBootstrap(doc) };
        memory = row;
        void store.set('dns', row);
      }
    } catch {
      // Keep the previous bootstrap when IANA cannot be reached.
    }
  }
  return row?.servers[key] ?? null;
}

/** Domain query URL for a name, or null when the TLD has no RDAP server. */
export async function rdapDomainUrl(domain: string): Promise<string | null> {
  const dot = domain.lastIndexOf('.');
  if (dot < 0 || dot === domain.length - 1) return null;
  const base = await rdapServerForTld(domain.slice(dot + 1));
  if (!base) return null;
  return `${base}domain/${encodeURIComponent(domain)}`;
}
