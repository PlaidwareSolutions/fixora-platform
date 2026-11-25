import { MAX_AMOUNT_MINOR, money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type ScopePrice, scopePrice } from '../../domain/value-objects/price.js';
import { scopeChangeRepository } from './scope-change-repository.js';
import {
  at,
  constraintOf,
  createWorkOrder,
  createWorkOrderWithScope,
  newId,
  refusal,
  rejection,
  useTestDatabase,
} from './service.test-support.js';
import { workOrderRepository as repo } from './work-order-repository.js';

/**
 * FIX-SVC-006 against a real PostgreSQL (migration `_service-scope-price.sql`; D-1, D-3, D-5;
 * ADR-0018 M-4 to M-6, M-8): the price of a scope version is written with the version, read back
 * exactly, and can never change: the database refuses every update, delete and truncate, a price or
 * a line on a version already confirmed or proposed, lines that do not sum to the total, a price with
 * no line, a second line of one kind and every amount or currency ADR-0018 does not allow.
 */
const price = (...lines: readonly (readonly ['LABOR' | 'MATERIALS', bigint])[]): ScopePrice => {
  const total = lines.reduce((sum, [, minor]) => sum + minor, 0n);
  const outcome = scopePrice(
    lines.map(([kind, minor]) => ({ kind, amount: money(minor, 'USD') })),
    money(total, 'USD'),
  );
  if (!outcome.ok) throw new Error(`fixture price refused: ${outcome.fields.join(',')}`);
  return outcome.price;
};

const current = async (tx: Transaction, id: string): Promise<number> =>
  (await repo.loadWorkOrder(tx, id))?.version ?? 1;

