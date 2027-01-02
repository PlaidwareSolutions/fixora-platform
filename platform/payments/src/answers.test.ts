import { money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import {
  InvalidAnswer,
  readCustomerReferenceAnswer,
  readMoneyCallAnswer,
  readPayeeOnboardingAnswer,
  readPayeeStatusAnswer,
  readPaymentEntry,
  readReleaseAuthorizationAnswer,
  readStatusAnswer,
} from './answers.js';

/** FIX-COM-006 plan D-4: an adapter's answer is read exactly, or it is unusable (unknown). */
const AT = new Date('2026-11-25T10:00:00.000Z');
const USD = (minor: bigint) => money(minor, 'USD');
const invalid = (run: () => unknown): void => {
  expect(run).toThrow(InvalidAnswer);
};

describe('a release of a hold (ADR-0023 RH-9)', () => {
  const released = {
    status: 'SUCCEEDED',
    providerReference: 'pi_1',
    amount: USD(30_000n),
    occurredAt: AT,
  };

  test('a success says whether the hold had already ended; unsaid, this call ended it', () => {
    expect(readReleaseAuthorizationAnswer(released).holdAlreadyEnded).toBe(false);
    for (const holdAlreadyEnded of [true, false]) {
      expect(
        readReleaseAuthorizationAnswer({ ...released, holdAlreadyEnded }).holdAlreadyEnded,
      ).toBe(holdAlreadyEnded);
    }
  });

  test('anything else said of it, or said of an answer that is no success, is unusable', () => {
    invalid(() => readReleaseAuthorizationAnswer({ ...released, holdAlreadyEnded: 'yes' }));
    invalid(() => readReleaseAuthorizationAnswer({ ...released, holdAlreadyEnded: null }));
    invalid(() =>
      readReleaseAuthorizationAnswer({
        ...released,
        status: 'DECLINED',
        amount: null,
        holdAlreadyEnded: true,
      }),
    );
    // the amount stays mandatory: a release that names none is unclear
    invalid(() => readReleaseAuthorizationAnswer({ ...released, amount: null }));
  });

  test('a status read may say it of an ended hold only', () => {
    const read = { ...released, found: true, subject: 'AUTHORIZATION_RELEASE' };
    expect(readStatusAnswer({ ...read, holdAlreadyEnded: true })).toMatchObject({
      holdAlreadyEnded: true,
    });
    expect(readStatusAnswer(read)).not.toHaveProperty('holdAlreadyEnded');
    invalid(() => readStatusAnswer({ ...read, subject: 'CAPTURE', holdAlreadyEnded: true }));
    invalid(() => readStatusAnswer({ ...read, status: 'DECLINED', holdAlreadyEnded: true }));
  });
});

describe('money call answers (the amount is mandatory on a success)', () => {
  test('a success with reference and amount is read, frozen and copied', () => {
    const answer = readMoneyCallAnswer({
      status: 'SUCCEEDED',
      providerReference: 'ch_1',
      amount: USD(12_550n),
      occurredAt: AT,
    });
    expect(answer).toEqual({
      status: 'SUCCEEDED',
      providerReference: 'ch_1',
      amount: USD(12_550n),
      occurredAt: AT,
      processingFee: null,
      platformFeeReturned: null,
    });
    expect(Object.isFrozen(answer)).toBe(true);
    expect(answer.occurredAt).not.toBe(AT);
  });

  test('a success without the amount or the reference is ambiguous, so unusable', () => {
    invalid(() =>
      readMoneyCallAnswer({ status: 'SUCCEEDED', providerReference: 'ch_1', occurredAt: AT }),
    );
    invalid(() =>
      readMoneyCallAnswer({
        status: 'SUCCEEDED',
        amount: USD(1n),
        providerReference: null,
        occurredAt: AT,
      }),
    );
  });

  test('FIX-COM-006 P2-D3: the provider fees are read on a success, within its amount and currency', () => {
    const base = {
      status: 'SUCCEEDED',
      providerReference: 'ch_1',
      amount: USD(5_500n),
      occurredAt: AT,
    };
    expect(readMoneyCallAnswer({ ...base, processingFee: USD(190n) })).toMatchObject({
      processingFee: USD(190n),
      platformFeeReturned: null,
    });
    expect(readMoneyCallAnswer({ ...base, platformFeeReturned: USD(0n) })).toMatchObject({
      processingFee: null,
      platformFeeReturned: USD(0n),
    });
    for (const fee of [USD(-1n), USD(5_501n), 10, 'USD 1'])
      for (const field of ['processingFee', 'platformFeeReturned'])
        invalid(() => readMoneyCallAnswer({ ...base, [field]: fee }));
    // a fee on anything but a success cannot be read as one
    invalid(() =>
      readMoneyCallAnswer({
        status: 'PENDING',
        providerReference: 'ch_1',
        occurredAt: AT,
        processingFee: USD(1n),
      }),
    );
    invalid(() =>
      readMoneyCallAnswer({ status: 'DECLINED', occurredAt: AT, platformFeeReturned: USD(1n) }),
    );
  });

  test('a decline needs neither; a pending answer needs the reference', () => {
    expect(readMoneyCallAnswer({ status: 'DECLINED', occurredAt: AT }).status).toBe('DECLINED');
    expect(
      readMoneyCallAnswer({ status: 'PENDING', providerReference: 'po_1', occurredAt: AT }).status,
    ).toBe('PENDING');
    invalid(() => readMoneyCallAnswer({ status: 'PENDING', occurredAt: AT }));
  });

  test('anything else is unusable: another status, a bad time, a number amount, a bad reference', () => {
    for (const value of [
      null,
      'SUCCEEDED',
      { status: 'OK', occurredAt: AT },
      { status: 'DECLINED', occurredAt: new Date(Number.NaN) },
      { status: 'DECLINED', occurredAt: '2026-11-25T10:00:00Z' },
      { status: 'SUCCEEDED', providerReference: 'ch_1', amount: 12550, occurredAt: AT },
      { status: 'PENDING', providerReference: 'has space', occurredAt: AT },
    ]) {
      invalid(() => readMoneyCallAnswer(value));
    }
  });
});

describe('the other answers', () => {
  test('a customer reference and a payee onboarding answer', () => {
    expect(readCustomerReferenceAnswer({ customerReference: 'cus_1', occurredAt: AT })).toEqual({
      customerReference: 'cus_1',
      occurredAt: AT,
    });
    invalid(() => readCustomerReferenceAnswer({ customerReference: '', occurredAt: AT }));
    expect(
      readPayeeOnboardingAnswer({
        payeeReference: 'acct_1',
        onboarding: { url: 'https://provider.example/onboard/1', expiresAt: AT },
        occurredAt: AT,
      }).onboarding?.url,
    ).toBe('https://provider.example/onboard/1');
    expect(
      readPayeeOnboardingAnswer({ payeeReference: 'acct_1', onboarding: null, occurredAt: AT })
        .onboarding,
    ).toBeNull();
    invalid(() =>
      readPayeeOnboardingAnswer({
        payeeReference: 'acct_1',
        onboarding: { url: 'http://provider.example/onboard', expiresAt: AT },
        occurredAt: AT,
      }),
    );
  });

  test('the payment entry is a provider-hosted page (https, no credentials) or provider-hosted fields', () => {
    expect(
      readPaymentEntry({
        kind: 'PROVIDER_HOSTED_PAGE',
        entryReference: 'cs_1',
        url: 'https://pay.provider.example/c/1',
        expiresAt: AT,
      }).kind,
    ).toBe('PROVIDER_HOSTED_PAGE');
    expect(
      readPaymentEntry({
        kind: 'PROVIDER_HOSTED_FIELDS',
        entryReference: 'seti_1',
        clientToken: 'seti_1_token_abc',
        accountReference: null,
        expiresAt: AT,
      }).kind,
    ).toBe('PROVIDER_HOSTED_FIELDS');
    // G-COM-002-1 (ADR-0021 SC-2 A): the account the entry belongs to is stated, or null
    expect(
      readPaymentEntry({
        kind: 'PROVIDER_HOSTED_FIELDS',
        entryReference: 'acct_1/seti_1',
        clientToken: 'seti_1_secret_abc',
        accountReference: 'acct_1',
        expiresAt: AT,
      }),
    ).toMatchObject({ accountReference: 'acct_1', clientToken: 'seti_1_secret_abc' });
    for (const accountReference of [undefined, '', 'acct with space', 7]) {
      invalid(() =>
        readPaymentEntry({
          kind: 'PROVIDER_HOSTED_FIELDS',
          entryReference: 'seti_1',
          clientToken: 'seti_1_token_abc',
          ...(accountReference === undefined ? {} : { accountReference }),
          expiresAt: AT,
        }),
      );
    }
    for (const url of [
      'http://pay.provider.example/',
      'https://user:pass@pay.provider.example/',
      'not a url',
    ]) {
      invalid(() =>
        readPaymentEntry({
          kind: 'PROVIDER_HOSTED_PAGE',
          entryReference: 'cs_1',
          url,
          expiresAt: AT,
        }),
      );
    }
    invalid(() =>
      readPaymentEntry({ kind: 'FIXORA_CARD_FORM', entryReference: 'cs_1', expiresAt: AT }),
    );
  });

  test('payee status and status reads', () => {
    expect(readPayeeStatusAnswer({ status: 'ACTIVE', occurredAt: AT }).status).toBe('ACTIVE');
    invalid(() => readPayeeStatusAnswer({ status: 'VERIFIED', occurredAt: AT }));
    expect(readStatusAnswer({ found: false })).toEqual({ found: false });
    // the hold still stands: only when the provider says exactly that (FIX-COM-005 box 4)
    expect(readStatusAnswer({ found: false, holdStands: true })).toEqual({
      found: false,
      holdStands: true,
    });
    expect(readStatusAnswer({ found: false, holdStands: 'yes' })).toEqual({ found: false });
    // how much it keeps is only said of a hold that stands (G-COM-002-16)
    expect(readStatusAnswer({ found: false, holdStands: true, heldAmount: USD(5n) })).toEqual({
      found: false,
      holdStands: true,
      heldAmount: USD(5n),
    });
    expect(readStatusAnswer({ found: false, heldAmount: USD(5n) })).toEqual({ found: false });
    // which raise it names, too, and only a request of Fixora (G-HO-013-H5-2)
    // G-COM-005-46: a hold that is gone is named, or nothing is said
    expect(readStatusAnswer({ found: false, holdGone: 'pi_1' })).toEqual({
      found: false,
      holdGone: 'pi_1',
    });
    expect(readStatusAnswer({ found: false, holdGone: true })).toEqual({ found: false });
    const raisedBy = '018f3f5a-7c1e-7d2b-9a3c-5e6f708192a3';
    expect(readStatusAnswer({ found: false, holdStands: true, raisedBy })).toEqual({
      found: false,
      holdStands: true,
      raisedBy,
    });
    expect(readStatusAnswer({ found: false, raisedBy })).toEqual({ found: false });
    expect(readStatusAnswer({ found: false, holdStands: true, raisedBy: 'x' })).toEqual({
      found: false,
      holdStands: true,
    });
    invalid(() => readStatusAnswer({ found: false, holdStands: true, heldAmount: '5.00' }));
    // G-COM-006-1: and until when it is kept
    const holdEndsAt = new Date('2026-12-31T10:00:00Z');
    expect(readStatusAnswer({ found: false, holdStands: true, holdEndsAt })).toEqual({
      found: false,
      holdStands: true,
      holdEndsAt,
    });
    expect(readStatusAnswer({ found: false, holdEndsAt })).toEqual({ found: false });
    invalid(() =>
      readStatusAnswer({ found: false, holdStands: true, holdEndsAt: new Date(Number.NaN) }),
    );
    expect(
      readStatusAnswer({
        found: true,
        subject: 'CAPTURE',
        status: 'SUCCEEDED',
        providerReference: 'ch_1',
        amount: USD(5n),
        occurredAt: AT,
      }).found,
    ).toBe(true);
    // a found success without its amount is ambiguous; a subject outside the allowed list is unusable
    invalid(() =>
      readStatusAnswer({
        found: true,
        subject: 'CAPTURE',
        status: 'SUCCEEDED',
        providerReference: 'ch_1',
        occurredAt: AT,
      }),
    );
    invalid(() =>
      readStatusAnswer(
        {
          found: true,
          subject: 'CAPTURE',
          status: 'DECLINED',
          providerReference: 'ch_1',
          occurredAt: AT,
        },
        ['PAYOUT_PAID'],
      ),
    );
    invalid(() => readStatusAnswer({ found: 'yes' }));
  });

  test("G-COM-002-6: a succeeded capture's read may carry the provider's fee, and only that read", () => {
    const capture = {
      found: true,
      subject: 'CAPTURE',
      status: 'SUCCEEDED',
      providerReference: 'ch_1',
      amount: USD(1_000n),
      occurredAt: AT,
    };
    expect(readStatusAnswer(capture)).toMatchObject({ processingFee: null });
    expect(readStatusAnswer({ ...capture, processingFee: null })).toMatchObject({
      processingFee: null,
    });
    expect(readStatusAnswer({ ...capture, processingFee: USD(59n) })).toMatchObject({
      processingFee: USD(59n),
    });
    expect(readStatusAnswer({ ...capture, processingFee: USD(0n) })).toMatchObject({
      processingFee: USD(0n),
    });
    // a fee above the captured amount, a negative one, or one that is not Money is unusable
    invalid(() => readStatusAnswer({ ...capture, processingFee: USD(1_001n) }));
    invalid(() => readStatusAnswer({ ...capture, processingFee: USD(-1n) }));
    invalid(() => readStatusAnswer({ ...capture, processingFee: 59 }));
    // a fee is a fact about a succeeded capture: not of a pending one, not of another subject
    invalid(() =>
      readStatusAnswer({ ...capture, status: 'PENDING', amount: null, processingFee: USD(59n) }),
    );
    invalid(() =>
      readStatusAnswer({ ...capture, subject: 'AUTHORIZATION', processingFee: USD(59n) }),
    );
    // G-COM-005-21: the same rules for the platform fee, which is absent when the provider names none
    expect(readStatusAnswer({ ...capture, platformFee: null })).not.toHaveProperty('platformFee');
    for (const fee of [USD(0n), USD(100n)]) {
      expect(readStatusAnswer({ ...capture, platformFee: fee })).toMatchObject({
        platformFee: fee,
      });
    }
    invalid(() => readStatusAnswer({ ...capture, platformFee: USD(1_001n) }));
    invalid(() =>
      readStatusAnswer({ ...capture, status: 'PENDING', amount: null, platformFee: USD(59n) }),
    );
    invalid(() =>
      readStatusAnswer({ ...capture, subject: 'AUTHORIZATION', platformFee: USD(59n) }),
    );
  });
});
