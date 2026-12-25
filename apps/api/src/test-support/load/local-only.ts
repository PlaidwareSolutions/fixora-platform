import { isLocalAddress } from '@fixora/platform-database/testing-isolation';

import { assertLocalTestRun } from '../e2e-guard.js';

/**
 * FIX-PROD-003 Part 1, plan D-2: where a load run may go. The runner drops and recreates its
 * schemas and writes synthetic people, so it starts only when every address it will use is on this
 * machine. There is no switch that widens this: a run against Staging is a later part with its own
 * approval (OD-W11-16), and it does not go through this function. The address rule is the shared
 * test setup's own (`isLocalAddress`), which runs first and creates the empty test database.
 */
export interface LoadAddresses {
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly apiBase?: string;
}

export function assertLocalLoadRun(
  addresses: LoadAddresses,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): void {
  if (environment.APP_ENV !== undefined && environment.APP_ENV !== 'development') {
    throw new Error('a load run starts only with APP_ENV absent or "development"');
  }
  assertLocalTestRun(addresses.databaseUrl, environment.NODE_ENV);
  for (const [name, address] of [
    ['REDIS_URL', addresses.redisUrl],
    ['the API address', addresses.apiBase],
  ] as const) {
    if (address === undefined) continue;
    if (!URL.canParse(address)) {
      throw new Error(`a load run needs ${name} as an address it can read`);
    }
    if (!isLocalAddress(address)) {
      throw new Error(`a load run only runs on this machine; ${name} names another one`);
    }
  }
}

/** The most jobs one run may ask for: each needs its own visit block of the fixture calendar. */
export const MAX_ITERATIONS = 20;
export const MAX_CONCURRENCY = 5;

export interface LoadVolume {
  readonly iterations: number;
  readonly concurrency: number;
}

/** The smoke volume CI runs, unless `LOAD_ITERATIONS` and `LOAD_CONCURRENCY` ask for more. */
export function loadVolume(environment: Readonly<Record<string, string | undefined>>): LoadVolume {
  const read = (name: string, fallback: number, max: number): number => {
    const raw = environment[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > max) {
      throw new Error(`${name} must be a whole number from 1 to ${String(max)}`);
    }
    return value;
  };
  return {
    iterations: read('LOAD_ITERATIONS', 2, MAX_ITERATIONS),
    concurrency: read('LOAD_CONCURRENCY', 2, MAX_CONCURRENCY),
  };
}
