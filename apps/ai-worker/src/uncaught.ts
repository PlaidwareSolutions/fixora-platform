/**
 * The first import of `main.ts`, so that the handler stands before any other module is loaded: an
 * error nobody caught becomes one safe log line and the process ends with code 1.
 */
import { installUncaughtHandler } from '@fixora/platform-observability/uncaught';

export const uncaught = installUncaughtHandler({
  service: 'fixora-ai-worker',
  source: process.env,
});
