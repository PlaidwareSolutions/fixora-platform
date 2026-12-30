import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  REFUSAL_COPY,
  type RefusalId,
  copyWithoutForm,
  refusalOf,
  reviewRefusal,
} from './refusals';

/**
 * The refusal mapping (FIX-OPSW-005 D13; AC-09, AC-13): the stable code is read, never the message;
 * every code the review routes can answer has its own text; the multi-factor code is its own state;
 * an unmapped code is a refusal with a reference, never a success.
 */
const REF = 'correlation-1';
const api = (
  status: number,
  code: string,
  details: Record<string, unknown> = {},
  message = 'SERVER PROSE',
): ApiFailure => ({
  kind: 'api',
  status,
  code,
  message,
  retryable: false,
  details,
  correlationId: REF,
});

const CASES: readonly (readonly [string, number, RefusalId, string])[] = [
  ['AUTH_MULTI_FACTOR_REQUIRED', 401, 'second_factor', 'second_factor'],
  ['AUTH_RECENT_SIGN_IN_REQUIRED', 401, 'session_ended', 'keep'],
  ['AUTH_SESSION_TOO_OLD', 401, 'session_limit', 'keep'],
  ['VERSION_CONFLICT', 409, 'conflict', 'refetch'],
  ['IDEMPOTENCY_KEY_REUSED', 409, 'key_reused', 'keep'],
  ['DIAGNOSIS_CASE_HELD', 422, 'case_held', 'refetch'],
  ['DIAGNOSIS_SAFETY_ESCALATION_ACTIVE', 422, 'escalation_active', 'refetch'],
  ['DIAGNOSIS_NOT_HELD_FOR_PERSON', 422, 'not_held_for_person', 'refetch'],
  ['DIAGNOSIS_NOT_SAFETY_CASE', 422, 'not_safety_case', 'refetch'],
  ['DIAGNOSIS_ACTOR_NOT_PERMITTED', 403, 'not_named_reviewer', 'refetch'],
  ['DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED', 422, 'guidance_not_approved', 'keep'],
  ['DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED', 422, 'code_not_approved', 'keep'],
  ['DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED', 422, 'scope_not_approved', 'keep'],
  ['DIAGNOSIS_TRADE_UNKNOWN', 422, 'trade_unknown', 'keep'],
  ['DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE', 503, 'trades_unavailable', 'retry'],
  ['DIAGNOSIS_ESTIMATE_FIGURE_REFUSED', 422, 'figure_refused', 'keep'],
  ['DIAGNOSIS_DIY_OUTCOME_REFUSED', 422, 'diy_refused', 'keep'],
  ['DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT', 422, 'evidence_insufficient', 'refetch'],
  ['DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE', 422, 'return_unroutable', 'refetch'],
  ['DIAGNOSIS_REVIEW_COMPLETED', 409, 'review_completed', 'refetch'],
  ['DIAGNOSIS_INVALID_STATE_TRANSITION', 409, 'state_changed', 'refetch'],
  ['DIAGNOSIS_STORAGE_UNAVAILABLE', 503, 'storage_unavailable', 'retry'],
  ['DIAGNOSIS_CASE_NOT_UNDER_REVIEW', 409, 'not_under_review', 'refetch'],
  ['DIAGNOSIS_REVIEW_NOT_FOUND', 404, 'not_found', 'refetch'],
  ['DIAGNOSIS_CASE_NOT_FOUND', 404, 'not_found', 'refetch'],
  ['DIAGNOSIS_CASE_NOT_HELD', 422, 'not_held', 'refetch'],
  ['DIAGNOSIS_REQUEST_INVALID', 400, 'invalid', 'keep'],
];

