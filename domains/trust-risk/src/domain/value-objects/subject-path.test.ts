import { describe, expect, test } from 'vitest';

import { MARKET_ID, REGION_ID } from './fixtures.test-support.js';
import { assertSubjectPath } from './subject-path.js';

describe('FIX-RISK-002 D8: the subject path (ADR-0010 PE-3)', () => {
  test('a complete path is returned as nodes root first, ids lower-cased, the trade kept', () => {
    const path = assertSubjectPath({
      geography: {
        country: 'US',
        state: 'US-TX',
        market: MARKET_ID.toUpperCase(),
        serviceRegion: REGION_ID,
      },
      trade: 'plumbing',
    });
    expect(path).toEqual({
      geography: [
        { level: 'country', id: 'US' },
        { level: 'state', id: 'US-TX' },
        { level: 'market', id: MARKET_ID },
        { level: 'serviceRegion', id: REGION_ID },
      ],
      trade: 'plumbing',
    });
    expect(Object.isFrozen(path)).toBe(true);
    expect(Object.isFrozen(path.geography)).toBe(true);
  });

  test.each([
    ['the Global subject (no geography)', {}],
    ['an empty geography', { geography: {} }],
    ['a country only', { geography: { country: 'US' } }],
    ['null levels count as absent', { geography: { country: 'US', state: null }, trade: null }],
  ])('accepts %s', (_name, value) => {
    expect(() => assertSubjectPath(value)).not.toThrow();
  });

  test.each([
    ['not an object', 'US', 'must be an object'],
    ['an array', [], 'must be an object'],
    ['an unknown dimension', { geography: {}, county: 'x' }, 'names a dimension'],
    ['a geography that is not an object', { geography: 'US' }, 'geography must be an object'],
    ['an unknown level', { geography: { country: 'US', city: 'x' } }, 'level that does not exist'],
    ['a state without its country', { geography: { state: 'US-TX' } }, 'state without'],
    [
      'a market without its state',
      { geography: { country: 'US', market: MARKET_ID } },
      'market without',
    ],
    [
      'a service region without its market',
      { geography: { country: 'US', state: 'US-TX', serviceRegion: REGION_ID } },
      'serviceRegion without',
    ],
    ['a malformed country', { geography: { country: 'usa' } }, 'malformed country'],
    ['a malformed state', { geography: { country: 'US', state: 'Texas' } }, 'malformed state'],
    [
      'a malformed market',
      { geography: { country: 'US', state: 'US-TX', market: 'downtown' } },
      'malformed market',
    ],
    [
      'a state outside its country',
      { geography: { country: 'MX', state: 'US-TX' } },
      'state outside its country',
    ],
    ['a trade that is not an identifier', { trade: 'two words' }, 'trade must be an identifier'],
    ['a numeric trade', { trade: 7 }, 'trade must be an identifier'],
  ])('refuses %s with a TypeError naming the rule, never the value', (_name, value, rule) => {
    let thrown: unknown;
    try {
      assertSubjectPath(value, 'fixture');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(TypeError);
    expect((thrown as Error).message).toContain('fixture: the subject path');
    expect((thrown as Error).message).toContain(rule);
    expect((thrown as Error).message).not.toMatch(/Texas|downtown|usa|two words/);
  });
});
