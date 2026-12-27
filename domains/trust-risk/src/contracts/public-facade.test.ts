import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import { observed } from '../application/commands/operations.test-support.js';
import { createDeclaredPolicies, createTrustRiskFacade, samplePolicyHealth } from './public.js';

/*
 * FIX-RISK-002 D12 (AC-12; ADR-0011 T2): the public contract imports no `Transaction` and
 * re-exports no module that imports one, so no caller can hand Trust & Risk its transaction. Read
 * lexically from the source, like the architecture rules; FIX-ID-002's `ARCH_FACADE_TRANSACTION`
 * covers the same once merged. The facade's own transaction and its behaviour run in the
 * `evaluate-policy` and `retention-hold-commands` integration suites.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = resolve(HERE, 'public.ts');

/** Every `import ... from` and `export ... from` statement of a module, with its specifier. */
function statements(source: string): readonly { readonly text: string; readonly from: string }[] {
  const pattern = /^(import|export)\b[^;]*?\bfrom\s+'([^']+)';/gms;
  return [...source.matchAll(pattern)].map((match) => ({ text: match[0], from: match[2] ?? '' }));
}

function importsTransaction(source: string): boolean {
  return statements(source).some(
    (statement) => statement.text.startsWith('import') && /\bTransaction\b/.test(statement.text),
  );
}

describe('the Trust & Risk public contract (AC-12)', () => {
  const source = readFileSync(PUBLIC, 'utf8');

  test('imports no Transaction', () => {
    expect(importsTransaction(source)).toBe(false);
  });

  test('the hold query states that its answer is a snapshot with no check-then-act guarantee', () => {
    // Review finding: "held" was documented as the safety answer of a deletion without saying a
    // hold placed after the call returns is not seen (OD-RISK-002-04, hand-off H-15).
    const header = /^\/\*\*[\s\S]*?\*\//.exec(source)?.[0] ?? '';
    const method = /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*getRetentionHolds\(/.exec(source)?.[1] ?? '';
    for (const text of [header, method]) {
      const flat = text.replace(/\s*\*\s*/g, ' ');
      expect(flat).toMatch(/snapshot/);
      expect(flat).toMatch(/no check-then-act guarantee/);
      expect(flat).toMatch(/OD-RISK-002-04/);
    }
  });

  test('re-exports only from modules that import no Transaction', () => {
    const reexports = statements(source).filter((statement) => statement.text.startsWith('export'));
    expect(reexports.length).toBeGreaterThan(0);
    for (const statement of reexports) {
      expect(statement.from.startsWith('.'), statement.from).toBe(true);
      const target = resolve(HERE, statement.from.replace(/\.js$/, '.ts'));
      expect(importsTransaction(readFileSync(target, 'utf8')), statement.from).toBe(false);
    }
  });

  test('the check sees a Transaction import and a re-export of a module that has one', () => {
    expect(
      importsTransaction("import type { Database, Transaction } from '@fixora/platform-database';"),
    ).toBe(true);
    expect(importsTransaction("import type { Database } from '@fixora/platform-database';")).toBe(
      false,
    );
    const commands = readFileSync(
      resolve(HERE, '../application/commands/evaluate-policy.ts'),
      'utf8',
    );
    expect(importsTransaction(commands)).toBe(true);
  });

  test('re-exports none of the command, query or infrastructure modules', () => {
    for (const statement of statements(source)) {
      if (!statement.text.startsWith('export')) continue;
      expect(statement.from).not.toMatch(/application|infrastructure/);
    }
  });
});

describe('createTrustRiskFacade (D12)', () => {
  const seen = observed();
  const database = {
    transaction: <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> =>
      fn({ query: () => Promise.reject(new Error('no query in this test')) }),
  };
  const deps = {
    database,
    declared: createDeclaredPolicies([]),
    logger: seen.logger,
    telemetry: seen.telemetry,
    serviceVersion: 'test',
  };

  test('exposes exactly the facade operations, frozen', () => {
    const facade = createTrustRiskFacade(deps);
    expect(Object.keys(facade).sort()).toEqual([
      'evaluatePolicy',
      'getRetentionHolds',
      'listActivePolicyValues',
      'previewPolicy',
      'readDecidedPolicyValues',
    ]);
    expect(Object.isFrozen(facade)).toBe(true);
  });

  test('refuses a missing or wrong dependency at construction', () => {
    expect(() => createTrustRiskFacade(null as never)).toThrow(TypeError);
    expect(() => createTrustRiskFacade({ ...deps, database: {} as never })).toThrow(TypeError);
    expect(() =>
      createTrustRiskFacade({ ...deps, declared: { has: () => true } as never }),
    ).toThrow(TypeError);
    expect(() => createTrustRiskFacade({ ...deps, serviceVersion: '' })).toThrow(TypeError);
    expect(() => createTrustRiskFacade({ ...deps, logger: {} as never })).toThrow(TypeError);
  });

  test('an undeclared policy is refused before the database is asked', async () => {
    const calls: string[] = [];
    const facade = createTrustRiskFacade({
      ...deps,
      database: {
        transaction: () => {
          calls.push('transaction');
          return Promise.reject(new Error('unreachable'));
        },
      },
    });
    await expect(
      facade.evaluatePolicy({
        policyName: 'fixture.undeclared',
        subject: { type: 'property', id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' },
        scope: { geography: {} },
        context: {},
        operationId: '3e1b5f6a-8a4d-4c9e-8f0a-5b7d9e1f3a4b',
        actor: { type: 'user', id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' },
      }),
    ).rejects.toMatchObject({ code: 'POLICY_NOT_DECLARED' });
    expect(calls).toEqual([]);
  });

  test('the preview refuses an undeclared policy too, inside its own transaction and before any statement (FIX-FUL-007 D-2)', async () => {
    const statements: string[] = [];
    const facade = createTrustRiskFacade({
      ...deps,
      database: {
        transaction: (fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            query: (text: string) => {
              statements.push(text);
              return Promise.reject(new Error('unreachable'));
            },
          }),
      } as never,
    });
    await expect(
      facade.previewPolicy({
        policyName: 'fixture.undeclared',
        subject: { type: 'property', id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' },
        scope: { geography: {} },
        context: {},
      }),
    ).rejects.toMatchObject({ code: 'POLICY_NOT_DECLARED' });
    expect(statements).toEqual([]);
  });

  test('the hold query throws when its transaction fails, never answering "not held"', async () => {
    const facade = createTrustRiskFacade({
      ...deps,
      database: { transaction: () => Promise.reject(new Error('pool exhausted')) },
    });
    await expect(
      facade.getRetentionHolds({ subject: { type: 'property', id: 'p-1' } }),
    ).rejects.toThrow('pool exhausted');
  });

  test('samplePolicyHealth resolves even when the database fails', async () => {
    await expect(
      samplePolicyHealth({
        database: { transaction: () => Promise.reject(new Error('down')) },
        logger: seen.logger,
        telemetry: seen.telemetry,
      }),
    ).resolves.toBeUndefined();
  });
});
