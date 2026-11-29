import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * Unit tests only (the package holds no SQL). The setup file is the no-network guard of FIX-ECO-006
 * plan D-15: for the whole run, a DNS lookup or a connection to an address that is not loopback
 * throws, so no test can reach the network even by mistake.
 */
export default defineFixoraTestConfig({
  test: { setupFiles: ['src/test-support/no-network.ts'] },
});
