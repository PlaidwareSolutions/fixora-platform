import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Database, Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import { createFlagCatalog } from '../catalog.js';
import { defineFlag } from '../definition.js';
import { FLAG_AUDIT_ACTIONS, createFlagCommands, rulesDigest } from './commands.js';
import { FEATURE_FLAG_ERRORS } from './errors.js';
import { FLAG_CACHE_TTL_MS, createPostgresFlagSource } from './postgres-source.js';
import * as sql from './repository.js';

/**
 * FIX-PLAT-010 hermetic checks (no PostgreSQL): what the store refuses before any statement, what
 * its SQL may touch, the canonical digest, and the source's cache and failure rules over a fake
 * database. The database rules themselves are proved in `store.integration.test.ts`.
 */

const FLOW = defineFlag({ key: 'UNIT_FLOW', owner: 'FIX-PLAT-010', description: 'Unit.' });
const catalog = createFlagCatalog([FLOW]);
const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/** A transaction that records statements and answers no rows. */
function recordingTx(): { tx: Transaction; statements: string[] } {
  const statements: string[] = [];
  const tx = {
    query: (statement: string) => {
      statements.push(statement);
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  } as unknown as Transaction;
  return { tx, statements };
}

describe('FIX-PLAT-010 the store, without a database', () => {
  test('every statement touches only the two flag tables of the platform schema', () => {
    const statements = Object.entries(sql)
      .filter(([name, value]) => name.endsWith('_SQL') && typeof value === 'string')
      .map(([, value]) => value as string);
    expect(statements.length).toBe(9);
    for (const statement of statements) {
      const tables = [...statement.matchAll(/\b([a-z_]+)\.([a-z_]+)\b/g)]
        .map((match) => `${match[1] ?? ''}.${match[2] ?? ''}`)
        .filter((name) => !name.startsWith('pg_'));
      for (const table of tables) {
        expect(['platform.feature_flags', 'platform.feature_flag_rollouts'], statement).toContain(
          table,
        );
      }
    }
  });

  test('no file of the store imports a domain or an authorisation package (it authorises nothing)', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    for (const file of readdirSync(here).filter((name) => !name.endsWith('.test.ts'))) {
      const text = readFileSync(resolve(here, file), 'utf8');
      expect(text, file).not.toMatch(
        /@fixora\/domain-|@fixora\/platform-auth|@fixora\/platform-policy/,
      );
    }
  });

  test('a malformed request is refused before any statement', async () => {
    const commands = createFlagCommands({
      catalog,
      staffGrants: {
        lockApproverGrant: () => Promise.reject(new Error('no grant check expected')),
        proposerStillEligible: () => Promise.reject(new Error('no grant check expected')),
      },
    });
    const cases: [unknown, string, string][] = [
      [{ kind: 'enable', reason: 'x' }, FLOW.key, 'FEATURE_FLAG_REQUEST_INVALID'],
      [
        { kind: 'change', expected_version: 0, rules: [], reason: 'x' },
        FLOW.key,
        'FEATURE_FLAG_REQUEST_INVALID',
      ],
      [
        { kind: 'change', expected_version: -1, rules: [], reason: 'x' },
        FLOW.key,
        'FEATURE_FLAG_REQUEST_INVALID',
      ],
      [
        { kind: 'change', rules: [], reason: 'x', default: true },
        FLOW.key,
        'FEATURE_FLAG_REQUEST_INVALID',
      ],
      [
        { kind: 'rollback', expected_version: 2, rules: [], reason: 'x' },
        FLOW.key,
        'FEATURE_FLAG_REQUEST_INVALID',
      ],
      [{ kind: 'change', rules: [] }, FLOW.key, 'FEATURE_FLAG_REASON_REQUIRED'],
      [{ kind: 'change', rules: [], reason: 'a\u0000b' }, FLOW.key, 'FEATURE_FLAG_REASON_REQUIRED'],
      [{ kind: 'change', rules: [], reason: 'x' }, 'UNKNOWN_FLOW', 'FEATURE_FLAG_NOT_DECLARED'],
    ];
    for (const [body, flagKey, code] of cases) {
      const { tx, statements } = recordingTx();
      await expect(
        commands.proposeFlagRollout(tx, { actor: { type: 'user', userId: ALICE }, flagKey, body }),
        JSON.stringify(body),
      ).rejects.toMatchObject({ code });
      expect(statements).toEqual([]);
    }
    const { tx } = recordingTx();
    await expect(
      commands.approveFlagRollout(tx, {
        actor: { type: 'user', userId: 'not-a-uuid' },
        flagKey: FLOW.key,
        rolloutId: ALICE,
        body: { reason: 'x' },
      }),
    ).rejects.toThrow(TypeError);
  });

  test('the commands need the staff-grant port (D-16): without it they refuse to compose', () => {
    for (const staffGrants of [undefined, {}, { lockApproverGrant: () => Promise.resolve(true) }]) {
      expect(() =>
        createFlagCommands({ catalog, staffGrants } as unknown as Parameters<
          typeof createFlagCommands
        >[0]),
      ).toThrow(TypeError);
    }
  });

  test('audit actions follow the audit grammar and the codes are the FIX-PLAT-010 set', () => {
    expect(Object.values(FLAG_AUDIT_ACTIONS)).toEqual([
      'platform.feature_flag.propose',
      'platform.feature_flag.approve',
      'platform.feature_flag.decline',
    ]);
    expect(FEATURE_FLAG_ERRORS.map((error) => [error.code, error.status])).toEqual([
      ['FEATURE_FLAG_REQUEST_INVALID', 400],
      ['FEATURE_FLAG_REASON_REQUIRED', 422],
      ['FEATURE_FLAG_NOT_DECLARED', 404],
      ['FEATURE_FLAG_ROLLOUT_NOT_FOUND', 404],
      ['FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED', 409],
      ['FEATURE_FLAG_SECOND_PERSON_REQUIRED', 409],
      ['FEATURE_FLAG_TRANSITION_NOT_ALLOWED', 409],
      ['FEATURE_FLAG_PROPOSER_INELIGIBLE', 409],
      ['FEATURE_FLAG_APPROVER_INELIGIBLE', 409],
    ]);
  });

  test('the rules digest ignores the order of target attributes, not the order of rules', () => {
    const one = rulesDigest([{ target: { market: 'm', environment: 'e' }, enabled: true }]);
    const same = rulesDigest([{ target: { environment: 'e', market: 'm' }, enabled: true }]);
    expect(one).toBe(same);
    expect(one).toMatch(/^[0-9a-f]{64}$/);
    const a = { target: { market: 'm' }, enabled: true } as const;
    const b = { target: {}, enabled: false } as const;
    expect(rulesDigest([a, b])).not.toBe(rulesDigest([b, a]));
  });

  test('the source never reads an undeclared flag, never caches a failure, and refuses a bad cache time', async () => {
    let reads = 0;
    let fail = true;
    const database = {
      transaction: () => {
        reads += 1;
        return fail ? Promise.reject(new Error('down')) : Promise.resolve(undefined);
      },
    } as unknown as Database;
    const source = createPostgresFlagSource({ database, catalog, now: () => 0 });
    expect(await source.flagState('OTHER_FLOW', new Date())).toBeUndefined();
    expect(reads).toBe(0);
    await expect(source.flagState(FLOW.key, new Date())).rejects.toThrow('down');
    await expect(source.flagState(FLOW.key, new Date())).rejects.toThrow('down');
    expect(reads).toBe(2);
    fail = false;
    expect(await source.flagState(FLOW.key, new Date())).toBeUndefined();
    expect(await source.flagState(FLOW.key, new Date())).toBeUndefined();
    expect(reads).toBe(3);
    expect(FLAG_CACHE_TTL_MS).toBe(30_000);
    expect(() => createPostgresFlagSource({ database, catalog, cacheTtlMs: -1 })).toThrow(
      TypeError,
    );
  });
});
