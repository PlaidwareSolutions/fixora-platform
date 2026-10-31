import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

// The real-tree contract test compiles every schema in contracts/events; give it room on a shared runner.
export default defineFixoraTestConfig({ test: { testTimeout: 60_000 } });
