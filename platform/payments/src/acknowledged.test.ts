import { describe, expect, test } from 'vitest';

import {
  acknowledgedOnlyPayload,
  acknowledgedOnlyReason,
  payeeChangedPayload,
  payeeChangedReference,
  unreadableEventOf,
  unreadableEventPayload,
  unreadableReceiptId,
} from './acknowledged.js';

describe('acknowledged-only webhook payloads (G-COM-006-3)', () => {
  test('round-trips a reason, and reads nothing else as one', () => {
    expect(acknowledgedOnlyReason(acknowledgedOnlyPayload('REFUND_PENDING'))).toBe(
      'REFUND_PENDING',
    );
    for (const payload of [
      null,
      'REFUND_PENDING',
      {},
      { acknowledged_only: 'refund pending' },
      { acknowledged_only: 'REFUND_PENDING', subject: 'REFUND' },
      { subject: 'REFUND', outcome: 'CONFIRMED' },
    ]) {
      expect(acknowledgedOnlyReason(payload)).toBeNull();
    }
    expect(() => acknowledgedOnlyPayload('pending')).toThrow(TypeError);
  });
});

describe('payee-changed webhook payloads (G-COM-002-7)', () => {
  test('carry the account only, and nothing else reads as one', () => {
    const payload = payeeChangedPayload('acct_1');
    expect(payload).toEqual({ payee_changed: 'acct_1' });
    expect(payeeChangedReference(payload)).toBe('acct_1');
    expect(acknowledgedOnlyReason(payload)).toBeNull();
    for (const other of [
      null,
      'acct_1',
      {},
      { payee_changed: '' },
      { payee_changed: 1 },
      { payee_changed: 'acct_1', status: 'ACTIVE' },
      acknowledgedOnlyPayload('REFUND_PENDING'),
    ]) {
      expect(payeeChangedReference(other)).toBeNull();
    }
    expect(() => payeeChangedPayload('')).toThrow(TypeError);
  });
});

describe('unreadable webhook payloads (G-COM-006-3)', () => {
  const event = { eventId: 'evt_1', accountReference: 'acct_1' };

  test('carry the event id and the account only, and nothing else reads as one', () => {
    const payload = unreadableEventPayload(event);
    expect(payload).toEqual({ unreadable_event: 'evt_1', account_reference: 'acct_1' });
    expect(unreadableEventOf(payload)).toEqual(event);
    expect(acknowledgedOnlyReason(payload)).toBeNull();
    expect(payeeChangedReference(payload)).toBeNull();
    for (const other of [
      null,
      'evt_1',
      { unreadable_event: 'evt_1' },
      { account_reference: 'acct_1' },
      { ...payload, amount: 1 },
      { ...payload, unreadable_event: 'evt 1' },
      { ...payload, unreadable_event: 1 },
      { ...payload, account_reference: '' },
    ]) {
      expect(unreadableEventOf(other), JSON.stringify(other)).toBeNull();
    }
  });

  test('an id that may not be stored, or no account, is no such payload', () => {
    for (const eventId of ['', 'evt<1>', 'evt_1#', 'e'.repeat(201)]) {
      expect(() => unreadableEventPayload({ ...event, eventId })).toThrow(TypeError);
    }
    // the account is stored and shown to staff: nothing that could be an address of a person
    for (const accountReference of ['', 'someone@example.com', 'acct 1']) {
      expect(() => unreadableEventPayload({ ...event, accountReference })).toThrow(TypeError);
      expect(
        unreadableEventOf({ unreadable_event: 'evt_1', account_reference: accountReference }),
      ).toBeNull();
    }
  });

  test('its receipt can never be the receipt of an event', () => {
    expect(unreadableReceiptId('evt_1')).toBe('evt_1#unreadable');
    expect(() =>
      unreadableEventPayload({ ...event, eventId: unreadableReceiptId('evt_1') }),
    ).toThrow(TypeError);
  });
});
