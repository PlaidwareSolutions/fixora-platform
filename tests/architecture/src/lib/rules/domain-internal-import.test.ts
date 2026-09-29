import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { domainInternalImportRule } from './domain-internal-import.js';

const roots: string[] = [];
const run = (files: Parameters<typeof makeFixture>[0] = {}): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return domainInternalImportRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_DOMAIN_INTERNAL_IMPORT', () => {
  test('the clean fixture passes: own internals, and public entry points from apps', () => {
    expect(run()).toEqual([]);
  });

  test('another domain importing a public entry point is not a boundary bypass', () => {
    expect(
      run({
        'domains/beta/src/application/commands/use-alpha.ts':
          "import { alpha } from '@fixora/domain-alpha';\nimport { alphaEvent } from '@fixora/domain-alpha/events';\nexport const useAlpha = [alpha, alphaEvent];\n",
      }),
    ).toEqual([]);
  });

  test('a domain importing another domain repository is rejected', () => {
    expect(
      run({
        'domains/beta/src/application/commands/use-repository.ts':
          "import { repository } from '@fixora/domain-alpha/infrastructure/repositories/thing-repository.js';\nexport const r = repository;\n",
      }),
    ).toEqual([
      'ARCH_DOMAIN_INTERNAL_IMPORT [domains/beta/src/application/commands/use-repository.ts:1] "@fixora/domain-alpha/infrastructure/repositories/thing-repository.js": bypasses the public boundary of @fixora/domain-alpha; only @fixora/domain-alpha and @fixora/domain-alpha/events are importable, and domain/, application/ and infrastructure/ are internal',
    ]);
  });

  test('an application reaching into src/ or dist/ of a domain is rejected, type-only imports included', () => {
    expect(
      run({
        'apps/api/src/deep.ts': [
          "import { thing } from '@fixora/domain-alpha/src/domain/entities/thing.js';",
          "import { beta } from '@fixora/domain-beta/dist/contracts/public.js';",
          "import type { gamma } from '@fixora/domain-gamma/domain/entities/thing.js';",
          'export const deep = [thing, beta];',
          'export type Gamma = typeof gamma;',
        ].join('\n'),
      }).map((line) => line.split(':')[0]),
    ).toEqual([
      'ARCH_DOMAIN_INTERNAL_IMPORT [apps/api/src/deep.ts',
      'ARCH_DOMAIN_INTERNAL_IMPORT [apps/api/src/deep.ts',
      'ARCH_DOMAIN_INTERNAL_IMPORT [apps/api/src/deep.ts',
    ]);
  });

  test('a relative path into another domain is rejected', () => {
    expect(
      run({
        'domains/beta/src/application/commands/relative.ts':
          "import { thing } from '../../../../alpha/src/domain/entities/thing.js';\nexport const t = thing;\n",
      }),
    ).toEqual([
      'ARCH_DOMAIN_INTERNAL_IMPORT [domains/beta/src/application/commands/relative.ts:1] "../../../../alpha/src/domain/entities/thing.js": a relative path reaches into @fixora/domain-alpha (domains/alpha); a domain is imported only through its public entry points',
    ]);
  });

  test('a domain without an exports map is closed entirely', () => {
    expect(
      run({
        'domains/gamma/package.json': JSON.stringify({
          name: '@fixora/domain-gamma',
          version: '0.0.0',
          private: true,
          type: 'module',
        }),
        'apps/api/src/gamma.ts':
          "import { gamma } from '@fixora/domain-gamma';\nexport const g = gamma;\n",
      }),
    ).toEqual([
      'ARCH_DOMAIN_INTERNAL_IMPORT [apps/api/src/gamma.ts:1] "@fixora/domain-gamma": @fixora/domain-gamma declares no exports map, so nothing in it is importable',
    ]);
  });
});
