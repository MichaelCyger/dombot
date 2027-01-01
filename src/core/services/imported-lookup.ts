import { getImportedDomains } from './imported-domains';
import {
  backgroundLookupsEnabled,
  lookupRegistrations,
} from './registration-lookup';
import { broadcastPortfolioChanged } from '../events';

// Public registration refresh for imported names. Import starts this without
// waiting. Sync and the MCP refresh tool wait, rate-limited inside
// lookupRegistrations. RDAP first; WHOIS when RDAP cannot answer.

/** Look up every imported name, or just `names`. No-op when lookups are off. */
export async function refreshImportedLookups(
  names?: string[],
  options: { refresh?: boolean } = {},
): Promise<void> {
  if (!backgroundLookupsEnabled()) return;
  const imported = getImportedDomains();
  const keys = (names ?? Object.keys(imported)).filter((name) =>
    Object.hasOwn(imported, name),
  );
  if (keys.length === 0) return;
  await lookupRegistrations(keys, options);
  broadcastPortfolioChanged();
}

/** Start a lookup without blocking the caller (import / portfolio_add). */
export function scheduleImportedLookups(names: string[]): void {
  if (!backgroundLookupsEnabled() || names.length === 0) return;
  void refreshImportedLookups(names).catch((err) => {
    console.error('[rdap] imported lookup failed', err);
  });
}
