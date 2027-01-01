import type { RegistrationLookup } from '../../shared/ipc';
import { toAscii } from '../../shared/domain-name';
import { userAgentHeaders } from '../app-info';
import { Namespace } from '../storage/namespace';
import { resolveRegistrar } from '../../shared/registrar-mapping';
import { rdapDomainUrl, resetRdapBootstrap } from './rdap-bootstrap';
import { lookupWhois } from './whois-lookup';

// Public registration data from RDAP. Archive uses it so created and expires
// keep moving after a name leaves, and a definite "not registered" marks it
// Deleted. Imported names use the same cache for registrar, dates,
// nameservers, status, lock, and DNSSEC. Clear cache drops it.
//
// Servers come from IANA's bootstrap (data.iana.org/rdap/dns.json). When the
// registry answer is thin, the registrar's own RDAP link is followed. When
// the TLD has no RDAP server, or RDAP fails without a definite answer, WHOIS
// is tried next.

const store = new Namespace<RegistrationLookup>('rdap-lookups', {
  cache: true,
});
const FRESH_MS = 24 * 60 * 60 * 1000;
const ERROR_FRESH_MS = 60 * 60 * 1000;
const CONCURRENCY = 4;
const TIMEOUT_MS = 10_000;
const GAP_MS = 150;

let backgroundLookups = true;

/** Tests turn scheduled lookups off so import and sync stay offline. */
export function setBackgroundLookups(on: boolean): void {
  backgroundLookups = on;
}

export function backgroundLookupsEnabled(): boolean {
  return backgroundLookups;
}

interface RdapEvent {
  eventAction?: string;
  eventDate?: string;
}
interface RdapLink {
  rel?: string;
  href?: string;
  type?: string;
  value?: string;
}
interface RdapEntity {
  roles?: string[];
  publicIds?: { type?: string; identifier?: string }[];
  vcardArray?: [string, unknown[][]];
  entities?: RdapEntity[];
  links?: RdapLink[];
}
interface RdapNameserver {
  ldhName?: string;
  unicodeName?: string;
}
interface RdapDoc {
  events?: RdapEvent[];
  entities?: RdapEntity[];
  nameservers?: RdapNameserver[];
  status?: string[];
  links?: RdapLink[];
  secureDNS?: { delegationSigned?: boolean };
}

function fresh(row: RegistrationLookup | undefined, now: number): boolean {
  if (!row) return false;
  const checked = Date.parse(row.checkedAt);
  if (!Number.isFinite(checked)) return false;
  const window = row.error ? ERROR_FRESH_MS : FRESH_MS;
  return now - checked < window;
}

function eventDate(doc: RdapDoc, action: string): string | null {
  const date = doc.events?.find(
    (event) => event.eventAction === action,
  )?.eventDate;
  if (!date || Number.isNaN(Date.parse(date))) return null;
  return date;
}

interface RdapRegistrar {
  name: string | null;
  ianaId: number | null;
  reseller: string | null;
}

function nameOf(entity: RdapEntity): string | null {
  const card = entity.vcardArray?.[1] ?? [];
  const fn = card.find((item) => item[0] === 'fn');
  return typeof fn?.[3] === 'string' && fn[3].trim() ? fn[3].trim() : null;
}

/** The first entity with a role, at the top level or nested (RFC 9083). */
function entityWithRole(
  entities: RdapEntity[] | undefined,
  role: string,
): RdapEntity | null {
  for (const entity of entities ?? []) {
    if (entity.roles?.includes(role)) return entity;
    const nested = entityWithRole(entity.entities, role);
    if (nested) return nested;
  }
  return null;
}

function registrarOf(doc: RdapDoc): RdapRegistrar {
  const resellerEntity = entityWithRole(doc.entities, 'reseller');
  const reseller = resellerEntity ? nameOf(resellerEntity) : null;
  for (const entity of doc.entities ?? []) {
    if (!entity.roles?.includes('registrar')) continue;
    const name = nameOf(entity);
    const id = entity.publicIds?.find(
      (pid) => pid.type?.toLowerCase() === 'iana registrar id',
    )?.identifier;
    const ianaId = id && /^\d+$/.test(id.trim()) ? Number(id.trim()) : null;
    if (name || ianaId != null) return { name, ianaId, reseller };
  }
  const nested = entityWithRole(doc.entities, 'registrar');
  if (nested) {
    const name = nameOf(nested);
    const id = nested.publicIds?.find(
      (pid) => pid.type?.toLowerCase() === 'iana registrar id',
    )?.identifier;
    const ianaId = id && /^\d+$/.test(id.trim()) ? Number(id.trim()) : null;
    if (name || ianaId != null) return { name, ianaId, reseller };
  }
  return { name: null, ianaId: null, reseller };
}

