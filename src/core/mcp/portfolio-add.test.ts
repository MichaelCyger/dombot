import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setBackgroundLookups } from '../services/registration-lookup';
import { resetRdapBootstrap } from '../services/rdap-bootstrap';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MemoryDocStore } from '../storage/doc-store';
import {
  configureStore,
  flushWrites,
  hydrateStores,
} from '../storage/namespace';
import { listEvents } from '../services/domain-events';
import { getImportedDomains } from '../services/imported-domains';
import { recordSync } from '../services/domain-history';
import { listAccounts } from '../services/accounts';
import { registerTools } from './tools';

type Tool = {
  config: { inputSchema: z.ZodRawShape };
  handler: (args: unknown) => Promise<{ content: { text: string }[] }>;
};
const tools = new Map<string, Tool>();
registerTools({
  registerTool: (
    name: string,
    config: Tool['config'],
    handler: Tool['handler'],
  ) => {
    tools.set(name, { config, handler });
  },
} as unknown as McpServer);

async function call(name: string, args: unknown = {}) {
  const tool = tools.get(name);
  if (!tool) throw new Error(`tool ${name} not registered`);
  const schema = z.object(tool.config.inputSchema);
  const res = await tool.handler(schema.parse(args));
  return JSON.parse(res.content[0].text) as Record<string, unknown>;
}

beforeEach(async () => {
  await flushWrites().catch(() => {});
  configureStore(new MemoryDocStore());
  await hydrateStores();
  resetRdapBootstrap();
});

afterEach(() => {
  vi.unstubAllGlobals();
  setBackgroundLookups(false);
});

