import { afterAll, describe, expect, test } from 'vitest';

import { DOMAIN_EXTERNAL_ALLOWLIST, DOMAIN_TEST_FILE_ALLOWLIST } from '../allowlist.js';
import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { domainExternalImportRule } from './domain-external-import.js';

const roots: string[] = [];
const run = (
  files: Parameters<typeof makeFixture>[0] = {},
  allowlist: ReadonlySet<string> = DOMAIN_EXTERNAL_ALLOWLIST,
): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return domainExternalImportRule(scanWorkspace(root), allowlist).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const vendorFile =
  "import { Client } from 'some-vendor-sdk';\nimport createScoped from '@vendor/sdk/sub';\nexport const clients = [Client, createScoped];\n";

describe('ARCH_DOMAIN_EXTERNAL_IMPORT', () => {
  test('the governed allowlist is empty', () => {
    expect([...DOMAIN_EXTERNAL_ALLOWLIST]).toEqual([]);
  });

  test('the clean fixture passes: Node.js built-ins, platform and shared packages are permitted', () => {
    expect(run()).toEqual([]);
  });

  test('a third-party module in domain source is rejected, scoped or not', () => {
    expect(run({ 'domains/alpha/src/domain/entities/vendor.ts': vendorFile })).toEqual([
      'ARCH_DOMAIN_EXTERNAL_IMPORT [domains/alpha/src/domain/entities/vendor.ts:1] "some-vendor-sdk": third-party module "some-vendor-sdk" in domain source; domains import only their own internals, other domains\' public entry points, platform and shared packages, and provider SDKs stay behind platform adapters',
      'ARCH_DOMAIN_EXTERNAL_IMPORT [domains/alpha/src/domain/entities/vendor.ts:2] "@vendor/sdk/sub": third-party module "@vendor/sdk" in domain source; domains import only their own internals, other domains\' public entry points, platform and shared packages, and provider SDKs stay behind platform adapters',
    ]);
  });

  test('FIX-ID-001: a domain test file may import the test runner and nothing else third-party', () => {
    expect([...DOMAIN_TEST_FILE_ALLOWLIST]).toEqual(['vitest']);
    const runner = "import { expect, test } from 'vitest';\ntest('t', () => expect(1).toBe(1));\n";
    expect(
      run({
        'domains/alpha/src/infrastructure/repositories/alpha.integration.test.ts': runner,
        'domains/alpha/src/domain/aggregates/alpha.test.ts': runner,
      }),
    ).toEqual([]);
    expect(
      run({
        // a vendor SDK stays refused in a test file
        'domains/alpha/src/infrastructure/repositories/vendor.test.ts': vendorFile,
        // the test runner stays refused outside a test file, which the build ships
        'domains/alpha/src/infrastructure/repositories/support.spec.ts': runner,
        'domains/alpha/src/infrastructure/repositories/harness.ts': runner,
      }),
    ).toEqual([
      'ARCH_DOMAIN_EXTERNAL_IMPORT [domains/alpha/src/infrastructure/repositories/harness.ts:1] "vitest": third-party module "vitest" in domain source; domains import only their own internals, other domains\' public entry points, platform and shared packages, and provider SDKs stay behind platform adapters',
      'ARCH_DOMAIN_EXTERNAL_IMPORT [domains/alpha/src/infrastructure/repositories/support.spec.ts:1] "vitest": third-party module "vitest" in domain source; domains import only their own internals, other domains\' public entry points, platform and shared packages, and provider SDKs stay behind platform adapters',
      'ARCH_DOMAIN_EXTERNAL_IMPORT [domains/alpha/src/infrastructure/repositories/vendor.test.ts:1] "some-vendor-sdk": third-party module "some-vendor-sdk" in domain source; domains import only their own internals, other domains\' public entry points, platform and shared packages, and provider SDKs stay behind platform adapters',
      'ARCH_DOMAIN_EXTERNAL_IMPORT [domains/alpha/src/infrastructure/repositories/vendor.test.ts:2] "@vendor/sdk/sub": third-party module "@vendor/sdk" in domain source; domains import only their own internals, other domains\' public entry points, platform and shared packages, and provider SDKs stay behind platform adapters',
    ]);
  });

  test('an allowlisted module is permitted', () => {
    expect(
      run(
        { 'domains/alpha/src/domain/entities/vendor.ts': vendorFile },
        new Set(['some-vendor-sdk', '@vendor/sdk']),
      ),
    ).toEqual([]);
  });

  test("tooling files outside src/ and non-domain packages are not this rule's concern", () => {
    expect(
      run({
        'domains/alpha/eslint.config.js':
          "import { base } from 'eslint-config-something';\nexport default base;\n",
        'apps/api/src/server.ts': "import express from 'express';\nexport const app = express;\n",
        'platform/audit/src/vendor.ts':
          "import { Client } from 'some-vendor-sdk';\nexport const c = Client;\n",
      }),
    ).toEqual([]);
  });
});
