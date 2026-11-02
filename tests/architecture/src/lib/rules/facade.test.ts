import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import {
  SEEDED_HOUSEHOLD_ROLE_KEYS,
  SEEDED_ROLE_KEYS,
  facadeModules,
  facadeRoleKeyRule,
  facadeTransactionRule,
} from './facade.js';

const roots: string[] = [];
const scanOf = (files: Record<string, string>) => {
  const root = makeFixture(files);
  roots.push(root);
  return scanWorkspace(root);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});
const where = (lines: string[]): string[] => lines.map((line) => line.split(']')[0] ?? line);

describe('the facade surface (ADR-0011 T2)', () => {
  test('a facade with the modules it re-exports, transitively, inside its own package', () => {
    const scan = scanOf({
      'domains/alpha/src/contracts/public.ts':
        "export { readAlpha } from './facade/read.js';\nexport * from './facade/types.js';\nimport { thing } from '../domain/entities/thing.js';\nexport const alpha = thing;\n",
      'domains/alpha/src/contracts/facade/read.ts':
        "export { deep } from './deep.js';\nexport const readAlpha = 1;\n",
      'domains/alpha/src/contracts/facade/deep.ts': 'export const deep = 1;\n',
      'domains/alpha/src/contracts/facade/types.ts': 'export type AlphaView = { id: string };\n',
    });
    expect(scan.failures).toEqual([]);
    expect(
      facadeModules(scan)
        .get('domains/alpha/src/contracts/public.ts')
        ?.map((f) => f.path),
    ).toEqual([
      'domains/alpha/src/contracts/facade/deep.ts',
      'domains/alpha/src/contracts/facade/read.ts',
      'domains/alpha/src/contracts/facade/types.ts',
      'domains/alpha/src/contracts/public.ts',
    ]);
  });
});

describe('ARCH_FACADE_TRANSACTION (ADR-0011 T2; FIX-ID-002 AC-11)', () => {
  test('the clean fixture passes; an internal module of the domain may use Transaction', () => {
    const scan = scanOf({
      'domains/alpha/src/infrastructure/repositories/tx.ts':
        "import type { Transaction } from '@fixora/platform-database';\nexport type Tx = Transaction;\n",
      'platform/database/src/index.ts':
        'export type Transaction = { query(): void };\nexport const db = 1;\n',
    });
    expect(facadeTransactionRule(scan)).toEqual([]);
  });

  test('a facade, or a module it re-exports, taking Transaction in any form fails', () => {
    const scan = scanOf({
      'platform/database/src/index.ts':
        'export type Transaction = { query(): void };\nexport const db = 1;\n',
      'domains/alpha/src/contracts/public.ts': [
        "import type { Transaction } from '@fixora/platform-database';",
        "export { readAlpha } from './facade/read.js';",
        'export const alpha = (tx: Transaction) => tx;',
      ].join('\n'),
      'domains/alpha/src/contracts/facade/read.ts': [
        "import { type Transaction as Tx } from '@fixora/platform-database';",
        "import * as database from '@fixora/platform-database';",
        "export type { Transaction } from '@fixora/platform-database';",
        "export type Joined = import('@fixora/platform-database').Transaction;",
        'export const readAlpha = (tx: Tx, d: typeof database) => [tx, d];',
      ].join('\n'),
    });
    expect(where(facadeTransactionRule(scan).map(formatViolation))).toEqual([
      'ARCH_FACADE_TRANSACTION [domains/alpha/src/contracts/facade/read.ts:1',
      'ARCH_FACADE_TRANSACTION [domains/alpha/src/contracts/facade/read.ts:2',
      'ARCH_FACADE_TRANSACTION [domains/alpha/src/contracts/facade/read.ts:3',
      'ARCH_FACADE_TRANSACTION [domains/alpha/src/contracts/facade/read.ts:4',
      'ARCH_FACADE_TRANSACTION [domains/alpha/src/contracts/public.ts:1',
    ]);
  });

  test('another name from the database package is not a transaction', () => {
    const scan = scanOf({
      'domains/alpha/src/contracts/public.ts':
        "import { db } from '@fixora/platform-database';\nexport const alpha = db;\n",
    });
    expect(facadeTransactionRule(scan)).toEqual([]);
  });
});

describe('ARCH_FACADE_ROLE_KEY (ADR-0012 R10; FIX-ID-002 AC-11)', () => {
  test('a role or household-role key in a value or type position of the facade surface fails', () => {
    const scan = scanOf({
      'domains/alpha/src/contracts/public.ts': [
        "export { roles } from './facade/roles.js';",
        "export const ADMIN = 'platform_admin';",
        "export type HouseholdRole = 'owner' | 'member';",
        'export const alpha = `homeowner`;',
      ].join('\n'),
      'domains/alpha/src/contracts/facade/roles.ts': "export const roles = ['owner'];\n",
    });
    expect(where(facadeRoleKeyRule(scan).map(formatViolation))).toEqual([
      'ARCH_FACADE_ROLE_KEY [domains/alpha/src/contracts/facade/roles.ts:1',
      'ARCH_FACADE_ROLE_KEY [domains/alpha/src/contracts/public.ts:2',
      'ARCH_FACADE_ROLE_KEY [domains/alpha/src/contracts/public.ts:3',
      'ARCH_FACADE_ROLE_KEY [domains/alpha/src/contracts/public.ts:3',
      'ARCH_FACADE_ROLE_KEY [domains/alpha/src/contracts/public.ts:4',
    ]);
  });

  test('property names, identifiers, other words and internal modules pass', () => {
    const scan = scanOf({
      'domains/alpha/src/contracts/public.ts': [
        'export interface Membership { readonly owner: boolean; readonly householdRole: string }',
        "export const view = { 'owner': true, member: false, kind: 'owner_view' };",
        'export const owner = 1;',
        "export const words = ['homeowners', 'admin'];",
      ].join('\n'),
      'domains/alpha/src/domain/entities/thing.ts': "export const thing = 'owner';\n",
    });
    expect(facadeRoleKeyRule(scan)).toEqual([]);
  });

  test("the seeded keys are exactly migration 0007's roles and household roles", () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
    const sql = readFileSync(
      resolve(repoRoot, 'platform/database/migrations/0007_identity-reference-data.sql'),
      'utf8',
    );
    const firstColumns = (table: string): string[] => {
      const values =
        new RegExp(
          `INSERT INTO identity\\.${table} \\([^)]*\\)\\s*VALUES ([^;]*?)\\s*ON CONFLICT`,
        ).exec(sql)?.[1] ?? '';
      return [...values.matchAll(/\('([a-z_]+)'/g)].map((match) => match[1] ?? '').sort();
    };
    expect(firstColumns('roles')).toEqual([...SEEDED_ROLE_KEYS].sort());
    expect(firstColumns('household_roles')).toEqual([...SEEDED_HOUSEHOLD_ROLE_KEYS].sort());
  });
});
