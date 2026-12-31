// Defensive WHOIS parsing. Registries disagree on labels, so a field that
// does not parse cleanly is left empty rather than guessed.

export interface WhoisFields {
  registered: boolean | null;
  registrar: string | null;
  registrarIanaId: number | null;
  created: string | null;
  expires: string | null;
  updated: string | null;
  nameservers: string[];
  status: string[];
  locked: boolean | null;
  dnssec: boolean | null;
  registrarWhois: string | null;
  /** Why the answer is unknown. Null when registered is true or false. */
  error: string | null;
}

const RATE_LIMIT =
  /rate.?limit|quota exceeded|too many requests|try again later|limit exceeded|exceeded the maximum/i;

const NO_MATCH =
  /no match(?: for)?|not found|no data found|no entries found|no object found|domain not found|status:\s*free|queried object does not exist|is available for(?: registration)?|no such domain/i;

function lines(text: string): string[] {
  return text.split(/\r?\n/);
}

function values(text: string, labels: string[]): string[] {
  const wanted = new Set(labels.map((label) => label.toLowerCase()));
  const out: string[] = [];
  for (const line of lines(text)) {
    const cut = line.indexOf(':');
    if (cut < 1) continue;
    const label = line.slice(0, cut).trim().toLowerCase();
    if (!wanted.has(label)) continue;
    const value = line.slice(cut + 1).trim();
    if (value) out.push(value);
  }
  return out;
}

function first(text: string, labels: string[]): string | null {
  return values(text, labels)[0] ?? null;
}

/** ISO timestamp when the value parses; otherwise null. Ambiguous dates stay empty. */
export function parseWhoisDate(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || /^n\/?a$/i.test(trimmed)) return null;
  // Day-month-year with a named month, e.g. 02-Jan-2024.
  const named = trimmed.match(
    /^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{4})(?:[ T](\d{2}:\d{2}:\d{2}))?/,
  );
  if (named) {
    const stamp = `${named[2]} ${named[1]}, ${named[3]} ${named[4] ?? '00:00:00'} UTC`;
    const ms = Date.parse(stamp);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  // ISO or YYYY-MM-DD / YYYY.MM.DD. Slash dates are ambiguous, so skip them.
  if (/^\d{4}[./-]\d{2}[./-]\d{2}/.test(trimmed)) {
    const normalized = trimmed.replace(/\./g, '-');
    const ms = Date.parse(normalized);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    const ms = Date.parse(trimmed);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  return null;
}

function nameserversOf(text: string): string[] {
  const out: string[] = [];
  for (const raw of values(text, [
    'name server',
    'nameserver',
    'nserver',
    'name servers',
  ])) {
    const host = raw.split(/\s+/)[0]?.replace(/\.$/, '').toLowerCase();
    if (host && host.includes('.') && !out.includes(host)) out.push(host);
  }
  return out;
}

function statusOf(text: string): string[] {
  const out: string[] = [];
  for (const raw of values(text, ['domain status', 'status'])) {
    // "clientTransferProhibited https://icann.org/epp#..."
    const code = raw.split(/\s+/)[0]?.trim();
    if (code && !out.includes(code)) out.push(code);
  }
  return out;
}

function lockedOf(status: string[]): boolean | null {
  if (status.length === 0) return null;
  return status.some((code) =>
    code
      .replace(/[\s_-]+/g, '')
      .toLowerCase()
      .includes('transferprohibited'),
  );
}

function dnssecOf(text: string): boolean | null {
  const value = first(text, ['dnssec']);
  if (!value) return null;
  const lower = value.toLowerCase();
  if (/\bunsigned\b|\bno\b|\binactive\b/.test(lower)) return false;
  if (/\bsigned\b|\byes\b|\bactive\b|\bsigneddelegation\b/.test(lower))
    return true;
  return null;
}

function ianaIdOf(text: string): number | null {
  const value = first(text, [
    'registrar iana id',
    'sponsoring registrar iana id',
  ]);
  if (!value || !/^\d+$/.test(value.trim())) return null;
  return Number(value.trim());
}

function registrarWhoisOf(text: string): string | null {
  const value = first(text, [
    'registrar whois server',
    'whois server',
    'registrar whois',
  ]);
  if (!value) return null;
  const host = value
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    ?.trim()
    .toLowerCase();
  return host && host.includes('.') ? host : null;
}

function looksRegistered(text: string): boolean {
  const name = first(text, ['domain name', 'domain']);
  // A TLD record says `domain: VC`. A registered name has a dot.
  if (name && name.includes('.')) return true;
  return Boolean(
    first(text, ['registrar', 'registrar name', 'sponsoring registrar']),
  );
}

/**
 * Parse one WHOIS response. `registered: false` only for a clear no-match
 * that is not a rate limit. Garbage and rate limits stay unknown.
 */
export function parseWhois(text: string): WhoisFields {
  const empty: WhoisFields = {
    registered: null,
    registrar: null,
    registrarIanaId: null,
    created: null,
    expires: null,
    updated: null,
    nameservers: [],
    status: [],
    locked: null,
    dnssec: null,
    registrarWhois: null,
    error: 'WHOIS response was not usable',
  };
  const body = text.trim();
  if (!body) return { ...empty, error: 'WHOIS response was empty' };
  if (RATE_LIMIT.test(body)) {
    return { ...empty, error: 'WHOIS rate limited' };
  }

  const registered = looksRegistered(body);
  if (!registered && NO_MATCH.test(body)) {
    return {
      ...empty,
      registered: false,
      error: null,
    };
  }
  if (!registered) return empty;

  const status = statusOf(body);
  return {
    registered: true,
    registrar: first(body, [
      'registrar',
      'registrar name',
      'sponsoring registrar',
    ]),
    registrarIanaId: ianaIdOf(body),
    created: parseWhoisDate(
      first(body, [
        'creation date',
        'created',
        'created on',
        'registration time',
        'registered on',
      ]),
    ),
    expires: parseWhoisDate(
      first(body, [
        'registry expiry date',
        'expiration date',
        'expiry date',
        'expires',
        'expires on',
        'registrar registration expiration date',
        'paid-till',
        'renewal date',
      ]),
    ),
    updated: parseWhoisDate(
      first(body, ['updated date', 'last updated', 'modified', 'changed']),
    ),
    nameservers: nameserversOf(body),
    status,
    locked: lockedOf(status),
    dnssec: dnssecOf(body),
    registrarWhois: registrarWhoisOf(body),
    error: null,
  };
}

/** IANA's referral for a TLD: the `whois:` line in its WHOIS record. */
export function parseIanaWhoisServer(text: string): string | null {
  const value = first(text, ['whois']);
  if (!value) return null;
  const host = value.trim().toLowerCase();
  return host.includes('.') ? host : null;
}

/** Registry answer is thin when registrar, expiry, or nameservers are missing. */
export function whoisThin(fields: WhoisFields): boolean {
  return (
    fields.registered === true &&
    (!fields.registrar || !fields.expires || fields.nameservers.length === 0)
  );
}
