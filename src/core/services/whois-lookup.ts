import type { RegistrationLookup } from '../../shared/ipc';
import { isWhoisHost, queryWhois } from './whois-client';
import { parseWhois, whoisThin, type WhoisFields } from './whois-parse';
import { whoisServerForTld } from './whois-server';

// WHOIS fallback for the registration lookup. Used when IANA lists no RDAP
// server for the TLD, or when RDAP fails in a way that leaves the answer
// unknown. A clear WHOIS no-match is the same "not registered" RDAP 404 is.

function mergeFields(
  registry: WhoisFields,
  registrar: WhoisFields,
): WhoisFields {
  if (registrar.registered !== true) return registry;
  return {
    registered: true,
    registrar: registrar.registrar ?? registry.registrar,
    registrarIanaId: registrar.registrarIanaId ?? registry.registrarIanaId,
    created: registrar.created ?? registry.created,
    expires: registrar.expires ?? registry.expires,
    updated: registrar.updated ?? registry.updated,
    nameservers:
      registrar.nameservers.length > 0
        ? registrar.nameservers
        : registry.nameservers,
    status: registrar.status.length > 0 ? registrar.status : registry.status,
    locked: registrar.locked ?? registry.locked,
    dnssec: registrar.dnssec ?? registry.dnssec,
    registrarWhois: registry.registrarWhois,
    error: null,
  };
}

function rowFromWhois(fields: WhoisFields): RegistrationLookup {
  const checkedAt = new Date().toISOString();
  if (fields.registered === false) {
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
      lookupMethod: 'whois',
    };
  }
  return {
    registered: true,
    registrar: fields.registrar,
    registrarIanaId: fields.registrarIanaId,
    reseller: null,
    created: fields.created,
    expires: fields.expires,
    updated: fields.updated,
    nameservers: fields.nameservers,
    status: fields.status,
    locked: fields.locked,
    dnssec: fields.dnssec,
    checkedAt,
    error: null,
    lookupMethod: 'whois',
  };
}

/**
 * WHOIS lookup for one name. Returns null when the answer stays unknown, so
 * the caller can keep previous good data and record the error.
 */
export async function lookupWhois(
  name: string,
): Promise<RegistrationLookup | { error: string }> {
  const tld = name.slice(name.lastIndexOf('.') + 1);
  const server = await whoisServerForTld(tld);
  if (!server) return { error: `No WHOIS server for .${tld}` };

  let text: string;
  try {
    text = await queryWhois(server, name);
  } catch {
    return { error: 'WHOIS lookup failed' };
  }

  let fields = parseWhois(text);
  if (fields.registered === null) {
    return { error: fields.error ?? 'WHOIS response was not usable' };
  }
  if (fields.registered === false) return rowFromWhois(fields);

  if (
    whoisThin(fields) &&
    fields.registrarWhois &&
    isWhoisHost(fields.registrarWhois)
  ) {
    try {
      const referral = await queryWhois(fields.registrarWhois, name);
      fields = mergeFields(fields, parseWhois(referral));
    } catch {
      // Registry data still stands when the registrar WHOIS is unreachable.
    }
  }
  return rowFromWhois(fields);
}
