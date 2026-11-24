/**
 * fixora-ai-worker entry point (`apps/ai-worker`).
 *
 * Since FIX-DEP-001 (decision D10) this is a placeholder process (see `bootstrap.ts`): it validates
 * its configuration, asserts the schema baseline, pings Redis, logs that it started without AI or
 * media processing, and stops on SIGTERM or SIGINT, closing every connection before exit. A signal
 * that arrives before start-up completes exits 1 at once: no work is in flight yet, and a start-up
 * await (a database connect to an unreachable host) could otherwise hold the process. A
 * configuration problem is reported as the standard findings on standard error and exits 1; no
 * value is ever printed. `pnpm --filter @fixora/ai-worker start` runs the built `dist/main.js`.
 * FIX-DIAG-009 (plan D-4): with `DIAGNOSIS_PROCESSING=on` the bootstrap calls the composer below,
 * which builds the media jobs and the route-only orchestration from the configuration (the private
 * store, FFmpeg from the image, no AI provider); with the switch unset or `off` it is never called
 * and the process is the placeholder above, unchanged.
 */
import { ConfigError, formatFinding } from '@fixora/platform-config';

import { startAiWorker } from './bootstrap.js';
import { composeMediaFromConfiguration } from './processing.js';

const controller = new AbortController();
let started = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    if (!started) {
      process.stderr.write(`fixora-ai-worker stopped by ${signal} before start-up completed\n`);
      process.exit(1);
    }
    controller.abort();
  });
}

startAiWorker({
  source: process.env,
  signal: controller.signal,
  composeMedia: (processing, { logger }) =>
    composeMediaFromConfiguration(processing, { logger, pathValue: process.env.PATH }),
  onStarted: () => {
    started = true;
  },
}).then(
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
