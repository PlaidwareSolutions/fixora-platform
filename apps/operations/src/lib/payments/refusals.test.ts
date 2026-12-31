import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ApiFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { REFUSAL_COPY } from '../review/refusals';
import {
  ELIGIBILITY_REASON,
  type PaymentRefusal,
  eligibilityReason,
  isLostAnswer,
  paymentCopy,
  paymentRefusalOf,
  recoveryRefusalOf,
  companySetupReadRefusalOf,
  companySetupRefusalOf,
  setupAddressRefusalOf,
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
    'COMMERCE_PAYEE_NOT_READY',
    'COMMERCE_LIVE_PAYMENT_EXISTS',
    'COMMERCE_REFUND_NOT_FOUND',
    'COMMERCE_DISPUTE_NOT_FOUND',
    // FIX-CON-013: the staff routes keep their own two codes for what this one says to a company
    'COMMERCE_PAYEE_SETUP_BEING_PREPARED',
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
    ...source('application/commands/unmatched-items.ts').matchAll(/notApplicable\('([A-Z_]+)'\)/g),
  ].map((m) => m[1] ?? '');
  const outside = [
    ...source('application/commands/settle-item.ts').matchAll(/notApplicable\('([A-Z_]+)'\)/g),
  ].map((m) => m[1] ?? '');
  const recovery = ['customer-record', 'payee-account', 'record-recovery'].flatMap((name) =>
    [...source(`application/commands/${name}.ts`).matchAll(/notApplicable\('([A-Z_]+)'\)/g)].map(
      (m) => m[1] ?? '',
    ),
  );
  it('the refusals about a lost record are read from its commands', () => {
    expect([...new Set(recovery)].sort()).toEqual(['NOT_RECOVERABLE', 'RESOLVED']);
  });
  it('the refusals of closing an unmatched report are read from the command', () => {
    // INTENT_OPEN: the item of a company's onboarding request that is still unclear (G-COM-002-11 b)
    expect(unmatched).toEqual([
      'NOT_UNMATCHED',
      'RESOLVED',
      'OUTSIDE_NEEDS_TWO',
      'ONE_PERSON_CLOSES',
      'ANSWER_EXPECTED',
      'INTENT_OPEN',
    ]);
  });
  it('the refusals of the two people who end an alert outside Fixora are read from the command', () => {
    expect([...new Set(outside)].sort()).toEqual([
      'ALREADY_STATED',
      'FINDING_NOT_AS_SEEN',
      'NOT_YOUR_STATEMENT',
      'OWN_ACT',
      'SECOND_PERSON_NEEDED',
      'STATEMENT_REPLACED',
      'STATEMENT_VOID',
    ]);
  });
  it('nobody is stranded: whoever may not act reads that a third colleague may be needed', () => {
    for (const [code, field] of [
      ['COMMERCE_PRECONDITION_NOT_MET', 'precondition'],
      ['COMMERCE_RECONCILIATION_NOT_APPLICABLE', 'reason'],
    ] as const) {
      const body = bodyOf(code, { [field]: 'SECOND_PERSON_NEEDED' });
      expect(body).toMatch(/third colleague; if there is none, tell the commerce lead/);
    }
  });
  it.each([
    ...listOf(COMMON, 'PRECONDITIONS').map(
      (v) => ['COMMERCE_PRECONDITION_NOT_MET', 'precondition', v] as const,
    ),
    ...listOf(COMMON, 'AMOUNT_RULES').map(
      (v) => ['COMMERCE_AMOUNT_NOT_ALLOWED', 'rule', v] as const,
    ),
    ...[...new Set([...applicable, ...unmatched, ...outside, ...recovery])].map(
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
    // `CheckPaymentDisputes` names its one reason itself (G-COM-005-5)
    ['COMMERCE_RECONCILIATION_NOT_APPLICABLE', 'reason', 'NOT_DISPUTED'] as const,
    // recording a reported charge names this one itself (G-COM-005-16)
    ['COMMERCE_RECONCILIATION_NOT_APPLICABLE', 'reason', 'JOB_UNKNOWN'] as const,
    ['COMMERCE_REQUEST_INVALID', 'problem', 'REASON_LOOKS_LIKE_CARD_NUMBER'] as const,
  ])('%s with %s %s has its own text', (code, field, value) => {
    const plain = paymentRefusalOf(api(code));
    const refusal = paymentRefusalOf(api(code, { [field]: value }));
    expect(refusal.id).not.toBe(plain.id);
    expect(titleOf(refusal)).not.toBe(titleOf(plain));
    expect(titleOf(refusal)).not.toBe(GENERIC);
  });

  it('checks every reason a reconciliation can be refused for', () => {
    expect(applicable).toHaveLength(24);
  });

  const bodyOf = (code: string, details: Record<string, string>): string =>
    paymentCopy(paymentRefusalOf(api(code, details)).id).body;
  it('a report that disagrees with a read: ask again first, and only then the commerce lead', () => {
    const body = bodyOf('COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'REPORT_DISAGREES' });
    expect(body).toMatch(
      /Ask the provider again, then confirm the new answer.*tell the commerce lead/,
    );
  });
  it('an earlier refund nobody checked: check it first, and never a promise that nothing was paid', () => {
    const body = bodyOf('COMMERCE_PRECONDITION_NOT_MET', {
      precondition: 'EARLIER_REFUND_NOT_CHECKED',
    });
    expect(body).toMatch(/Check with the provider.*tell the commerce lead/);
    expect(body).toContain('may still have paid it');
  });
  it('a refund reported paid: the way out also where the page has no button to check it', () => {
    const body = bodyOf('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'REFUND_REPORTED_PAID' });
    expect(body).toContain('If there is no such button');
    expect(body).toContain('tell the commerce lead');
  });
  it('a decline that is not proven: the way on is the check, and another person who confirms it', () => {
    const body = bodyOf('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'DECLINE_NOT_PROVEN' });
    expect(body).toMatch(/Check with the provider.*another staff member confirms.*tried again/);
    expect(body).not.toContain('cannot be tried again');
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
      /payout, charge the card again, or ask for or send a refund/,
    );
    expect(paymentCopy(refusal.id).body).toContain('a check of this payment’s disputes');
    expect(paymentCopy(refusal.id).body).toContain('did none of these');
    // G-COM-005-23: the person is told who can do it
    expect(paymentCopy(refusal.id).body).toContain('a payout report that names none of ours');
    expect(paymentCopy(refusal.id).body).toContain(
      'you confirmed that the card was not charged, that an earlier refund paid nothing, or that a stuck earlier try of this payout failed',
    );
    expect(paymentCopy(refusal.id).body).toContain('what the provider shows of a refund');
  });

  it('JUDGED_AT_UNKNOWN_TIME says that nobody can send it again, and what to do instead', () => {
    const refusal = paymentRefusalOf(
      api('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'JUDGED_AT_UNKNOWN_TIME' }),
    );
    expect(refusal.effect).toBe('refetch');
    expect(titleOf(refusal)).toBe('Nobody can send this payout again here');
    expect(paymentCopy(refusal.id).body).toContain('have the provider send its report again');
    expect(paymentCopy(refusal.id).body).toContain('tell the commerce lead');
    expect(paymentCopy(refusal.id).body).toContain('Nothing was sent');
  });

  it('PAYEE_SET_UP_BY_YOU says why this person cannot send the payout, and who can (OD-COM-002-06)', () => {
    const refusal = paymentRefusalOf(
      api('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'PAYEE_SET_UP_BY_YOU' }),
    );
    expect(refusal.effect).toBe('keep');
    expect(titleOf(refusal)).toBe('Another staff member must send this payout');
    expect(paymentCopy(refusal.id).body).toContain('You helped to set up this company');
    expect(paymentCopy(refusal.id).body).toContain('Nothing was sent');
  });

  it('UNMATCHED_DISPUTE_OPEN says why no payout is sent, and where the dispute is looked at (G-COM-005-7)', () => {
    const refusal = paymentRefusalOf(
      api('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'UNMATCHED_DISPUTE_OPEN' }),
    );
    expect(refusal.effect).toBe('refetch');
    expect(titleOf(refusal)).toBe('A dispute that matches no payment comes first');
    expect(paymentCopy(refusal.id).body).toContain('no payout is sent until a person');
    expect(paymentCopy(refusal.id).body).toContain('“Reports that match no payment”');
    expect(paymentCopy(refusal.id).body).toContain('Nothing was sent');
  });

  it('PAYOUT_SENT_BY_YOU says why this person cannot set the company up, and who can (OD-COM-002-06)', () => {
    const refusal = paymentRefusalOf(
      api('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'PAYOUT_SENT_BY_YOU' }),
    );
    expect(refusal.effect).toBe('keep');
    expect(titleOf(refusal)).toBe('Another staff member must do this setup');
    expect(paymentCopy(refusal.id).body).toContain(
      'You have already sent a payout to this company',
    );
    expect(paymentCopy(refusal.id).body).toContain('Nothing was asked for');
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

it('an earlier request that may never be answered: staff are not told to wait or to try again (G-COM-005-26)', () => {
  const refusal = paymentRefusalOf(
    api('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'EARLIER_REQUEST_UNDECIDED' }),
  );
  const { body } = paymentCopy(refusal.id);
  expect(body).toContain('may never answer it; pressing again does not change that');
  expect(body).toContain('tell the commerce lead');
  expect(body).not.toMatch(/wait for|try again/i);
});

describe('a refusal about a lost record (section 4c)', () => {
  const SUBJECTS = ['customer', 'company'] as const;
  const bodyOf = (refusal: PaymentRefusal): string => paymentCopy(refusal.id).body;

  it('too late to send again speaks of the record, never of a payout', () => {
    for (const subject of SUBJECTS) {
      const failure = api('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'REPEAT_WINDOW_OVER' });
      const refusal = recoveryRefusalOf(failure, subject);
      expect(refusal.effect).toBe('refetch');
      expect(`${titleOf(refusal)} ${bodyOf(refusal)}`).not.toMatch(/payout|paid/);
      expect(bodyOf(refusal)).toContain('You can still look for the record');
      expect(titleOf(paymentRefusalOf(failure))).toContain('payout');
    }
  });

  it('an open request sends staff to the record, not only to a payment or a payout they do not have', () => {
    const failure = api('COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'INTENT_OPEN' });
    expect(bodyOf(paymentRefusalOf(failure))).toMatch(
      /lost customer record or a company’s account, look for that record.*did not take the request, send it again first/,
    );
  });

  it('an answer that may still arrive: wait and close it later, and no way out is named that is not there', () => {
    const failure = api('COMMERCE_RECONCILIATION_NOT_APPLICABLE', { reason: 'ANSWER_EXPECTED' });
    expect(bodyOf(paymentRefusalOf(failure))).toMatch(/then try to close the item again/);
    expect(bodyOf(paymentRefusalOf(failure))).not.toMatch(
      /look for that record|send it again first/,
    );
  });

  it.each(['network', 'timeout', 'malformed'])(
    'no answer (%s) is never called a refusal: the step may have been carried out',
    (kind) => {
      for (const subject of SUBJECTS) {
        const refusal = recoveryRefusalOf(
          { kind, correlationId: 'corr-1' } as unknown as ApiFailure,
          subject,
        );
        expect(isLostAnswer(refusal)).toBe(true);
        expect(refusal.effect).toBe('retry');
        expect(bodyOf(refusal)).toContain('may have been carried out');
        expect(bodyOf(refusal)).not.toContain('Nothing was');
        expect(bodyOf(refusal).includes('setup address')).toBe(subject === 'company');
      }
    },
  );

  it('too late to send again: says what is left, and when the item can be closed', () => {
    const failure = api('COMMERCE_PRECONDITION_NOT_MET', { precondition: 'REPEAT_WINDOW_OVER' });
    const text = bodyOf(recoveryRefusalOf(failure, 'customer'));
    expect(text).toMatch(/did not take the request, close the item/);
    expect(text).toMatch(/Otherwise tell the commerce lead/);
  });

  it('a confirmation without a time, refused because the request is unclear again: look again', () => {
    const refusal = recoveryRefusalOf(
      api('COMMERCE_REQUEST_INVALID', { fields: ['provider_created_at'] }, 400),
      'company',
    );
    expect(refusal.effect).toBe('refetch');
    expect(bodyOf(refusal)).toContain('Look for the record again');
    const other = api('COMMERCE_REQUEST_INVALID', { fields: ['reason'] }, 400);
    expect(recoveryRefusalOf(other, 'company').id).toBe('request_invalid');
  });

  it('an answer the server could not save may have taken a setup address with it: a company only', () => {
    const failure = api('COMMERCE_WRITE_REJECTED', {}, 500);
    expect(bodyOf(recoveryRefusalOf(failure, 'company'))).toMatch(/setup address .* may be gone/);
    expect(recoveryRefusalOf(failure, 'customer').id).toBe('write_rejected');
  });

  it('a server that failed reads the same; a refusal of its own keeps its words', () => {
    const of = (code: string, status: number) =>
      recoveryRefusalOf(api(code, {}, status), 'company');
    expect(isLostAnswer(of('SERVICE_UNAVAILABLE', 503))).toBe(true);
    expect(isLostAnswer(of('SOMETHING_NEW', 502))).toBe(true);
    for (const [code, status, id] of [
      ['COMMERCE_PORT_UNAVAILABLE', 503, 'port_unavailable'],
      ['COMMERCE_ACTOR_NOT_PERMITTED', 403, 'actor_not_permitted'],
      ['VERSION_CONFLICT', 409, 'conflict'],
      ['AUTH_RECENT_SIGN_IN_REQUIRED', 401, 'recent_sign_in'],
      ['RATE_LIMITED', 429, 'rate_limited'],
    ] as const) {
      expect(of(code, status).id).toBe(id);
    }
  });
});

describe('a refusal of a new setup address (G-COM-002-11 a)', () => {
  const of = (code: string, status = 409) => setupAddressRefusalOf(api(code, {}, status));
  const words = (refusal: PaymentRefusal): string => {
    const { title, body } = paymentCopy(refusal.id);
    return `${title} ${body}`;
  };

  it.each([
    ['COMMERCE_PAYEE_SETUP_FINISHED', 409, /finished its setup.*needs no setup address/],
    ['COMMERCE_PAYEE_PAYOUTS_NOT_HELD', 409, /setup is finished.*waits for Fixora.*commerce lead/],
    ['COMMERCE_PAYEE_NOT_ONBOARDED', 409, /has no account/],
    ['COMMERCE_PAYEE_ONBOARDING_HELD', 409, /open item.*payments page/],
    ['COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE', 503, /gave no setup address.*again/],
    ['COMMERCE_PAYEE_NOT_FOUND', 404, /company was not found/],
    ['COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED', 503, /Trying again will not help.*commerce lead/],
    // what the route answers a member of the company, and anyone the server denies
    ['AUTH_FORBIDDEN', 403, /server did not allow.*may.*you belong to this company/],
  ])('%s says why, and never speaks of a payout or a lost answer', (code, status, text) => {
    const refusal = of(code, status);
    expect(words(refusal)).toMatch(text);
    expect(words(refusal)).not.toMatch(/payout|this payment/);
    expect(isLostAnswer(refusal)).toBe(false);
  });

  it.each([
    ['no connection', { kind: 'network', correlationId: 'corr-1' } as unknown as ApiFailure],
    ['a server that failed', api('SERVICE_UNAVAILABLE', {}, 503)],
    ['a row that was not saved', api('COMMERCE_WRITE_REJECTED', {}, 500)],
  ])('%s: an address may have been made, and another one can be asked for', (_, failure) => {
    const refusal = setupAddressRefusalOf(failure);
    expect(refusal.effect).toBe('retry');
    expect(words(refusal)).toMatch(/may have been made.*cannot be shown.*ask for another/i);
    expect(words(refusal)).not.toContain('Nothing was changed');
  });

  it('the sign-in, the second factor and the rate keep their own words', () => {
    expect(of('AUTH_RECENT_SIGN_IN_REQUIRED', 401).effect).toBe('step_up');
    expect(of('RATE_LIMITED', 429).id).toBe('rate_limited');
  });
});

describe('the start of a company’s payment setup (FIX-OPSW-008)', () => {
  const words = (refusal: PaymentRefusal): string => {
    const { title, body } = paymentCopy(refusal.id);
    return `${title} ${body}`;
  };
  it.each([
    ['COMMERCE_PAYEE_ALREADY_ONBOARDED', 409, /has its account already.*No second account/],
    ['COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE', 503, /did not start.*no second account is made/],
    ['COMMERCE_PAYEE_ONBOARDING_HELD', 409, /open item.*payments page/],
  ])('%s: said in words, and the page reads again what can be done now', (code, status, text) => {
    const refusal = companySetupRefusalOf(api(code, {}, status));
    expect(refusal.effect).toBe('refetch');
    expect(words(refusal)).toMatch(text);
  });

  it.each([
    ['no connection', { kind: 'network', correlationId: 'corr-1' } as unknown as ApiFailure],
    ['a server that failed', api('SERVICE_UNAVAILABLE', {}, 503)],
    ['a row that was not saved', api('COMMERCE_WRITE_REJECTED', {}, 500)],
  ])('%s: it may have started, and the page is read again', (_, failure) => {
    const refusal = companySetupRefusalOf(failure);
    expect(refusal.effect).toBe('refetch');
    expect(words(refusal)).toMatch(/may have been made.*makes no second account/);
    expect(words(refusal)).not.toContain('Nothing was changed');
  });

  it('a member of the company is told so, on the read as on the start', () => {
    for (const of of [companySetupRefusalOf, companySetupReadRefusalOf]) {
      expect(words(of(api('AUTH_FORBIDDEN', {}, 403)))).toMatch(/you belong to this company/);
    }
    expect(companySetupReadRefusalOf(api('COMMERCE_PAYEE_NOT_FOUND', {}, 404)).id).toBe(
      'payee_not_found',
    );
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

describe('an answer to a payment step that cannot be read', () => {
  const unread = [
    { kind: 'malformed', status: 200, correlationId: 'corr-1' } as const,
    api('SOMETHING_NEW', {}, 500),
  ];
  const noAnswer = [
    ...unread,
    { kind: 'timeout', correlationId: 'corr-1' } as const,
    { kind: 'network', correlationId: 'corr-1' } as const,
    api('DATABASE_UNAVAILABLE', {}, 503),
  ];
  it('is not known, never refused, and never invites a second payment; the record is read again', () => {
    for (const failure of unread) {
      const refusal = paymentRefusalOf(failure);
      expect(refusal).toMatchObject({ id: 'unconfirmed', effect: 'refetch', settled: false });
    }
    for (const failure of noAnswer) {
      const { title, body } = refusalCopy(paymentRefusalOf(failure));
      expect(`${title} ${body}`).not.toMatch(
        /refused|Nothing was|applied once|try again|send(s|ing)? it again/i,
      );
      expect(body).toContain('do not ask for it a second time');
      expect(body).toContain('tell the commerce lead with the reference below');
    }
  });
  it('of a kept refund or payout says that it may have been made', () => {
    for (const failure of noAnswer) {
      for (const earlier of ['refund', 'payout'] as const) {
        const { body } = refusalCopy({ ...paymentRefusalOf(failure), earlier });
        expect(body).toMatch(/still has no answer: it may have been (made|sent)/);
        expect(body).not.toContain('What you typed');
      }
    }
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
