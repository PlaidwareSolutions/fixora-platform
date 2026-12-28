import { describe, expect, it } from 'vitest';

import { EMPTY_SCOPE, TRADE_TO_CHOOSE, scopeOf, scopeText, storedScopeText } from './scope';

const M = '10000000-0000-4000-8000-000000000001';

describe('the scope of a new version (FIX-MGMT-004 D-5)', () => {
  it('sends exactly one node of the shapes the route accepts', () => {
    expect(scopeOf(EMPTY_SCOPE)).toEqual({ ok: true, node: {} });
    expect(scopeOf({ ...EMPTY_SCOPE, kind: 'country', country: 'US' })).toEqual({
      ok: true,
      node: { country: 'US' },
    });
    expect(scopeOf({ ...EMPTY_SCOPE, kind: 'state', country: 'US', state: 'US-TX' })).toEqual({
      ok: true,
      node: { country: 'US', state: 'US-TX' },
    });
    expect(scopeOf({ ...EMPTY_SCOPE, kind: 'market', node: M })).toEqual({
      ok: true,
      node: { market: M },
    });
    expect(scopeOf({ ...EMPTY_SCOPE, kind: 'service_region', node: M })).toEqual({
      ok: true,
      node: { service_region: M },
    });
  });

  it('refuses what the domain refuses, in words', () => {
    expect(scopeOf({ ...EMPTY_SCOPE, kind: 'country', country: 'us' }).ok).toBe(false);
    expect(scopeOf({ ...EMPTY_SCOPE, kind: 'state', country: 'US', state: 'TX' }).ok).toBe(false);
    expect(scopeOf({ ...EMPTY_SCOPE, kind: 'state', country: 'US', state: 'CA-ON' }).ok).toBe(
      false,
    );
    expect(scopeOf({ ...EMPTY_SCOPE, kind: 'market' }).ok).toBe(false);
  });

  it('C-10: adds one trade to any place, and never reads an open choice as every trade', () => {
    expect(scopeOf({ ...EMPTY_SCOPE, trade: M })).toEqual({ ok: true, node: { trade: M } });
    expect(scopeOf({ ...EMPTY_SCOPE, kind: 'country', country: 'US', trade: M })).toEqual({
      ok: true,
      node: { country: 'US', trade: M },
    });
    expect(scopeOf({ ...EMPTY_SCOPE, trade: TRADE_TO_CHOOSE })).toEqual({
      ok: false,
      problem: 'Choose a trade, or every trade.',
    });
    expect(
      storedScopeText({ geography: { country: 'US' }, trade: M }, new Map([[M, 'Plumbing']])),
    ).toBe('country US, only for the trade Plumbing');
    expect(storedScopeText({ geography: {} })).toBe('Global (everywhere)');
  });

  it('shows a stored path with names where known', () => {
    expect(scopeText({})).toBe('Global (everywhere)');
    expect(scopeText({ country: 'US', market: M }, new Map([[M, 'Fixture market']]))).toBe(
      'country US, market Fixture market',
    );
  });
});
