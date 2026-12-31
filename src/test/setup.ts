import { beforeEach } from 'vitest';
import { setBackgroundLookups } from '../core/services/registration-lookup';

// Unit tests must not open the network. Import and sync schedule RDAP
// lookups in the app; tests that cover lookups call them directly with a
// mocked fetch.
beforeEach(() => {
  setBackgroundLookups(false);
});
