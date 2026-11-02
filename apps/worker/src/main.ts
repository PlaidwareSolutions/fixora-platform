/**
 * fixora-worker entry point (`apps/worker`).
 *
 * Since FIX-EVT-003 this is a running process: it starts the outbox dispatcher and, since
 * FIX-DATA-007, the scheduler with the retention expiry job (see `bootstrap.ts`) and stops it on SIGTERM or SIGINT, closing every connection before exit. A
 * configuration problem, or an invalid retention registry or binding (FIX-DATA-007 D2), is reported
 * as its findings on standard error and exits 1; no value is ever printed.
 * `pnpm --filter @fixora/worker start` runs the built `dist/main.js`.
 */
import { ConfigError, formatFinding } from '@fixora/platform-config';
import { RetentionRegistryError, formatRetentionFinding } from '@fixora/platform-retention';

import { startWorker } from './bootstrap.js';

const controller = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    controller.abort();
  });
}

startWorker({ source: process.env, signal: controller.signal }).then(
  () => {
    process.exitCode = 0;
  },
  (error: unknown) => {
    if (error instanceof ConfigError) {
      for (const finding of error.findings) process.stderr.write(`${formatFinding(finding)}\n`);
    } else if (error instanceof RetentionRegistryError) {
      // FIX-DATA-007 D2: codes and class ids only, like the configuration findings
      for (const finding of error.findings) {
        process.stderr.write(`${formatRetentionFinding(finding)}\n`);
      }
    } else {
      const name = error instanceof Error ? error.name : 'Error';
      const message = error instanceof Error ? error.message : 'unknown failure';
      process.stderr.write(`fixora-worker failed to start: ${name}: ${message}\n`);
    }
    process.exitCode = 1;
  },
);
