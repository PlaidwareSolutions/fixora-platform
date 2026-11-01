/**
 * fixora-ai-worker entry point (`apps/ai-worker`).
 *
 * Since FIX-DEP-001 (decision D10) this is a placeholder process (see `bootstrap.ts`): it validates
 * its configuration, asserts the schema baseline, pings Redis, logs that it started without AI or
 * media processing, and stops on SIGTERM or SIGINT, closing every connection before exit. A
 * configuration problem is reported as the standard findings on standard error and exits 1; no
 * value is ever printed. `pnpm --filter @fixora/ai-worker start` runs the built `dist/main.js`.
 * AI and media processing arrive with the Diagnosis requirements (Wave 2) behind the provider
 * adapters of FIX-PLAT-008; the AI-worker process beyond this placeholder is still a recorded gap.
 */
import { ConfigError, formatFinding } from '@fixora/platform-config';

import { startAiWorker } from './bootstrap.js';

const controller = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    controller.abort();
  });
}

startAiWorker({ source: process.env, signal: controller.signal }).then(
  () => {
    process.exitCode = 0;
  },
  (error: unknown) => {
    if (error instanceof ConfigError) {
      for (const finding of error.findings) process.stderr.write(`${formatFinding(finding)}\n`);
    } else {
      const name = error instanceof Error ? error.name : 'Error';
      const message = error instanceof Error ? error.message : 'unknown failure';
      process.stderr.write(`fixora-ai-worker failed to start: ${name}: ${message}\n`);
    }
    process.exitCode = 1;
  },
);
