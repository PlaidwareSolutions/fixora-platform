import { createHash } from 'node:crypto';
import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import {
  LIBRARY_PRESET,
  makeFixture,
  packageJson,
  removeFixture,
  tsconfigJson,
} from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import {
  POLICY_CONTEXT_DIRECTORY,
  POLICY_DEFINITIONS_SNAPSHOT,
  canonicalJson,
  policyDefinitionSnapshotRule,
  snapshotShapeFaults,
} from './policy-definition-snapshot.js';

/**
 * ARCH_POLICY_DEFINITION_SNAPSHOT (FIX-RISK-002 D14 and D17, AC-03 and AC-16; ADR-0010 PE-17 and
 * PE-25). Fixtures only: no policy is declared in the repository in Wave 1.
 */
const POLICY = 'domains/alpha/src/policies/sample-limit.ts';
const HELPER = 'domains/alpha/src/policies/sample-helper.ts';
const NAME = 'alpha.sample-limit';
const SCHEMA_PATH = `${POLICY_CONTEXT_DIRECTORY}/${NAME}.schema.json`;

const CONTEXT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['jobCount'],
  properties: { jobCount: { type: 'integer', minimum: 0 }, verified: { type: 'boolean' } },
};

interface Parts {
  readonly name?: string;
  readonly owner?: string;
  readonly parameters?: string;
  readonly reasons?: string;
  readonly schema?: string;
  readonly comment?: string;
}

const policySource = (parts: Parts = {}): string =>
  [
    "import { definePolicy } from '@fixora/platform-policy';",
    "import { limitOf } from './sample-helper.js';",
    parts.comment ?? '',
    `export const contextSchema = ${parts.schema ?? JSON.stringify(CONTEXT_SCHEMA)} as const;`,
    'export const sampleLimit = definePolicy({',
    `  name: ${parts.name ?? `'${NAME}'`},`,
    `  owner: ${parts.owner ?? "'alpha'"},`,
    "  description: 'A fixture limit.',",
    `  parameters: ${parts.parameters ?? "{ maxJobs: 'integer' }"},`,
    `  reasons: ${parts.reasons ?? "['WITHIN_LIMIT', 'OVER_LIMIT'] as const"},`,
    '  evaluate(context, values) {',
    "    return limitOf(context) <= values.maxJobs ? { outcome: 'allow', reasons: ['WITHIN_LIMIT'] } : { outcome: 'deny', reasons: ['OVER_LIMIT'] };",
    '  },',
    '});',
    '',
  ].join('\n');

const HELPER_SOURCE =
  "import { isRecord } from './sample-guard.js';\nexport const limitOf = (context: unknown): number => (isRecord(context) ? Object.keys(context).length : 0);\n";
const GUARD = 'domains/alpha/src/policies/sample-guard.ts';
const GUARD_SOURCE =
  "export const isRecord = (value: unknown): value is object => typeof value === 'object';\n";

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The entry the rule expects for the given module texts. */
const entryFor = (policy: string, helper = HELPER_SOURCE, guard = GUARD_SOURCE) => ({
  name: NAME,
  owner: 'alpha',
  parameters: { maxJobs: 'integer' },
  reasons: ['WITHIN_LIMIT', 'OVER_LIMIT'],
  modules: [
    { path: GUARD, sha256: sha(guard) },
    { path: HELPER, sha256: sha(helper) },
    { path: POLICY, sha256: sha(policy) },
  ],
});

const snapshot = (...entries: unknown[]): string =>
  `${JSON.stringify({ version: 1, entries }, null, 2)}\n`;

/** A complete, consistent declaration: module, helpers, schema file and snapshot. */
const declared = (overrides: Record<string, string> = {}): Record<string, string> => ({
  [POLICY]: policySource(),
  [HELPER]: HELPER_SOURCE,
  [GUARD]: GUARD_SOURCE,
  [SCHEMA_PATH]: JSON.stringify(CONTEXT_SCHEMA, null, 2),
  [POLICY_DEFINITIONS_SNAPSHOT]: snapshot(entryFor(policySource())),
  ...overrides,
});

const roots: string[] = [];
const run = (files: Record<string, string>): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return policyDefinitionSnapshotRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const AT = (path: string): string => `ARCH_POLICY_DEFINITION_SNAPSHOT [${path}]: `;
const DIFFERS = (field: string, code: unknown, stored: unknown): string =>
  `${AT(POLICY)}the policy ${NAME} differs from its snapshot entry in "${field}": code ${canonicalJson(code)}, snapshot ${canonicalJson(stored)}; a definition is frozen from its first merge to main (ADR-0010 PE-17): declare a new policy name instead`;
const NO_DEFINITION = (name: string): string =>
  `${AT(POLICY_DEFINITIONS_SNAPSHOT)}the snapshot entry ${name} has no definition under domains/*/src/policies/; a definition is never removed once merged (ADR-0010 PE-17)`;
const UNREADABLE = (line: number, why: string): string =>
  `ARCH_POLICY_DEFINITION_SNAPSHOT [${POLICY}:${String(line)}]: the policy definition is not statically readable: ${why}; the snapshot is checked without running the module (FIX-RISK-002 D17)`;

