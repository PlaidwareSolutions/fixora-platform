import { describe, expect, test } from 'vitest';

import { MARKET_ID } from '../value-objects/fixtures.test-support.js';
import type { GeographyNode } from '../value-objects/policy-scope.js';
import { AT, MARKET_SCOPE, appError, day, versionIn } from './lifecycle-fixtures.test-support.js';
import {
  SCOPE_CONFLICT_RULES,
  type ScopeWindow,
  comparableRanks,
  couldBothApply,
  scopeConflicts,
  scopeViolations,
  scopeWindow,
} from './scope-conflict.js';

const US: readonly GeographyNode[] = [{ level: 'country', id: 'US' }];
const TX: readonly GeographyNode[] = [...US, { level: 'state', id: 'US-TX' }];
const CA: readonly GeographyNode[] = [...US, { level: 'state', id: 'US-CA' }];
const TX_MARKET: readonly GeographyNode[] = [...TX, { level: 'market', id: MARKET_ID }];
const GLOBAL: readonly GeographyNode[] = [];

let next = 0;

/** A window of version `v<n>` at `path` with `trade`, from `from` (days after AT) to `to` (or open). */
function w(
  n: number,
  path: readonly GeographyNode[],
  trade: string | null,
  from: number,
  to: number | null = null,
): ScopeWindow {
  next += 1;
  return {
    versionId: `00000000-0000-4000-9000-${String(n).padStart(6, '0')}${String(next).padStart(6, '0')}`,
    label: `v${String(n)}`,
    path,
    trade,
    from: day(from),
    to: to === null ? null : day(to),
  };
}

/** The `details` of the POLICY_SCOPE_CONFLICT a change raises. */
function refusal(before: readonly ScopeWindow[], after: readonly ScopeWindow[], at = AT) {
  const error = appError(() => {
    scopeConflicts(before, after, at);
  });
  expect(error.code).toBe('POLICY_SCOPE_CONFLICT');
  expect(error.status).toBe(409);
  return error.details;
}

const accepted = (before: readonly ScopeWindow[], after: readonly ScopeWindow[], at = AT) => {
  expect(() => {
    scopeConflicts(before, after, at);
  }).not.toThrow();
};