describe('FIX-SVC-006: the technician-confirmed price of a scope version', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const direct = (sql: string, params: readonly unknown[] = []) =>
    refusal(inTx((tx) => tx.query(sql, params as never[])));

  /** A work order with a first version appended WITH the given price (open: not yet confirmed). */
  const pricedVersion = (p: ScopePrice) =>
    inTx(async (tx) => {
      const workOrder = await createWorkOrder(tx);
      const { scopeVersion } = await repo.appendScopeVersion(tx, workOrder.id, workOrder.version, {
        basedOnScopeVersionId: null,
        workDescription: 'Replace the condenser fan motor.',
        authoredByTechnicianId: workOrder.technicianId,
        price: p,
      });
      return { workOrder, scopeVersion };
    });

  test('written with the version and read back exactly through both reads, lines in kind order', async () => {
    const p = price(['MATERIALS', 4550n], ['LABOR', 8000n]);
    const { workOrder, scopeVersion } = await pricedVersion(p);
    expect(scopeVersion.price).toBe(p);
    const loaded = await inTx((tx) => repo.loadScopeVersion(tx, scopeVersion.id));
    const listed = await inTx((tx) => repo.listScopeVersions(tx, workOrder.id));
    for (const read of [loaded?.price, listed[0]?.price]) {
      expect(read?.total).toEqual(money(12550n, 'USD'));
      expect(read?.lines.map((l) => [l.kind, l.amount.amountMinor, l.amount.currency])).toEqual([
        ['LABOR', 8000n, 'USD'],
        ['MATERIALS', 4550n, 'USD'],
      ]);
    }
  });

  test('the largest representable amount survives the round trip exactly (ADR-0018 M-6, M-8)', async () => {
    const { scopeVersion } = await pricedVersion(price(['LABOR', MAX_AMOUNT_MINOR]));
    const loaded = await inTx((tx) => repo.loadScopeVersion(tx, scopeVersion.id));
    expect(loaded?.price?.total.amountMinor).toBe(MAX_AMOUNT_MINOR);
    expect(loaded?.price?.lines[0]?.amount.amountMinor).toBe(MAX_AMOUNT_MINOR);
  });

  test('a version recorded without a price reads price null (rows from before this migration)', async () => {
    const { scope } = await inTx((tx) => createWorkOrderWithScope(tx));
    expect((await inTx((tx) => repo.loadScopeVersion(tx, scope.id)))?.price).toBeNull();
  });

  test('the repository refuses a price the price rules did not build', async () => {
    const workOrder = await inTx((tx) => createWorkOrder(tx));
    const error = await rejection(
      inTx((tx) =>
        repo.appendScopeVersion(tx, workOrder.id, workOrder.version, {
          basedOnScopeVersionId: null,
          workDescription: 'x',
          authoredByTechnicianId: workOrder.technicianId,
          price: { total: money(1n, 'USD'), lines: [] },
        }),
      ),
    );
    expect(error).toBeInstanceOf(TypeError);
    expect(await inTx((tx) => repo.listScopeVersions(tx, workOrder.id))).toEqual([]);
  });

  test('UPDATE, DELETE and TRUNCATE are refused on both tables, each by its own trigger', async () => {
    const { scopeVersion } = await pricedVersion(price(['LABOR', 100n]));
    for (const table of ['scope_version_prices', 'scope_version_price_lines']) {
      const refused = { code: 'DATABASE_CONSTRAINT_VIOLATION', constraint: `${table}_append_only` };
      const where = 'WHERE scope_version_id = $1';
      expect(
        await direct(
          `UPDATE service.${table} SET amount_minor = 1 ${where}`.replace(
            'amount_minor',
            table === 'scope_version_prices' ? 'total_minor' : 'amount_minor',
          ),
          [scopeVersion.id],
        ),
        `${table} UPDATE`,
      ).toEqual(refused);
      expect(await direct(`DELETE FROM service.${table} ${where}`, [scopeVersion.id])).toEqual(
        refused,
      );
      expect(await direct(`TRUNCATE service.${table} CASCADE`)).toEqual(refused);
    }
  });

  test('no price or line can be added to a version once it is confirmed or proposed', async () => {
    // confirmed: the first version, then its confirmation; afterwards a price and a line are refused
    const { workOrder, scope } = await inTx((tx) => createWorkOrderWithScope(tx));
    await inTx(async (tx) =>
      repo.confirmScopeVersion(tx, workOrder.id, await current(tx, workOrder.id), {
        scopeVersionId: scope.id,
        confirmedByTechnicianId: workOrder.technicianId,
        confirmedAt: at,
      }),
    );
    expect(
      await direct(
        `INSERT INTO service.scope_version_prices (scope_version_id, work_order_id, total_minor, currency)
         VALUES ($1, $2, 100, 'USD')`,
        [scope.id, workOrder.id],
      ),
    ).toMatchObject({ constraint: 'scope_version_prices_version_open' });

    // a priced, confirmed version cannot grow a second line
    const priced = await pricedVersion(price(['LABOR', 100n]));
    await inTx(async (tx) =>
      repo.confirmScopeVersion(tx, priced.workOrder.id, await current(tx, priced.workOrder.id), {
        scopeVersionId: priced.scopeVersion.id,
        confirmedByTechnicianId: priced.workOrder.technicianId,
        confirmedAt: at,
      }),
    );
    expect(
      await direct(
        `INSERT INTO service.scope_version_price_lines (scope_version_id, line_kind, amount_minor, currency)
         VALUES ($1, 'MATERIALS', 50, 'USD')`,
        [priced.scopeVersion.id],
      ),
    ).toMatchObject({ constraint: 'scope_version_prices_version_open' });

    // proposed: v2 put to the homeowner by a scope change
    const v2 = await inTx(async (tx) => {
      const appended = await repo.appendScopeVersion(
        tx,
        priced.workOrder.id,
        await current(tx, priced.workOrder.id),
        {
          basedOnScopeVersionId: priced.scopeVersion.id,
          workDescription: 'Also replace the capacitor.',
          authoredByTechnicianId: priced.workOrder.technicianId,
        },
      );
      await scopeChangeRepository.createScopeChange(tx, {
        id: newId(),
        workOrderId: priced.workOrder.id,
        baseScopeVersionId: priced.scopeVersion.id,
        proposedScopeVersionId: appended.scopeVersion.id,
        requestedByTechnicianId: priced.workOrder.technicianId,
        requestedAt: at,
      });
      return appended.scopeVersion;
    });
    expect(
      await direct(
        `INSERT INTO service.scope_version_prices (scope_version_id, work_order_id, total_minor, currency)
         VALUES ($1, $2, 100, 'USD')`,
        [v2.id, priced.workOrder.id],
      ),
    ).toMatchObject({ constraint: 'scope_version_prices_version_open' });
  });

  /** Header and lines in one transaction; the deferred sum check runs at commit. */
  const raw = (
    scopeVersionId: string,
    workOrderId: string,
    total: string,
    lines: readonly (readonly [string, string, string?])[],
    currency = 'USD',
  ) =>
    rejection(
      inTx(async (tx) => {
        await tx.query(
          `INSERT INTO service.scope_version_prices (scope_version_id, work_order_id, total_minor, currency)
           VALUES ($1, $2, $3::bigint, $4)`,
          [scopeVersionId, workOrderId, total, currency],
        );
        for (const [kind, amount, lineCurrency] of lines) {
          await tx.query(
            `INSERT INTO service.scope_version_price_lines (scope_version_id, line_kind, amount_minor, currency)
             VALUES ($1, $2, $3::bigint, $4)`,
            [scopeVersionId, kind, amount, lineCurrency ?? currency],
          );
        }
      }),
    );
  const openVersion = () => inTx((tx) => createWorkOrderWithScope(tx));

  test('lines that do not sum exactly to the total, or no line at all, are refused at commit', async () => {
    for (const lines of [
      [['LABOR', '100']],
      [
        ['LABOR', '60'],
        ['MATERIALS', '39'],
      ],
      [],
    ] as const) {
      const { workOrder, scope } = await openVersion();
      const error = await raw(scope.id, workOrder.id, '101', lines);
      expect(constraintOf(error), JSON.stringify(lines)).toBe('scope_version_prices_sum_check');
      expect((await inTx((tx) => repo.loadScopeVersion(tx, scope.id)))?.price).toBeNull();
    }
  });

  test('every amount and currency ADR-0018 does not allow is refused by a named constraint', async () => {
    const cases: readonly (readonly [
      string,
      readonly (readonly [string, string, string?])[],
      string,
      string,
    ])[] = [
      ['0', [['LABOR', '0']], 'USD', 'scope_version_prices_total_minor_check'],
      ['-5', [['LABOR', '-5']], 'USD', 'scope_version_prices_total_minor_check'],
      [
        '9007199254740992',
        [['LABOR', '9007199254740992']],
        'USD',
        'scope_version_prices_total_minor_check',
      ],
      ['100', [['LABOR', '100']], 'usd', 'scope_version_prices_currency_check'],
      ['100', [['LABOR', '100']], 'EUR', 'scope_version_prices_currency_supported'],
      ['100', [['LABOR', '100', 'usd']], 'USD', 'scope_version_price_lines_currency_check'],
      ['100', [['LABOR', '100', 'EUR']], 'USD', 'scope_version_price_lines_currency_supported'],
      [
        '100',
        [
          ['LABOR', '0'],
          ['MATERIALS', '100'],
        ],
        'USD',
        'scope_version_price_lines_amount_minor_check',
      ],
      ['100', [['FEE', '100']], 'USD', 'scope_version_price_lines_line_kind_check'],
      ['100', [['TAX', '100']], 'USD', 'scope_version_price_lines_line_kind_check'],
      [
        '100',
        [
          ['LABOR', '50'],
          ['LABOR', '50'],
        ],
        'USD',
        'scope_version_price_lines_kind_key',
      ],
    ];
    for (const [total, lines, currency, constraint] of cases) {
      const { workOrder, scope } = await openVersion();
      const error = await raw(scope.id, workOrder.id, total, lines, currency);
      expect(constraintOf(error), constraint).toBe(constraint);
    }
  });

  test("a price names a version of its own work order; a line names its price's currency", async () => {
    const a = await openVersion();
    const b = await openVersion();
    expect(constraintOf(await raw(a.scope.id, b.workOrder.id, '100', [['LABOR', '100']]))).toBe(
      'scope_version_prices_scope_version_fkey',
    );
    expect(
      constraintOf(
        await rejection(
          inTx((tx) =>
            tx.query(
              `INSERT INTO service.scope_version_price_lines (scope_version_id, line_kind, amount_minor, currency)
               VALUES ($1, 'LABOR', 100, 'USD')`,
              [a.scope.id],
            ),
          ),
        ),
      ),
    ).toBe('scope_version_price_lines_price_fkey');
  });
});