function nameserversOf(doc: RdapDoc): string[] {
  const out: string[] = [];
  for (const ns of doc.nameservers ?? []) {
    const name = (ns.ldhName ?? ns.unicodeName ?? '').trim().toLowerCase();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

function statusOf(doc: RdapDoc): string[] {
  return (doc.status ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/** Transfer lock from RDAP status, when any status was reported. */
function lockedOf(status: string[]): boolean | null {
  if (status.length === 0) return null;
  return status.some((s) =>
    s.replace(/\s+/g, '').includes('transferprohibited'),
  );
}

function dnssecOf(doc: RdapDoc): boolean | null {
  const signed = doc.secureDNS?.delegationSigned;
  return typeof signed === 'boolean' ? signed : null;
}

function httpsUrl(href: string | undefined): string | null {
  if (!href) return null;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Registrar RDAP URL from the registry response, when it published one. */
function registrarRdapUrl(doc: RdapDoc, domain: string): string | null {
  const registrar = entityWithRole(doc.entities, 'registrar');
  const links = [...(registrar?.links ?? []), ...(doc.links ?? [])];
  for (const link of links) {
    const href = httpsUrl(link.href);
    if (!href) continue;
    const rel = (link.rel ?? '').toLowerCase();
    const type = (link.type ?? '').toLowerCase();
    if (
      rel === 'related' ||
      type.includes('rdap') ||
      href.includes('/domain/')
    ) {
      if (href.includes('/domain/')) return href;
      const base = href.endsWith('/') ? href : `${href}/`;
      return `${base}domain/${encodeURIComponent(domain)}`;
    }
  }
  return null;
}

function thin(doc: RdapDoc): boolean {
  const registrar = registrarOf(doc);
  return (
    !registrar.name ||
    nameserversOf(doc).length === 0 ||
    !eventDate(doc, 'expiration')
  );
}

function mergeDocs(registry: RdapDoc, registrar: RdapDoc): RdapDoc {
  const registrarInfo = registrarOf(registrar);
  return {
    events:
      (registrar.events?.length ?? 0) > 0 ? registrar.events : registry.events,
    entities:
      registrarInfo.name || registrarInfo.ianaId != null
        ? registrar.entities
        : registry.entities,
    nameservers:
      nameserversOf(registrar).length > 0
        ? registrar.nameservers
        : registry.nameservers,
    status: statusOf(registrar).length > 0 ? registrar.status : registry.status,
    secureDNS: registrar.secureDNS ?? registry.secureDNS,
    links: registry.links,
  };
}

/** The row as returned: the stored lookup plus its mapped registrar (#123). */
function withMappedRegistrar(row: RegistrationLookup): RegistrationLookup {
  const mapped =
    row.registered === true
      ? resolveRegistrar({
          ianaId: row.registrarIanaId,
          name: row.registrar,
          reseller: row.reseller,
        })
      : null;
  return {
    ...row,
    registrarLabel: mapped?.label ?? null,
    mappedRegistrar: mapped?.registrar ?? null,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchRdap(url: string): Promise<Response> {
  return fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      accept: 'application/rdap+json, application/json',
      ...userAgentHeaders(),
    },
  });
}

async function readDoc(response: Response): Promise<RdapDoc | null> {
  try {
    return (await response.json()) as RdapDoc;
  } catch {
    return null;
  }
}

function rowFromDoc(doc: RdapDoc, checkedAt: string): RegistrationLookup {
  const registrar = registrarOf(doc);
  const status = statusOf(doc);
  return {
    registered: true,
    registrar: registrar.name,
    registrarIanaId: registrar.ianaId,
    reseller: registrar.reseller,
    created: eventDate(doc, 'registration'),
    expires: eventDate(doc, 'expiration'),
    updated:
      eventDate(doc, 'last changed') ??
      eventDate(doc, 'last update of RDAP database'),
    nameservers: nameserversOf(doc),
    status,
    locked: lockedOf(status),
    dnssec: dnssecOf(doc),
    checkedAt,
    error: null,
    lookupMethod: 'rdap',
  };
}

function failedRow(
  previous: RegistrationLookup | undefined,
  error: string,
): RegistrationLookup {
  const checkedAt = new Date().toISOString();
  if (previous && previous.registered !== null) {
    return { ...previous, checkedAt, error };
  }
  return {
    registered: null,
    registrar: previous?.registrar ?? null,
    registrarIanaId: previous?.registrarIanaId ?? null,
    reseller: previous?.reseller ?? null,
    created: previous?.created ?? null,
    expires: previous?.expires ?? null,
    updated: previous?.updated ?? null,
    nameservers: previous?.nameservers ?? [],
    status: previous?.status ?? [],
    locked: previous?.locked ?? null,
    dnssec: previous?.dnssec ?? null,
    checkedAt,
    error,
    lookupMethod: previous?.lookupMethod ?? null,
  };
}

async function queryRdap(
  name: string,
  previous: RegistrationLookup | undefined,
): Promise<RegistrationLookup> {
  const url = await rdapDomainUrl(name);
  if (!url) {
    const tld = name.slice(name.lastIndexOf('.') + 1);
    return failedRow(previous, `No RDAP server for .${tld}`);
  }

  let response: Response;
  try {
    response = await fetchRdap(url);
    if (response.status === 429) {
      const retry = Number(response.headers.get('retry-after'));
      const wait = Number.isFinite(retry)
        ? Math.min(Math.max(retry, 1), 5) * 1000
        : 1000;
      await sleep(wait);
      response = await fetchRdap(url);
    }
  } catch {
    return failedRow(previous, 'RDAP lookup failed');
  }

  const checkedAt = new Date().toISOString();
  if (response.status === 404) {
    return {
      registered: false,
      registrar: null,
      registrarIanaId: null,
      reseller: null,
      created: null,
      expires: null,
      updated: null,
      nameservers: [],
      status: [],
      locked: null,
      dnssec: null,
      checkedAt,
      error: null,
      lookupMethod: 'rdap',
    };
  }
  if (response.status === 429) return failedRow(previous, 'RDAP rate limited');
  if (!response.ok) {
    return failedRow(previous, `RDAP lookup failed (${response.status})`);
  }
  let doc = await readDoc(response);
  if (!doc) return failedRow(previous, 'RDAP response was not JSON');

  if (thin(doc)) {
    const next = registrarRdapUrl(doc, name);
    if (next && next !== url) {
      try {
        const registrarResponse = await fetchRdap(next);
        if (registrarResponse.ok) {
          const registrarDoc = await readDoc(registrarResponse);
          if (registrarDoc) doc = mergeDocs(doc, registrarDoc);
        }
      } catch {
        // Registry data still stands when the registrar RDAP is unreachable.
      }
    }
  }
  return rowFromDoc(doc, checkedAt);
}

/**
 * RDAP first. WHOIS only when RDAP has no server or fails without saying
 * whether the name is registered. A definite RDAP answer is kept.
 */
async function queryRegistration(
  name: string,
  previous: RegistrationLookup | undefined,
): Promise<RegistrationLookup> {
  const rdap = await queryRdap(name, previous);
  if (!rdap.error && rdap.registered !== null) return rdap;
  const whois = await lookupWhois(name);
  if ('registered' in whois) return whois;
  return failedRow(previous, whois.error || rdap.error || 'Lookup failed');
}

async function pooled<T>(
  items: T[],
  run: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(CONCURRENCY, items.length) },
    async () => {
      while (next < items.length) {
        const item = items[next];
        next += 1;
        await run(item);
        if (backgroundLookups && next < items.length) await sleep(GAP_MS);
      }
    },
  );
  await Promise.all(workers);
}

/**
 * Current public registration for each name. A hit younger than a day is
 * reused unless `refresh` is set. A failed lookup keeps the previous good
 * row and records the error.
 */
export async function lookupRegistrations(
  domainNames: string[],
  options: { refresh?: boolean } = {},
): Promise<Record<string, RegistrationLookup>> {
  const now = Date.now();
  const keys = [
    ...new Set(
      domainNames
        .map((name) => toAscii(name))
        .filter((name) => name.includes('.')),
    ),
  ];
  const out: Record<string, RegistrationLookup> = {};
  const stale: string[] = [];
  for (const key of keys) {
    const cached = store.get(key);
    if (!options.refresh && fresh(cached, now) && cached) {
      out[key] = withMappedRegistrar(cached);
    } else stale.push(key);
  }
  await pooled(stale, async (key) => {
    const previous = store.get(key);
    const row = await queryRegistration(key, previous);
    void store.set(key, row);
    out[key] = withMappedRegistrar(row);
  });
  return out;
}

/** Cached lookup rows, with mapped registrar fields. No network. */
export function cachedLookups(): Record<string, RegistrationLookup> {
  const out: Record<string, RegistrationLookup> = {};
  for (const [key, row] of Object.entries(store.all())) {
    if (row) out[key] = withMappedRegistrar(row);
  }
  return out;
}

/**
 * What the last lookup said about each name being registered, from the cache
 * alone (no network): `toAscii` name → registered. Unknown answers are left
 * out, so Archive's Deleted label does not change on a failed lookup.
 */
export function cachedRegistered(): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const [key, row] of Object.entries(store.all()))
    if (row && typeof row.registered === 'boolean')
      out.set(key, row.registered);
  return out;
}

/** Store lookups as if just fetched (the demo, whose names aren't real). */
export function rememberRegistrationLookups(
  rows: Record<string, RegistrationLookup>,
): void {
  void store.setMany(
    Object.entries(rows).map(([name, row]) => [toAscii(name), row]),
  );
}

/** Test helper: forget the in-memory bootstrap. */
export function resetLookupCaches(): void {
  resetRdapBootstrap();
}
