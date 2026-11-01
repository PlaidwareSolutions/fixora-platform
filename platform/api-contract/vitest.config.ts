import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

// The real-tree contract test reads the repository's contract and compares it with origin/main through git.
export default defineFixoraTestConfig({ test: { testTimeout: 60_000 } });
