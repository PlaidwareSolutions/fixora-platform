import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { REFUSAL_COPY } from '../review/refusals';
import {
  ELIGIBILITY_REASON,
  type PaymentRefusal,
  eligibilityReason,
  paymentCopy,
  paymentRefusalOf,
  refusalCopy,
} from './refusals';

/**
 * Every refusal Commerce can give has its own words (FIX-OPSW-008 D-8). The lists are read from the
 * domain as text (a client holds no domain code), so a code or detail added there fails here.
 */
const DOMAIN = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'domains',
  'commerce',
  'src',
);
const source = (path: string): string => readFileSync(join(DOMAIN, path), 'utf8');

const listOf = (path: string, name: string): string[] => {
  const text = source(path);
  const start = text.indexOf(`export const ${name}`);
  expect(start, name).toBeGreaterThan(-1);
  return [...text.slice(start, text.indexOf(']', start)).matchAll(/'([A-Z_]+)'/g)].map(
    (m) => m[1] ?? '',
  );
};

const api = (code: string, details: Record<string, unknown> = {}, status = 409): ApiFailure =>
  ({
    kind: 'api',
    status,
    code,
    retryable: false,
    details,
    correlationId: 'corr-1',
    message: 'SERVER PROSE',
  }) as unknown as ApiFailure;

const GENERIC = REFUSAL_COPY.refused.title;
const titleOf = (refusal: PaymentRefusal): string => paymentCopy(refusal.id).title;

