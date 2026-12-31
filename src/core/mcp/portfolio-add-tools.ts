import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { DomainEventSource } from '../../shared/domain-events';
import { assertDomainName, toAscii } from '../../shared/domain-name';
import { readDomain } from '../../shared/import-values';
import { isRateCurrency, toCurrencyCode } from '../../shared/currencies';
import { parseCanonicalAmount, parsePurchaseDate } from '../../shared/money';
import type { ImportRow } from '../../shared/ipc';
import { getImportedDomains } from '../services/imported-domains';
import { getMergedPortfolio } from '../services/registrars';
import { eventsFor } from '../services/domain-events';
import { heldNames, importDomains } from '../services/domain-import';
import { deleteDomains } from '../services/domain-history';
import { broadcastPortfolioChanged } from '../events';

// MCP adds names the same way Import domains does (docs/domain-import-export.md):
// normalize, plan, write. A name already in the portfolio is left alone so a
// second call is a no-op. History is recorded as the agent's.

function json(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function inPortfolio(key: string): boolean {
  return (
    getMergedPortfolio().domains.some((d) => toAscii(d.domainName) === key) ||
    Object.hasOwn(getImportedDomains(), key) ||
    eventsFor(key).length > 0 ||
    heldNames().has(key)
  );
}

const CURRENCY_HELP =
  'One of the 30 currencies DomBot converts (USD, EUR, GBP, JPY, CAD, AUD and others).';

const moneyAmount = z
  .string()
  .max(40)
  .describe('A decimal in `currency`, e.g. "1200".');

const currencyCode = z
  .string()
  .max(10)
  .describe(`ISO 4217 code, e.g. "USD". ${CURRENCY_HELP}`);

const nameEntry = z.union([
  z.string().min(1).max(253).describe('A domain name, e.g. example.com.'),
  z
    .object({
      domain: z.string().min(1).max(253).describe('The domain name.'),
      folder: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .optional()
        .describe('Folder name; created if it does not exist yet.'),
      notes: z.string().max(4000).optional().describe('The name’s note.'),
      purchase: z
        .object({
          date: z.string().max(10).optional().describe('YYYY-MM-DD.'),
          amount: moneyAmount.optional(),
          currency: currencyCode.optional(),
          kind: z
            .enum(['registered', 'purchased'])
            .optional()
            .describe(
              'Hand-registered, or bought (aftermarket, auction, drop). Default purchased.',
            ),
        })
        .strict()
        .optional()
        .describe('What you paid, recorded with the add.'),
      renewal: z
        .object({
          amount: moneyAmount,
          currency: currencyCode.optional(),
        })
        .strict()
        .optional()
        .describe('Your yearly renewal price. Currency defaults to USD.'),
      askingPrice: z
        .object({
          amount: moneyAmount.optional().describe('The BIN price.'),
          minOffer: moneyAmount.optional(),
          floor: moneyAmount.optional(),
          currency: currencyCode,
        })
        .strict()
        .optional()
        .describe(
          'BIN price, minimum offer, and floor, as the Enter names tab.',
        ),
      registrar: z
        .string()
        .max(40)
        .optional()
        .describe('A registrar id DomBot knows, e.g. "dynadot".'),
      registrarLabel: z
        .string()
        .max(100)
        .optional()
        .describe('Free text when DomBot does not know the registrar.'),
      createdDate: z.string().max(10).optional().describe('YYYY-MM-DD.'),
      expirationDate: z.string().max(10).optional().describe('YYYY-MM-DD.'),
      autoRenew: z.boolean().optional(),
    })
    .strict(),
]);

type NameEntry = z.infer<typeof nameEntry>;

function requireCurrency(raw: string): string {
  const code = toCurrencyCode(raw);
  if (!code) throw new Error(`Unknown currency ${raw.trim().toUpperCase()}.`);
  if (!isRateCurrency(code))
    throw new Error(
      `DomBot can't convert ${code}. Choose one of the 30 currencies it converts, such as USD, EUR or GBP.`,
    );
  return code;
}

function canonicalAmount(
  raw: string | undefined,
  currency: string,
  label: string,
): string | undefined {
  if (raw === undefined) return undefined;
  const parsed = parseCanonicalAmount(raw, currency, label);
  return parsed ?? undefined;
}

function canonicalDay(
  raw: string | undefined,
  label: string,
): string | undefined {
  if (raw === undefined) return undefined;
  return parsePurchaseDate(raw, label) ?? undefined;
}

/** One MCP name as the import planner's row. Throws when a field doesn't hold. */
function toImportRow(entry: NameEntry, line: number): ImportRow {
  const raw = typeof entry === 'string' ? entry : entry.domain;
  const domain = readDomain(raw);
  if (!domain)
    throw new Error(`“${raw.trim() || 'row'}” is not a domain name.`);
  if (typeof entry === 'string') return { line, domain };

  const row: ImportRow = { line, domain };
  if (entry.folder) row.folder = entry.folder;
  if (entry.notes !== undefined) row.notes = entry.notes;

  const registration: NonNullable<ImportRow['registration']> = {};
  if (entry.registrar !== undefined) registration.registrar = entry.registrar;
  if (entry.registrarLabel !== undefined)
    registration.registrarLabel = entry.registrarLabel;
  const created = canonicalDay(entry.createdDate, 'Registration date');
  if (created) registration.createdDate = created;
  const expires = canonicalDay(entry.expirationDate, 'Expiration date');
  if (expires) registration.expirationDate = expires;
  if (entry.autoRenew !== undefined) registration.autoRenew = entry.autoRenew;
  if (Object.keys(registration).length > 0) row.registration = registration;

  if (entry.purchase) {
    const p = entry.purchase;
    if (p.amount && !p.currency) throw new Error('An amount needs a currency.');
    const currency = p.currency ? requireCurrency(p.currency) : undefined;
    const amount =
      currency && p.amount
        ? canonicalAmount(p.amount, currency, 'Purchase amount')
        : undefined;
    const date = canonicalDay(p.date, 'Purchase date');
    row.purchase = {
      ...(p.kind ? { type: p.kind } : {}),
      ...(date ? { date } : {}),
      ...(amount ? { amount } : {}),
      ...(currency && amount ? { currency } : {}),
    };
    if (!row.purchase.date && !row.purchase.amount && !row.purchase.type)
      delete row.purchase;
  }

  if (entry.renewal) {
    const currency = requireCurrency(entry.renewal.currency ?? 'USD');
    const amount = parseCanonicalAmount(
      entry.renewal.amount,
      currency,
      'Renewal price',
    );
    if (!amount) throw new Error('Renewal price is required.');
    row.renewal = { amount, currency };
  }

  if (entry.askingPrice) {
    const currency = requireCurrency(entry.askingPrice.currency);
    row.listPrice = {
      currency,
      ...(entry.askingPrice.amount
        ? {
            amount: parseCanonicalAmount(
              entry.askingPrice.amount,
              currency,
              'BIN price',
            )!,
          }
        : {}),
      ...(entry.askingPrice.minOffer
        ? {
            minOffer: parseCanonicalAmount(
              entry.askingPrice.minOffer,
              currency,
              'Minimum offer',
            )!,
          }
        : {}),
      ...(entry.askingPrice.floor
        ? {
            floor: parseCanonicalAmount(
              entry.askingPrice.floor,
              currency,
              'Floor price',
            )!,
          }
        : {}),
    };
  }

  return row;
}

/** Later rows for the same name fill blank fields, as a file import does. */
function mergeRows(rows: ImportRow[]): ImportRow[] {
  const byName = new Map<string, ImportRow>();
  for (const row of rows) {
    const prev = byName.get(row.domain);
    if (!prev) {
      byName.set(row.domain, row);
      continue;
    }
    byName.set(row.domain, {
      ...prev,
      ...row,
      registration: { ...prev.registration, ...row.registration },
      purchase: { ...prev.purchase, ...row.purchase },
      renewal: row.renewal ?? prev.renewal,
      listPrice: row.listPrice ?? prev.listPrice,
      folder: row.folder ?? prev.folder,
      notes: row.notes ?? prev.notes,
    });
  }
  return [...byName.values()];
}

export function registerPortfolioAddTools(server: McpServer): void {
  server.registerTool(
    'portfolio_add',
    {
      title: 'Add domains by name',
      description:
        'Add one or more domain names to your portfolio as imported names — the same path as Import domains → Enter names, for names no connected registrar reports (bought at a marketplace DomBot doesn’t sync, caught on a backorder, and so on). Each name is stored as `source: imported` with `inAccount` false, so domain_purchase_set, domain_note_set, domain_renewal_price_set and the other DomBot-local tools can act on it right after. A name already in the portfolio (synced or imported) is reported in `alreadyPresent` and not duplicated. Optional fields on a new name match what the add dialog can set: folder, note, purchase (date, amount, currency, kind), renewal price, asking price, and the imported registration fields. History is recorded as done by an agent. DomBot-local — no registrar call. Invalid names are listed in `errors` and skipped; the rest still add. Returns { added, alreadyPresent, errors }.',
      inputSchema: {
        names: z
          .array(nameEntry)
          .min(1)
          .max(2000)
          .describe(
            'The names to add. Each item is a domain string, or an object with `domain` and optional fields to set on a new name.',
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ names }) => {
      const errors: { name: string; error: string }[] = [];
      const parsed: ImportRow[] = [];
      names.forEach((entry, i) => {
        const label = typeof entry === 'string' ? entry : entry.domain;
        try {
          parsed.push(toImportRow(entry, i + 1));
        } catch (err) {
          errors.push({
            name: label,
            error: err instanceof Error ? err.message : 'not valid',
          });
        }
      });

      const alreadyPresent: string[] = [];
      const toAdd: ImportRow[] = [];
      for (const row of mergeRows(parsed)) {
        if (inPortfolio(row.domain)) alreadyPresent.push(row.domain);
        else toAdd.push(row);
      }

      const added: string[] = [];
      if (toAdd.length > 0) {
        const plan = importDomains(toAdd, { source: DomainEventSource.Agent });
        for (const outcome of plan.outcomes) {
          if (outcome.result === 'new' || outcome.result === 'history')
            added.push(outcome.domain);
          else if (!alreadyPresent.includes(outcome.domain))
            alreadyPresent.push(outcome.domain);
        }
      }

      return json({ added, alreadyPresent, errors });
    },
  );

  server.registerTool(
    'domain_delete',
    {
      title: 'Delete a domain from DomBot',
      description:
        'Remove names no connected account holds — imported names and Archive names — the same Delete as the Domains table. Clears the name’s events, notes, folder, prices, and imported entry. A name an account still lists can’t be deleted; turn its auto-renew off to let it go. This is for mistakes and names you never want to see again, not for recording a sale or a drop. DomBot-local — no registrar call. Returns { deleted }.',
      inputSchema: {
        domains: z
          .array(z.string().min(1).max(253))
          .min(1)
          .max(2000)
          .describe(
            'The names to delete. Each must not be in a connected account.',
          ),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async ({ domains }) => {
      const held = heldNames();
      const keys = domains.map((name) => {
        const key = assertDomainName(name);
        if (!inPortfolio(key) && !held.has(key))
          throw new Error(
            `"${name}" isn't in your portfolio. Run portfolio_sync if it was added recently.`,
          );
        return key;
      });
      const deleted = deleteDomains(keys, new Set(held.keys()));
      broadcastPortfolioChanged();
      return json({ deleted, domains: keys });
    },
  );
}
