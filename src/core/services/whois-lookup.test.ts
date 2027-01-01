import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryDocStore } from '../storage/doc-store';
import { configureStore, hydrateStores } from '../storage/namespace';
import { cachedRegistered, lookupRegistrations } from './registration-lookup';
import { resetRdapBootstrap } from './rdap-bootstrap';
import { setWhoisTransport } from './whois-client';
import { parseWhois } from './whois-parse';

const vcWhois = `
Domain Name: BLANK.VC
Registry Domain ID: D123-CNIC
Registrar WHOIS Server: whois.nic.vc
Updated Date: 2026-06-01T12:00:00Z
Creation Date: 2024-03-15T09:00:00Z
Registry Expiry Date: 2027-03-15T09:00:00Z
Registrar: Example Registrar LLC
Registrar IANA ID: 9999
Domain Status: clientTransferProhibited https://icann.org/epp#clientTransferProhibited
Name Server: NS1.EXAMPLE.VC
Name Server: NS2.EXAMPLE.VC
DNSSEC: unsigned
`;

const thinCom = `
Domain Name: THIN.COM
Registrar WHOIS Server: whois.registrar.example
Registrar: Thin Registrar Inc.
Creation Date: 2020-01-02T00:00:00Z
`;

const registrarCom = `
Domain Name: THIN.COM
Registrar: Thin Registrar Inc.
Registrar IANA ID: 625
Creation Date: 2020-01-02T00:00:00Z
Registry Expiry Date: 2028-01-02T00:00:00Z
Updated Date: 2026-02-01T00:00:00Z
Domain Status: clientTransferProhibited
Name Server: NS1.REGISTRAR.EXAMPLE
Name Server: NS2.REGISTRAR.EXAMPLE
DNSSEC: signedDelegation
`;

const noMatch = `
No match for "FREE-NAME.VC".
>>> Last update of WHOIS database: 2026-12-31T00:00:00Z <<<
`;

beforeEach(async () => {
  configureStore(new MemoryDocStore());
  await hydrateStores();
  resetRdapBootstrap();
});

afterEach(() => {
  setWhoisTransport(null);
  vi.unstubAllGlobals();
});

describe('parseWhois', () => {
  it('reads a .vc record', () => {
    expect(parseWhois(vcWhois)).toMatchObject({
      registered: true,
      registrar: 'Example Registrar LLC',
      registrarIanaId: 9999,
      created: '2024-03-15T09:00:00.000Z',
      expires: '2027-03-15T09:00:00.000Z',
      nameservers: ['ns1.example.vc', 'ns2.example.vc'],
      locked: true,
      dnssec: false,
    });
  });

  it('treats a clear no-match as unregistered', () => {
    expect(parseWhois(noMatch)).toMatchObject({
      registered: false,
      error: null,
    });
  });

  it('does not treat a rate limit or garbage as unregistered', () => {
    expect(
      parseWhois('WHOIS rate limit exceeded, try again later'),
    ).toMatchObject({ registered: null, error: 'WHOIS rate limited' });
    expect(parseWhois('unexpected banner')).toMatchObject({
      registered: null,
    });
  });
});

describe('WHOIS fallback', () => {
  it('fills blank.vc when the TLD has no RDAP server', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('dns.json')) {
          return new Response(JSON.stringify({ services: [] }), {
            status: 200,
          });
        }
        throw new Error('RDAP should not be queried');
      }),
    );
    setWhoisTransport(async (server, query) => {
      if (server === 'whois.iana.org' && query === 'vc') {
        return 'domain: VC\nwhois: whois.identitydigital.services\n';
      }
      if (server === 'whois.identitydigital.services' && query === 'blank.vc') {
        return vcWhois;
      }
      throw new Error(`unexpected WHOIS ${server} ${query}`);
    });

    const rows = await lookupRegistrations(['blank.vc']);
    expect(rows['blank.vc']).toMatchObject({
      registered: true,
      registrar: 'Example Registrar LLC',
      expires: '2027-03-15T09:00:00.000Z',
      nameservers: ['ns1.example.vc', 'ns2.example.vc'],
      locked: true,
      lookupMethod: 'whois',
      error: null,
    });
  });

  it('follows a thin .com Registrar WHOIS Server referral', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('dns.json')) {
          return new Response(JSON.stringify({ services: [] }), {
            status: 200,
          });
        }
        throw new Error('no rdap');
      }),
    );
    setWhoisTransport(async (server, query) => {
      if (server === 'whois.iana.org') return 'whois: whois.verisign-grs.com\n';
      if (server === 'whois.verisign-grs.com' && query === 'thin.com') {
        return thinCom;
      }
      if (server === 'whois.registrar.example' && query === 'thin.com') {
        return registrarCom;
      }
      throw new Error(`unexpected WHOIS ${server} ${query}`);
    });

    const rows = await lookupRegistrations(['thin.com']);
    expect(rows['thin.com']).toMatchObject({
      registered: true,
      registrar: 'Thin Registrar Inc.',
      registrarIanaId: 625,
      expires: '2028-01-02T00:00:00.000Z',
      nameservers: ['ns1.registrar.example', 'ns2.registrar.example'],
      locked: true,
      dnssec: true,
      lookupMethod: 'whois',
    });
  });

  it('marks a WHOIS no-match unregistered, and leaves a rate limit unknown', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('dns.json')) {
          return new Response(JSON.stringify({ services: [] }), {
            status: 200,
          });
        }
        throw new Error('no rdap');
      }),
    );
    setWhoisTransport(async (server, query) => {
      if (server === 'whois.iana.org') return 'whois: whois.nic.vc\n';
      if (query === 'free-name.vc') return noMatch;
      if (query === 'busy.vc') return 'Query rate limit exceeded';
      throw new Error(`unexpected ${query}`);
    });

    const free = await lookupRegistrations(['free-name.vc']);
    expect(free['free-name.vc']).toMatchObject({
      registered: false,
      lookupMethod: 'whois',
    });
    expect(cachedRegistered().get('free-name.vc')).toBe(false);

    const busy = await lookupRegistrations(['busy.vc']);
    expect(busy['busy.vc']).toMatchObject({
      registered: null,
      error: 'WHOIS rate limited',
    });
    expect(cachedRegistered().has('busy.vc')).toBe(false);
  });

  it('leaves a garbage WHOIS response unknown', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('dns.json')) {
          return new Response(JSON.stringify({ services: [] }), {
            status: 200,
          });
        }
        throw new Error('no rdap');
      }),
    );
    setWhoisTransport(async (server) => {
      if (server === 'whois.iana.org') return 'whois: whois.nic.vc\n';
      return 'unexpected banner';
    });

    const rows = await lookupRegistrations(['junk.vc']);
    expect(rows['junk.vc']).toMatchObject({
      registered: null,
      error: 'WHOIS response was not usable',
    });
    expect(cachedRegistered().has('junk.vc')).toBe(false);
  });
});
