import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

// The repository-wide suite parses every workspace source file and spawns the workspace validator,
// so it needs more than the default per-test budget on a cold machine.
export default defineFixoraTestConfig({ test: { testTimeout: 60_000 } });
