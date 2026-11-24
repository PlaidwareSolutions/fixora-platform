import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import {
  type EligibilityAssemblyConfig,
  fulfillmentEligibilityAssemblyRule,
} from './fulfillment-eligibility-assembly.js';

/** The rule over the fixture's packages: alpha is the consumer, beta the provider, apps/api one deployable. */
const CONFIG: EligibilityAssemblyConfig = {
  assembly: 'domains/alpha/src/application/commands/assembly.ts',
  compositions: ['apps/api/src/composition/eligibility.ts', 'apps/api/src/twin/eligibility.ts'],
  bootstraps: ['apps/api/src/bootstrap.ts'],
  providerDir: 'domains/beta/',
  names: ['providerRead'],
};
const COMPOSITION =
  'export const composeFulfillmentPorts = (d: unknown) => d;\nexport const pool = (s: { providerRead: () => void }) => createCandidatePool(s.providerRead);\ndeclare function createCandidatePool(x: unknown): unknown;\n';
const CLEAN: Record<string, string> = {
  'domains/alpha/src/application/commands/assembly.ts':
    'export function createCandidatePool(sources: unknown) {\n  return sources;\n}\n',
  'apps/api/src/composition/eligibility.ts': COMPOSITION,
  'apps/api/src/twin/eligibility.ts': COMPOSITION,
  'apps/api/src/bootstrap.ts':
    'declare const composeFulfillmentPorts: (d: object) => object;\ndeclare const decisionDatabase: object;\nexport const ports = composeFulfillmentPorts({\n  decisionDatabase,\n  declared: 1,\n});\n',
  'domains/beta/src/application/queries/facade.ts': 'export const providerRead = () => 1;\n',
};

const roots: string[] = [];
const run = (files: Record<string, string>) => {
  const root = makeFixture(files);
  roots.push(root);
  return fulfillmentEligibilityAssemblyRule(scanWorkspace(root), CONFIG).map((v) => [
    v.code,
    v.path,
  ]);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY', () => {
  test('the clean fixture passes: one assembly, identical compositions, the provider names its own reads', () => {
    expect(run(CLEAN)).toEqual([]);
  });

  test('a composition that differs from the other by one character is refused (a worker-only edit)', () => {
    expect(
      run({ ...CLEAN, 'apps/api/src/twin/eligibility.ts': `${COMPOSITION}// drift\n` }),
    ).toEqual([['ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY', 'apps/api/src/twin/eligibility.ts']]);
  });

  test("another module naming the provider's reads, or calling the assembly, is refused", () => {
    expect(
      run({
        ...CLEAN,
        'apps/api/src/second.ts':
          'declare function createCandidatePool(x: unknown): unknown;\nexport const s = (p: { providerRead: unknown }) => createCandidatePool(p.providerRead);\n',
      }),
    ).toEqual([
      ['ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY', 'apps/api/src/second.ts'],
      ['ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY', 'apps/api/src/second.ts'],
    ]);
  });

  test('a bootstrap passing the main pool where the decision pool is required is refused', () => {
    expect(
      run({
        ...CLEAN,
        'apps/api/src/bootstrap.ts':
          'declare const composeFulfillmentPorts: (d: object) => object;\ndeclare const database: object;\nexport const ports = composeFulfillmentPorts({\n  decisionDatabase: database,\n});\n',
      }),
    ).toEqual([['ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY', 'apps/api/src/bootstrap.ts']]);
  });

  test('second review item 4: a port replaced after the spread, and the main pool aliased as the decision pool, are refused', () => {
    const replacing =
      'declare const composeFulfillmentPorts: (d: object) => object;\ndeclare const decisionDatabase: object;\ndeclare const other: object;\ndeclare function compose(d: object): object;\nexport const app = compose({\n  ...composeFulfillmentPorts({\n    decisionDatabase,\n  }),\n  technicians: other,\n});\n';
    expect(run({ ...CLEAN, 'apps/api/src/bootstrap.ts': replacing })).toEqual([
      ['ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY', 'apps/api/src/bootstrap.ts'],
    ]);
    const aliased =
      'declare const composeFulfillmentPorts: (d: object) => object;\ndeclare const database: object;\nconst decisionDatabase = database;\nexport const ports = composeFulfillmentPorts({\n  decisionDatabase,\n});\n';
    expect(run({ ...CLEAN, 'apps/api/src/bootstrap.ts': aliased })).toEqual([
      ['ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY', 'apps/api/src/bootstrap.ts'],
    ]);
    // keys BEFORE the spread are the caller's own (database, logger, outbox): not a replacement
    const before =
      'declare const composeFulfillmentPorts: (d: object) => object;\ndeclare const decisionDatabase: object;\ndeclare function compose(d: object): object;\nexport const app = compose({\n  database: 1,\n  ...composeFulfillmentPorts({\n    decisionDatabase,\n  }),\n  matching: { wired: true },\n});\n';
    expect(run({ ...CLEAN, 'apps/api/src/bootstrap.ts': before })).toEqual([]);
  });

  test('a missing composition copy or a missing assembly is refused; names in comments and tests are not uses', () => {
    const withoutTwin = Object.fromEntries(
      Object.entries(CLEAN).filter(([path]) => path !== 'apps/api/src/twin/eligibility.ts'),
    );
    expect(run(withoutTwin)).toEqual([
      ['ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY', 'apps/api/src/twin/eligibility.ts'],
    ]);
    expect(
      run({
        ...CLEAN,
        'domains/alpha/src/application/commands/assembly.ts': 'export const x = 1;\n',
        'apps/api/src/notes.ts':
          '/** providerRead and createCandidatePool( in prose */\nexport const n = 1;\n',
        'apps/api/src/notes.test.ts': 'export const t = (p: { providerRead: unknown }) => p;\n',
      }),
    ).toEqual([
      [
        'ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY',
        'domains/alpha/src/application/commands/assembly.ts',
      ],
    ]);
  });
});
