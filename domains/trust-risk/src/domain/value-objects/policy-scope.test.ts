import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { MARKET_ID, REGION_ID } from './fixtures.test-support.js';
import {
  GEOGRAPHY_LEVELS,
  POLICY_SCOPE_INVALID_REASONS,
  PolicyScope,
  type PolicyScopeInvalidReason,
} from './policy-scope.js';

/** The `details.reason` of the POLICY_SCOPE_INVALID the input raises, failing the test otherwise. */
function refusal(input: unknown): { reason: unknown; serialised: string } {
  try {
    PolicyScope.create(input);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe('POLICY_SCOPE_INVALID');
    expect(Object.keys(appError.details ?? {})).toEqual(['reason']);
    return { reason: appError.details?.reason, serialised: JSON.stringify(appError) };
  }
  throw new Error('expected POLICY_SCOPE_INVALID');
}

const TX = { country: 'US', state: 'US-TX' };

describe('AC-07 (PE-2): the scope value object refuses a malformed path with POLICY_SCOPE_INVALID', () => {
  const cases: readonly (readonly [string, unknown, PolicyScopeInvalidReason])[] = [
    // missing ancestor
    ['a state without its country', { geography: { state: 'US-TX' } }, 'missing-ancestor'],
    [
      'a market without its state',
      { geography: { country: 'US', market: MARKET_ID } },
      'missing-ancestor',
    ],
    ['a market without state or country', { geography: { market: MARKET_ID } }, 'missing-ancestor'],
    [
      'a service region without its market',
      { geography: { ...TX, serviceRegion: REGION_ID } },
      'missing-ancestor',
    ],
    [
      'a null market under a service region',
      { geography: { ...TX, market: null, serviceRegion: REGION_ID } },
      'missing-ancestor',
    ],
    // malformed ISO 3166-1 country
    ['a lowercase country', { geography: { country: 'us' } }, 'malformed-country'],
    ['a three-letter country', { geography: { country: 'USA' } }, 'malformed-country'],
    ['a numeric country', { geography: { country: '840' } }, 'malformed-country'],
    ['an empty country', { geography: { country: '' } }, 'malformed-country'],
    ['a padded country', { geography: { country: ' US' } }, 'malformed-country'],
    ['a country that is not text', { geography: { country: 1 } }, 'malformed-country'],
    // malformed ISO 3166-2 state
    [
      'a state with no country prefix',
      { geography: { country: 'US', state: 'TX' } },
      'malformed-state',
    ],
    ['a lowercase state', { geography: { country: 'US', state: 'us-tx' } }, 'malformed-state'],
    [
      'a state with a four-character subdivision',
      { geography: { country: 'US', state: 'US-TEXA' } },
      'malformed-state',
    ],
    [
      'a state with an underscore',
      { geography: { country: 'US', state: 'US_TX' } },
      'malformed-state',
    ],
    [
      'a state that is not text',
      { geography: { country: 'US', state: ['US-TX'] } },
      'malformed-state',
    ],
    // a state outside its country
    [
      'a state of another country',
      { geography: { country: 'MX', state: 'US-TX' } },
      'state-outside-country',
    ],
    [
      'a state of a country sharing a letter',
      { geography: { country: 'UM', state: 'US-TX' } },
      'state-outside-country',
    ],
    // malformed identifiers
    [
      'a market that is not a uuid',
      { geography: { ...TX, market: 'houston' } },
      'malformed-identifier',
    ],
    [
      'a market uuid without hyphens',
      { geography: { ...TX, market: MARKET_ID.replaceAll('-', '') } },
      'malformed-identifier',
    ],
    [
      'a service region that is not a uuid',
      { geography: { ...TX, market: MARKET_ID, serviceRegion: 'sw-houston' } },
      'malformed-identifier',
    ],
    ['an empty market', { geography: { ...TX, market: '' } }, 'malformed-identifier'],
    // a trade is a Marketplace & Supply id, never a code
    ['a malformed trade node', { geography: TX, trade: 'plumbing' }, 'malformed-identifier'],
    ['a trade object', { trade: { id: MARKET_ID } }, 'malformed-identifier'],
    // unknown level or shape
    ['a county level', { geography: { ...TX, county: 'Harris' } }, 'unknown-level'],
    ['a city level', { geography: { ...TX, city: 'Houston' } }, 'unknown-level'],
    ['an unknown dimension', { geography: TX, channel: 'web' }, 'unknown-level'],
    ['a flat scope without dimensions', { country: 'US' }, 'unknown-level'],
    ['a geography that is not an object', { geography: 'US' }, 'unknown-level'],
    ['a geography array', { geography: ['US'] }, 'unknown-level'],
    ['a scope that is not an object', 'US-TX', 'unknown-level'],
    ['an array scope', [TX], 'unknown-level'],
    ['a null scope', null, 'unknown-level'],
  ];

  test.each(cases)('%s is refused', (_name, input, reason) => {
    const { reason: actual, serialised } = refusal(input);
    expect(actual).toBe(reason);
    // no input value is echoed
    for (const value of ['Harris', 'Houston', 'houston', 'plumbing', 'sw-houston', MARKET_ID]) {
      expect(serialised).not.toContain(value);
    }
  });

  test('the table covers every reason of the closed set but the one that depends on the policy', () => {
    // `trade-not-supported` is raised by CreatePolicyVersion, which knows the policy (C-10)
    expect(new Set([...cases.map(([, , reason]) => reason), 'trade-not-supported'])).toEqual(
      new Set(POLICY_SCOPE_INVALID_REASONS),
    );
    expect(Object.isFrozen(POLICY_SCOPE_INVALID_REASONS)).toBe(true);
  });

  test('several faults report the first in a fixed order: shape, format, ancestors, prefix', () => {
    expect(refusal({ geography: { county: 'x' }, trade: MARKET_ID }).reason).toBe('unknown-level');
    expect(refusal({ geography: { country: 'us' }, trade: 'x' }).reason).toBe('malformed-country');
    expect(refusal({ geography: { state: 'tx' } }).reason).toBe('malformed-state');
    expect(
      refusal({ geography: { country: 'MX', state: 'US-TX', serviceRegion: REGION_ID } }).reason,
    ).toBe('missing-ancestor');
  });
});

