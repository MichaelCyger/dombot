import { beforeEach } from 'vitest';
import { setBackgroundLookups } from '../core/services/registration-lookup';
import {
  setWhoisPacing,
  setWhoisTransport,
} from '../core/services/whois-client';

// Unit tests must not open the network. Import and sync schedule public
// lookups in the app; tests that cover lookups call them directly with a
// mocked fetch. WHOIS stays stubbed unless a test sets its own transport.
beforeEach(() => {
  setBackgroundLookups(false);
  setWhoisPacing(false);
  setWhoisTransport(async () => {
    throw new Error('WHOIS disabled in tests');
  });
});