describe('payment refusals (D-8)', () => {
  // codes no staff payment command answers: the homeowner's and the company's own flows
  const NOT_HERE = new Set([
    'COMMERCE_PAYMENT_METHOD_NOT_READY',
    'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE',
    'COMMERCE_PAYMENT_ENTRY_HELD',
    'COMMERCE_PAYEE_NOT_FOUND',
    'COMMERCE_PAYEE_ALREADY_ONBOARDED',
    'COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE',
    'COMMERCE_PAYEE_ONBOARDING_HELD',
    'COMMERCE_LIVE_PAYMENT_EXISTS',
    'COMMERCE_REFUND_NOT_FOUND',
    'COMMERCE_DISPUTE_NOT_FOUND',
  ]);
  const codes = [
    'domain/errors/commerce-errors.ts',
    'domain/errors/commerce-application-errors.ts',
    'domain/errors/commerce-rule-errors.ts',
  ].flatMap((path) => [...source(path).matchAll(/code: '([A-Z_]+)'/g)].map((m) => m[1] ?? ''));

  it('finds the codes it is meant to check', () => {
    expect(codes.length).toBeGreaterThan(25);
    for (const code of NOT_HERE) expect(codes).toContain(code);
  });

  it.each(codes.filter((code) => !NOT_HERE.has(code)))('%s has its own text', (code) => {
    const refusal = paymentRefusalOf(api(code));
    expect(refusal.reference).toBe('corr-1');
    expect(titleOf(refusal)).not.toBe(GENERIC);
    expect(JSON.stringify(paymentCopy(refusal.id))).not.toContain('SERVER PROSE');
  });

  const COMMON = 'domain/state-machines/common.ts';
  const applicable = [
    ...new Set(
      ['application/commands/reconcile.ts', 'application/commands/payout-reconcile.ts'].flatMap(
        (path) =>
          [...source(path).matchAll(/notApplicable\('([A-Z_]+)'\)/g)].map((m) => m[1] ?? ''),
      ),
    ),
  ];
  const unmatched = [
    ...source('application/commands/unmatched-items.ts').matchAll(/refused\('([A-Z_]+)'\)/g),
  ].map((m) => m[1] ?? '');
  it('the refusals of closing an unmatched report are read from the command', () => {
    expect(unmatched).toEqual(['NOT_UNMATCHED', 'RESOLVED']);
  });
  it.each([
    ...listOf(COMMON, 'PRECONDITIONS').map(
      (v) => ['COMMERCE_PRECONDITION_NOT_MET', 'precondition', v] as const,
    ),
    ...listOf(COMMON, 'AMOUNT_RULES').map(
      (v) => ['COMMERCE_AMOUNT_NOT_ALLOWED', 'rule', v] as const,
    ),
    ...[...new Set([...applicable, ...unmatched])].map(
      (v) => ['COMMERCE_RECONCILIATION_NOT_APPLICABLE', 'reason', v] as const,
    ),
    ...[
      'WORK_ORDER_UNKNOWN',
      'ASSIGNMENT_TAKEN_BACK',
      'ASSIGNMENT_END_UNKNOWN',
      'SCOPE_NOT_CONFIRMED',
      'PRICE_NOT_RECORDED',
      'CHANGE_PENDING',
      'CURRENCY_MISMATCH',
    ].map((v) => ['COMMERCE_APPROVED_PRICE_UNAVAILABLE', 'reason', v] as const),
    // `CheckCaptureAgain` names its one reason itself (G-COM-005-9)
    ['COMMERCE_RECONCILIATION_NOT_APPLICABLE', 'reason', 'NOTHING_TO_CHECK'] as const,
    ['COMMERCE_REQUEST_INVALID', 'problem', 'REASON_LOOKS_LIKE_CARD_NUMBER'] as const,
  ])('%s with %s %s has its own text', (code, field, value) => {
    const plain = paymentRefusalOf(api(code));
    const refusal = paymentRefusalOf(api(code, { [field]: value }));
    expect(refusal.id).not.toBe(plain.id);
    expect(titleOf(refusal)).not.toBe(titleOf(plain));
    expect(titleOf(refusal)).not.toBe(GENERIC);
  });

  it('checks every reason a reconciliation can be refused for', () => {
    expect(applicable).toHaveLength(16);
  });

  const bodyOf = (code: string, details: Record<string, string>): string =>
    paymentCopy(paymentRefusalOf(api(code, details)).id).body;
  it('a report that disagrees with a read: ask again first, and only then the commerce lead', () => {
    const body = bodyOf('COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'REPORT_DISAGREES' });
    expect(body).toMatch(
      /Ask the provider again, then confirm the new answer.*tell the commerce lead/,
    );
  });
  it('a refund reported paid: the way out also where the page has no button to check it', () => {
    const body = bodyOf('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'REFUND_REPORTED_PAID' });
    expect(body).toContain('If there is no such button');
    expect(body).toContain('tell the commerce lead');
  });
  it('a wrong hold that was charged: no asking again, and why the item stays', () => {
    const body = bodyOf('COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'CHARGE_REPORTED' });
    expect(body).toContain('The customer may have paid');
    expect(body).not.toContain('Ask the provider again');
    expect(bodyOf('COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'REQUEST_STUCK' })).toContain(
      'a charge that Fixora did not ask for',
    );
  });

  it('an unknown detail reads as its code, and an unknown code as a refusal, never a success', () => {
    expect(
      paymentRefusalOf(api('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'NEW_ONE' })).id,
    ).toBe('precondition_not_met');
    expect(titleOf(paymentRefusalOf(api('SOMETHING_NEW')))).toBe(GENERIC);
    // an inherited name is no detail
    expect(
      paymentRefusalOf(api('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'toString' })).id,
    ).toBe('precondition_not_met');
  });

  it('SECOND_PERSON_NEEDED says who must act, and stays on the page', () => {
    const refusal = paymentRefusalOf(
      api('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'SECOND_PERSON_NEEDED' }),
    );
    expect(refusal.effect).toBe('keep');
    expect(titleOf(refusal)).toBe('Another staff member must do this');
    // the same code answers a payout (G-COM-005-4) and another try of a charge (OD-COM-002-05)
    expect(paymentCopy(refusal.id).body).toMatch(
      /payout, charge the card again, or send the refund again/,
    );
    expect(paymentCopy(refusal.id).body).toContain(
      'you confirmed that a stuck earlier try of this payout failed',
    );
  });

  it('every eligibility reason has its text, and one it does not know is named', () => {
    const reasons = listOf('domain/state-machines/payout-operations.ts', 'ELIGIBILITY_REASONS');
    expect(Object.keys(ELIGIBILITY_REASON)).toEqual(reasons);
    expect(eligibilityReason('NEW_REASON')).toContain('NEW_REASON');
    expect(
      paymentRefusalOf(
        api('COMMERCE_PAYOUT_NOT_ELIGIBLE', { reasons: ['CLAIM_OPEN', 7, 'SIGNOFF_MISSING'] }),
      ).reasons,
    ).toEqual(['CLAIM_OPEN', 'SIGNOFF_MISSING']);
  });
});

describe('when a request is answered for good (D-15)', () => {
  it.each([
    ['COMMERCE_PRECONDITION_NOT_MET', 409],
    ['COMMERCE_PAYOUT_NOT_ELIGIBLE', 409],
    ['VERSION_CONFLICT', 409],
    ['COMMERCE_REQUEST_INVALID', 400],
    ['COMMERCE_PAYOUT_NOT_FOUND', 404],
    ['COMMERCE_ACTOR_NOT_PERMITTED', 403],
  ])('%s (%i) is', (code, status) => {
    expect(paymentRefusalOf(api(code, {}, status)).settled).toBe(true);
  });

  it.each([
    ['AUTH_RECENT_SIGN_IN_REQUIRED', 401],
    ['AUTH_MULTI_FACTOR_REQUIRED', 403],
    ['AUTH_CREDENTIAL_EXPIRED', 401],
    ['IDEMPOTENCY_REQUEST_IN_PROGRESS', 409],
    ['COMMERCE_PORT_UNAVAILABLE', 503],
    ['COMMERCE_WRITE_REJECTED', 500],
    ['SOMETHING_NEW', 502],
    // refused before the request was looked at, or not known to be about it
    ['SOMETHING_NEW', 409],
    ['AUTH_FORBIDDEN', 403],
    ['IDEMPOTENCY_KEY_REUSED', 409],
    // what the server holds under the code may be the earlier attempt itself
    ['COMMERCE_IDEMPOTENCY_MISMATCH', 409],
    ['RATE_LIMITED', 429],
  ])('%s (%i) is not', (code, status) => {
    expect(paymentRefusalOf(api(code, {}, status)).settled).toBe(false);
  });

  it.each(['network', 'timeout', 'aborted', 'malformed'])('no answer (%s) is not', (kind) => {
    expect(
      paymentRefusalOf({ kind, correlationId: 'corr-1' } as unknown as ApiFailure).settled,
    ).toBe(false);
  });
});

describe('the words for a request that had an attempt without an answer (D-15)', () => {
  const copyOf = (code: string, status: number, earlier?: 'refund' | 'payout') =>
    refusalCopy({
      ...paymentRefusalOf(api(code, {}, status)),
      ...(earlier === undefined ? {} : { earlier }),
    });

  it('refused for good: the earlier one was not made, and the person can check and ask again', () => {
    const refund = copyOf('VERSION_CONFLICT', 409, 'refund');
    expect(refund.title).toBe('Your earlier refund was not made');
    expect(refund.body).toBe(
      'The server refused it: The record changed since you opened it. Check the payment, then ask for the refund again if it is still needed.',
    );
    expect(copyOf('COMMERCE_PAYOUT_NOT_ELIGIBLE', 409, 'payout').title).toBe(
      'Your earlier request to send this payout was not carried out',
    );
  });

  it.each([
    ['IDEMPOTENCY_KEY_REUSED', 409],
    ['COMMERCE_IDEMPOTENCY_MISMATCH', 409],
    ['AUTH_FORBIDDEN', 403],
    ['SOMETHING_NEW', 400],
  ])('%s (%i) leaves it open: says so, what not to do and whom to tell', (code, status) => {
    for (const kind of ['refund', 'payout'] as const) {
      const { title, body } = copyOf(code, status, kind);
      expect(title).not.toContain('was not');
      expect(body).toContain('still has no answer');
      expect(body).toContain('tell the commerce lead, with the reference below');
    }
    expect(copyOf(code, status).body).not.toContain('still has no answer');
  });

  it('never says that what was typed is kept: after a reload the form is empty', () => {
    for (const [code, status] of [
      ['VERSION_CONFLICT', 409],
      ['COMMERCE_REQUEST_INVALID', 400],
      ['COMMERCE_AMOUNT_NOT_ALLOWED', 409],
      ['SOMETHING_NEW', 400],
      ['SERVICE_UNAVAILABLE', 503],
      ['RATE_LIMITED', 429],
    ] as const) {
      expect(copyOf(code, status).body, code).toContain('What you typed is kept');
      expect(copyOf(code, status, 'refund').body, code).not.toMatch(/What you typed|the fields/);
    }
  });
});
