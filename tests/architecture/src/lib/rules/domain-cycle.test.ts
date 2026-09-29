import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { domainPackageJson, makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { domainCycleRule } from './domain-cycle.js';

const roots: string[] = [];
const run = (files: Parameters<typeof makeFixture>[0] = {}): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return domainCycleRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const uses = (dir: string): string =>
  `import { ${dir} } from '@fixora/domain-${dir}';\nexport const uses = ${dir};\n`;

describe('ARCH_DOMAIN_CYCLE', () => {
  test('the clean fixture has no cycle', () => {
    expect(run()).toEqual([]);
  });

  test('a chain of public entry-point imports is not a cycle', () => {
    expect(
      run({
        'domains/alpha/src/application/commands/chain.ts': uses('beta'),
        'domains/beta/src/application/commands/chain.ts': uses('gamma'),
      }),
    ).toEqual([]);
  });

  test('two domains importing each other are a cycle, even through public entry points', () => {
    expect(
      run({
        'domains/alpha/src/application/commands/cycle.ts': uses('beta'),
        'domains/beta/src/application/queries/cycle.ts': uses('alpha'),
      }),
    ).toEqual([
      'ARCH_DOMAIN_CYCLE: domains form a dependency cycle: @fixora/domain-alpha, @fixora/domain-beta; edges: @fixora/domain-alpha -> @fixora/domain-beta (domains/alpha/src/application/commands/cycle.ts:1); @fixora/domain-beta -> @fixora/domain-alpha (domains/beta/src/application/queries/cycle.ts:1)',
    ]);
  });

  test('a three-domain cycle is one violation naming all members', () => {
    const [only, ...rest] = run({
      'domains/alpha/src/application/commands/cycle.ts': uses('beta'),
      'domains/beta/src/application/commands/cycle.ts': uses('gamma'),
      'domains/gamma/src/application/commands/cycle.ts': uses('alpha'),
    });
    expect(rest).toEqual([]);
    expect(only).toMatch(
      /^ARCH_DOMAIN_CYCLE: domains form a dependency cycle: @fixora\/domain-alpha, @fixora\/domain-beta, @fixora\/domain-gamma; edges: /,
    );
  });

  test('a package.json dependency on another domain is an edge too', () => {
    expect(
      run({
        'domains/alpha/package.json': domainPackageJson('alpha', {
          dependencies: { '@fixora/domain-beta': 'workspace:*' },
        }),
        'domains/beta/src/application/queries/cycle.ts': uses('alpha'),
      }),
    ).toEqual([
      'ARCH_DOMAIN_CYCLE: domains form a dependency cycle: @fixora/domain-alpha, @fixora/domain-beta; edges: @fixora/domain-beta -> @fixora/domain-alpha (domains/beta/src/application/queries/cycle.ts:1); @fixora/domain-alpha -> @fixora/domain-beta (domains/alpha/package.json)',
    ]);
  });
});
