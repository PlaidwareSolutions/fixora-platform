import type { Transaction } from '@fixora/platform-database';
import { expect, test } from 'vitest';

import { readOnce } from './read-once.js';

const LOCK = 'SELECT 1 FROM t WHERE id = $1 FOR UPDATE';
const READ = 'SELECT a FROM t WHERE id = $1';

const recording = () => {
  const ran: string[] = [];
  const query = (sql: string) => {
    ran.push(sql);
    return Promise.resolve({ rows: [{ no: ran.length }] });
  };
  return { ran, tx: readOnce({ query } as unknown as Transaction) };
};

test('the same read with the same values runs once; another value or another statement runs', async () => {
  const { ran, tx } = recording();
  const at = new Date(0);
  const [one, two] = [await tx.query(READ, ['1', at, 5n]), await tx.query(READ, ['1', at, 5n])];
  expect(two).toEqual(one);
  await tx.query(READ, ['2', at, 5n]);
  await tx.query('SELECT 2');
  expect(ran).toEqual([READ, READ, 'SELECT 2']);
});

test.each([
  LOCK,
  "SELECT pg_advisory_xact_lock(hashtextextended('x', 0))",
  'SELECT pg_try_advisory_xact_lock(1)',
  "SELECT nextval('s') AS no",
  'DELETE FROM t',
  'WITH d AS (SELECT 1) SELECT 1',
])('runs every time, and what was read before it is read again: %s', async (statement) => {
  const { ran, tx } = recording();
  await tx.query(READ, ['1']);
  await tx.query(statement, ['1']);
  await tx.query(statement, ['1']);
  await tx.query(READ, ['1']);
  expect(ran).toEqual([READ, statement, statement, READ]);
});