describe('portfolio_add', () => {
  it('is registered on the MCP tool list', () => {
    expect(tools.has('portfolio_add')).toBe(true);
    expect(tools.has('domain_delete')).toBe(true);
  });

  it('adds a name as imported so portfolio_query and domain_purchase_set see it', async () => {
    const added = await call('portfolio_add', { names: ['Docky.ly'] });
    expect(added).toEqual({
      added: ['docky.ly'],
      alreadyPresent: [],
      errors: [],
    });
    expect(getImportedDomains()['docky.ly']).toBeTruthy();

    const query = (await call('portfolio_query', {
      nameContains: 'docky.ly',
    })) as {
      rows: { domainName: string; source: string; inAccount: boolean }[];
    };
    expect(query.rows).toEqual([
      expect.objectContaining({
        domainName: 'docky.ly',
        source: 'imported',
        inAccount: false,
      }),
    ]);

    const paid = await call('domain_purchase_set', {
      domain: 'docky.ly',
      date: '2026-12-01',
      amount: '250',
      currency: 'USD',
      kind: 'purchased',
    });
    expect(paid).toMatchObject({
      domain: 'docky.ly',
      paid: expect.objectContaining({
        amount: '250.00',
        currency: 'USD',
      }),
    });

    expect(
      listEvents()
        .filter((e) => e.domain === 'docky.ly')
        .map((e) => [e.type, e.source]),
    ).toEqual([
      ['added', 'agent'],
      ['purchased', 'agent'],
    ]);
  });

  it('is a no-op when the name is already imported or synced', async () => {
    await call('portfolio_add', { names: ['keep.com'] });
    const again = await call('portfolio_add', {
      names: ['Keep.com', 'keep.com'],
    });
    expect(again).toEqual({
      added: [],
      alreadyPresent: ['keep.com'],
      errors: [],
    });
    expect(Object.keys(getImportedDomains())).toEqual(['keep.com']);
    expect(listEvents().filter((e) => e.domain === 'keep.com')).toHaveLength(1);

    const acct = listAccounts()[0].id;
    recordSync([
      { accountId: acct, names: ['synced.com'], synced: true, known: true },
    ]);
    const synced = await call('portfolio_add', { names: ['synced.com'] });
    expect(synced).toEqual({
      added: [],
      alreadyPresent: ['synced.com'],
      errors: [],
    });
    expect(getImportedDomains()['synced.com']).toBeUndefined();
  });

  it('sets folder, purchase, note, and renewal price on a new name', async () => {
    const out = await call('portfolio_add', {
      names: [
        {
          domain: 'caught.com',
          folder: 'Backorders',
          notes: 'Edomains catch',
          purchase: {
            date: '2026-11-02',
            amount: '89.00',
            currency: 'usd',
            kind: 'purchased',
          },
          renewal: { amount: '12.99', currency: 'USD' },
        },
      ],
    });
    expect(out.added).toEqual(['caught.com']);
    const query = (await call('portfolio_query', {
      nameContains: 'caught.com',
    })) as {
      rows: {
        notes: string | null;
        paid: { amount: string } | null;
        folder?: string;
      }[];
    };
    expect(query.rows[0]).toMatchObject({
      notes: 'Edomains catch',
      paid: expect.objectContaining({ amount: '89.00' }),
    });
    const folders = (await call('folder_list')) as {
      folders: { name: string; domainCount: number }[];
    };
    expect(folders.folders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Backorders', domainCount: 1 }),
      ]),
    );
  });

  it('skips invalid names and still adds the rest', async () => {
    const out = await call('portfolio_add', {
      names: ['good.com', 'www.example.com', 'not a domain'],
    });
    expect(out.added).toEqual(['good.com']);
    expect(out.errors).toEqual([
      expect.objectContaining({ name: 'www.example.com' }),
      expect.objectContaining({ name: 'not a domain' }),
    ]);
  });

  it('fills an imported name from RDAP and domain_get returns the lookup', async () => {
    setBackgroundLookups(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const href = String(url);
        if (href.includes('dns.json')) {
          return new Response(
            JSON.stringify({
              services: [[['app'], ['https://rdap.example/app/']]],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            events: [
              {
                eventAction: 'registration',
                eventDate: '2024-03-01T00:00:00Z',
              },
              {
                eventAction: 'expiration',
                eventDate: '2027-03-01T00:00:00Z',
              },
            ],
            status: ['client transfer prohibited'],
            nameservers: [{ ldhName: 'ns1.grepapps.example' }],
            entities: [
              {
                roles: ['registrar'],
                vcardArray: [
                  'vcard',
                  [['fn', {}, 'text', 'GrepApps Technology Inc.']],
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }),
    );

    await call('portfolio_add', { names: ['groundswell.app'] });
    const looked = await call('portfolio_lookup', {
      domains: ['groundswell.app'],
    });
    expect(looked.lookedUp).toEqual(['groundswell.app']);

    const query = (await call('portfolio_query', {
      nameContains: 'groundswell.app',
      expiringWithinDays: 5000,
    })) as {
      rows: {
        domainName: string;
        inAccount: boolean;
        registrationSource: string | null;
        lookupMethod: string | null;
        lookupRegistrar: string | null;
        nameservers: string[];
        locked: boolean | null;
        expirationDate: string | null;
      }[];
    };
    expect(query.rows[0]).toMatchObject({
      domainName: 'groundswell.app',
      inAccount: false,
      registrationSource: 'lookup',
      lookupMethod: 'rdap',
      lookupRegistrar: 'GrepApps Technology Inc.',
      nameservers: ['ns1.grepapps.example'],
      locked: true,
    });
    expect(query.rows[0].expirationDate).toBeTruthy();

    const detail = await call('domain_get', { domain: 'groundswell.app' });
    expect(detail).toMatchObject({
      source: 'imported',
      inAccount: false,
      registrationLookup: true,
      lookupMethod: 'rdap',
      locked: true,
    });

    await expect(
      call('domain_set_lock', { domain: 'groundswell.app', locked: true }),
    ).rejects.toThrow(/imported domain/);
  });

  it('deletes an imported name and refuses one an account holds', async () => {
    await call('portfolio_add', { names: ['gone.com'] });
    expect(await call('domain_delete', { domains: ['gone.com'] })).toEqual({
      deleted: 1,
      domains: ['gone.com'],
    });
    expect(getImportedDomains()).toEqual({});

    const acct = listAccounts()[0].id;
    recordSync([
      { accountId: acct, names: ['held.com'], synced: true, known: true },
    ]);
    await expect(
      call('domain_delete', { domains: ['held.com'] }),
    ).rejects.toThrow(/in one of your accounts/);
  });
});
