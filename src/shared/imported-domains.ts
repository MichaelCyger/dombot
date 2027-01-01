import { toAscii, toUnicode } from './domain-name';
import type { Domain, ImportedDomain, RegistrationLookup } from './ipc';

// Imported domains (docs/domain-import-export.md, "Imported domains"): names
// you own that no connected account reports. They live in
// `imported-domains`, keyed by `toAscii(name)`, and show beside the synced names
// as ordinary rows with `source: 'imported'`. Shared so the Domains table, Renewals, the
// pricing map, and later MCP build the same rows.

/** A `YYYY-MM-DD` day as a Date at midnight UTC, or null. */
function day(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** One imported name as a table row. */
export function importedRow(key: string, m: ImportedDomain): Domain {
  return {
    domainName: toUnicode(key),
    registrar: m.registrar ?? '',
    status: '',
    createdDate: day(m.createdDate),
    expirationDate: day(m.expirationDate),
    renewalDate: null,
    autoRenew: m.autoRenew ?? false,
    locked: false,
    privacy: false,
    nameservers: [],
    syncedAt: new Date(m.updatedAt ?? m.addedAt),
    deleted: false,
    source: 'imported',
    ...(m.registrar ? {} : { importedRegistrarLabel: m.registrarLabel ?? '' }),
    ...(m.autoRenew == null ? { autoRenewUnknown: true } : {}),
  };
}

/**
 * Rows for the imported names no account reports. A name an account also
 * reports is left out: the registrar's row is the authority (and the next
 * sync removes the imported entry).
 */
export function importedRows(
  imported: Record<string, ImportedDomain>,
  synced: Domain[],
): Domain[] {
  const held = new Set(synced.map((d) => toAscii(d.domainName)));
  return Object.entries(imported)
    .filter(([key]) => !held.has(key))
    .map(([key, m]) => importedRow(key, m));
}

function isoDay(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Overlay a public RDAP or WHOIS lookup onto an imported row. User-entered
 * registrar and dates stay when the lookup has nothing better. Lookup dates
 * win when present, so expiry filters and Renewals see the registry date.
 * `inAccount` is unchanged: this is not a connected account.
 */
export function applyImportedLookup(
  row: Domain,
  lookup: RegistrationLookup | null | undefined,
): Domain {
  if (row.source !== 'imported') return row;
  if (!lookup) return row;
  const next: Domain = {
    ...row,
    lookupCheckedAt: lookup.checkedAt,
    lookupError: lookup.error ?? null,
    lookupMethod: lookup.lookupMethod ?? null,
  };
  if (lookup.registered !== true) return next;

  const created = isoDay(lookup.created) ?? row.createdDate;
  const expires = isoDay(lookup.expires) ?? row.expirationDate;
  const rdapName = lookup.registrar?.trim() || lookup.registrarLabel || '';
  const userNamed = Boolean(row.registrar || row.importedRegistrarLabel);
  return {
    ...next,
    registrationLookup: true,
    createdDate: created,
    expirationDate: expires,
    renewalDate: expires ?? row.renewalDate,
    updatedDate: isoDay(lookup.updated ?? null),
    status: lookup.status?.length ? lookup.status.join(', ') : row.status,
    nameservers:
      lookup.nameservers && lookup.nameservers.length > 0
        ? lookup.nameservers
        : row.nameservers,
    locked: lookup.locked ?? row.locked,
    dnssec: lookup.dnssec ?? null,
    registrationRegistrar: rdapName || undefined,
    registrationRegistrarDetail:
      [
        lookup.registrar,
        lookup.registrarIanaId != null
          ? `IANA ${lookup.registrarIanaId}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ') || undefined,
    registrationRegistrarId: lookup.mappedRegistrar ?? undefined,
    // Show the RDAP registrar when you didn't type one. The stored entry is
    // left alone; this is display only.
    ...(userNamed ? {} : { importedRegistrarLabel: rdapName }),
  };
}

/** Apply cached lookups to imported rows. Synced rows pass through. */
export function applyImportedLookups(
  rows: Domain[],
  lookups: Record<string, RegistrationLookup | null | undefined>,
): Domain[] {
  return rows.map((row) =>
    row.source === 'imported'
      ? applyImportedLookup(row, lookups[toAscii(row.domainName)])
      : row,
  );
}