describe('AC-07 (PE-7): the authoring-time scope conflict rule', () => {
  test('the rules are exclusive-scope and incomparable-scopes', () => {
    expect(SCOPE_CONFLICT_RULES).toEqual(['exclusive-scope', 'incomparable-scopes']);
  });

  describe('could both apply, and comparable ranks', () => {
    const cases: readonly (readonly [string, ScopeWindow, ScopeWindow, boolean, boolean])[] = [
      ['the same path, no trade', w(1, TX, null, 0), w(2, TX, null, 0), true, true],
      ['a path and its prefix, no trade', w(1, TX_MARKET, null, 0), w(2, US, null, 0), true, true],
      ['Global and any path', w(1, GLOBAL, null, 0), w(2, TX_MARKET, null, 0), true, true],
      ['paths that are not prefixes', w(1, TX, null, 0), w(2, CA, null, 0), false, true],
      ['a deeper path versus a trade', w(1, TX, null, 0), w(2, US, 'plumbing', 0), true, false],
      [
        'the same trade at nested paths',
        w(1, TX, 'plumbing', 0),
        w(2, US, 'plumbing', 0),
        true,
        true,
      ],
      [
        'two different trades (comparable ranks that never both apply)',
        w(1, TX, 'plumbing', 0),
        w(2, US, 'electrical', 0),
        false,
        true,
      ],
      ['a trade at the deeper path', w(1, TX, 'plumbing', 0), w(2, US, null, 0), true, true],
    ];
    test.each(cases)('%s', (_name, left, right, both, comparable) => {
      expect(couldBothApply(left, right)).toBe(both);
      expect(couldBothApply(right, left)).toBe(both);
      expect(comparableRanks(left, right)).toBe(comparable);
      expect(comparableRanks(right, left)).toBe(comparable);
    });
  });

  describe('(a) one ACTIVE version per exact scope', () => {
    test('the same exact scope with overlapping windows is refused (exclusive-scope)', () => {
      const v1 = w(1, TX, null, -10);
      expect(refusal([v1], [v1, w(2, TX, null, 5)])).toEqual({
        rule: 'exclusive-scope',
        versions: ['v1', 'v2'],
      });
    });

    test('the same exact scope with a trade is refused too', () => {
      const v1 = w(1, TX, 'plumbing', 0);
      expect(refusal([v1], [v1, w(2, TX, 'plumbing', 1, 4)])).toEqual({
        rule: 'exclusive-scope',
        versions: ['v1', 'v2'],
      });
    });

    test('adjacent windows at one exact scope are accepted', () => {
      const v1 = w(1, TX, null, -10, 5);
      accepted([v1], [v1, w(2, TX, null, 5)]);
    });

    test('nested geography is comparable and accepted (the deeper path applies)', () => {
      const v1 = w(1, US, null, -10);
      accepted([v1], [v1, w(2, TX, null, 0)]);
      accepted([v1], [v1, w(2, TX_MARKET, null, 0), w(3, GLOBAL, null, 0)]);
    });

    test('paths that are not prefixes are accepted', () => {
      const v1 = w(1, TX, 'plumbing', 0);
      accepted([v1], [v1, w(2, CA, null, 0)]);
    });
  });

  describe('(b) incomparable ranks need the combined scope across the overlap', () => {
    // a deeper geography with no trade (TX) and a shallower geography with a trade (US + plumbing):
    // the combined scope is TX + plumbing
    test('incomparable versions with overlapping windows and no combined-scope version are refused', () => {
      const v1 = w(1, TX, null, 0);
      expect(refusal([v1], [v1, w(2, US, 'plumbing', 0)])).toEqual({
        rule: 'incomparable-scopes',
        versions: ['v1', 'v2'],
      });
    });

    test('one combined-scope version covering the whole overlap makes them acceptable', () => {
      const v1 = w(1, TX, null, 0);
      const v3 = w(3, TX, 'plumbing', 0);
      accepted([v1, v3], [v1, v3, w(2, US, 'plumbing', 2)]);
    });

    test('successive combined-scope windows that tile the overlap count', () => {
      const v1 = w(1, TX, null, 0);
      const tiles = [
        w(3, TX, 'plumbing', 0, 5),
        w(4, TX, 'plumbing', 5, 9),
        w(5, TX, 'plumbing', 9),
      ];
      accepted([v1, ...tiles], [v1, ...tiles, w(2, US, 'plumbing', 1)]);
    });

    test('a gap in the combined-scope coverage is refused', () => {
      const v1 = w(1, TX, null, 0);
      const tiles = [w(3, TX, 'plumbing', 0, 4), w(4, TX, 'plumbing', 5)];
      expect(refusal([v1, ...tiles], [v1, ...tiles, w(2, US, 'plumbing', 1)])).toEqual({
        rule: 'incomparable-scopes',
        versions: ['v1', 'v2'],
      });
    });

    test('coverage that stops before an open-ended overlap ends is refused', () => {
      const v1 = w(1, TX, null, 0);
      const v3 = w(3, TX, 'plumbing', 0, 30);
      expect(refusal([v1, v3], [v1, v3, w(2, US, 'plumbing', 1)])).toMatchObject({
        rule: 'incomparable-scopes',
      });
      // bounded incomparable versions need coverage only for their overlap
      accepted([v1, v3], [v1, v3, w(2, US, 'plumbing', 1, 30)]);
    });

    test('a combined scope at another path or trade does not cover', () => {
      const v1 = w(1, TX, null, 0);
      const wrong = [w(3, US, 'plumbing', 0), w(4, TX, 'electrical', 0)];
      expect(refusal([v1, ...wrong], [v1, ...wrong, w(2, US, 'plumbing', 0, 9)])).toMatchObject({
        rule: 'incomparable-scopes',
      });
    });

    test('a trade at the root applies under every state: another state without its combined scope is refused', () => {
      const v2 = w(2, US, 'plumbing', 0);
      expect(refusal([v2], [v2, w(5, CA, null, 0)])).toEqual({
        rule: 'incomparable-scopes',
        versions: ['v2', 'v5'],
      });
    });

    test('disjoint windows are accepted', () => {
      const v1 = w(1, TX, null, 0, 5);
      accepted([v1], [v1, w(2, US, 'plumbing', 5)]);
    });

    test('retiring the combined-scope version is refused', () => {
      const v1 = w(1, TX, null, 0);
      const v2 = w(2, US, 'plumbing', 0);
      const v3 = w(3, TX, 'plumbing', 0);
      expect(refusal([v1, v2, v3], [v1, v2])).toEqual({
        rule: 'incomparable-scopes',
        versions: ['v1', 'v2'],
      });
      // retiring one of the incomparable pair is accepted
      accepted([v1, v2, v3], [v1, v3]);
    });
  });

  describe('windows are compared from the change time onward', () => {
    test('an overlap that ended before `at` is not a violation', () => {
      const v1 = w(1, TX, null, -20, -5);
      accepted([v1], [v1, w(2, TX, null, -10)]);
      expect(scopeViolations([v1, w(2, TX, null, -10)], AT)).toEqual([]);
      expect(scopeViolations([v1, w(2, TX, null, -10)], day(-6))).toHaveLength(1);
    });

    test('a coverage gap before `at` is not a violation: an expired combined-scope version may be retired', () => {
      const v1 = w(1, TX, null, -20);
      const v2 = w(2, US, 'plumbing', -20);
      const expired = w(3, TX, 'plumbing', -20, -10);
      const current = w(4, TX, 'plumbing', -10);
      accepted([v1, v2, expired, current], [v1, v2, current]);
    });
  });

  describe('only a new violation is refused', () => {
    test('a pre-existing violation does not block an unrelated change or its own repair', () => {
      const v1 = w(1, TX, null, 0);
      const v2 = w(2, US, 'plumbing', 0);
      // v1 and v2 already violate (b); activating an unrelated version (another state and trade) is accepted
      accepted([v1, v2], [v1, v2, w(5, CA, 'electrical', 0)]);
      // the repair (activating the combined scope) is accepted
      accepted([v1, v2], [v1, v2, w(3, TX, 'plumbing', 0)]);
    });

    test('a new violation is refused even beside a pre-existing one', () => {
      const v1 = w(1, TX, null, 0);
      const v2 = w(2, US, 'plumbing', 0);
      expect(refusal([v1, v2], [v1, v2, w(6, TX, null, 3)])).toEqual({
        rule: 'exclusive-scope',
        versions: ['v1', 'v6'],
      });
    });
  });

  test('violations list the lower version first and (a) before (b), with v<n> labels only', () => {
    const found = scopeViolations(
      [w(9, TX, null, 0), w(2, TX, null, 0), w(4, US, 'plumbing', 0)],
      AT,
    );
    expect(found.map(({ rule, labels }) => [rule, labels])).toEqual([
      ['incomparable-scopes', ['v2', 'v4']],
      ['exclusive-scope', ['v2', 'v9']],
      ['incomparable-scopes', ['v4', 'v9']],
    ]);
    expect(() => scopeViolations([], new Date(Number.NaN))).toThrow(TypeError);
  });

  test('scopeWindow reads a stored ACTIVE version: its geography path and no trade', () => {
    const version = versionIn('ACTIVE', {
      versionNumber: 7,
      scope: MARKET_SCOPE,
      effectiveFrom: day(1),
      effectiveTo: day(4),
    });
    expect(scopeWindow(version)).toEqual({
      versionId: version.id,
      label: 'v7',
      path: TX_MARKET,
      trade: null,
      from: day(1),
      to: day(4),
    });
    expect(() => scopeWindow({ ...version, effectiveFrom: null })).toThrow(TypeError);
  });
});
