import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { paymentsVendorNeutralRule } from './payments-vendor.js';

const roots: string[] = [];
const pkg = (name: string) =>
  JSON.stringify({ name, version: '0.0.0', private: true, type: 'module' });
const scanOf = (files: Record<string, string>) => {
  const root = makeFixture({
    'platform/payments/package.json': pkg('@fixora/platform-payments'),
    ...files,
  });
  roots.push(root);
  return scanWorkspace(root);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL (FIX-COM-006 plan D-11)', () => {
  test('a third-party import in the payments port fails, whatever the form, test files included', () => {
    const scan = scanOf({
      'platform/payments/src/a.ts':
        "import Vendor from 'payment-vendor-sdk';\nexport const v = Vendor;\n",
      'platform/payments/src/b.ts':
        "import type { Charge } from '@vendor/payments';\nexport type C = Charge;\n",
      'platform/payments/src/c.test.ts':
        "import { x } from 'payment-vendor-sdk';\nexport const y = x;\n",
    });
    expect(scan.failures).toEqual([]);
    const found = paymentsVendorNeutralRule(scan);
    expect(found.map((v) => v.path)).toEqual([
      'platform/payments/src/a.ts',
      'platform/payments/src/b.ts',
      'platform/payments/src/c.test.ts',
    ]);
    expect(found[0]?.code).toBe('ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL');
  });

  test('workspace packages, node built-ins and the test runner in a test file pass; other packages are not this rule', () => {
    const scan = scanOf({
      'platform/payments/src/a.ts':
        "import { createHash } from 'node:crypto';\nimport { money } from '@fixora/money';\nexport const v = [createHash, money];\n",
      'platform/payments/src/a.test.ts': "import { test } from 'vitest';\nexport const t = test;\n",
      'platform/other/package.json': pkg('@fixora/platform-other'),
      'platform/other/src/b.ts':
        "import Vendor from 'payment-vendor-sdk';\nexport const v = Vendor;\n",
    });
    expect(paymentsVendorNeutralRule(scan)).toEqual([]);
  });
});
