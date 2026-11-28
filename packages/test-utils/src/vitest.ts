import { defineConfig, mergeConfig, type ViteUserConfig } from 'vitest/config';

import {
  type IntegrationIsolationOptions,
  isolatedIntegrationEnv,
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
 * The bounds every integration suite gets unless its package states its own: 30 s a test, 60 s a hook.
 * Each file's `beforeAll` applies the whole bundled migration set; with several packages at a time on
 * one server, Vitest's defaults (5 s, 10 s) timed hooks out on a loaded machine (2026-11-28). A bound
 * on a hang only; no assertion depends on it.
 */
export const INTEGRATION_TIMEOUTS: ViteUserConfig = {
  test: { testTimeout: 30_000, hookTimeout: 60_000 },
};

/** The Vitest global setup that creates and drops a package's own integration database. */
export const ISOLATION_GLOBAL_SETUP = '@fixora/platform-database/testing-isolation';

export interface FixoraIntegrationConfigOptions extends IntegrationIsolationOptions {
  /** `import.meta.url` of the package's `vitest.integration.config.ts`. */
  readonly configUrl: string;
  /** Local overrides (timeouts, setup files) merged over the shared defaults. */
  readonly overrides?: ViteUserConfig;
  /** The global setup module; only `platform/database` itself points at its source. */
  readonly globalSetup?: string;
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
  const env = isolatedIntegrationEnv(name, options);
  return {
    ...base,
    test: {
      ...base.test,
      include: ['src/**/*.integration.test.ts'],
      fileParallelism: false,
      env: { ...base.test?.env, ...env },
      ...(options.database ? { globalSetup: [options.globalSetup ?? ISOLATION_GLOBAL_SETUP] } : {}),
    },
  };
}
