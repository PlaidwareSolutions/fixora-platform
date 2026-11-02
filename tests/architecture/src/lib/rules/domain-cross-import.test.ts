import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { domainCrossImportRule } from './domain-cross-import.js';

const roots: string[] = [];
const run = (files: Parameters<typeof makeFixture>[0] = {}): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return domainCrossImportRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_DOMAIN_CROSS_IMPORT (ADR-0011 S2; FIX-ID-002 AC-17)', () => {
  test('the clean fixture passes: own internals, platform and shared packages, and apps importing domains', () => {
    expect(run()).toEqual([]);
  });

  test("a domain importing another domain's public facade or its events is rejected, type-only imports included", () => {
    expect(
      run({
        'domains/beta/src/application/commands/use-alpha.ts': [
          "import { alpha } from '@fixora/domain-alpha';",
          "import type { alphaEvent } from '@fixora/domain-alpha/events';",
          "export { gamma } from '@fixora/domain-gamma';",
          'export const useAlpha = [alpha];',
          'export type AlphaEvent = typeof alphaEvent;',
        ].join('\n'),
      }).map((line) => `${line.split(']')[0] ?? line}]`),
    ).toEqual([
      'ARCH_DOMAIN_CROSS_IMPORT [domains/beta/src/application/commands/use-alpha.ts:1]',
      'ARCH_DOMAIN_CROSS_IMPORT [domains/beta/src/application/commands/use-alpha.ts:2]',
      'ARCH_DOMAIN_CROSS_IMPORT [domains/beta/src/application/commands/use-alpha.ts:3]',
    ]);
  });

  test('the message names both packages and the port pattern', () => {
    expect(
      run({
        'domains/beta/src/contracts/public.ts':
          "import { alpha } from '@fixora/domain-alpha';\nexport const beta = alpha;\n",
      }),
    ).toEqual([
      `ARCH_DOMAIN_CROSS_IMPORT [domains/beta/src/contracts/public.ts:1] "@fixora/domain-alpha": @fixora/domain-beta imports @fixora/domain-alpha; a domain never imports another domain, not even its public entry points (ADR-0011 S2): declare a port under src/application/ports/ and let a composition-root adapter call the provider's facade`,
    ]);
  });

  test('a domain importing its own entry point by name is not a cross-domain import', () => {
    expect(
      run({
        'domains/beta/src/application/commands/self.ts':
          "import { beta } from '@fixora/domain-beta';\nexport const self = beta;\n",
      }),
    ).toEqual([]);
  });
});
