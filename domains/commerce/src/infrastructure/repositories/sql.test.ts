import { DATABASE_CONSTRAINT_VIOLATION } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { CONFLICT_CONSTRAINTS, assertTransaction, translateWriteFailure } from './sql.js';

const violation = (constraint: string): AppError =>
  new AppError(DATABASE_CONSTRAINT_VIOLATION, {
    cause: Object.assign(new Error('refused'), { constraint }),
  });

describe('the repository helpers (FIX-COM-001 D-19)', () => {
  test('a named unique key or a once-only guard is a conflict; any other refusal is a rejected write', () => {
    for (const name of [
      'payment_authorizations_sequence_key',
      'platform_fees_capture_key',
      'payee_amounts_fee_key',
      'processing_fees_capture_key',
      'payouts_payee_amount_key',
      'provider_events_provider_event_key',
      'disputes_provider_reference_key',
      'refunds_completed_fixed',
      'reconciliation_items_resolved_fixed',
      'payments_provider_reference_fixed',
    ]) {
      expect((translateWriteFailure(violation(name)) as AppError).code, name).toBe(
        'COMMERCE_WRITE_CONFLICT',
      );
    }
    for (const name of [
      'platform_fees_round_down_check',
      'payee_amounts_rest_check',
      'platform_fees_capture_fkey',
      'platform_fees_approved_price_fkey',
      'payouts_net_check',
      'payouts_processing_fee_fkey',
      'refunds_payment_fkey',
      'payments_currency_supported',
      'payment_captures_amount_minor_check',
      'payments_identity_fixed',
      'payment_captures_append_only',
    ]) {
      expect((translateWriteFailure(violation(name)) as AppError).code, name).toBe(
        'COMMERCE_WRITE_REJECTED',
      );
    }
  });

  test('every conflict constraint is a commerce key or guard name', () => {
    for (const name of CONFLICT_CONSTRAINTS) expect(name).toMatch(/_(pkey|key|fixed)$/);
  });

  test('anything else is returned unchanged; a call outside a transaction is a TypeError', () => {
    const error = new Error('other');
    expect(translateWriteFailure(error)).toBe(error);
    expect(() => {
      assertTransaction({}, 'op');
    }).toThrow(TypeError);
  });
});
