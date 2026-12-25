import { isLocalDatabaseHost } from '@fixora/platform-database/testing-isolation';

/**
 * The E2E composition drops and recreates its schemas, so it refuses to start unless it is plainly a
 * local test run: not `NODE_ENV=production`, and a database on this machine (FIX-HO-002 review). The
 * rule is the one the per-package integration databases use (one rule, one place).
 */
export function assertLocalTestRun(databaseUrl: string, nodeEnv: string | undefined): void {
  if (nodeEnv === 'production') {
    throw new Error('the E2E composition never runs with NODE_ENV=production');
  }
  if (!URL.canParse(databaseUrl)) {
    throw new Error('the E2E composition needs a DATABASE_URL it can read');
  }
  if (!isLocalDatabaseHost(databaseUrl)) {
    throw new Error('the E2E composition only runs against a database on this machine');
  }
}
