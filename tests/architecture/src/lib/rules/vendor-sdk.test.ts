import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { deployableTestingImportRule } from './deployable-testing-import.js';
import {
  GOVERNED_VENDOR_SDKS,
  type GovernedVendorSdk,
  vendorSdkSingleModuleRule,
} from './vendor-sdk.js';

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

describe('ARCH_VENDOR_SDK_SINGLE_MODULE inside identifiers (review finding E)', () => {
  test.each([
    ['a factory name', 'export const make = createAcmeSignInProvider;\n'],
    ['a hook name', 'export const hook = useAcme;\n'],
    ['a constant name', "export const ACME_ENV = 'x';\n"],
    ['a cookie name', "export const c = document.cookie.includes('acme_session_jwt=');\n"],
    ['a camel-case variable', 'export const acmeClient = 1;\n'],
  ])('names the vendor in %s on a screen', (_label, source) => {
    const result = scan({ 'apps/web/src/app/screen.tsx': source });
    expect(vendorSdkSingleModuleRule(result, GOVERNED).map((v) => v.path)).toEqual([
      'apps/web/src/app/screen.tsx',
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

  test('a shipped module importing its own src/test-support/ is rejected; tests may (review finding F)', () => {
    const result = scan({
      'apps/api/src/test-support/e2e-authorizer.ts': 'export const authorizer = 1;\n',
      'apps/api/src/bootstrap.ts':
        "import { authorizer } from './test-support/e2e-authorizer.js';\nexport const b = authorizer;\n",
      'apps/api/src/http/server.ts':
        "import { authorizer } from '../test-support/e2e-authorizer.js';\nexport const s = authorizer;\n",
      'apps/api/src/bootstrap.test.ts':
        "import { authorizer } from './test-support/e2e-authorizer.js';\nexport const t = authorizer;\n",
    });
    expect(deployableTestingImportRule(result).map((v) => v.path)).toEqual([
      'apps/api/src/bootstrap.ts',
      'apps/api/src/http/server.ts',
    ]);
  });
});

describe('ARCH_VENDOR_SDK_SINGLE_MODULE for the Stripe server SDK (FIX-COM-006 Part 2, ADR-0021 SC-1)', () => {
  const stripe = GOVERNED_VENDOR_SDKS.filter((entry) => entry.vendor === 'stripe');

  test('the SDK is governed to the client module of the payments adapter package', () => {
    expect(stripe).toEqual([
      {
        vendor: 'stripe',
        modulePrefix: 'stripe',
        adapterModule: 'platform/payments-stripe/src/transport.ts',
        allowedModules: ['apps/homeowner/src/lib/payment/entry.ts'],
      },
    ]);
  });

  test('an import of the SDK by any other module, the adapter package included, is rejected', () => {
    const pkg = JSON.stringify({
      name: '@fixora/platform-payments-stripe',
      version: '0.0.0',
      private: true,
      type: 'module',
      exports: { '.': './dist/index.js' },
    });
    const result = scan({
      'platform/payments-stripe/package.json': pkg,
      'platform/payments-stripe/tsconfig.json': JSON.stringify({
        extends: '@fixora/tsconfig/node.json',
      }),
      'platform/payments-stripe/src/transport.ts':
        "import Stripe from 'stripe';\nexport const s = Stripe;\n",
      'platform/payments-stripe/src/adapter.ts':
        "import Stripe from 'stripe';\nexport const a = Stripe;\n",
      'packages/shared/src/other.ts':
        "import type Stripe from 'stripe';\nexport type X = Stripe;\n",
    });
    expect(vendorSdkSingleModuleRule(result, stripe).map((v) => v.path)).toEqual([
      'packages/shared/src/other.ts',
      'platform/payments-stripe/src/adapter.ts',
    ]);
  });
});
