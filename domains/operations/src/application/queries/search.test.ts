import type { AuditEventInput } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import type { OperationsRuntime } from '../commands/runtime.js';
import {
  type SearchHit,
  type SearchService,
  classifySearchKey,
  lookUp,
  readSearchText,
  recordSearch,
} from './search.js';

/** FIX-OPSW-003 D-2 to D-6: the server decides the key; the audit row never holds the text. */

const ID = '3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const USER = '11111111-2222-4333-8444-555555555555';
const tx = {} as Transaction;

function refusal(work: () => unknown): unknown {
  try {
    work();
  } catch (failure) {
    if (failure instanceof AppError) return { code: failure.code, details: failure.details };
    throw failure;
  }
  throw new Error('not refused');
}

async function refusalOf(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (failure) {
    if (failure instanceof AppError) return { code: failure.code, details: failure.details };
    throw failure;
  }
  throw new Error('not refused');
}

describe('FIX-OPSW-003 D-2: the key is decided by the server', () => {
  test('a uuid in any case is an identifier, lowercased', () => {
    expect(classifySearchKey(ID.toUpperCase())).toEqual({ kind: 'identifier', value: ID });
  });

  test('an exact address is an email, kept as written for the owning domain to normalise', () => {
    expect(classifySearchKey('Pat.Lee@example.com')).toEqual({
      kind: 'email',
      value: 'Pat.Lee@example.com',
    });
  });

  test.each([
    'Pat Lee',
    '12 Main Street, Springfield',
    '+1 555 0100',
    ID.slice(0, 8),
    'pat@',
    'pat@example',
    '@example.com',
    'pat lee@example.com',
    // review S-1: a control character Identity would refuse
    'a\u007f@x.io',
    'a\u0001b@x.io',
  ])('anything else is refused unsupported: %s', (text) => {
    expect(refusal(() => classifySearchKey(text))).toEqual({
      code: 'OPERATIONS_SEARCH_KEY_REFUSED',
      details: { key: 'unsupported' },
    });
  });

  test('the body is { query } of 1 to 254 characters once trimmed; anything else is a malformed request', () => {
    expect(readSearchText({ query: `  ${ID}  ` })).toBe(ID);
    for (const body of [
      undefined,
      null,
      'text',
      {},
      { query: 1 },
      { query: '   ' },
      { query: 'x'.repeat(255) },
      { query: ID, kind: 'CUSTOMER' },
    ]) {
      expect(
        refusal(() => readSearchText(body)),
        JSON.stringify(body),
      ).toMatchObject({
        code: 'OPERATIONS_REQUEST_INVALID',
      });
    }
  });
});

describe('FIX-OPSW-003 D-3, D-6: the port and the audit row', () => {
  const hit = (kind: SearchHit['kind'], status = 'OPEN'): SearchHit => ({
    kind,
    id: ID,
    status,
    serviceRequestId: null,
  });

  test('an identifier asks byIdentifier; an email asks byEmail; null from byEmail is email_not_permitted', async () => {
    const asked: string[] = [];
    const service: SearchService = {
      byIdentifier: (id) => {
        asked.push(`id:${id}`);
        return Promise.resolve([hit('OPS_CASE')]);
      },
      byEmail: (email) => {
        asked.push(`email:${email}`);
        return Promise.resolve(null);
      },
    };
    expect(await lookUp(service, { kind: 'identifier', value: ID })).toHaveLength(1);
    expect(await refusalOf(() => lookUp(service, { kind: 'email', value: 'a@b.co' }))).toEqual({
      code: 'OPERATIONS_SEARCH_KEY_REFUSED',
      details: { key: 'email_not_permitted' },
    });
    expect(asked).toEqual([`id:${ID}`, 'email:a@b.co']);
  });

  test('one audit row names the key kind and the hits per kind, never the text; the answer is identifiers and status', async () => {
    const rows: AuditEventInput[] = [];
    const runtime = {
      audit: (_tx: Transaction, input: AuditEventInput) => {
        rows.push(input);
        return Promise.resolve(undefined);
      },
    } as unknown as OperationsRuntime;
    const answer = await recordSearch(
      runtime,
      tx,
      { type: 'user', userId: USER },
      { kind: 'email', value: 'needle-pat@example.com' },
      [hit('CUSTOMER', 'ACTIVE'), { ...hit('WORK_ORDER'), serviceRequestId: ID }],
    );
    expect(answer).toEqual({
      key: 'email',
      results: [
        { kind: 'CUSTOMER', id: ID, status: 'ACTIVE', service_request_id: null },
        { kind: 'WORK_ORDER', id: ID, status: 'OPEN', service_request_id: ID },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      actor: { type: 'user', id: USER },
      action: 'operations.search.performed',
      after: {
        key_kind: 'email',
        result_count: 2,
        ops_case_count: 0,
        customer_count: 1,
        work_order_count: 1,
        payment_count: 0,
      },
    });
    expect(JSON.stringify(rows)).not.toContain('needle');
  });
});
