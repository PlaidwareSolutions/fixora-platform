import { defineConfig, mergeConfig, type ViteUserConfig } from 'vitest/config';

import {
  DATABASE_URLS_VARIABLE,
  type IntegrationIsolationOptions,
  WORKER_ENV_VARIABLE,
  effectiveWorkers,
  isolatedIntegrationEnv,
  isolatedWorkerEnvs,
  packageNameAt,
} from './integration.js';

/**
 * Shared Vitest defaults for Fixora packages: Node environment, tests beside source, no silent
 * passes when a package has no tests, and mocks reset between tests.
 */
export const fixoraTestDefaults: ViteUserConfig = defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    passWithNoTests: false,
    clearMocks: true,
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
  },
});

/** Builds a package's Vitest configuration from the shared defaults plus local overrides. */
export function defineFixoraTestConfig(overrides: ViteUserConfig = {}): ViteUserConfig {
  return mergeConfig(fixoraTestDefaults, overrides);
}

/**
 * The bounds every integration suite gets unless its package states its own: 30 s a test, 180 s a hook.
 * Each file's `beforeAll` applies the whole bundled migration set; with several packages at a time on
 * one server, Vitest's defaults (5 s, 10 s) timed hooks out on a loaded machine (2026-11-28). A bound
 * on a hang only; no assertion depends on it. The hook bound was 60 s until 2026-12-02, when main's CI
 * went red on a scheduler `beforeAll` that applied the bundled migrations in more than 60 s on a loaded
 * runner (run 46953371061); the migration set keeps growing, so the bound is now 180 s.
 */
export const INTEGRATION_TIMEOUTS: ViteUserConfig = {
  test: { testTimeout: 30_000, hookTimeout: 180_000 },
};

/** The Vitest global setup that creates and drops a package's own integration database. */
export const ISOLATION_GLOBAL_SETUP = '@fixora/platform-database/testing-isolation';

/** The setup file that gives each Vitest worker its own environment (`workers` >= 2). */
export const WORKER_SETUP_FILE = '@fixora/test-utils/integration-worker';

/** The setup file that does not run the rest of a file after a test in it reached its time limit. */
export const TIMEOUT_SETUP_FILE = '@fixora/test-utils/stop-after-timeout';

export interface FixoraIntegrationConfigOptions extends IntegrationIsolationOptions {
  /** `import.meta.url` of the package's `vitest.integration.config.ts`. */
  readonly configUrl: string;
  /** Local overrides (timeouts, setup files) merged over the shared defaults. */
  readonly overrides?: ViteUserConfig;
  /** The global setup module; only `platform/database` itself points at its source. */
  readonly globalSetup?: string;
  /**
   * How many Vitest workers run the package's files at once, each in its own database (and Redis
   * database) and each still one file at a time. 1 (the default) keeps one file at a time per package.
   */
  readonly workers?: number;
}

/**
 * A package's integration-suite configuration (CI run time, 2026-11): the shared defaults, the
 * `*.integration.test.ts` files one at a time within the package (each applies the bundled
 * migrations itself), and the package's own database and, under Redis isolation, its own logical
 * Redis database (`./integration.ts`), so packages may run at the same time.
 */
export function defineFixoraIntegrationConfig(
  options: FixoraIntegrationConfigOptions,
): ViteUserConfig {
  const base = mergeConfig(
    defineFixoraTestConfig(INTEGRATION_TIMEOUTS),
    options.overrides ?? {},
  ) as ViteUserConfig;
  const name = packageNameAt(options.configUrl);
  const decided = effectiveWorkers(options.workers ?? 1, options);
  if (decided.reason !== undefined) process.stderr.write(`${name}: ${decided.reason}\n`);
  const workers = decided.workers;
  const setupFiles = [TIMEOUT_SETUP_FILE, ...[base.test?.setupFiles ?? []].flat()];
  const globalSetup = options.database
    ? { globalSetup: [options.globalSetup ?? ISOLATION_GLOBAL_SETUP] }
    : {};
  if (workers === 1) {
    return {
      ...base,
      test: {
        ...base.test,
        include: ['src/**/*.integration.test.ts'],
        fileParallelism: false,
        setupFiles,
        env: { ...base.test?.env, ...isolatedIntegrationEnv(name, options) },
        ...globalSetup,
      },
    };
  }
  const perWorker = isolatedWorkerEnvs(name, options, workers);
  const databases = perWorker.flatMap((env) =>
    env.DATABASE_URL === undefined ? [] : [env.DATABASE_URL],
  );
  return {
    ...base,
    test: {
      ...base.test,
      include: ['src/**/*.integration.test.ts'],
      fileParallelism: true,
      maxWorkers: workers,
      setupFiles: [WORKER_SETUP_FILE, ...setupFiles],
      env: {
        ...base.test?.env,
        // worker 1's environment as the default; the setup file applies each worker's own
        ...perWorker[0],
        [WORKER_ENV_VARIABLE]: JSON.stringify(perWorker),
        ...(databases.length > 0 ? { [DATABASE_URLS_VARIABLE]: JSON.stringify(databases) } : {}),
      },
      ...globalSetup,
    },
  };
}
