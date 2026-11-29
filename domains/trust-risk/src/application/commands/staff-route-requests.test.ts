import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  readBlockSubjectQuery,
  readCreateBlock,
  readPolicyVersionsPath,
  readPreviewPolicy,
} from './request-bodies.js';

/**
 * FIX-RISK-014 decisions D-2, D-6, D-7 and D-8: the closed readers of the staff block, history,
 * version list and preview routes. Every refusal is `RISK_REQUEST_INVALID` naming the fields at
 * fault, never a value, so the domain's own `TypeError`s stay programming errors.
 */
const TECHNICIAN = '3A3A3A3A-3A4B-4C5D-8E6F-7A8B9C0D1E2F';
const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';

function fields(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    if (isAppError(error) && error.code === 'RISK_REQUEST_INVALID') return error.details?.fields;
    throw error;
  }
  throw new Error('expected RISK_REQUEST_INVALID');
}

describe('readBlockSubjectQuery (D-6)', () => {
  test('a technician or a contractor, the id lower-cased', () => {
    expect(
      readBlockSubjectQuery(
        new URLSearchParams({ subject_type: 'technician', subject_id: TECHNICIAN }),
      ),
    ).toEqual({ type: 'technician', id: TECHNICIAN.toLowerCase() });
    expect(
      readBlockSubjectQuery(
        new URLSearchParams({ subject_type: 'contractor', subject_id: TECHNICIAN }),
      ).type,
    ).toBe('contractor');
  });

  test.each([
    ['another subject type', 'subject_type=household&subject_id=' + TECHNICIAN, ['subject_type']],
    ['an id that is not a uuid', 'subject_type=technician&subject_id=x', ['subject_id']],
    ['nothing', '', ['subject_id', 'subject_type']],
    ['an unknown key', `subject_type=technician&subject_id=${TECHNICIAN}&x=1`, ['query']],
    [
      'a repeated key',
      `subject_type=technician&subject_type=contractor&subject_id=${TECHNICIAN}`,
      ['query'],
    ],
  ])('%s is refused', (_label, query, expected) => {
    expect(fields(() => readBlockSubjectQuery(new URLSearchParams(query)))).toEqual(expected);
  });
});

describe('readCreateBlock (D-2, D-3)', () => {
  test('the subject and the reason as given; the reason is the command check', () => {
    expect(
      readCreateBlock({ subject_type: 'technician', subject_id: TECHNICIAN, reason: 'r' }),
    ).toEqual({ subject: { type: 'technician', id: TECHNICIAN.toLowerCase() }, reason: 'r' });
    // review item 1: the reason is checked here, before the route reads the subject
    for (const reason of [undefined, '', '  ', 7, 'x'.repeat(1001)]) {
      try {
        readCreateBlock({ subject_type: 'contractor', subject_id: TECHNICIAN, reason });
        throw new Error('expected a refusal');
      } catch (error) {
        expect(isAppError(error) && error.code, String(reason)).toBe(
          'RISK_TRANSITION_REASON_REQUIRED',
        );
      }
    }
  });

  test.each([
    ['no body', undefined, ['body']],
    ['a body that is a list', [], ['body']],
    ['a reason code in the body', { reason_code: 'MANUAL_STAFF_BLOCK' }, ['body']],
    [
      'a bad subject',
      { subject_type: 'user', subject_id: 'x', reason: 'r' },
      ['subject_id', 'subject_type'],
    ],
  ])('%s is refused', (_label, body, expected) => {
    expect(fields(() => readCreateBlock(body))).toEqual(expected);
  });
});

describe('readPolicyVersionsPath (D-7)', () => {
  test('a policy name passes; an empty or over-long one is refused', () => {
    expect(readPolicyVersionsPath('trust-risk.technician-compliance')).toBe(
      'trust-risk.technician-compliance',
    );
    expect(fields(() => readPolicyVersionsPath(''))).toEqual(['policy_name']);
    expect(fields(() => readPolicyVersionsPath('p'.repeat(129)))).toEqual(['policy_name']);
  });
});

describe('readPreviewPolicy (D-8)', () => {
  const body = (change: Record<string, unknown> = {}) => ({
    subject_type: 'technician',
    subject_id: TECHNICIAN,
    scope: { country: 'US', state: 'US-TX', market: MARKET, trade: 'hvac' },
    context: { count: 2 },
    ...change,
  });

  test('the subject, the PE-3 subject path and the context', () => {
    expect(readPreviewPolicy('fixture.policy', body())).toEqual({
      policyName: 'fixture.policy',
      subject: { type: 'technician', id: TECHNICIAN },
      scope: { geography: { country: 'US', state: 'US-TX', market: MARKET }, trade: 'hvac' },
      context: { count: 2 },
    });
    expect(
      readPreviewPolicy(
        'p.q',
        body({ scope: { country: 'US', state: 'US-TX', market: MARKET, service_region: MARKET } }),
      ).scope.geography,
    ).toEqual({ country: 'US', state: 'US-TX', market: MARKET, serviceRegion: MARKET });
    expect(readPreviewPolicy('p.q', body({ scope: {}, context: null })).scope).toEqual({
      geography: {},
    });
  });

  test.each([
    ['no body', undefined, ['body']],
    ['an unknown key', { ...body(), operation_id: 'x' }, ['body']],
    ['a scope that is not an object', body({ scope: 'US' }), ['scope']],
    ['a state without its country', body({ scope: { state: 'US-TX' } }), ['scope']],
    ['a state outside its country', body({ scope: { country: 'CA', state: 'US-TX' } }), ['scope']],
    ['an unknown scope level', body({ scope: { city: 'Houston' } }), ['scope']],
    ['a scope level that is not text', body({ scope: { country: 1 } }), ['scope']],
    [
      'a malformed market',
      body({ scope: { country: 'US', state: 'US-TX', market: 'x' } }),
      ['scope'],
    ],
    ['no context', body({ context: undefined }), ['context']],
    ['a context that is not JSON', body({ context: { at: Number.NaN } }), ['context']],
    [
      'no subject',
      body({ subject_type: undefined, subject_id: undefined }),
      ['subject_id', 'subject_type'],
    ],
  ])('%s is refused', (_label, given, expected) => {
    expect(fields(() => readPreviewPolicy('fixture.policy', given))).toEqual(expected);
  });

  test('every fault is named together, and a bad name first', () => {
    expect(fields(() => readPreviewPolicy('', body()))).toEqual(['policy_name']);
    expect(
      fields(() =>
        readPreviewPolicy('p.q', { subject_type: 'technician', subject_id: TECHNICIAN, scope: 1 }),
      ),
    ).toEqual(['context', 'scope']);
  });
});
