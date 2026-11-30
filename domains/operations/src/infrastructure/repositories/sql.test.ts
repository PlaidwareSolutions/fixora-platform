import { DATABASE_CONSTRAINT_VIOLATION } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { CONFLICT_CONSTRAINTS, assertTransaction, translateWriteFailure } from './sql.js';

const violation = (constraint: string): AppError =>
  new AppError(DATABASE_CONSTRAINT_VIOLATION, {
    cause: Object.assign(new Error('refused'), { constraint }),
  });

describe('the repository helpers (FIX-OPS-001 D-18)', () => {
  test('a named unique key or a written-once guard is a conflict; any other refusal is a rejected write', () => {
    for (const name of [
      'ops_queues_queue_key_key',
      'runbook_references_runbook_key_key',
      'manual_actions_execution_operation_key',
      'manual_actions_steps_fixed',
      'ops_assignments_ended_fixed',
    ]) {
      expect((translateWriteFailure(violation(name)) as AppError).code, name).toBe(
        'OPERATIONS_WRITE_CONFLICT',
      );
    }
    for (const name of [
      'ops_cases_identity_fixed',
      'manual_actions_state_steps_check',
      'manual_actions_execution_check',
      'internal_notes_append_only',
      'internal_notes_body_text_check',
      'slas_target_undecided_check',
      'ops_cases_ops_queue_id_fkey',
    ]) {
      expect((translateWriteFailure(violation(name)) as AppError).code, name).toBe(
        'OPERATIONS_WRITE_REJECTED',
      );
    }
  });

  test('a second current assignment is its own typed 409', () => {
    const error = translateWriteFailure(violation('ops_assignments_current_key')) as AppError;
    expect(error.code).toBe('OPERATIONS_CASE_ALREADY_ASSIGNED');
    expect(error.status).toBe(409);
  });

  test('every conflict constraint is a key or a written-once guard', () => {
    for (const name of CONFLICT_CONSTRAINTS) {
      expect(name).toMatch(/_(pkey|key|fixed)$/);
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
