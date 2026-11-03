import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { deployableTestingImportRule } from './deployable-testing-import.js';
import { type GovernedVendorSdk, vendorSdkSingleModuleRule } from './vendor-sdk.js';

const GOVERNED: readonly GovernedVendorSdk[] = [
  {
    vendor: 'acme',
    modulePrefix: '@acme/',
    adapterModule: 'packages/shared/src/acme-adapter.ts',
    allowedModules: ['apps/web/src/lib/provider.ts'],
  },
];

const roots: string[] = [];
const scan = (files: Parameters<typeof makeFixture>[0] = {}) => {
  const root = makeFixture(files);
  roots.push(root);
  return scanWorkspace(root);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_VENDOR_SDK_SINGLE_MODULE', () => {
  test('the clean fixture passes, and the adapter module and the composition module are allowed', () => {
    const result = scan({
      'packages/shared/src/acme-adapter.ts':
        "import { client } from '@acme/sdk';\nexport const a = client;\n",
      'apps/web/src/lib/provider.ts': "export const provider = 'acme';\n",
    });
    expect(vendorSdkSingleModuleRule(result, GOVERNED).map(formatViolation)).toEqual([]);
  });

  test('an SDK import elsewhere and the vendor named on a web screen are rejected', () => {
    const result = scan({
      'packages/shared/src/other.ts':
        "import { client } from '@acme/sdk/headless';\nexport const b = client;\n",
      'apps/web/src/app/sign-in/page.tsx':
        "export default function Page() { return 'Acme sign-in'; }\n",
    });
    expect(
      vendorSdkSingleModuleRule(result, GOVERNED).map((v) => [v.code, v.path, v.line]),
    ).toEqual([
      ['ARCH_VENDOR_SDK_SINGLE_MODULE', 'apps/web/src/app/sign-in/page.tsx', 1],
      ['ARCH_VENDOR_SDK_SINGLE_MODULE', 'packages/shared/src/other.ts', 1],
    ]);
  });
});

describe('ARCH_DEPLOYABLE_TESTING_IMPORT', () => {
  test('a deployable module importing a testing entry is rejected; tests and test-support are not', () => {
    const result = scan({
      'platform/audit/src/testing.ts': 'export const fake = 1;\n',
      'apps/api/src/bootstrap.ts':
        "import { fake } from '@fixora/platform-audit/testing';\nexport const b = fake;\n",
      'apps/api/src/bootstrap.test.ts':
        "import { fake } from '@fixora/platform-audit/testing';\nexport const t = fake;\n",
      'apps/api/src/test-support/e2e.ts':
        "import { fake } from '@fixora/platform-audit/testing';\nexport const e = fake;\n",
    });
    expect(deployableTestingImportRule(result).map((v) => [v.code, v.path])).toEqual([
      ['ARCH_DEPLOYABLE_TESTING_IMPORT', 'apps/api/src/bootstrap.ts'],
    ]);
  });
});
