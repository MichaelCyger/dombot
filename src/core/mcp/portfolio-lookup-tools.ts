import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { assertDomainName } from '../../shared/domain-name';
import { getImportedDomains } from '../services/imported-domains';
import { lookupRegistrations } from '../services/registration-lookup';
import { broadcastPortfolioChanged } from '../events';

function json(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

/** MCP refresh for public RDAP or WHOIS data on imported names. */
export function registerPortfolioLookupTools(server: McpServer): void {
  server.registerTool(
    'portfolio_lookup',
    {
      title: 'Look up imported domains',
      description:
        'Refresh public registration data for imported names — registrar, nameservers, created/expiration/updated dates, status, transfer lock, and DNSSEC. Uses RDAP when the TLD has a server, and WHOIS when it does not or RDAP fails without a definite answer. Omit `domains` to refresh every imported name. `refresh` true (the default) bypasses the one-day cache. A failed lookup keeps the previous good data and records `lookupError`. Does not call a connected registrar. Synced names are skipped. Returns { lookedUp, skipped, rows }.',
      inputSchema: {
        domains: z
          .array(z.string().min(1).max(253))
          .max(2000)
          .optional()
          .describe(
            'Imported names to refresh. Omit to refresh every imported name.',
          ),
        refresh: z
          .boolean()
          .optional()
          .describe(
            'Bypass the one-day cache (default true). False reuses a fresh cached lookup.',
          ),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async ({ domains, refresh }) => {
      const imported = getImportedDomains();
      const skipped: string[] = [];
      const keys: string[] = [];
      const requested = domains ?? Object.keys(imported);
      for (const name of requested) {
        const key = assertDomainName(name);
        if (!Object.hasOwn(imported, key)) skipped.push(key);
        else if (!keys.includes(key)) keys.push(key);
      }
      const rows =
        keys.length === 0
          ? {}
          : await lookupRegistrations(keys, { refresh: refresh ?? true });
      if (keys.length > 0) broadcastPortfolioChanged();
      return json({ lookedUp: keys, skipped, rows });
    },
  );
}
