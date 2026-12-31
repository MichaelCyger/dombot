import { describe, expect, it } from 'vitest';
import { applyImportedLookup, importedRow } from './imported-domains';

describe('applyImportedLookup', () => {
  it('fills empty imported fields from RDAP and marks the source', () => {
    const row = importedRow('groundswell.app', {
      registrar: null,
      addedAt: 1,
      updatedAt: null,
    });
    const next = applyImportedLookup(row, {
      registered: true,
      registrar: 'GrepApps Technology Inc.',
      created: '2024-01-02T00:00:00Z',
      expires: '2027-01-02T00:00:00Z',
      updated: '2026-01-02T00:00:00Z',
      nameservers: ['ns1.example.com'],
      status: ['client transfer prohibited'],
      locked: true,
      dnssec: false,
      checkedAt: '2026-12-31T00:00:00Z',
    });
    expect(next.registrationLookup).toBe(true);
    expect(next.registrationRegistrar).toBe('GrepApps Technology Inc.');
    expect(next.importedRegistrarLabel).toBe('GrepApps Technology Inc.');
    expect(next.expirationDate?.toISOString()).toBe('2027-01-02T00:00:00.000Z');
    expect(next.nameservers).toEqual(['ns1.example.com']);
    expect(next.locked).toBe(true);
    expect(next.source).toBe('imported');
  });

  it('keeps a registrar you typed', () => {
    const row = importedRow('bainbridge.pro', {
      registrar: null,
      registrarLabel: 'Edomains',
      expirationDate: '2026-06-01',
      addedAt: 1,
      updatedAt: null,
    });
    const next = applyImportedLookup(row, {
      registered: true,
      registrar: 'Something Else',
      created: null,
      expires: '2028-01-01T00:00:00Z',
      checkedAt: '2026-12-31T00:00:00Z',
    });
    expect(next.importedRegistrarLabel).toBe('Edomains');
    expect(next.registrationRegistrar).toBe('Something Else');
  });
});