describe('C-10 (PE-2 as amended): one trade beside any geography', () => {
  test.each([
    ['everywhere', {}],
    ['a state', { geography: TX }],
    ['a market', { geography: { ...TX, market: MARKET_ID } }],
  ])('%s', (_name, geography) => {
    const scope = PolicyScope.create({ ...geography, trade: REGION_ID.toUpperCase() });
    expect(scope.trade).toBe(REGION_ID.toLowerCase());
    expect(Object.isFrozen(scope)).toBe(true);
    expect(PolicyScope.create(scope)).toEqual(scope);
    // the same place for every trade, or for another one, is another scope
    expect(PolicyScope.sameScope(scope, PolicyScope.create(geography))).toBe(false);
    expect(
      PolicyScope.sameScope(scope, PolicyScope.create({ ...geography, trade: MARKET_ID })),
    ).toBe(false);
    expect(PolicyScope.sameScope(scope, PolicyScope.create(scope))).toBe(true);
  });
});

describe('AC-07 and AC-06: a valid scope at each depth passes with its full path', () => {
  const valid: readonly (readonly [string, unknown, readonly string[]])[] = [
    ['the Global scope', {}, []],
    ['the Global scope with an empty geography', { geography: {} }, []],
    [
      'the Global scope with null levels and trade',
      { geography: { country: null }, trade: null },
      [],
    ],
    ['a country', { geography: { country: 'US' } }, ['country']],
    ['a state', { geography: TX }, ['country', 'state']],
    [
      'a state with a numeric subdivision',
      { geography: { country: 'FR', state: 'FR-75' } },
      ['country', 'state'],
    ],
    ['a market', { geography: { ...TX, market: MARKET_ID } }, ['country', 'state', 'market']],
    [
      'a service region',
      { geography: { ...TX, market: MARKET_ID, serviceRegion: REGION_ID } },
      ['country', 'state', 'market', 'serviceRegion'],
    ],
  ];

  test.each(valid)('%s', (_name, input, levels) => {
    const scope = PolicyScope.create(input);
    expect(Object.isFrozen(scope)).toBe(true);
    expect(Object.isFrozen(scope.geography)).toBe(true);
    expect(scope).not.toHaveProperty('trade');
    const path = PolicyScope.geographyPath(scope);
    expect(path.map((node) => node.level)).toEqual(levels);
    expect(PolicyScope.deepestNode(scope)?.level).toBe(levels.at(-1));
    // create is idempotent: a scope is its own valid input
    expect(PolicyScope.create(scope)).toEqual(scope);
  });

  test('the path holds each ancestor and ends at the deepest node', () => {
    const scope = PolicyScope.create({
      geography: { ...TX, market: MARKET_ID, serviceRegion: REGION_ID },
    });
    expect(PolicyScope.geographyPath(scope)).toEqual([
      { level: 'country', id: 'US' },
      { level: 'state', id: 'US-TX' },
      { level: 'market', id: MARKET_ID },
      { level: 'serviceRegion', id: REGION_ID },
    ]);
    expect(PolicyScope.deepestNode(PolicyScope.GLOBAL)).toBeUndefined();
    expect(GEOGRAPHY_LEVELS).toEqual(['country', 'state', 'market', 'serviceRegion']);
  });

  test('identifiers are stored lower-cased, so equal scopes compare equal', () => {
    const upper = PolicyScope.create({ geography: { ...TX, market: MARKET_ID.toUpperCase() } });
    const lower = PolicyScope.create({ geography: { ...TX, market: MARKET_ID } });
    expect(upper.geography.market).toBe(MARKET_ID);
    expect(PolicyScope.sameScope(upper, lower)).toBe(true);
  });

  test('sameScope is exact: an ancestor is not the same scope as its descendant', () => {
    const state = PolicyScope.create({ geography: TX });
    const market = PolicyScope.create({ geography: { ...TX, market: MARKET_ID } });
    expect(PolicyScope.sameScope(state, market)).toBe(false);
    expect(PolicyScope.sameScope(PolicyScope.GLOBAL, PolicyScope.create({}))).toBe(true);
  });

  test('the input object is never kept: a later change to it does not change the scope', () => {
    const geography: { country: string; state?: string } = { country: 'US' };
    const scope = PolicyScope.create({ geography });
    geography.state = 'US-TX';
    expect(scope.geography).toEqual({ country: 'US' });
  });
});