describe('refusalOf', () => {
  it.each(CASES)('%s is %s with the effect %s', (code, status, id, effect) => {
    expect(refusalOf(api(status, code))).toEqual({ id, effect, reference: REF });
  });

  it('names which half of the evidence floor failed (A-27), and falls back to the general one', () => {
    const base = 'DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT';
    expect(refusalOf(api(422, base, { reason: 'NO_USABLE_MEDIA' })).id).toBe(
      'evidence_no_usable_media',
    );
    expect(refusalOf(api(422, base, { reason: 'UPLOAD_IN_PROGRESS' })).id).toBe(
      'evidence_upload_in_progress',
    );
    expect(refusalOf(api(422, base, { reason: 'SOMETHING_NEW' })).id).toBe('evidence_insufficient');
  });

  it('maps the generic failures by client state', () => {
    expect(refusalOf({ kind: 'network', correlationId: REF }).id).toBe('offline');
    expect(refusalOf({ kind: 'timeout', correlationId: REF }).id).toBe('timeout');
    expect(refusalOf(api(503, 'AUTH_AUTHORIZER_UNAVAILABLE')).id).toBe('unavailable');
    expect(refusalOf(api(429, 'RATE_LIMITED')).id).toBe('rate_limited');
    expect(refusalOf(api(403, 'AUTH_FORBIDDEN')).id).toBe('forbidden');
    expect(refusalOf(api(401, 'AUTH_CREDENTIAL_EXPIRED')).id).toBe('session_ended');
  });

  it('a reviewer who may not decide the case is told who can, and what to do about the danger (A-57)', () => {
    const forbidden = refusalOf(api(403, 'AUTH_FORBIDDEN'));
    expect(reviewRefusal(forbidden, 'decide').id).toBe('review_not_yours');
    expect(reviewRefusal(forbidden, 'take_over').id).toBe('review_not_yours');
    const close = reviewRefusal(forbidden, 'safety_close');
    // the panel and what was typed stay; nothing says that the case is dealt with
    expect(close).toMatchObject({ id: 'safety_close_not_yours', effect: 'keep', reference: REF });
    const { title, body } = REFUSAL_COPY.safety_close_not_yours;
    expect(title).toContain('still open');
    expect(body).toContain('contact another reviewer now');
    expect(body).toContain('take it over and close it');
  });

  it('a take-over that does not apply reads calmly, and other refusals keep their words (A-57)', () => {
    const moved = refusalOf(api(409, 'DIAGNOSIS_INVALID_STATE_TRANSITION'));
    expect(reviewRefusal(moved, 'take_over')).toMatchObject({
      id: 'take_over_not_needed',
      effect: 'refetch',
    });
    expect(reviewRefusal(moved, 'decide')).toBe(moved);
    const down = refusalOf(api(503, 'AUTH_AUTHORIZER_UNAVAILABLE'));
    for (const step of ['decide', 'safety_close', 'take_over'] as const) {
      expect(reviewRefusal(down, step)).toBe(down);
    }
  });

  it('an unmapped code is a refusal with the reference, never a success', () => {
    expect(refusalOf(api(418, 'SOMETHING_NEW'))).toEqual({
      id: 'refused',
      effect: 'keep',
      reference: REF,
    });
  });

  it('an answer that cannot be read, or a server error, is never called a refusal', () => {
    for (const failure of [
      api(500, 'SOMETHING_NEW'),
      { kind: 'malformed', status: 200, correlationId: REF } as const,
      { kind: 'malformed', status: 403, correlationId: REF } as const,
    ]) {
      expect(refusalOf(failure)).toEqual({ id: 'unconfirmed', effect: 'retry', reference: REF });
    }
    for (const id of ['unconfirmed', 'timeout', 'unavailable'] as const) {
      const { title, body } = REFUSAL_COPY[id];
      expect(`${title} ${body}`).not.toMatch(/refused|Nothing was|applied once/);
      expect(body).toContain('its result is not known');
      expect(body).toContain('read the record again first');
    }
  });

  it('never reads the message: the same code with other prose maps the same', () => {
    expect(refusalOf(api(422, 'DIAGNOSIS_CASE_HELD', {}, 'different words')).id).toBe('case_held');
  });

  it('the multi-factor code is its own state, not a session that ended (B14)', () => {
    expect(refusalOf(api(401, 'AUTH_MULTI_FACTOR_REQUIRED')).id).not.toBe('session_ended');
  });
});

describe('REFUSAL_COPY', () => {
  it('has a title and a body for every refusal, and the figure and do-it-yourself texts say what to do', () => {
    for (const [id, copy] of Object.entries(REFUSAL_COPY)) {
      expect(copy.title.length, id).toBeGreaterThan(5);
      expect(copy.body.length, id).toBeGreaterThan(5);
    }
    expect(REFUSAL_COPY.figure_refused.title).toMatch(/price, range or estimate/);
    expect(REFUSAL_COPY.diy_refused.body).toMatch(/do the repair themselves/);
    expect(REFUSAL_COPY.case_held.body).toMatch(/only in a safety close/);
    expect(REFUSAL_COPY.escalation_active.body).toMatch(/only in a safety close/);
  });

  it('every text that keeps the typed words says so', () => {
    for (const id of [
      'figure_refused',
      'diy_refused',
      'code_not_approved',
      'guidance_not_approved',
      'invalid',
    ] as const) {
      expect(REFUSAL_COPY[id].body, id).toMatch(/kept/);
    }
  });
});

describe('copyWithoutForm', () => {
  it('keeps the title, and never speaks of a form, typed text or another action on the page', () => {
    for (const id of Object.keys(REFUSAL_COPY) as RefusalId[]) {
      for (const after of ['send', 'read'] as const) {
        const { title, body } = copyWithoutForm(id, after);
        expect(title).toBe(REFUSAL_COPY[id].title);
        // the command-only refusals never answer a read
        if (after === 'read' && copyWithoutForm(id, 'send').body !== REFUSAL_COPY[id].body)
          continue;
        expect(body, `${id} after ${after}`).not.toMatch(
          /is kept|Check the fields|what you sent, or|send again|send it again|Check what you see|Choose another trade|Remove the|other action|Ask for more evidence/,
        );
      }
    }
    for (const id of [
      'unavailable',
      'timeout',
      'offline',
      'rate_limited',
      'unconfirmed',
      'refused',
    ] as const)
      expect(copyWithoutForm(id, 'read').body, id).toMatch(/Refresh/);
  });
});
