import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryDocStore } from '../storage/doc-store';
import { configureStore, hydrateStores } from '../storage/namespace';
import { lookupRegistrations } from './registration-lookup';
import { resetRdapBootstrap } from './rdap-bootstrap';

const registered = {
  events: [
    { eventAction: 'registration', eventDate: '2010-01-02T00:00:00Z' },
    { eventAction: 'expiration', eventDate: '2027-01-02T00:00:00Z' },
    { eventAction: 'last changed', eventDate: '2026-06-01T00:00:00Z' },
  ],
  status: ['client transfer prohibited'],
  nameservers: [{ ldhName: 'NS1.EXAMPLE.COM' }],
  secureDNS: { delegationSigned: true },
  entities: [
    {
      roles: ['registrar'],
      publicIds: [{ type: 'IANA Registrar ID', identifier: '625' }],
      vcardArray: ['vcard', [['fn', {}, 'text', 'Name.com, Inc.']]],
    },
  ],
};

const bootstrap = {
  services: [[['com'], ['https://rdap.example/com/v1/']]],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(async () => {
  configureStore(new MemoryDocStore());
  await hydrateStores();
  resetRdapBootstrap();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('lookupRegistrations', () => {
  it("reads registrar and dates, and treats the registry's 404 as unregistered", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('dns.json')) return json(bootstrap);
      if (String(url).includes('free-name'))
        return new Response('', { status: 404 });
      return json(registered);
    });
    vi.stubGlobal('fetch', fetchMock);

    const rows = await lookupRegistrations(['Held.com', 'free-name.com']);
    expect(rows['held.com']).toMatchObject({
      registered: true,
      registrar: 'Name.com, Inc.',
      registrarIanaId: 625,
      registrarLabel: 'Name.com',
      mappedRegistrar: 'namecom',
      created: '2010-01-02T00:00:00Z',
      expires: '2027-01-02T00:00:00Z',
      nameservers: ['ns1.example.com'],
      locked: true,
      dnssec: true,
      lookupMethod: 'rdap',
    });
    expect(rows['free-name.com']).toMatchObject({
      registered: false,
      lookupMethod: 'rdap',
    });

    await lookupRegistrations(['held.com', 'free-name.com']);
    const domainCalls = fetchMock.mock.calls.filter(
      ([url]) => !String(url).includes('dns.json'),
    );
    expect(domainCalls).toHaveLength(2);
  });

  it('sends a DomBot User-Agent', async () => {
    let headers: Record<string, string> = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes('dns.json')) return json(bootstrap);
        headers = (init?.headers ?? {}) as Record<string, string>;
        return json(registered);
      }),
    );
    await lookupRegistrations(['ua.com']);
    expect(headers['user-agent']).toMatch(/^DomBot\//);
  });

  it('reads a nested reseller and shows it when mapped', async () => {
    const viaReseller = {
      ...registered,
      entities: [
        {
          roles: ['registrar'],
          publicIds: [{ type: 'IANA Registrar ID', identifier: '269' }],
          vcardArray: ['vcard', [['fn', {}, 'text', 'Key-Systems GmbH']]],
          entities: [
            {
              roles: ['reseller'],
              vcardArray: ['vcard', [['fn', {}, 'text', 'iwantmyname']]],
            },
          ],
        },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('dns.json') ? json(bootstrap) : json(viaReseller),
      ),
    );
    const rows = await lookupRegistrations(['resold.com']);
    expect(rows['resold.com']).toMatchObject({
      registrar: 'Key-Systems GmbH',
      registrarIanaId: 269,
      reseller: 'iwantmyname',
      registrarLabel: 'iwantmyname',
      mappedRegistrar: null,
    });
  });

  it('follows the registrar RDAP link when the registry answer is thin', async () => {
    const thin = {
      events: [
        { eventAction: 'registration', eventDate: '2019-01-01T00:00:00Z' },
      ],
      entities: [
        {
          roles: ['registrar'],
          links: [
            {
              rel: 'related',
              href: 'https://rdap.registrar.example/domain/groundswell.app',
              type: 'application/rdap+json',
            },
          ],
        },
      ],
    };
    const registrar = {
      events: [
        { eventAction: 'registration', eventDate: '2019-01-01T00:00:00Z' },
        { eventAction: 'expiration', eventDate: '2027-05-01T00:00:00Z' },
      ],
      nameservers: [{ ldhName: 'ns1.grepapps.example' }],
      status: ['client transfer prohibited'],
      entities: [
        {
          roles: ['registrar'],
          vcardArray: [
            'vcard',
            [['fn', {}, 'text', 'GrepApps Technology Inc.']],
          ],
        },
      ],
    };
    const appBootstrap = {
      services: [[['app'], ['https://rdap.example/app/']]],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const href = String(url);
        if (href.includes('dns.json')) return json(appBootstrap);
        if (href.includes('rdap.registrar.example')) return json(registrar);
        return json(thin);
      }),
    );
    const rows = await lookupRegistrations(['groundswell.app']);
    expect(rows['groundswell.app']).toMatchObject({
      registered: true,
      registrar: 'GrepApps Technology Inc.',
      expires: '2027-05-01T00:00:00Z',
      nameservers: ['ns1.grepapps.example'],
      locked: true,
    });
  });

  it('records no RDAP server for a TLD and does not mark the name free', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('dns.json')) return json(bootstrap);
      return json(registered);
    });
    vi.stubGlobal('fetch', fetchMock);
    const rows = await lookupRegistrations(['name.zz']);
    expect(rows['name.zz']).toMatchObject({
      registered: null,
    });
    expect(rows['name.zz'].error).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('/domain/')),
    ).toBe(false);
  });

  it('gives each request a timeout', async () => {
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes('dns.json')) return json(bootstrap);
        signal = init?.signal;
        return json(registered);
      }),
    );
    await lookupRegistrations(['slow.com']);
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it('keeps the previous good row when a later lookup fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('dns.json') ? json(bootstrap) : json(registered),
      ),
    );
    await lookupRegistrations(['held.com']);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    const rows = await lookupRegistrations(['held.com'], { refresh: true });
    expect(rows['held.com']).toMatchObject({
      registered: true,
      registrar: 'Name.com, Inc.',
      expires: '2027-01-02T00:00:00Z',
      lookupMethod: 'rdap',
      error: 'No WHOIS server for .com',
    });
  });
});
