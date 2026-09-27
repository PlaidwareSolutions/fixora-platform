import { defineConfig, mergeConfig, type ViteUserConfig } from 'vitest/config';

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
