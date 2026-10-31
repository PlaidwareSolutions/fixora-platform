import { afterAll, describe, expect, test } from 'vitest';

import { APP_EXTERNAL_ALLOWLIST } from '../allowlist.js';
import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { appExternalImportRule, isTestFile } from './app-external-import.js';

const roots: string[] = [];
const run = (
  files: Parameters<typeof makeFixture>[0] = {},
  allowlist: ReadonlySet<string> = APP_EXTERNAL_ALLOWLIST,
): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return appExternalImportRule(scanWorkspace(root), allowlist).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const vendorFile =
  "import { Client } from 'some-vendor-sdk';\nimport createScoped from '@vendor/sdk/sub';\nexport const clients = [Client, createScoped];\n";
const testRunnerFile =
  "import { describe, expect, test } from 'vitest';\ndescribe('x', () => {\n  test('y', () => {\n    expect(1).toBe(1);\n  });\n});\n";
const message = (name: string): string =>
  `third-party module "${name}" in the source of a Node.js deployable; applications import domain public contracts, platform and shared packages only, and provider SDKs stay behind platform adapters`;

describe('ARCH_APP_EXTERNAL_IMPORT', () => {
  test('the governed allowlist is empty', () => {
    expect([...APP_EXTERNAL_ALLOWLIST]).toEqual([]);
  });

  test('the clean fixture passes: domain public contracts, platform and shared packages are permitted', () => {
    expect(run()).toEqual([]);
  });

  test("a third-party module in a Node.js deployable's source is rejected, scoped or not", () => {
    expect(run({ 'apps/api/src/http/vendor.ts': vendorFile })).toEqual([
      `ARCH_APP_EXTERNAL_IMPORT [apps/api/src/http/vendor.ts:1] "some-vendor-sdk": ${message('some-vendor-sdk')}`,
      `ARCH_APP_EXTERNAL_IMPORT [apps/api/src/http/vendor.ts:2] "@vendor/sdk/sub": ${message('@vendor/sdk')}`,
    ]);
  });

  test('a type-only import of a third-party module is rejected too', () => {
    expect(
      run({
        'apps/api/src/http/types.ts':
          "import type { Client } from 'some-vendor-sdk';\nexport type VendorClient = Client;\n",
      }),
    ).toEqual([
      `ARCH_APP_EXTERNAL_IMPORT [apps/api/src/http/types.ts:1] "some-vendor-sdk": ${message('some-vendor-sdk')}`,
    ]);
  });

  test('an allowlisted module is permitted', () => {
    expect(
      run(
        { 'apps/api/src/http/vendor.ts': vendorFile },
        new Set(['some-vendor-sdk', '@vendor/sdk']),
      ),
    ).toEqual([]);
  });

  test('a test file under src/ may import the test runner, because the deployable builds leave it out of dist', () => {
    expect(
      run({
        'apps/api/src/http/server.test.ts': testRunnerFile,
        'apps/api/src/bootstrap.integration.test.ts': testRunnerFile,
        'apps/api/src/http/server.test.mts': testRunnerFile,
      }),
    ).toEqual([]);
  });

  test('a spec file, a __tests__ or a test-support directory is not exempt: the builds compile and ship them', () => {
    expect(
      run({
        'apps/api/src/http/server.spec.ts': testRunnerFile,
        'apps/api/src/test-support/fake-clock.ts':
          "import { vi } from 'vitest';\nexport const clock = vi;\n",
        'apps/api/src/http/__tests__/helpers.ts':
          "import { expect } from 'vitest';\nexport const check = expect;\n",
      }),
    ).toEqual([
      `ARCH_APP_EXTERNAL_IMPORT [apps/api/src/http/__tests__/helpers.ts:1] "vitest": ${message('vitest')}`,
      `ARCH_APP_EXTERNAL_IMPORT [apps/api/src/http/server.spec.ts:1] "vitest": ${message('vitest')}`,
      `ARCH_APP_EXTERNAL_IMPORT [apps/api/src/test-support/fake-clock.ts:1] "vitest": ${message('vitest')}`,
    ]);
  });

  test('isTestFile exempts exactly a *.test.<source extension> basename', () => {
    for (const exempt of [
      'http/server.test.ts',
      'http/server.test.mts',
      'bootstrap.integration.test.ts',
      'a/b/c.test.js',
    ]) {
      expect(isTestFile(exempt), exempt).toBe(true);
    }
    for (const covered of [
      'http/server.spec.ts',
      'test-support/fake.ts',
      'http/__tests__/helpers.ts',
      'http/client.test.helpers.ts',
      'http/server.test.json',
      'http/server.ts',
      'http/testing.ts',
      'http/test-support.ts',
      'http/latest.ts',
    ]) {
      expect(isTestFile(covered), covered).toBe(false);
    }
  });

  test("a web client's third-party import is not this rule's concern", () => {
    expect(
      run({
        'apps/web/src/app/vendor.ts':
          "import { Client } from 'some-vendor-sdk';\nexport const client = Client;\n",
      }),
    ).toEqual([]);
  });

  test("a Node.js deployable's file outside src/ is not this rule's concern", () => {
    expect(
      run({
        'apps/api/vitest.config.ts':
          "import { defineConfig } from 'vitest/config';\nexport default defineConfig({});\n",
      }),
    ).toEqual([]);
  });

  test("a domain's or a platform package's third-party import is not this rule's concern", () => {
    expect(
      run({
        'domains/alpha/src/domain/entities/vendor.ts': vendorFile,
        'platform/audit/src/vendor.ts':
          "import { Client } from 'some-vendor-sdk';\nexport const c = Client;\n",
      }),
    ).toEqual([]);
  });
});
