import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { roleLiteralComparisonRule } from './role-literal-comparison.js';

/** ARCH_ROLE_LITERAL_COMPARISON (FIX-ID-005 D11, AC-11; ADR-0012 R10 and Verification). */
const roots: string[] = [];
const run = (files: Record<string, string>): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return roleLiteralComparisonRule(scanWorkspace(root)).map(
    (item) => `${formatViolation(item).split(']')[0] ?? ''}]`,
  );
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const CODE = 'ARCH_ROLE_LITERAL_COMPARISON';

describe('ARCH_ROLE_LITERAL_COMPARISON (ADR-0012 R10; FIX-ID-005 AC-11)', () => {
  test('the clean fixture passes', () => {
    expect(run({})).toEqual([]);
  });

  test('each comparison form on each of the four names is refused in a deployable and in another domain', () => {
    const lines = [
      'export function f(m: { role: string; roles: string[]; householdRole: string; household_role: string }, role: string) {',
      "  const a = m.role === 'owner';", // 2
      "  const b = 'member' !== m.householdRole;", // 3
      "  const c = m.household_role == 'owner';", // 4
      "  const d = role != 'platform_admin';", // 5
      "  const e = m.roles.includes('homeowner');", // 6
      "  const g = 'owner member'.includes(m.role);", // 7
      '  switch (m.householdRole) {',
      "    case 'owner':", // 9
      '      return 1;',
      "    case 'member':", // 11
      '      return 2;',
      '    default:',
      '      return [a, b, c, d, e, g];',
      '  }',
      '}',
      '',
    ].join('\n');
    expect(run({ 'apps/api/src/handlers/roles.ts': lines })).toEqual(
      [2, 3, 4, 5, 6, 7, 9, 11].map(
        (line) => `${CODE} [apps/api/src/handlers/roles.ts:${String(line)}]`,
      ),
    );
    expect(run({ 'domains/beta/src/application/commands/check.ts': lines })).toEqual(
      [2, 3, 4, 5, 6, 7, 9, 11].map(
        (line) => `${CODE} [domains/beta/src/application/commands/check.ts:${String(line)}]`,
      ),
    );
  });

  test('review R3: an array of literals with .includes, and cast or satisfies operands, are refused too', () => {
    const lines = [
      'export function f(m: { role: string; householdRole: string }) {',
      "  const a = ['owner', 'member'].includes(m.role);", // 2
      "  const b = (m.role as string) === 'owner';", // 3
      "  const c = (<string>m.householdRole) !== 'member';", // 4
      "  const d = (m.role satisfies string) == 'owner';", // 5
      "  const e = 'owner' === (m.householdRole as string);", // 6
      '  const g = [`owner`].includes(m.householdRole as string);', // 7
      '  return [a, b, c, d, e, g];',
      '}',
      '',
    ].join('\n');
    expect(run({ 'apps/api/src/handlers/cast.ts': lines })).toEqual(
      [2, 3, 4, 5, 6, 7].map((line) => `${CODE} [apps/api/src/handlers/cast.ts:${String(line)}]`),
    );
  });

  test('review R3 negatives: arrays with a non-literal element or of another member, and casts of other names, pass', () => {
    const lines = [
      'export function f(m: { role: string; kind: string }, other: string) {',
      "  const a = ['owner', other].includes(m.role);",
      "  const b = ['owner', 'member'].includes(m.kind);",
      "  const c = (m.kind as string) === 'owner';",
      '  const d = [m.role].includes(other);',
      '  return [a, b, c, d];',
      '}',
      '',
    ].join('\n');
    expect(run({ 'apps/api/src/handlers/fine.ts': lines })).toEqual([]);
  });

  test('test and test-support files are governed too (the ADR names no exemption)', () => {
    const source = "export const isOwner = (m: { role: string }) => m.role === 'owner';\n";
    expect(run({ 'apps/api/src/roles.test.ts': source })).toEqual([
      `${CODE} [apps/api/src/roles.test.ts:1]`,
    ]);
    expect(run({ 'apps/api/src/test-support/roles.ts': source })).toEqual([
      `${CODE} [apps/api/src/test-support/roles.ts:1]`,
    ]);
  });

  test('the same comparisons inside domains/customer-identity pass: the owner maps roles to permissions', () => {
    expect(
      run({
        'domains/customer-identity/package.json': JSON.stringify({
          name: '@fixora/domain-customer-identity',
          version: '0.0.0',
          private: true,
          type: 'module',
          exports: { '.': './dist/contracts/public.js' },
        }),
        'domains/customer-identity/tsconfig.json': JSON.stringify({
          extends: '@fixora/tsconfig/library.json',
        }),
        'domains/customer-identity/src/contracts/public.ts': 'export const ci = 1;\n',
        'domains/customer-identity/src/domain/aggregates/household.ts':
          "export const isOwner = (m: { householdRole: string }) => m.householdRole === 'owner';\n",
      }),
    ).toEqual([]);
  });

  test('data, property names, object keys, type literals, other members and non-literal comparisons pass', () => {
    expect(
      run({
        'apps/api/src/handlers/data.ts': [
          "export const row = { household_role: 'owner', role: 'homeowner' };",
          "export type Role = 'owner' | 'member';",
          'export const label = (m: { role: string }) => `${m.role}: owner`;',
          'export const same = (m: { role: string }, other: { role: string }) => m.role === other.role;',
          "export const kind = (m: { kind: string }) => m.kind === 'staff';",
          'export const has = (keys: string[], role: string) => keys.includes(role);',
          "export const by = (m: Record<string, string[]>, role: string) => m[role]?.includes('x');",
          '',
        ].join('\n'),
      }),
    ).toEqual([]);
  });

  test('files outside apps/*/src and domains/*/src are not governed', () => {
    expect(
      run({
        'platform/audit/src/roles.ts':
          "export const isOwner = (m: { role: string }) => m.role === 'owner';\n",
        'apps/api/scripts/check.ts':
          "export const isOwner = (m: { role: string }) => m.role === 'owner';\n",
      }),
    ).toEqual([]);
  });
});
