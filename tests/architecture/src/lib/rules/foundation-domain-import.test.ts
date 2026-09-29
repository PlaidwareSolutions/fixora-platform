import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { foundationDomainImportRule } from './foundation-domain-import.js';

const roots: string[] = [];
const run = (files: Parameters<typeof makeFixture>[0] = {}): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return foundationDomainImportRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_FOUNDATION_DOMAIN_IMPORT', () => {
  test('the clean fixture passes: apps and domains may import domain public entry points', () => {
    expect(run()).toEqual([]);
  });

  test('a platform package importing a domain public entry point is rejected', () => {
    expect(
      run({
        'platform/audit/src/uses-domain.ts':
          "import { alpha } from '@fixora/domain-alpha';\nexport const a = alpha;\n",
      }),
    ).toEqual([
      'ARCH_FOUNDATION_DOMAIN_IMPORT [platform/audit/src/uses-domain.ts:1] "@fixora/domain-alpha": platform/audit imports the domain @fixora/domain-alpha; platform/ and packages/ sit beneath the domains and never depend on one',
    ]);
  });

  test('a shared package importing a domain events entry point, or reaching in by path, is rejected', () => {
    expect(
      run({
        'packages/shared/src/uses-domain.ts':
          "import { alphaEvent } from '@fixora/domain-alpha/events';\nimport { beta } from '../../../domains/beta/src/contracts/public.js';\nexport const x = [alphaEvent, beta];\n",
      }),
    ).toEqual([
      'ARCH_FOUNDATION_DOMAIN_IMPORT [packages/shared/src/uses-domain.ts:1] "@fixora/domain-alpha/events": packages/shared imports the domain @fixora/domain-alpha; platform/ and packages/ sit beneath the domains and never depend on one',
      'ARCH_FOUNDATION_DOMAIN_IMPORT [packages/shared/src/uses-domain.ts:2] "../../../domains/beta/src/contracts/public.js": packages/shared imports the domain @fixora/domain-beta; platform/ and packages/ sit beneath the domains and never depend on one',
    ]);
  });
});
