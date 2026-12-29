import { describe, expect, test } from 'vitest';

import {
  type PricedVersion,
  amountText,
  nodeOf,
  parseAmount,
  priceValues,
  priceView,
  rowKey,
  rowsOf,
} from './price-list';

const NOW = Date.parse('2026-12-29T12:00:00.000Z');
const PAST = '2026-12-01T00:00:00.000Z';
const FUTURE = '2027-01-15T00:00:00.000Z';
const [PLUMBING, HVAC, OLD] = ['trade-1', 'trade-2', 'trade-3'];
const TRADES = [
  { id: PLUMBING, label: 'Plumbing', active: true },
  { id: HVAC, label: 'Heating and cooling', active: true },
  { id: OLD, label: 'Roofing', active: false },
];
const HOUSTON = { country: 'US', state: 'US-TX', market: 'market-1' };
const PLACES = new Map([['market-1', 'Houston']]);

function version(number: number, over: Partial<PricedVersion> = {}): PricedVersion {
  const state = over.state ?? 'ACTIVE';
  const active = state === 'ACTIVE' || state === 'RETIRED';
  return {
    policy_version_id: `id-${String(number)}`,
    policy_version: `v${String(number)}`,
    state,
    version: 1,
    scope: { geography: {}, trade: PLUMBING },
    effective_from: active ? PAST : null,
    effective_to: null,
    state_changed_at: PAST,
    activated_at: active ? PAST : null,
    retired_at: state === 'RETIRED' ? PAST : null,
    values: { minimumAmountMinor: 9_500, currency: 'USD', placeholder: true },
    ...over,
  };
}
const rows = (...versions: PricedVersion[]) => rowsOf(versions, TRADES, PLACES, NOW);

describe('amounts (FIX-MGMT-008; ADR-0018 M-17)', () => {
  test('dollars are read exactly, as whole cents', () => {
    for (const [typed, minor, text] of [
      ['95', 9_500, '$95.00'],
      ['$95.5', 9_550, '$95.50'],
      [' 1,250.05 ', 125_005, '$1,250.05'],
      ['0.01', 1, '$0.01'],
    ] as const) {
      expect(parseAmount(typed)).toEqual({ ok: true, minor, currency: 'USD', text });
    }
  });

  test('zero, a minus, too many digits and other text are refused before anything is sent', () => {
    for (const typed of [
      '',
      '0',
      '0.00',
      '-95',
      '95.005',
      '1,25',
      '9e3',
      'ninety',
      '9'.repeat(40),
    ]) {
      expect(parseAmount(typed).ok, typed).toBe(false);
    }
    expect(parseAmount('0')).toEqual({ ok: false, problem: 'Enter more than $0.' });
  });

  test('every price entered here is marked as an example', () => {
    const amount = parseAmount('110');
    if (!amount.ok) throw new Error('not read');
    expect(priceValues(amount)).toEqual({
      minimumAmountMinor: 11_000,
      currency: 'USD',
      placeholder: true,
    });
  });

  test('a stored value that is no amount is said, never guessed', () => {
    expect(amountText(1_234_567_890, 'USD')).toBe('$12,345,678.90');
    expect(priceView({ minimumAmountMinor: 9_500, currency: 'USD', placeholder: false })).toEqual({
      text: '$95.00',
      typed: '95.00',
      placeholder: false,
    });
    const waits = { kind: 'unresolved', decision: 'OD-W6-05' };
    expect(priceView({ minimumAmountMinor: waits, currency: 'USD' }).text).toBe('Not decided yet');
    for (const bad of [{}, { minimumAmountMinor: 0, currency: 'USD' }, { minimumAmountMinor: 5 }]) {
      expect(priceView(bad)).toEqual({ text: 'Not a usable amount', placeholder: true });
    }
  });
});

