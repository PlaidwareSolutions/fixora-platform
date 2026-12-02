import { money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import {
  InvalidAnswer,
  readCustomerReferenceAnswer,
  readMoneyCallAnswer,
  readPayeeOnboardingAnswer,
  readPayeeStatusAnswer,
  readPaymentEntry,
  readStatusAnswer,
} from './answers.js';

/** FIX-COM-006 plan D-4: an adapter's answer is read exactly, or it is unusable (unknown). */
const AT = new Date('2026-11-25T10:00:00.000Z');
const USD = (minor: bigint) => money(minor, 'USD');
const invalid = (run: () => unknown): void => {
  expect(run).toThrow(InvalidAnswer);
};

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
});
