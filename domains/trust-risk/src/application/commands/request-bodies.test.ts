import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  readCreateVersion,
  readHoldQuery,
  readId,
  readPlaceHold,
  readTransition,
} from './request-bodies.js';

/**
 * FIX-RISK-005 decision D7: the closed request readers of the authoring routes. Each refusal is
 * `RISK_REQUEST_INVALID` naming the fields at fault, never a value or a client-sent key; the scope
 * names exactly one geography node (and at most one trade beside it, C-10).
 */
const MARKET = 'ACD061C7-60C3-4619-B6E2-C138CBB34ABE';

function fields(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    if (isAppError(error) && error.code === 'RISK_REQUEST_INVALID') return error.details?.fields;
    throw error;
  }
  throw new Error('expected RISK_REQUEST_INVALID');
}

describe('readCreateVersion', () => {
  test('each scope node shape, the values and the window', () => {
    expect(readCreateVersion('fixture.policy', { scope: {}, values: { limit: 3 } })).toEqual({
      policyName: 'fixture.policy',
      scope: { kind: 'global' },
      values: { limit: 3 },
      effectiveFrom: null,
      effectiveTo: null,
    });
    expect(readCreateVersion('p.q', { scope: { country: 'US' }, values: {} }).scope).toEqual({
      kind: 'country',
      country: 'US',
    });
    expect(
      readCreateVersion('p.q', { scope: { country: 'US', state: 'US-TX' }, values: {} }).scope,
    ).toEqual({ kind: 'state', country: 'US', state: 'US-TX' });
    expect(readCreateVersion('p.q', { scope: { market: MARKET }, values: {} }).scope).toEqual({
      kind: 'market',
      id: MARKET.toLowerCase(),
    });
    expect(
      readCreateVersion('p.q', { scope: { service_region: MARKET }, values: {} }).scope,
    ).toEqual({ kind: 'service_region', id: MARKET.toLowerCase() });
    const windowed = readCreateVersion('p.q', {
      scope: {},
      values: { limit: { kind: 'unresolved', decision: 'FD-99' } },
      effective_from: '2027-01-01T00:00:00Z',
      effective_to: '2027-02-01T00:00:00.000+00:00',
    });
    expect(windowed.effectiveFrom?.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(windowed.effectiveTo?.toISOString()).toBe('2027-02-01T00:00:00.000Z');
  });

  test('C-10: one trade id beside any geography node', () => {
    const scopeOf = (scope: unknown) => readCreateVersion('p.q', { scope, values: {} }).scope;
    expect(scopeOf({ trade: MARKET })).toEqual({ kind: 'global', trade: MARKET.toLowerCase() });
    expect(scopeOf({ market: MARKET, trade: MARKET })).toEqual({
      kind: 'market',
      id: MARKET.toLowerCase(),
      trade: MARKET.toLowerCase(),
    });
  });

  test('a trade code, a mixed or unknown scope, a non-string level or a malformed id names scope', () => {
    for (const scope of [
      { trade: 'plumbing' },
      { trade: null },
      { trade: { id: MARKET } },
      { geography: {} },
      { country: 'US', market: MARKET },
      { market: 'nope' },
      { country: 1 },
      { state: 'US-TX' },
      [],
      'global',
      undefined,
    ]) {
      expect(
        fields(() => readCreateVersion('p.q', { scope, values: {} })),
        JSON.stringify(scope),
      ).toEqual(['scope']);
    }
  });

  test('values, the window, the policy name and the body itself', () => {
    expect(fields(() => readCreateVersion('p.q', { scope: {}, values: [] }))).toEqual(['values']);
    expect(
      fields(() => readCreateVersion('p.q', { scope: {}, values: { 'Not A Name': 1 } })),
    ).toEqual(['values']);
    expect(
      fields(() => readCreateVersion('p.q', { scope: {}, values: { limit: { kind: 'x' } } })),
    ).toEqual(['values']);
    expect(
      fields(() => readCreateVersion('p.q', { scope: {}, values: {}, effective_from: 'tomorrow' })),
    ).toEqual(['effective_from']);
    expect(
      fields(() =>
        readCreateVersion('p.q', { scope: {}, values: {}, effective_to: '2027-01-01T00:00:00Z' }),
      ),
    ).toEqual(['effective_to']);
    expect(
      fields(() =>
        readCreateVersion('p.q', {
          scope: {},
          values: {},
          effective_from: '2027-02-01T00:00:00Z',
          effective_to: '2027-01-01T00:00:00Z',
        }),
      ),
    ).toEqual(['effective_to']);
    expect(fields(() => readCreateVersion('', { scope: {}, values: {} }))).toEqual(['policy_name']);
    expect(
      fields(() => readCreateVersion('p.q', { scope: {}, values: {}, actor: { id: 'x' } })),
    ).toEqual(['body']);
    expect(fields(() => readCreateVersion('p.q', [1]))).toEqual(['body']);
  });

  test('a refusal never echoes a value or a client-sent key', () => {
    try {
      readCreateVersion('p.q', { scope: {}, values: {}, 'secret-key-name': 'secret-value' });
    } catch (error) {
      expect(JSON.stringify(error)).not.toMatch(/secret/);
    }
  });
});

describe('readTransition, readPlaceHold, readHoldQuery, readId', () => {
  test('transition bodies are closed per kind; activate reads its window', () => {
    expect(readTransition('validate', { expected_version: 1 })).toEqual({ reason: undefined });
    expect(fields(() => readTransition('validate', { expected_version: 1, reason: 'x' }))).toEqual([
      'body',
    ]);
    expect(readTransition('reasoned', { expected_version: 1, reason: 'why' })).toEqual({
      reason: 'why',
    });
    expect(
      fields(() => readTransition('reasoned', { expected_version: 1, effective_to: null })),
    ).toEqual(['body']);
    expect(
      readTransition('activate', { expected_version: 1, reason: 'r', effective_to: null }),
    ).toEqual({ reason: 'r', effectiveTo: null });
    expect(
      fields(() => readTransition('activate', { expected_version: 1, effective_from: null })),
    ).toEqual(['effective_from']);
  });

  test('a hold body and query: subject, kind; unknown or repeated query keys', () => {
    expect(
      readPlaceHold({ subject_type: 'property', subject_id: MARKET, kind: 'claim', reason: 'r' }),
    ).toEqual({
      subject: { type: 'property', id: MARKET.toLowerCase() },
      kind: 'claim',
      reason: 'r',
    });
    expect(
      fields(() => readPlaceHold({ subject_type: 'Property', subject_id: 'x', kind: 'legal' })),
    ).toEqual(['subject_id', 'subject_type']);
    expect(
      fields(() => readPlaceHold({ subject_type: 'property', subject_id: ' x', kind: 'legal' })),
    ).toEqual(['subject_id']);
    expect(
      fields(() => readPlaceHold({ subject_type: 'property', subject_id: MARKET, kind: 'tax' })),
    ).toEqual(['kind']);
    // FIX-RISK-005, 2027-01-02: known kinds only, and an id in the one stored spelling
    expect(
      fields(() => readPlaceHold({ subject_type: 'users', subject_id: 'nobody', kind: 'legal' })),
    ).toEqual(['subject_id', 'subject_type']);
    expect(
      readPlaceHold({ subject_type: 'user', subject_id: MARKET, kind: 'legal' }).subject,
    ).toEqual({ type: 'user', id: MARKET.toLowerCase() });
    expect(readHoldQuery(new URLSearchParams('subject_type=property&subject_id=abc'))).toEqual({
      type: 'property',
      id: 'abc',
    });
    expect(fields(() => readHoldQuery(new URLSearchParams('subject_type=property')))).toEqual([
      'subject_id',
    ]);
    expect(
      fields(() => readHoldQuery(new URLSearchParams('subject_type=a&subject_id=b&x=1'))),
    ).toEqual(['query']);
    expect(
      fields(() =>
        readHoldQuery(new URLSearchParams('subject_type=a&subject_type=b&subject_id=c')),
      ),
    ).toEqual(['query']);
    expect(readId(MARKET, 'id')).toBe(MARKET.toLowerCase());
    expect(fields(() => readId('nope', 'policy_version_id'))).toEqual(['policy_version_id']);
  });
});
