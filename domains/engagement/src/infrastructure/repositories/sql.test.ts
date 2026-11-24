import { DATABASE_CONSTRAINT_VIOLATION } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { CONFLICT_CONSTRAINTS, assertTransaction, translateWriteFailure } from './sql.js';

const violation = (constraint: string): AppError =>
  new AppError(DATABASE_CONSTRAINT_VIOLATION, {
    cause: Object.assign(new Error('refused'), { constraint }),
  });

describe('the repository helpers (FIX-ENG-001 D-18)', () => {
  test('a named unique key or a once-only guard is a conflict; any other refusal is a rejected write', () => {
    for (const name of [
      'message_templates_key_channel_key',
      'template_versions_number_key',
      'notifications_source_event_key',
      'delivery_attempts_number_key',
      'delivery_attempts_result_fixed',
      'preference_projections_source_order',
      'reviews_submitted_fixed',
    ]) {
      expect((translateWriteFailure(violation(name)) as AppError).code, name).toBe(
        'ENGAGEMENT_WRITE_CONFLICT',
      );
    }
    for (const name of [
      'notifications_template_version_fkey',
      'notifications_channel_check',
      'notifications_identity_fixed',
      'template_versions_append_only',
      'reviews_submitted_check',
    ]) {
      expect((translateWriteFailure(violation(name)) as AppError).code, name).toBe(
        'ENGAGEMENT_WRITE_REJECTED',
      );
    }
  });

  test('a second feedback request for a job is its own typed 409 (OD-W7-06)', () => {
    const error = translateWriteFailure(violation('reviews_work_order_key')) as AppError;
    expect(error.code).toBe('ENGAGEMENT_REVIEW_ALREADY_REQUESTED');
    expect(error.status).toBe(409);
  });

  test('every conflict constraint is a key, a once-only guard or the projection order', () => {
    for (const name of CONFLICT_CONSTRAINTS) {
      expect(name).toMatch(/_(pkey|key|fixed|source_order)$/);
    }
  });

  test('anything else is returned unchanged; a call outside a transaction is a TypeError', () => {
    const error = new Error('other');
    expect(translateWriteFailure(error)).toBe(error);
    expect(() => {
      assertTransaction({}, 'op');
    }).toThrow(TypeError);
  });
});
