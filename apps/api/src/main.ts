/**
 * fixora-api entry point (`apps/api`).
 *
 * Since FIX-API-001 this is a running process: it starts the HTTP server (see `bootstrap.ts`) and
 * stops it on SIGTERM or SIGINT, closing every connection before exit. A configuration problem is
 * reported as the standard findings on standard error and exits 1; no value is ever printed.
 * `pnpm --filter @fixora/api start` runs the built `dist/main.js`. The 13 domain modules this process
 * hosts arrive with their requirements; they are logical modules inside this one deployable, never
 * 13 services.
 */
import { ConfigError, formatFinding } from '@fixora/platform-config';

import { startApi } from './bootstrap.js';

const controller = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    controller.abort();
  });
}

startApi({ source: process.env, signal: controller.signal }).then(
  () => {
    process.exitCode = 0;
  },
  (error: unknown) => {
    if (error instanceof ConfigError) {
      for (const finding of error.findings) process.stderr.write(`${formatFinding(finding)}\n`);
    } else {
      const name = error instanceof Error ? error.name : 'Error';
      const message = error instanceof Error ? error.message : 'unknown failure';
      process.stderr.write(`fixora-api failed to start: ${name}: ${message}\n`);
    }
    process.exitCode = 1;
  },
);
