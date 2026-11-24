import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

// The repository-wide suite parses every workspace source file and spawns the workspace validator,
// so it needs more than the default per-test budget on a cold machine.
// Whole-workspace scans: 53 to 69 s on CI runners by 2026-11-24 (the 60 s cap timed out on run
// 45458870733), so the cap is 180 s; it only bounds a hung scan.
export default defineFixoraTestConfig({ test: { testTimeout: 180_000 } });
