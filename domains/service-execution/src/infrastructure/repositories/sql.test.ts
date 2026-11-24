import { DATABASE_CONSTRAINT_VIOLATION } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { CONFLICT_CONSTRAINTS, assertTransaction, translateWriteFailure } from './sql.js';

const violation = (constraint: string): AppError =>
  new AppError(DATABASE_CONSTRAINT_VIOLATION, {
    cause: Object.assign(new Error('refused'), { constraint }),
  });

describe('the repository helpers (FIX-SVC-001 D-19)', () => {
  test('a named unique key or a once-only guard is a conflict; any other refusal is a rejected write', () => {
    for (const name of [
      'work_orders_assignment_key',
      'scope_versions_number_key',
      'scope_confirmations_scope_version_key',
      'scope_changes_decided_fixed',
      'technician_completions_work_order_key',
      'customer_signoffs_work_order_key',
      'completion_evidence_upload_fixed',
    ]) {
      expect((translateWriteFailure(violation(name)) as AppError).code).toBe(
        'SERVICE_WRITE_CONFLICT',
      );
    }
    for (const name of [
      'technician_findings_work_order_technician_fkey',
      'technician_findings_source_type_check',
      'scope_changes_identity_fixed',
      'technician_findings_append_only',
    ]) {
      expect((translateWriteFailure(violation(name)) as AppError).code).toBe(
        'SERVICE_WRITE_REJECTED',
      );
    }
  });

  test('a second pending scope change is its own typed 409, not the generic conflict (OD-W5-06)', () => {
    const error = translateWriteFailure(
      violation('scope_changes_one_pending_per_work_order_key'),
    ) as AppError;
    expect(error.code).toBe('SERVICE_SCOPE_CHANGE_PENDING');
    expect(error.status).toBe(409);
  });

  test('a second open work order of a request is its own typed 409 (FIX-SVC-003 D-6)', () => {
    const error = translateWriteFailure(
      violation('work_orders_one_open_per_service_request_key'),
    ) as AppError;
    expect(error.code).toBe('SERVICE_OPEN_WORK_ORDER_EXISTS');
    expect(error.status).toBe(409);
  });

  test('every conflict constraint is a service key or guard name', () => {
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