describe('ARCH_POLICY_DEFINITION_SNAPSHOT', () => {
  test('an empty snapshot with no policies/ directory passes (the repository in Wave 1)', () => {
    expect(run({ [POLICY_DEFINITIONS_SNAPSHOT]: snapshot() })).toEqual([]);
  });

  test('a missing or malformed snapshot is reported', () => {
    expect(run({})[0]).toMatch(
      /^ARCH_POLICY_DEFINITION_SNAPSHOT \[contracts\/schemas\/policy-definitions\.json\]: the snapshot cannot be read: /,
    );
    expect(
      run({ [POLICY_DEFINITIONS_SNAPSHOT]: '{"version":2,"entries":[{"name":"x"}]}' }),
    ).toEqual([
      `${AT(POLICY_DEFINITIONS_SNAPSHOT)}malformed snapshot: "version" is 1`,
      `${AT(POLICY_DEFINITIONS_SNAPSHOT)}malformed snapshot: entries[0] has exactly the keys modules, name, owner, parameters, reasons`,
      `${AT(POLICY_DEFINITIONS_SNAPSHOT)}malformed snapshot: entries[0]: name and owner are strings, parameters an object of strings, reasons an array of strings, modules an array of { path, sha256 }`,
    ]);
    expect(snapshotShapeFaults([])).toEqual(['the snapshot is not a JSON object']);
  });

  test('a declaration equal to its snapshot entry and schema file passes; test files are not definitions', () => {
    expect(
      run(
        declared({
          'domains/alpha/src/policies/sample-limit.test.ts':
            "import { definePolicy } from '@fixora/platform-policy';\nexport const x = definePolicy({ name: 'alpha.test-only' });\n",
        }),
      ),
    ).toEqual([]);
  });

  test('a changed parameter, reason or owner is reported, with the module hash it changes', () => {
    const changes: readonly [Parts, string, unknown, unknown][] = [
      [
        { parameters: "{ maxJobs: 'number' }" },
        'parameters',
        { maxJobs: 'number' },
        { maxJobs: 'integer' },
      ],
      [
        { reasons: "['WITHIN_LIMIT', 'OVER_THE_LIMIT']" },
        'reasons',
        ['WITHIN_LIMIT', 'OVER_THE_LIMIT'],
        ['WITHIN_LIMIT', 'OVER_LIMIT'],
      ],
      [{ owner: "'beta'" }, 'owner', 'beta', 'alpha'],
    ];
    for (const [parts, field, code, stored] of changes) {
      const source = policySource(parts);
      expect(run(declared({ [POLICY]: source }))).toEqual([
        DIFFERS(field, code, stored),
        DIFFERS('modules', entryFor(source).modules, entryFor(policySource()).modules),
      ]);
    }
  });

  test('an edited definition module or an edited sibling helper (two imports away) is reported', () => {
    const edited = policySource({ comment: '// a reworded comment changes the logic hash too' });
    expect(run(declared({ [POLICY]: edited }))).toEqual([
      DIFFERS('modules', entryFor(edited).modules, entryFor(policySource()).modules),
    ]);
    const guard = GUARD_SOURCE.replace("'object'", "'object' && value !== null");
    expect(run(declared({ [GUARD]: guard }))).toEqual([
      DIFFERS(
        'modules',
        entryFor(policySource(), HELPER_SOURCE, guard).modules,
        entryFor(policySource()).modules,
      ),
    ]);
  });

  test('a non-literal argument is reported as not statically readable', () => {
    const cases: readonly [Parts | string, string][] = [
      [{ name: 'NAME' }, '"name" is not a string literal'],
      [
        { parameters: '{ ...base }' },
        '"parameters" is not an object literal of string-literal kinds',
      ],
      [{ reasons: 'REASONS' }, '"reasons" is not an array of string literals'],
      [
        policySource().replace('definePolicy({', 'definePolicy({ ...shared,'),
        'the definePolicy argument holds a spread',
      ],
      [
        policySource().replace(/definePolicy\(\{[\s\S]*\}\);/, 'definePolicy(input);'),
        'the definePolicy argument is not an object literal',
      ],
    ];
    for (const [parts, why] of cases) {
      const source = typeof parts === 'string' ? parts : policySource(parts);
      expect(run(declared({ [POLICY]: source }))).toEqual([
        UNREADABLE(5, why),
        NO_DEFINITION(NAME),
      ]);
    }
  });

  test('a contextSchema differing from its file, missing or not literal, or a missing file is reported', () => {
    const notes = JSON.stringify({
      ...CONTEXT_SCHEMA,
      properties: { ...CONTEXT_SCHEMA.properties, notes: { type: 'string' } },
    });
    const source = policySource({ schema: notes });
    expect(
      run(
        declared({ [POLICY]: source, [POLICY_DEFINITIONS_SNAPSHOT]: snapshot(entryFor(source)) }),
      ),
    ).toEqual([
      `${AT(POLICY)}the contextSchema of ${NAME} differs from the committed ${SCHEMA_PATH}; the schema enforced at run time and the file the PE-25 contract test checks are one`,
    ]);
    const missing = policySource().replace('export const contextSchema', 'const contextSchema');
    const NOT_EXPORTED = `${AT(POLICY)}does not export a statically readable contextSchema (export const contextSchema = <JSON literal>) for the policy ${NAME} (ADR-0010 PE-25, FIX-RISK-002 D14)`;
    expect(
      run(
        declared({ [POLICY]: missing, [POLICY_DEFINITIONS_SNAPSHOT]: snapshot(entryFor(missing)) }),
      ),
    ).toEqual([NOT_EXPORTED]);
    const computed = policySource({ schema: '{ ...base }' });
    expect(
      run(
        declared({
          [POLICY]: computed,
          [POLICY_DEFINITIONS_SNAPSHOT]: snapshot(entryFor(computed)),
        }),
      ),
    ).toEqual([NOT_EXPORTED]);
    const files = Object.fromEntries(
      Object.entries(declared()).filter(([path]) => path !== SCHEMA_PATH),
    );
    expect(run(files)[0]).toMatch(
      new RegExp(
        `^ARCH_POLICY_DEFINITION_SNAPSHOT \\[${POLICY}\\]: the contextSchema of ${NAME} has no readable committed file ${SCHEMA_PATH}: `,
      ),
    );
  });

  test('a definition without an entry, an entry without a definition and a duplicate entry are reported', () => {
    const added = run(declared({ [POLICY_DEFINITIONS_SNAPSHOT]: snapshot() }));
    expect(added).toEqual([
      `${AT(POLICY)}the policy ${NAME} has no snapshot entry; add ${canonicalJson(entryFor(policySource()))} to ${POLICY_DEFINITIONS_SNAPSHOT}`,
    ]);
    const orphan = { ...entryFor(policySource()), name: 'alpha.removed-limit' };
    expect(
      run({
        [POLICY_DEFINITIONS_SNAPSHOT]: snapshot(orphan, orphan),
      }),
    ).toEqual([
      `${AT(POLICY_DEFINITIONS_SNAPSHOT)}the snapshot lists alpha.removed-limit twice`,
      NO_DEFINITION('alpha.removed-limit'),
    ]);
  });

  test('two definitions in one module, or one name declared twice, are reported', () => {
    const twice = `${policySource()}export const again = definePolicy({ name: 'alpha.other' });\n`;
    expect(run(declared({ [POLICY]: twice }))).toEqual([
      `ARCH_POLICY_DEFINITION_SNAPSHOT [${POLICY}:15]: holds 2 definePolicy calls; a definition module declares exactly one policy, with its contextSchema`,
      NO_DEFINITION(NAME),
    ]);
    const copy = 'domains/beta/src/policies/sample-limit.ts';
    expect(run(declared({ [copy]: policySource() }))).toEqual([
      `ARCH_POLICY_DEFINITION_SNAPSHOT [${copy}:5]: declares the policy ${NAME}, already declared in ${POLICY}; a policy name is declared once`,
    ]);
  });

  test('a definePolicy call or import outside domains/*/src/policies/ is reported (never frozen)', () => {
    // Review finding: a definition elsewhere escaped the snapshot, the schema file and PE-23 purity.
    const stray = 'domains/alpha/src/domain/value-objects/limit.ts';
    const aliased = 'apps/api/src/limit.ts';
    const namespaced = 'domains/beta/src/contracts/public.ts';
    const OUTSIDE = (path: string, line: number, what: string): string =>
      `ARCH_POLICY_DEFINITION_SNAPSHOT [${path}:${String(line)}]: ${what} outside domains/*/src/policies/; a policy is declared only in a definition module there, so its snapshot entry, context schema and purity are checked (ADR-0010 PE-17, PE-23, PE-25)`;
    expect(
      run({
        [POLICY_DEFINITIONS_SNAPSHOT]: snapshot(),
        [stray]: policySource(),
        [aliased]:
          "import { definePolicy as declare } from '@fixora/platform-policy';\nexport const limit = declare({ name: 'api.limit' });\n",
        [namespaced]:
          "import * as policy from '@fixora/platform-policy';\nexport const limit = policy.definePolicy({ name: 'beta.limit' });\n",
        'domains/alpha/src/domain/value-objects/limit.test.ts': policySource(),
        'domains/alpha/src/domain/value-objects/limit.test-support.ts': policySource(),
        'platform/policy/package.json': packageJson('@fixora/platform-policy'),
        'platform/policy/tsconfig.json': tsconfigJson(LIBRARY_PRESET),
        'platform/policy/src/define.ts':
          'export function definePolicy(value: unknown): unknown {\n  return value;\n}\nexport const again = definePolicy({});\n',
      }),
    ).toEqual([
      OUTSIDE(aliased, 1, 'imports definePolicy'),
      OUTSIDE(stray, 1, 'imports definePolicy'),
      OUTSIDE(stray, 5, 'calls definePolicy'),
      OUTSIDE(namespaced, 2, 'calls definePolicy'),
    ]);
  });
});