describe('rows (FIX-MGMT-008)', () => {
  test('each active trade has a row, also without a price; a retired one only while it has one', () => {
    expect(rows().map((r) => [r.trade, r.place, r.next, r.current])).toEqual([
      ['Heating and cooling', 'Everywhere', 'set', undefined],
      ['Plumbing', 'Everywhere', 'set', undefined],
    ]);
    const old = version(1, { scope: { geography: {}, trade: OLD } });
    expect(rows(old).map((r) => r.trade)).toContain('Roofing (no longer offered)');
  });

  test('the price in use, the newest one that waits and the next step', () => {
    const inUse = version(1);
    for (const [state, next] of [
      ['DRAFT', 'ready'],
      ['VALIDATED', 'approve'],
      ['APPROVED', 'start'],
    ] as const) {
      const row = rows(inUse, version(2, { state: 'DRAFT' }), version(10, { state })).find(
        (r) => r.node.trade === PLUMBING,
      );
      expect(row?.current).toBe(inUse);
      expect(row?.pending.map((v) => v.policy_version)).toEqual(['v10', 'v2']);
      expect(row?.next).toBe(next);
    }
  });

  test('a price that starts later is not the price now; one that ended can be gone back to', () => {
    const ended = version(1, { effective_to: PAST.replace('-01T', '-02T') });
    const row = rows(ended, version(2, { effective_from: FUTURE })).find(
      (r) => r.node.trade === PLUMBING,
    );
    expect(row?.current).toBeUndefined();
    expect(row?.upcoming?.policy_version).toBe('v2');
    expect(row?.next).toBe('wait');
    expect(row?.earlier).toEqual([ended]);
  });

  test('a place has its own row under its name; a thrown away draft makes none; every trade is last', () => {
    const thrown = version(3, {
      state: 'RETIRED',
      activated_at: null,
      scope: { geography: { country: 'US' }, trade: HVAC },
    });
    const list = rows(
      version(1, { scope: { geography: {} } }),
      version(2, { scope: { geography: HOUSTON, trade: PLUMBING } }),
      version(4),
      thrown,
    );
    expect(list.map((r) => [r.trade, r.place])).toEqual([
      ['Heating and cooling', 'Everywhere'],
      ['Plumbing', 'Everywhere'],
      ['Plumbing', 'Houston'],
      ['Every trade', 'Everywhere'],
    ]);
  });

  test('where a row has no price of its own, the wider one that counts is named with its row', () => {
    const everyTrade = version(1, { scope: { geography: {} } });
    const [hvac, plumbing, every] = rows(everyTrade);
    for (const row of [hvac, plumbing]) {
      expect(row?.current).toBeUndefined();
      expect(row?.wider).toEqual({ version: everyTrade, from: 'Every trade' });
    }
    expect(every?.wider).toBeUndefined();

    // its own trade counts before every trade, and a price that waits or starts later does not count
    const everywhere = version(2);
    const houston = version(3, {
      state: 'DRAFT',
      scope: { geography: HOUSTON, trade: PLUMBING },
    });
    const list = rows(everyTrade, everywhere, houston, version(4, { effective_from: FUTURE }));
    expect(list.find((r) => r.place === 'Houston')?.wider).toEqual({
      version: everywhere,
      from: 'Plumbing, Everywhere',
    });
    expect(rows(version(5, { effective_from: FUTURE, scope: { geography: {} } }))[0]?.wider).toBe(
      undefined,
    );
  });

  test('a trade priced in one place only still has its row for everywhere, with no price', () => {
    const list = rows(version(1, { scope: { geography: HOUSTON, trade: PLUMBING } }));
    expect(
      list.map((r) => [r.trade, r.place, r.current?.policy_version, r.wider?.from, r.next]),
    ).toEqual([
      ['Heating and cooling', 'Everywhere', undefined, undefined, 'set'],
      ['Plumbing', 'Everywhere', undefined, undefined, 'set'],
      ['Plumbing', 'Houston', 'v1', undefined, 'set'],
    ]);
  });

  test('a stored scope and the one about to be sent name the same row', () => {
    const stored = nodeOf({ geography: HOUSTON, trade: PLUMBING });
    expect(stored).toEqual({ market: 'market-1', trade: PLUMBING });
    expect(rowKey(stored)).toBe(rowKey({ trade: PLUMBING, market: 'market-1' }));
    expect(rowKey(stored)).not.toBe(rowKey({ trade: PLUMBING }));
  });
});
