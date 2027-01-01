import { Namespace } from '../storage/namespace';
import { parseIanaWhoisServer } from './whois-parse';
import { isWhoisHost, queryWhois } from './whois-client';

// TLD → WHOIS server, from IANA's WHOIS referral (whois.iana.org). Cached
// for a day. A failed refresh keeps the previous server.

const FRESH_MS = 24 * 60 * 60 * 1000;
const IANA = 'whois.iana.org';

interface WhoisServerCache {
  fetchedAt: number;
  server: string;
}

const store = new Namespace<WhoisServerCache>('whois-servers', { cache: true });

export async function whoisServerForTld(tld: string): Promise<string | null> {
  const key = tld.trim().toLowerCase().replace(/^\./, '');
  if (!key) return null;
  const cached = store.get(key);
  if (cached && Date.now() - cached.fetchedAt < FRESH_MS) return cached.server;
  try {
    const text = await queryWhois(IANA, key);
    const server = parseIanaWhoisServer(text);
    if (!server || !isWhoisHost(server)) return cached?.server ?? null;
    void store.set(key, { fetchedAt: Date.now(), server });
    return server;
  } catch {
    return cached?.server ?? null;
  }
}
