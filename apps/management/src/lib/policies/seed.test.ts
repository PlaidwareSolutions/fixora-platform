import { describe, expect, it } from 'vitest';

import { scopeOf } from './scope';
import { fieldOf, scopeFieldsOf, seedFromVersion } from './seed';
import { valueOf, valuesOf } from './values';

const MARKET = '10000000-0000-4000-8000-000000000001';
const REGION = '20000000-0000-4000-8000-000000000001';
const OFFERED = { markets: new Set([MARKET]), regions: new Set([REGION]) };
const NONE = { markets: new Set<string>(), regions: new Set<string>() };

/** A draft authored from an earlier version (FIX-MGMT-014 D-5; OD-W8-22 A). */
describe('fieldOf', () => {
  it('fills each kind so the field reads back the same value', () => {
    const cases = [
      ['integer', 48],
      ['integer', -3],
      ['number', 2.5],
      ['number', 0],
      ['boolean', true],
      ['boolean', false],
      ['string', 'STANDARD'],
      ['string-list', ['A', 'B C']],
      ['string', { kind: 'unresolved', decision: 'FD-09' }],
    ] as const;
    for (const [kind, value] of cases) {
      const field = fieldOf(kind, value);
      expect(field, `${kind} ${JSON.stringify(value)}`).toBeDefined();
      expect(field && valueOf(kind, field)).toEqual({ ok: true, value });
    }
  });

  it('copies nothing a field cannot hold exactly', () => {
    const cases = [
      ['integer', 2.5],
      ['integer', 2 ** 60],
      ['number', 1e21],
      ['number', '4'],
      ['boolean', 'true'],
      ['string', ''],
      ['string', 'two\nlines'],
      ['string', 'x'.repeat(1001)],
      ['string-list', ['A', '']],
      ['string-list', ['A\nB']],
      ['string-list', 'A'],
      ['string', { kind: 'unresolved', decision: 'not a reference' }],
      ['string', { kind: 'other' }],
      ['integer', null],
    ] as const;
    for (const [kind, value] of cases) {
      expect(fieldOf(kind, value), `${kind} ${JSON.stringify(value)}`).toBeUndefined();
    }
  });
});

describe('scopeFieldsOf', () => {
  it('takes the deepest node of the stored path', () => {
    expect(scopeFieldsOf({}, OFFERED).scope.kind).toBe('global');
    expect(scopeOf(scopeFieldsOf({ country: 'US' }, OFFERED).scope)).toEqual({
      ok: true,
      node: { country: 'US' },
    });
    expect(scopeOf(scopeFieldsOf({ country: 'US', state: 'US-TX' }, OFFERED).scope)).toEqual({
      ok: true,
      node: { country: 'US', state: 'US-TX' },
    });
    expect(
      scopeOf(scopeFieldsOf({ country: 'US', state: 'US-TX', market: MARKET }, OFFERED).scope),
    ).toEqual({ ok: true, node: { market: MARKET } });
    expect(
      scopeOf(scopeFieldsOf({ market: MARKET, service_region: REGION }, OFFERED).scope),
    ).toEqual({ ok: true, node: { service_region: REGION } });
  });

  it('leaves a market or region that is not offered to choose, never widening the scope', () => {
    const seeded = scopeFieldsOf({ market: MARKET }, NONE);
    expect(seeded.toChoose).toBe(true);
    expect(seeded.scope.kind).toBe('market');
    expect(scopeOf(seeded.scope).ok).toBe(false);
    expect(scopeFieldsOf({ service_region: REGION }, NONE).scope.kind).toBe('service_region');
  });
});

describe('seedFromVersion', () => {
  it('fills every declared parameter it can, names the rest, and leaves out what is no longer declared', () => {
    const seed = seedFromVersion(
      { hours: 'integer', enabled: 'boolean', label: 'string', added: 'string' },
      {
        values: { hours: 48, enabled: true, label: 'two\nlines', retired: 1 },
        scope: { geography: { country: 'US' } },
      },
      OFFERED,
    );
    expect(seed.notCopied).toEqual(['label', 'added']);
    expect(seed.dropped).toEqual(['retired']);
    expect(seed.scopeToChoose).toBe(false);
    expect(valuesOf({ hours: 'integer', enabled: 'boolean' }, seed.fields)).toEqual({
      hours: 48,
      enabled: true,
    });
    expect(seed.fields.label).toEqual({ mode: 'value', text: '', decision: '' });
  });

  it('C-10: copies a trade that is offered, and leaves any other to choose', () => {
    const version = { values: {}, scope: { geography: {}, trade: MARKET } };
    const offered = seedFromVersion({}, version, { ...OFFERED, trades: new Set([MARKET]) });
    expect([offered.scope.trade, offered.tradeToChoose]).toEqual([MARKET, false]);
    for (const trades of [undefined, new Set<string>()]) {
      const seed = seedFromVersion({}, version, {
        ...OFFERED,
        ...(trades === undefined ? {} : { trades }),
      });
      expect(seed.tradeToChoose).toBe(true);
      expect(scopeOf(seed.scope).ok).toBe(false);
    }
  });

  it('does not read an inherited name as a stored value', () => {
    const seed = seedFromVersion(
      { toString: 'string' as const },
      { values: {}, scope: { geography: {} } },
      OFFERED,
    );
    expect(seed.notCopied).toEqual(['toString']);
  });
});
