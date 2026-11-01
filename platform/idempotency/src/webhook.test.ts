import type { QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import { isAppError } from '@fixora/platform-errors';

import {
  CLAIM_WEBHOOK_RECEIPT_SQL,
  READ_WEBHOOK_RECEIPT_SQL,
  RELEASE_WEBHOOK_RECEIPT_SQL,
  TRY_WEBHOOK_LOCK_SQL,
} from './sql.js';
import { isWebhookSource, receiveOnce, webhookOperation } from './webhook.js';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const input = { source: 'payments.acme-pay', eventId: 'evt_123', fingerprint: HASH_A };

/** A store keyed like the table: the insert refuses a duplicate as PostgreSQL's ON CONFLICT does. */
function fakeStore(options: { locked?: boolean } = {}) {
  const rows = new Map<string, string>();
  const sent: string[] = [];
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string, params: readonly unknown[] = []) {
      sent.push(sql);
      const key = `${String(params[0])}|${String(params[1])}`;
      let result: { rows: unknown[]; rowCount: number } = { rows: [], rowCount: 0 };
      if (sql === CLAIM_WEBHOOK_RECEIPT_SQL) {
        if (!rows.has(key)) {
          rows.set(key, String(params[2]));
          result = { rows: [], rowCount: 1 };
        }
      } else if (sql === READ_WEBHOOK_RECEIPT_SQL) {
        const hash = rows.get(key);
        result = hash === undefined ? result : { rows: [{ request_hash: hash }], rowCount: 1 };
      } else if (sql === TRY_WEBHOOK_LOCK_SQL) {
        result = { rows: [{ locked: options.locked ?? true }], rowCount: 1 };
      } else if (sql === RELEASE_WEBHOOK_RECEIPT_SQL) {
        result = { rows: [], rowCount: rows.delete(key) ? 1 : 0 };
      }
      return Promise.resolve(result as unknown as QueryResult<Row>);
    },
  };
  return { tx, rows, sent };
}

describe('webhook sources', () => {
  test('namespace.provider in lower case, at most 100 characters', () => {
    expect(isWebhookSource('payments.acme-pay')).toBe(true);
    expect(isWebhookSource('integrations.0partner')).toBe(true);
    for (const bad of [
      'payments',
      'Payments.x',
      'payments.Acme',
      'payments.a_b',
      'a.b.c',
      'billing.acme',
      `payments.${'x'.repeat(65)}`,
      3,
    ])
      expect(isWebhookSource(bad), String(bad)).toBe(false);
    expect(isWebhookSource(`payments.${'x'.repeat(64)}`)).toBe(true);
    expect(webhookOperation('payments.acme-pay')).toBe('webhook:payments.acme-pay');
    expect(() => webhookOperation('bad')).toThrow(TypeError);
  });
});

describe('receiveOnce (D6)', () => {
  test('a first delivery records the receipt with its body hash and runs the handler in the same transaction', async () => {
    const { tx, rows } = fakeStore();
    let seen: unknown;
    const outcome = await receiveOnce(tx, input, (handlerTx) => {
      seen = handlerTx;
      return Promise.resolve('effect');
    });
    expect(outcome).toEqual({ outcome: 'applied', result: 'effect' });
    expect(seen).toBe(tx);
    expect([...rows]).toEqual([['webhook:payments.acme-pay|evt_123', HASH_A]]);
  });

  test('the same id again runs nothing: a duplicate, telling a resend from a changed body', async () => {
    const { tx } = fakeStore();
    let runs = 0;
    const handler = () => {
      runs += 1;
      return Promise.resolve(runs);
    };
    await receiveOnce(tx, input, handler);
    expect(await receiveOnce(tx, input, handler)).toEqual({ outcome: 'duplicate', sameBody: true });
    expect(await receiveOnce(tx, { ...input, fingerprint: HASH_B }, handler)).toEqual({
      outcome: 'duplicate',
      sameBody: false,
    });
    expect(runs).toBe(1);
  });

  test('an unfinished delivery held by another request is WEBHOOK_DELIVERY_IN_PROGRESS at once, recording and running nothing', async () => {
    const { tx, rows, sent } = fakeStore({ locked: false });
    let runs = 0;
    const error = await receiveOnce(tx, input, () => {
      runs += 1;
      return Promise.resolve(1);
    }).catch((e: unknown) => e);
    expect(isAppError(error) && [error.code, error.status, error.retryable]).toEqual([
      'WEBHOOK_DELIVERY_IN_PROGRESS',
      409,
      true,
    ]);
    expect(runs).toBe(0);
    expect(rows.size).toBe(0);
    expect(sent).toEqual([READ_WEBHOOK_RECEIPT_SQL, TRY_WEBHOOK_LOCK_SQL]);
  });

  test('a committed receipt is answered before any lock', async () => {
    const { tx, sent } = fakeStore();
    await receiveOnce(tx, input, () => Promise.resolve(1));
    sent.length = 0;
    expect((await receiveOnce(tx, input, () => Promise.resolve(2))).outcome).toBe('duplicate');
    expect(sent).toEqual([READ_WEBHOOK_RECEIPT_SQL]);
  });

  test('ids are per source: another provider with the same id is a first delivery', async () => {
    const { tx } = fakeStore();
    await receiveOnce(tx, input, () => Promise.resolve(1));
    expect(
      (await receiveOnce(tx, { ...input, source: 'payments.other' }, () => Promise.resolve(2)))
        .outcome,
    ).toBe('applied');
  });

  test('a handler that throws releases its receipt, so the retry applies', async () => {
    const { tx, rows } = fakeStore();
    const failure = new Error('domain failed');
    await expect(receiveOnce(tx, input, () => Promise.reject(failure))).rejects.toBe(failure);
    expect(rows.size).toBe(0);
    expect((await receiveOnce(tx, input, () => Promise.resolve('ok'))).outcome).toBe('applied');
  });

  test('programming errors are TypeErrors before any statement', async () => {
    const { tx, sent } = fakeStore();
    const ok = () => Promise.resolve(1);
    for (const bad of [
      { ...input, source: 'nope' },
      { ...input, eventId: '' },
      { ...input, eventId: 'has space' },
      { ...input, eventId: 'x'.repeat(256) },
      { ...input, fingerprint: 'ABC' },
    ])
      await expect(receiveOnce(tx, bad, ok), JSON.stringify(bad)).rejects.toThrow(TypeError);
    await expect(receiveOnce({} as never, input, ok)).rejects.toThrow(TypeError);
    await expect(receiveOnce(tx, input, 'x' as never)).rejects.toThrow(TypeError);
    expect(sent).toEqual([]);
  });
});
